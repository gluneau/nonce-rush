/**
 * The Block Runner — a hand-built, procedurally animated hero rig.
 * Local forward is -Z. Root faces the track; lean/spin pivots live at waist height.
 */
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { FOG_NEAR, FOG_FAR, PALETTE } from "../config";
import { framePoint, isOverGap, sampleFrame, type TrackData } from "../track";
import { clamp, damp, lerp } from "../rng";
import type { RunSim } from "../sim";
import { headingAngles } from "./frame";

/* Scarf shader: a plasma ribbon streaming behind the runner. */
const SCARF_VERT = /* glsl */ `
  varying vec2 vUv;
  uniform float uTime;
  uniform float uSpeed;
  uniform float uPhase;
  uniform float uLength;
  void main() {
    vUv = uv;
    vec3 p = position;
    float t = clamp(p.z / uLength, 0.0, 1.0);
    float amp = (0.10 + 0.14 * t) * (0.65 + 0.35 * (1.0 - uSpeed));
    float wave = sin(t * 8.5 - uTime * 11.5 + uPhase) * amp + sin(t * 4.1 - uTime * 7.3 + uPhase * 1.7) * amp * 0.6;
    p.y += wave - t * t * 0.42 + 0.22 * sin(uTime * 2.2 + uPhase) * t;
    p.x += cos(t * 6.3 - uTime * 8.2 + uPhase) * 0.08 * t;
    // widen a touch with speed
    p.x += p.x * t * 0.35;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }
`;

const SCARF_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  uniform float uTime;
  uniform float uPhase;
  uniform vec3 uColorA;
  uniform vec3 uColorB;
  void main() {
    float t = vUv.y;
    float edge = smoothstep(0.0, 0.22, vUv.x) * smoothstep(1.0, 0.78, vUv.x);
    float streak = 0.78 + 0.22 * sin(t * 44.0 - uTime * 21.0 + vUv.x * 6.0 + uPhase);
    vec3 col = mix(uColorA, uColorB, smoothstep(0.0, 0.8, t));
    float alpha = (1.0 - smoothstep(0.48, 1.0, t)) * 0.55 * edge * (0.72 + 0.28 * streak);
    col *= 0.9 + 0.45 * (1.0 - t) + 0.18 * streak;
    gl_FragColor = vec4(col * alpha, alpha);
  }
`;

function makeScarfGeometry(length: number, widthRoot: number, widthTip: number, segs = 26): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const z = t * length;
    const w = lerp(widthRoot, widthTip, Math.pow(t, 0.8));
    // Slight natural lateral sweep for a heroic silhouette.
    const sweep = Math.sin(t * 2.2) * 0.12 * t;
    positions.push(-w * 0.5 + sweep, 0, z, w * 0.5 + sweep, 0, z);
    uvs.push(0, t, 1, t);
  }
  for (let i = 0; i < segs; i++) {
    const a = i * 2;
    indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(indices);
  return g;
}

const TRAIL_VERT = /* glsl */ `
  varying float vT;
  void main() {
    vT = uv.y;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const TRAIL_FRAG = /* glsl */ `
  precision highp float;
  varying float vT;
  uniform float uAlpha;
  uniform float uTime;
  void main() {
    float edge = sin(vT * 3.14159);
    float core = pow(edge, 2.2);
    // Fade quickly toward the camera so the wake reads as a comet tail, not a beam.
    float fade = pow(1.0 - vT, 1.5);
    vec3 col = mix(vec3(1.55, 0.46, 0.085), vec3(1.95, 0.86, 0.26), core);
    float flicker = 0.75 + 0.25 * sin(vT * 38.0 - uTime * 24.0);
    float alpha = uAlpha * core * fade * flicker;
    gl_FragColor = vec4(col * alpha, alpha);
  }
`;

const TRAIL_LEN = 20;

/** Smoothly move a named rotation axis toward its target. */
function lerpLimb(obj: THREE.Object3D, axis: "x" | "y" | "z", target: number, lambda: number, dt: number): void {
  obj.rotation[axis] = damp(obj.rotation[axis], target, lambda, dt);
}

export class PlayerRig {
  readonly root = new THREE.Group();
  readonly shadow = new THREE.Mesh();
  readonly trail: THREE.Mesh;
  private readonly lean = new THREE.Group();
  private readonly spin = new THREE.Group();
  private readonly body = new THREE.Group();

  // Limb pivots
  private hipL = new THREE.Group();
  private hipR = new THREE.Group();
  private kneeL = new THREE.Group();
  private kneeR = new THREE.Group();
  private shoulderL = new THREE.Group();
  private shoulderR = new THREE.Group();
  private elbowL = new THREE.Group();
  private elbowR = new THREE.Group();
  private head = new THREE.Group();
  private drone = new THREE.Group();
  private droneRing!: THREE.Mesh;
  private droneCore!: THREE.Mesh;
  private scarfMats: THREE.ShaderMaterial[] = [];
  private backpackGlow!: THREE.Mesh;
  private visorMat!: THREE.MeshBasicMaterial;

  // Trail
  private trailHistory: THREE.Vector3[] = [];
  private trailGeo: THREE.BufferGeometry;
  private trailMat: THREE.ShaderMaterial;
  private trailTimer = 0;
  private trailAlpha = 0;

  // Motion state
  private runPhase = 0;
  private lateralVel = 0;
  private prevX = 0;
  private prevJumpCount = 0;
  private prevGrounded = true;
  private flipTimer = 0;
  private flipDuration = 0.46;
  private landSquash = 0;
  private airTime = 0;
  private yaw = 0;
  private pitch = 0;
  private roll = 0;
  private rootY = 0;
  private curSpeedRatio = 1;
  private lastSimY = 0;

  constructor(private track: TrackData) {
    this.root.rotation.order = "YXZ";
    this.lean.position.y = 1.02;
    this.body.position.y = -1.02;
    this.root.add(this.lean);
    this.lean.add(this.spin);
    this.spin.add(this.body);

    const armor = new THREE.MeshStandardMaterial({ color: 0x35445e, metalness: 0.42, roughness: 0.38, emissive: 0x070a12, emissiveIntensity: 0.6 });
    const armor2 = new THREE.MeshStandardMaterial({ color: 0x637ba2, metalness: 0.4, roughness: 0.4, emissive: 0x070a12, emissiveIntensity: 0.5 });
    const suit = new THREE.MeshStandardMaterial({ color: 0x1b2536, metalness: 0.2, roughness: 0.56 });
    const orange = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(1.7, 0.53, 0.085) });
    const orangeSoft = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(1.05, 0.34, 0.06) });
    const cyan = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(0.17, 0.78, 1.15) });
    this.visorMat = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(2.15, 1.45, 0.68) });

    const add = (parent: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0): THREE.Mesh => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      parent.add(m);
      return m;
    };
    const rbox = (w: number, h: number, d: number, r = 0.04): THREE.BufferGeometry => new RoundedBoxGeometry(w, h, d, 3, Math.min(r, w * 0.45, h * 0.45, d * 0.45));

    // ---------------- Torso + pelvis + backpack -------------------------
    const pelvis = add(this.body, rbox(0.33, 0.2, 0.24, 0.08), suit, 0, 1.0, 0);
    const belt = add(this.body, rbox(0.36, 0.075, 0.27, 0.03), armor2, 0, 1.09, 0);
    add(this.body, rbox(0.1, 0.04, 0.02, 0.01), orange, 0, 1.09, -0.145);
    void pelvis;
    void belt;

    // Chest: tapered eight-sided core with layered plates.
    const chest = add(this.body, new THREE.CylinderGeometry(0.24, 0.165, 0.5, 8, 1), armor, 0, 1.34, 0);
    chest.scale.set(1.12, 1, 0.72);
    add(this.body, rbox(0.36, 0.2, 0.08, 0.04), armor2, 0, 1.4, -0.14);
    // Orange chest chevron (visible in front hero shots).
    const chevL = add(this.body, rbox(0.025, 0.16, 0.022, 0.01), orange, -0.052, 1.39, -0.186);
    chevL.rotation.z = 0.55;
    const chevR = add(this.body, rbox(0.025, 0.16, 0.022, 0.01), orange, 0.052, 1.39, -0.186);
    chevR.rotation.z = -0.55;
    add(this.body, rbox(0.1, 0.035, 0.03, 0.012), cyan, 0, 1.2, -0.18);
    // Collar / neck guard
    add(this.body, new THREE.CylinderGeometry(0.14, 0.18, 0.09, 8), armor2, 0, 1.585, 0.01);

    // Backpack reactor — the chase camera's focal point.
    add(this.body, rbox(0.36, 0.4, 0.2, 0.06), armor2, 0, 1.34, 0.2);
    add(this.body, rbox(0.25, 0.25, 0.1, 0.05), armor, 0, 1.36, 0.31);
    this.backpackGlow = add(this.body, new THREE.CylinderGeometry(0.075, 0.075, 0.06, 20), orange, 0, 1.4, 0.37);
    this.backpackGlow.rotation.x = Math.PI / 2;
    const reactorRing = add(this.body, new THREE.TorusGeometry(0.1, 0.018, 6, 24), armor, 0, 1.4, 0.385);
    reactorRing.rotation.x = 0;
    // twin vertical vents
    add(this.body, rbox(0.032, 0.24, 0.03, 0.012), orange, -0.13, 1.28, 0.35);
    add(this.body, rbox(0.032, 0.24, 0.03, 0.012), orange, 0.13, 1.28, 0.35);
    // shoulder blade plates
    const bladeL = add(this.body, rbox(0.15, 0.26, 0.06, 0.03), armor, -0.17, 1.53, 0.12);
    bladeL.rotation.z = 0.22;
    const bladeR = add(this.body, rbox(0.15, 0.26, 0.06, 0.03), armor, 0.17, 1.53, 0.12);
    bladeR.rotation.z = -0.22;

    // Pauldrons
    for (const side of [-1, 1]) {
      const pad = add(this.body, rbox(0.22, 0.16, 0.3, 0.06), armor2, side * 0.34, 1.52, 0);
      pad.rotation.z = side * -0.25;
      const trim = add(this.body, rbox(0.03, 0.14, 0.26, 0.012), orangeSoft, side * 0.44, 1.51, 0);
      trim.rotation.z = side * -0.25;
      const fin = add(this.body, rbox(0.05, 0.22, 0.16, 0.02), armor, side * 0.4, 1.64, 0.03);
      fin.rotation.z = side * -0.45;
    }

    // ---------------- Head / helmet -------------------------------------
    this.head.position.set(0, 1.68, 0);
    this.body.add(this.head);
    const helmet = add(this.head, new THREE.SphereGeometry(0.195, 20, 14), armor, 0, 0, 0);
    helmet.scale.set(0.92, 1.04, 1.06);
    // Visor wraps the front (-Z).
    add(this.head, rbox(0.27, 0.07, 0.05, 0.025), this.visorMat, 0, 0.015, -0.175);
    const visL = add(this.head, rbox(0.045, 0.065, 0.13, 0.018), this.visorMat, -0.145, 0.015, -0.11);
    visL.rotation.y = 0.55;
    const visR = add(this.head, rbox(0.045, 0.065, 0.13, 0.018), this.visorMat, 0.145, 0.015, -0.11);
    visR.rotation.y = -0.55;
    // Jaw guard
    add(this.head, rbox(0.2, 0.07, 0.16, 0.035), armor2, 0, -0.095, -0.085);
    // Ear comms
    add(this.head, new THREE.CylinderGeometry(0.06, 0.06, 0.045, 10), armor2, -0.18, 0.0, 0.01).rotation.z = Math.PI / 2;
    add(this.head, new THREE.CylinderGeometry(0.06, 0.06, 0.045, 10), armor2, 0.18, 0.0, 0.01).rotation.z = Math.PI / 2;
    add(this.head, rbox(0.025, 0.02, 0.025, 0.008), orange, 0.205, 0.0, 0.01);
    // Helmet crest sweeping back.
    const crest = add(this.head, rbox(0.055, 0.05, 0.34, 0.02), armor2, 0, 0.185, 0.07);
    crest.rotation.x = -0.24;
    add(this.head, rbox(0.03, 0.022, 0.27, 0.01), orange, 0, 0.215, 0.075).rotation.x = -0.24;

    // ---------------- Arms ------------------------------------------------
    const makeArm = (side: -1 | 1): { shoulder: THREE.Group; elbow: THREE.Group } => {
      const shoulder = new THREE.Group();
      shoulder.position.set(side * 0.36, 1.46, 0);
      this.body.add(shoulder);
      // Upper arm
      const upper = add(shoulder, new THREE.CapsuleGeometry(0.072, 0.25, 4, 10), suit, 0, -0.17, 0);
      upper.scale.set(1.0, 1.0, 1.05);
      add(shoulder, rbox(0.135, 0.17, 0.15, 0.045), armor, 0, -0.16, 0);
      add(shoulder, rbox(0.125, 0.035, 0.13, 0.012), orangeSoft, 0, -0.07, 0);
      const elbow = new THREE.Group();
      elbow.position.set(0, -0.36, 0);
      shoulder.add(elbow);
      add(elbow, new THREE.SphereGeometry(0.072, 10, 8), armor2, 0, 0, 0);
      add(elbow, new THREE.CapsuleGeometry(0.062, 0.23, 4, 10), armor, 0, -0.16, 0);
      add(elbow, rbox(0.12, 0.11, 0.13, 0.035), armor2, 0, -0.12, 0);
      add(elbow, rbox(0.1, 0.13, 0.11, 0.035), suit, 0, -0.34, 0);
      add(elbow, rbox(0.085, 0.025, 0.1, 0.01), orange, 0, -0.3, 0);
      shoulder.rotation.z = side * -0.12;
      return { shoulder, elbow };
    };
    const armL = makeArm(-1);
    const armR = makeArm(1);
    this.shoulderL = armL.shoulder;
    this.elbowL = armL.elbow;
    this.shoulderR = armR.shoulder;
    this.elbowR = armR.elbow;

    // ---------------- Legs ------------------------------------------------
    const makeLeg = (side: -1 | 1): { hip: THREE.Group; knee: THREE.Group } => {
      const hip = new THREE.Group();
      hip.position.set(side * 0.14, 0.96, 0);
      this.body.add(hip);
      add(hip, new THREE.SphereGeometry(0.1, 10, 8), armor2, 0, 0, 0);
      add(hip, new THREE.CapsuleGeometry(0.088, 0.26, 4, 10), suit, 0, -0.21, 0);
      add(hip, rbox(0.18, 0.22, 0.2, 0.055), armor, 0, -0.2, -0.01);
      add(hip, rbox(0.155, 0.03, 0.17, 0.012), orangeSoft, 0, -0.11, -0.02);
      const knee = new THREE.Group();
      knee.position.set(0, -0.44, 0);
      hip.add(knee);
      add(knee, rbox(0.15, 0.16, 0.17, 0.045), armor2, 0, 0.0, -0.035);
      add(knee, new THREE.CapsuleGeometry(0.07, 0.24, 4, 10), armor, 0, -0.21, 0.01);
      add(knee, rbox(0.16, 0.22, 0.16, 0.05), armor2, 0, -0.2, 0.03);
      add(knee, rbox(0.11, 0.025, 0.12, 0.01), cyan, 0, -0.16, 0.115);
      // Foot: forward is -Z.
      const foot = add(knee, rbox(0.17, 0.12, 0.36, 0.045), armor, 0, -0.43, -0.08);
      // Subtle sole accent: a small heel strip, not a glowing slab under the whole foot.
      add(knee, rbox(0.15, 0.026, 0.17, 0.012), orangeSoft, 0, -0.486, -0.015);
      add(knee, rbox(0.12, 0.02, 0.08, 0.01), orange, 0, -0.484, -0.2);
      void foot;
      return { hip, knee };
    };
    const legL = makeLeg(-1);
    const legR = makeLeg(1);
    this.hipL = legL.hip;
    this.kneeL = legL.knee;
    this.hipR = legR.hip;
    this.kneeR = legR.knee;

    // ---------------- Plasma scarf ----------------------------------------
    const scarfSpecs = [
      { length: 2.25, widthRoot: 0.28, widthTip: 0.06, y: 1.5, z: 0.18, phase: 0.0, colorA: [1.75, 0.38, 0.045], colorB: [2.0, 0.52, 0.07] },
      { length: 1.65, widthRoot: 0.18, widthTip: 0.04, y: 1.46, z: 0.21, phase: 2.3, colorA: [1.45, 0.3, 0.04], colorB: [1.85, 0.56, 0.085] },
    ];
    for (const spec of scarfSpecs) {
      const mat = new THREE.ShaderMaterial({
        vertexShader: SCARF_VERT,
        fragmentShader: SCARF_FRAG,
        uniforms: {
          uTime: { value: 0 },
          uSpeed: { value: 0.5 },
          uPhase: { value: spec.phase },
          uLength: { value: spec.length },
          uColorA: { value: new THREE.Vector3(...spec.colorA) },
          uColorB: { value: new THREE.Vector3(...spec.colorB) },
        },
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(makeScarfGeometry(spec.length, spec.widthRoot, spec.widthTip), mat);
      mesh.position.set(0, spec.y, spec.z);
      mesh.frustumCulled = false;
      mesh.renderOrder = 3;
      this.body.add(mesh);
      this.scarfMats.push(mat);
    }

    // ---------------- Companion drone ------------------------------------
    this.drone.position.set(0.66, 2.0, 0.34);
    this.body.add(this.drone);
    add(this.drone, new THREE.TorusGeometry(0.13, 0.022, 6, 20), armor2, 0, 0, 0).rotation.x = Math.PI / 2;
    this.droneRing = add(this.drone, new THREE.TorusGeometry(0.17, 0.012, 6, 24), orange, 0, 0, 0);
    this.droneRing.rotation.x = Math.PI / 2.4;
    this.droneCore = add(this.drone, new THREE.OctahedronGeometry(0.075, 0), cyan, 0, 0, 0);
    add(this.drone, rbox(0.05, 0.04, 0.16, 0.015), orangeSoft, 0, 0, 0.13);

    // ---------------- Blob shadow ----------------------------------------
    const shadowCanvas = document.createElement("canvas");
    shadowCanvas.width = shadowCanvas.height = 128;
    const sg = shadowCanvas.getContext("2d")!;
    const grad = sg.createRadialGradient(64, 64, 6, 64, 64, 62);
    grad.addColorStop(0, "rgba(0,0,0,0.78)");
    grad.addColorStop(0.55, "rgba(0,0,0,0.42)");
    grad.addColorStop(1, "rgba(0,0,0,0)");
    sg.fillStyle = grad;
    sg.fillRect(0, 0, 128, 128);
    const shadowTex = new THREE.CanvasTexture(shadowCanvas);
    const shadowMat = new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false, opacity: 0.62, fog: false });
    const shadowGeo = new THREE.PlaneGeometry(1.7, 2.4);
    this.shadow.geometry = shadowGeo;
    this.shadow.material = shadowMat;
    this.shadow.rotation.x = -Math.PI / 2;
    this.shadow.renderOrder = 1;

    // ---------------- Wake trail -----------------------------------------
    const trailGeo = new THREE.BufferGeometry();
    const trailPositions = new Float32Array(TRAIL_LEN * 2 * 3);
    const trailUvs = new Float32Array(TRAIL_LEN * 2 * 2);
    const trailIndices: number[] = [];
    for (let i = 0; i < TRAIL_LEN; i++) {
      trailUvs[i * 4] = 0;
      trailUvs[i * 4 + 1] = i / (TRAIL_LEN - 1);
      trailUvs[i * 4 + 2] = 1;
      trailUvs[i * 4 + 3] = i / (TRAIL_LEN - 1);
      if (i < TRAIL_LEN - 1) {
        const a = i * 2;
        trailIndices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    trailGeo.setAttribute("position", new THREE.BufferAttribute(trailPositions, 3));
    trailGeo.setAttribute("uv", new THREE.BufferAttribute(trailUvs, 2));
    trailGeo.setIndex(trailIndices);
    trailGeo.setDrawRange(0, 0);
    this.trailGeo = trailGeo;
    this.trailMat = new THREE.ShaderMaterial({
      vertexShader: TRAIL_VERT,
      fragmentShader: TRAIL_FRAG,
      uniforms: { uAlpha: { value: 0.0 }, uTime: { value: 0 } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    this.trail = new THREE.Mesh(trailGeo, this.trailMat);
    this.trail.frustumCulled = false;
    this.trail.renderOrder = 2;
  }

  /** Call when the sim resets or respawns so trails/flip state do not teleport across the map. */
  reset(sim: RunSim): void {
    this.prevX = sim.x;
    this.prevJumpCount = 0;
    this.prevGrounded = true;
    this.flipTimer = 0;
    this.landSquash = 0;
    this.airTime = 0;
    this.lateralVel = 0;
    this.trailHistory = [];
    this.trailTimer = 0;
    this.trailAlpha = 0;
    this.trailGeo.setDrawRange(0, 0);
    this.rootY = sim.y;
    const p = framePoint(this.track.path, sim.s, sim.x, sim.y);
    this.root.position.set(p.x, p.y, p.z);
    this.updateShadow(sim, 0);
  }

  update(dt: number, elapsed: number, sim: RunSim, camera: THREE.Camera): void {
    const path = this.track.path;
    const f = sampleFrame(path, sim.s);
    const ang = headingAngles(f);
    this.yaw = ang.yaw;
    this.pitch = ang.pitch;

    // Lateral velocity for lane-lean.
    const velX = dt > 0 ? (sim.x - this.prevX) / dt : 0;
    this.lateralVel = damp(this.lateralVel, velX, 12, dt);
    this.prevX = sim.x;

    const p = framePoint(path, sim.s, sim.x, sim.y, f);
    this.root.position.set(p.x, p.y, p.z);

    const speedRatio = clamp(sim.speed / Math.max(1, sim.baseSpeed), 0, 2.4);
    this.curSpeedRatio = speedRatio;
    const dashing = sim.dashTimer > 0;
    const boosting = sim.boostTimer > 0;
    const stumbling = sim.stumbleTimer > 0;
    const falling = sim.falling;

    // Heading + banking.
    const bankTarget = clamp(-this.lateralVel * 0.035, -0.34, 0.34) + (dashing ? -0.12 * Math.sign(this.lateralVel || 1) * 0.2 : 0);
    this.roll = damp(this.roll, bankTarget, 10, dt);
    this.root.rotation.set(this.pitch, this.yaw, this.roll);

    // Body lean: forward sprint lean + dash + stumble recoil.
    let leanX = -0.16 - 0.06 * Math.min(1.6, speedRatio) - (dashing ? 0.32 : 0) - (boosting ? 0.08 : 0);
    if (sim.grounded === false) leanX = lerp(leanX, -0.06, 0.5);
    if (stumbling) {
      leanX += 0.28 + Math.sin(elapsed * 52) * 0.1 * (sim.stumbleTimer / 0.58);
    }
    if (falling) leanX = 0.25;
    if (sim.finished) leanX = 0.015 + Math.sin(elapsed * 1.7) * 0.012;
    this.lean.rotation.x = damp(this.lean.rotation.x, leanX, sim.finished ? 6 : 12, dt);
    this.lean.rotation.y = damp(this.lean.rotation.y, clamp(this.lateralVel * 0.025, -0.2, 0.2), 9, dt);

    // ---------------- Jump / landing / double-jump flip -------------------
    const justJumped = !sim.grounded && this.prevGrounded && sim.vy > 0;
    const justDoubled = sim.jumpCount === 2 && this.prevJumpCount < 2;
    const justLanded = sim.grounded && !this.prevGrounded;
    if (justJumped) {
      this.airTime = 0;
    }
    if (justDoubled) {
      this.flipTimer = this.flipDuration;
    }
    if (justLanded) {
      this.landSquash = 1;
      this.flipTimer = 0;
    }
    if (!sim.grounded) this.airTime += dt;
    this.prevJumpCount = sim.jumpCount;
    this.prevGrounded = sim.grounded;

    if (this.flipTimer > 0) {
      this.flipTimer = Math.max(0, this.flipTimer - dt);
      const t = 1 - this.flipTimer / this.flipDuration;
      // Ease-in-out forward somersault.
      const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      this.spin.rotation.x = -ease * Math.PI * 2;
    } else {
      this.spin.rotation.x = damp(this.spin.rotation.x, 0, 24, dt);
    }
    this.landSquash = Math.max(0, this.landSquash - dt * 5.5);

    // ---------------- Procedural limbs ------------------------------------
    const airborne = !sim.grounded;
    const bodyBob = Math.sin(this.runPhase * 2) * 0.025 + Math.sin(elapsed * 1.6) * 0.008;
    this.body.position.y = -1.02 + bodyBob - this.landSquash * 0.09;
    this.body.scale.y = 1 - this.landSquash * 0.06;
    this.body.scale.x = 1 + this.landSquash * 0.025;

    if (sim.finished) {
      // Victory stance: planted feet, open shoulders, slow breathing.
      lerpLimb(this.hipL, "x", 0.26, 7, dt);
      lerpLimb(this.hipR, "x", -0.3, 7, dt);
      lerpLimb(this.kneeL, "x", -0.2, 7, dt);
      lerpLimb(this.kneeR, "x", -0.38, 7, dt);
      lerpLimb(this.shoulderL, "x", 0.22, 7, dt);
      lerpLimb(this.shoulderR, "x", -0.34, 7, dt);
      lerpLimb(this.shoulderL, "z", -0.5, 7, dt);
      lerpLimb(this.shoulderR, "z", 0.46, 7, dt);
      lerpLimb(this.elbowL, "x", 0.88, 7, dt);
      lerpLimb(this.elbowR, "x", 0.62, 7, dt);
      lerpLimb(this.head, "x", -0.1, 7, dt);
      lerpLimb(this.head, "y", 0.0, 7, dt);
    } else if (sim.grounded && !falling) {
      this.runPhase += dt * (8.0 + Math.min(2.2, speedRatio) * 3.4);
      const swing = Math.sin(this.runPhase);
      const swing2 = Math.sin(this.runPhase + Math.PI);
      const stride = 0.86 + Math.min(0.2, (speedRatio - 1) * 0.25);
      this.hipL.rotation.x = swing * stride + (dashing ? 0.35 : 0);
      this.hipR.rotation.x = swing2 * stride - (dashing ? 0.2 : 0);
      this.kneeL.rotation.x = -(Math.max(0, Math.sin(this.runPhase - 1.1)) * 1.25 + 0.12) - (dashing ? 0.25 : 0);
      this.kneeR.rotation.x = -(Math.max(0, Math.sin(this.runPhase + Math.PI - 1.1)) * 1.25 + 0.12) - (dashing ? 0.1 : 0);
      // Arms swing opposite legs; during a dash they sweep back like wings.
      if (dashing) {
        this.shoulderL.rotation.x = damp(this.shoulderL.rotation.x, 0.95, 18, dt);
        this.shoulderR.rotation.x = damp(this.shoulderR.rotation.x, 0.95, 18, dt);
        this.elbowL.rotation.x = damp(this.elbowL.rotation.x, 0.35, 18, dt);
        this.elbowR.rotation.x = damp(this.elbowR.rotation.x, 0.35, 18, dt);
        this.shoulderL.rotation.z = damp(this.shoulderL.rotation.z, -0.55, 14, dt);
        this.shoulderR.rotation.z = damp(this.shoulderR.rotation.z, 0.55, 14, dt);
      } else {
        this.shoulderL.rotation.x = damp(this.shoulderL.rotation.x, swing2 * 0.78 * stride, 22, dt);
        this.shoulderR.rotation.x = damp(this.shoulderR.rotation.x, swing * 0.78 * stride, 22, dt);
        this.elbowL.rotation.x = damp(this.elbowL.rotation.x, 0.72 + Math.max(0, swing2) * 0.45, 22, dt);
        this.elbowR.rotation.x = damp(this.elbowR.rotation.x, 0.72 + Math.max(0, swing) * 0.45, 22, dt);
        this.shoulderL.rotation.z = damp(this.shoulderL.rotation.z, -0.16, 12, dt);
        this.shoulderR.rotation.z = damp(this.shoulderR.rotation.z, 0.16, 12, dt);
      }
      this.head.rotation.x = damp(this.head.rotation.x, 0.06, 10, dt);
      this.head.rotation.y = damp(this.head.rotation.y, -clamp(this.lateralVel * 0.08, -0.3, 0.3), 10, dt);
    } else if (airborne) {
      // Dynamic air pose: rising tuck vs. falling reach.
      const rising = sim.vy > 0;
      const tuck = rising ? 1 : 0.55;
      const doubleTuck = this.flipTimer > 0 ? 1 : 0;
      this.hipL.rotation.x = damp(this.hipL.rotation.x, 0.85 * tuck + doubleTuck * 0.5, 18, dt);
      this.hipR.rotation.x = damp(this.hipR.rotation.x, -0.45 * tuck - doubleTuck * 0.4, 18, dt);
      this.kneeL.rotation.x = damp(this.kneeL.rotation.x, -1.25 * tuck, 18, dt);
      this.kneeR.rotation.x = damp(this.kneeR.rotation.x, -0.45 * tuck, 18, dt);
      this.shoulderL.rotation.x = damp(this.shoulderL.rotation.x, rising ? -0.75 : -0.2, 16, dt);
      this.shoulderR.rotation.x = damp(this.shoulderR.rotation.x, rising ? -0.75 : -0.2, 16, dt);
      this.shoulderL.rotation.z = damp(this.shoulderL.rotation.z, -0.62, 14, dt);
      this.shoulderR.rotation.z = damp(this.shoulderR.rotation.z, 0.62, 14, dt);
      this.elbowL.rotation.x = damp(this.elbowL.rotation.x, 0.55, 16, dt);
      this.elbowR.rotation.x = damp(this.elbowR.rotation.x, 0.55, 16, dt);
      this.head.rotation.x = damp(this.head.rotation.x, rising ? -0.08 : 0.12, 12, dt);
    } else {
      // Falling
      this.hipL.rotation.x = damp(this.hipL.rotation.x, -0.5, 10, dt);
      this.hipR.rotation.x = damp(this.hipR.rotation.x, 0.5, 10, dt);
      this.kneeL.rotation.x = damp(this.kneeL.rotation.x, -0.5, 10, dt);
      this.kneeR.rotation.x = damp(this.kneeR.rotation.x, -0.5, 10, dt);
      this.shoulderL.rotation.x = damp(this.shoulderL.rotation.x, -1.2, 12, dt);
      this.shoulderR.rotation.x = damp(this.shoulderR.rotation.x, -1.2, 12, dt);
      this.shoulderL.rotation.z = damp(this.shoulderL.rotation.z, -0.9, 12, dt);
      this.shoulderR.rotation.z = damp(this.shoulderR.rotation.z, 0.9, 12, dt);
    }

    // ---------------- Accessories -----------------------------------------
    const speedNorm = sim.finished ? 0.25 : clamp((speedRatio - 0.8) / 1.4, 0, 1);
    for (const mat of this.scarfMats) {
      mat.uniforms.uTime.value = elapsed;
      mat.uniforms.uSpeed.value = clamp(speedNorm + (dashing ? 0.35 : 0), 0, 1.3);
    }
    // Reactor / visor brightness reacts to dash & boost.
    const glowPulse = 0.86 + 0.14 * Math.sin(elapsed * 5.0);
    const boostGlow = dashing ? 1.5 : boosting ? 1.2 : 1.0;
    (this.backpackGlow.material as THREE.MeshBasicMaterial).color.setRGB(1.8 * glowPulse * boostGlow, 0.58 * boostGlow, 0.1 * boostGlow);
    this.visorMat.color.setRGB(2.1, 1.42 * glowPulse, 0.66);

    // Drone orbit + bob.
    const orbit = elapsed * 1.6;
    this.drone.position.set(0.68 + Math.sin(orbit) * 0.07, 2.02 + Math.sin(elapsed * 2.6) * 0.07 + (dashing ? 0.1 : 0), 0.36 + Math.cos(orbit) * 0.08);
    this.drone.rotation.y = Math.sin(orbit * 0.7) * 0.25;
    this.droneCore.rotation.y = elapsed * 4.0;
    this.droneCore.rotation.x = elapsed * 2.3;
    this.droneRing.rotation.z = elapsed * 2.2;

    // ---------------- Shadow + trail --------------------------------------
    this.updateShadow(sim, elapsed);
    this.updateTrail(dt, elapsed, sim, camera, dashing, boosting);
  }

  private updateShadow(sim: RunSim, elapsed: number): void {
    const overGap = isOverGap(this.track.gaps, sim.s);
    const visible = !sim.falling && !overGap;
    this.shadow.visible = visible;
    if (!visible) return;
    const f = sampleFrame(this.track.path, sim.s);
    const p = framePoint(this.track.path, sim.s, sim.x, 0.045, f);
    this.shadow.position.set(p.x, p.y, p.z);
    // Align the drop shadow with the track frame (flat on the road).
    this.shadow.quaternion.copy(new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(
      new THREE.Vector3(f.rx, f.ry, f.rz),
      new THREE.Vector3(f.ux, f.uy, f.uz),
      new THREE.Vector3(-f.tx, -f.ty, -f.tz),
    )));
    // The plane geometry was baked facing +Z; lay it flat in local XZ.
    this.shadow.rotateX(-Math.PI / 2);
    const y = Math.max(0, sim.y);
    const scale = clamp(1 - y * 0.115, 0.48, 1);
    this.shadow.scale.set(scale, scale, 1);
    (this.shadow.material as THREE.MeshBasicMaterial).opacity = clamp(0.6 - y * 0.075 - 0.06 * Math.sin(elapsed * 3), 0.16, 0.62);
  }

  private updateTrail(dt: number, elapsed: number, sim: RunSim, camera: THREE.Camera, dashing: boolean, boosting: boolean): void {
    const s = sim.s;
    const p = framePoint(this.track.path, s, sim.x, sim.y + 1.02);
    const center = new THREE.Vector3(p.x, p.y, p.z);
    this.trailTimer -= dt;
    if (this.trailTimer <= 0 && !sim.falling) {
      this.trailTimer = 0.03;
      this.trailHistory.unshift(center);
      if (this.trailHistory.length > TRAIL_LEN) this.trailHistory.length = TRAIL_LEN;
    }
    // While falling or right after respawn, let the old trail die off naturally.
    const intensity = dashing ? 1.0 : boosting ? 0.8 : 0.42;
    this.trailAlpha = damp(this.trailAlpha, this.trailHistory.length > 3 ? intensity : 0, 10, dt);
    this.trailMat.uniforms.uAlpha.value = this.trailAlpha * (sim.finished ? 0.3 : 1);
    this.trailMat.uniforms.uTime.value = elapsed;

    const n = this.trailHistory.length;
    if (n < 2) {
      this.trailGeo.setDrawRange(0, 0);
      return;
    }
    const posAttr = this.trailGeo.getAttribute("position") as THREE.BufferAttribute;
    // Camera right for a camera-facing ribbon.
    const e = camera.matrixWorld.elements;
    const right = new THREE.Vector3(e[0], e[1], e[2]).normalize();
    const halfWidthBase = dashing ? 0.16 : boosting ? 0.13 : 0.085;
    for (let i = 0; i < n; i++) {
      const c = this.trailHistory[i];
      const t = i / (TRAIL_LEN - 1);
      const w = halfWidthBase * (1 - t * 0.55);
      posAttr.setXYZ(i * 2, c.x - right.x * w, c.y - right.y * w + 0.03, c.z - right.z * w);
      posAttr.setXYZ(i * 2 + 1, c.x + right.x * w, c.y + right.y * w, c.z + right.z * w);
    }
    posAttr.needsUpdate = true;
    this.trailGeo.setDrawRange(0, Math.max(0, (n - 1) * 6));
  }

  dispose(): void {
    this.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
      else mat?.dispose();
    });
    this.shadow.geometry.dispose();
    (this.shadow.material as THREE.Material).dispose();
    const sm = this.shadow.material as THREE.MeshBasicMaterial;
    sm.map?.dispose();
    this.trailGeo.dispose();
    this.trailMat.dispose();
  }
}

// Keep imports referenced for bundlers / type checks.
void FOG_NEAR;
void FOG_FAR;
void PALETTE;
