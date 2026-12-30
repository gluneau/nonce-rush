/**
 * PropManager — everything the simulation touches: barriers, firewalls, sweepers,
 * boost pads, sats and the three Nonces. Stateless objects are GPU-instanced.
 */
import * as THREE from "three";
import { FOG_FAR, FOG_NEAR, PALETTE, type QualityProfile } from "../config";
import { framePoint, sampleFrame, sweeperX, type SweeperObstacle, type TrackData } from "../track";
import type { RunSim } from "../sim";
import { disposeObject } from "./world";
import { pathPos, pathQuat } from "./frame";

const TMP = new THREE.Object3D();
const ZERO = new THREE.Vector3(0, 0, 0);
const ONE = new THREE.Vector3(1, 1, 1);
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();

/* ---------------------------------------------------------- Obstacle GLSL -- */

const OBST_VERT = /* glsl */ `
  varying vec3 vLocal;
  varying vec3 vNormalW;
  varying float vFogDepth;
  void main() {
    vLocal = position;
    #ifdef USE_INSTANCING
      vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
      vNormalW = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
    #else
      vec4 wp = modelMatrix * vec4(position, 1.0);
      vNormalW = normalize(mat3(modelMatrix) * normal);
    #endif
    vec4 mv = viewMatrix * wp;
    vFogDepth = -mv.z;
    gl_Position = projectionMatrix * mv;
  }
`;

const BARRIER_FRAG = /* glsl */ `
  precision highp float;
  varying vec3 vLocal;
  varying vec3 vNormalW;
  varying float vFogDepth;
  uniform float uTime;
  uniform vec3 uFogColor;
  uniform float uFogNear;
  uniform float uFogFar;
  void main() {
    // Box is 2.05 x 1.0 x 0.62. Local y: -0.5..0.5.
    float x = vLocal.x / 1.025;
    float y = vLocal.y / 0.5;
    float front = smoothstep(0.2, 0.45, abs(vNormalW.z));
    // Diagonal hazard stripes wrap the front/back faces; top surface gets a clean warning band.
    float stripes = step(0.5, fract((x * 1.5 + y * 1.35) * 1.35 + 0.5));
    vec3 dark = vec3(0.022, 0.008, 0.011);
    vec3 warm = vec3(0.38, 0.07, 0.025);
    vec3 col = mix(dark, warm, stripes * mix(0.55, 0.95, front));
    // Glowing lower rail and bright cap.
    float cap = smoothstep(0.62, 0.93, y);
    float foot = 1.0 - smoothstep(-0.88, -0.62, y);
    vec3 glow = vec3(2.2, 0.28, 0.11);
    float pulse = 0.82 + 0.18 * sin(uTime * 6.0 + vLocal.x * 2.5);
    col += glow * (cap * 0.95 * pulse + foot * 0.4);
    // Bright frame around the front face.
    float edge = max(smoothstep(0.82, 0.98, abs(x)), smoothstep(0.82, 0.98, abs(y)));
    col += glow * edge * 0.28 * front;
    // Subtle top warning strip.
    float top = smoothstep(0.55, 0.9, vNormalW.y);
    float topStripe = step(0.5, fract(x * 4.0 + 0.25));
    col = mix(col, mix(vec3(0.32, 0.08, 0.028), vec3(1.9, 0.58, 0.16), topStripe), top * 0.7);
    float fog = smoothstep(uFogNear, uFogFar, vFogDepth);
    col = mix(col, uFogColor, fog * 0.94);
    gl_FragColor = vec4(col, 1.0);
  }
`;

const WALL_FRAG = /* glsl */ `
  precision highp float;
  varying vec3 vLocal;
  varying vec3 vNormalW;
  varying float vFogDepth;
  uniform float uTime;
  uniform vec3 uFogColor;
  uniform float uFogNear;
  uniform float uFogFar;
  void main() {
    // Box is 2.15 x 4.2 x 0.5. Local x -1.075..1.075, y -2.1..2.1.
    float x = vLocal.x / 1.075;
    float y = vLocal.y / 2.1;
    float front = smoothstep(0.2, 0.45, abs(vNormalW.z));
    float side = 1.0 - front;

    vec3 col = vec3(0.016, 0.008, 0.014);
    // Brick / hash-grid lattice.
    float row = floor((y * 4.0 + 4.0));
    float bx = fract((x * 2.0 + 0.5 + mod(row, 2.0) * 0.5));
    float by = fract(y * 4.0);
    float hx = min(bx, 1.0 - bx);
    float hy = min(by, 1.0 - by);
    float lineW = 0.055 + fwidth(y) * 1.2;
    float grid = 1.0 - smoothstep(lineW * 0.45, lineW, min(hx, hy));
    // Diagonal corrupted cells.
    float cell = floor(row) * 7.0 + floor(x * 2.0 + 0.5 + mod(row, 2.0) * 0.5);
    float rnd = fract(sin(cell * 12.9898) * 43758.5453);
    float corrupted = step(0.82, rnd) * (0.5 + 0.5 * sin(uTime * 4.5 + rnd * 30.0));
    vec3 hot = vec3(2.2, 0.24, 0.12);
    vec3 ember = vec3(1.15, 0.16, 0.06);
    vec3 lattice = mix(ember, hot, corrupted);
    col += lattice * grid * mix(0.55, 1.0, front);
    col += hot * corrupted * 0.12 * (1.0 - grid);

    // A scan band climbs the wall.
    float scan = exp(-abs(y - (fract(uTime * 0.27 + x * 0.11) * 2.0 - 1.0)) * 7.0);
    col += hot * scan * 0.28 * front;

    // Bright side rails and top crown.
    float edge = smoothstep(0.86, 0.985, abs(x));
    col += hot * edge * 1.15;
    float crown = smoothstep(0.9, 0.985, abs(y));
    col += vec3(2.3, 0.52, 0.2) * crown * (1.0 + 0.22 * sin(uTime * 5.0));
    // Slightly hot bottom contact.
    col += ember * (1.0 - smoothstep(-0.98, -0.82, y)) * 0.35;

    // Back/side darkening to keep a clear silhouette.
    col *= mix(1.0, 0.72, side * 0.7);
    float fog = smoothstep(uFogNear, uFogFar, vFogDepth);
    col = mix(col, uFogColor, fog * 0.94);
    gl_FragColor = vec4(col, 1.0);
  }
`;

const SWEEPER_FRAG = /* glsl */ `
  precision highp float;
  varying vec3 vLocal;
  varying vec3 vNormalW;
  varying float vFogDepth;
  uniform float uTime;
  uniform vec3 uFogColor;
  uniform float uFogNear;
  uniform float uFogFar;
  void main() {
    // Blade box 1.82 x 1.34 x 0.2. Local x -0.91..0.91, y -0.67..0.67.
    float x = vLocal.x / 0.91;
    float y = vLocal.y / 0.67;
    float core = exp(-x * x * 5.5) * exp(-y * y * 2.6);
    float bars = 0.5 + 0.5 * sin(y * 42.0 + uTime * 26.0 + x * 4.0);
    float edge = smoothstep(0.82, 0.98, abs(x));
    vec3 col = vec3(0.035, 0.005, 0.01);
    col += vec3(0.85, 0.04, 0.04) * (0.35 + 0.25 * bars);
    col += vec3(2.9, 0.55, 0.16) * core * (1.1 + 0.25 * bars);
    col += vec3(2.3, 0.2, 0.11) * edge * 1.0;
    col += vec3(2.1, 0.34, 0.13) * smoothstep(0.8, 0.98, abs(y));
    float fog = smoothstep(uFogNear, uFogFar, vFogDepth);
    col = mix(col, uFogColor, fog * 0.9);
    gl_FragColor = vec4(col, 1.0);
  }
`;

const BOOST_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  }
`;

const BOOST_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  uniform float uTime;
  void main() {
    float x = abs(vUv.x - 0.5) * 2.0;
    float flow = fract(vUv.y * 2.0 - uTime * 1.55);
    float chev = abs(x - (0.1 + flow * 0.72));
    float shape = smoothstep(0.16, 0.015, chev);
    shape *= smoothstep(0.0, 0.12, vUv.x) * smoothstep(1.0, 0.88, vUv.x);
    shape *= smoothstep(0.0, 0.16, vUv.y) * smoothstep(1.0, 0.84, vUv.y);
    vec3 hot = mix(vec3(2.2, 0.72, 0.12), vec3(0.35, 1.45, 2.1), smoothstep(0.15, 0.64, flow));
    float baseGlow = smoothstep(0.0, 0.12, vUv.x) * smoothstep(1.0, 0.88, vUv.x) * smoothstep(0.0, 0.1, vUv.y) * smoothstep(1.0, 0.9, vUv.y);
    vec3 col = hot * shape * 1.05 + vec3(0.32, 0.11, 0.03) * baseGlow * 0.14;
    gl_FragColor = vec4(col, 1.0);
  }
`;

const BEAM_VERT = /* glsl */ `
  varying vec2 vUv;
  varying float vFogDepth;
  void main() {
    vUv = uv;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vFogDepth = -mv.z;
    gl_Position = projectionMatrix * mv;
  }
`;

const BEAM_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  varying float vFogDepth;
  uniform float uTime;
  uniform vec3 uColor;
  void main() {
    float fade = pow(1.0 - vUv.y, 2.4);
    float bands = 0.6 + 0.4 * sin(vUv.y * 58.0 - uTime * 5.0);
    float core = pow(abs(sin(vUv.x * 3.14159)), 2.0);
    float a = fade * (0.42 + 0.22 * bands) * (0.35 + 0.65 * core);
    a *= smoothstep(380.0, 110.0, vFogDepth);
    gl_FragColor = vec4(uColor * a, a);
  }
`;

function makeObstacleMaterial(fragmentShader: string, extraUniforms: Record<string, THREE.IUniform> = {}): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: OBST_VERT,
    fragmentShader,
    uniforms: {
      uTime: { value: 0 },
      uFogColor: { value: new THREE.Color(PALETTE.fog) },
      uFogNear: { value: FOG_NEAR },
      uFogFar: { value: FOG_FAR },
      ...extraUniforms,
    },
  });
}

interface BaseMatrix {
  matrix: THREE.Matrix4;
}

interface NonceVisual {
  group: THREE.Group;
  core: THREE.Mesh;
  rings: THREE.Mesh[];
  beamMat: THREE.ShaderMaterial;
  baseY: number;
  index: number;
}

export class PropManager {
  readonly group = new THREE.Group();
  readonly track: TrackData;
  readonly profile: QualityProfile;

  private satMesh?: THREE.InstancedMesh;
  private satBase: BaseMatrix[] = [];
  private satIds: number[] = [];
  private satS: number[] = [];
  private satDummy = new THREE.Object3D();

  private nonceVisuals: NonceVisual[] = [];
  private boostMesh?: THREE.InstancedMesh;
  private boostMat?: THREE.ShaderMaterial;

  private barrierMesh?: THREE.InstancedMesh;
  private barrierTopMesh?: THREE.InstancedMesh;
  private barrierMat?: THREE.ShaderMaterial;
  private barrierBases: BaseMatrix[] = [];
  private barrierIds: number[] = [];
  private barrierTopOffset = new THREE.Matrix4().makeTranslation(0, 0.5, 0);

  private wallMesh?: THREE.InstancedMesh;
  private wallMat?: THREE.ShaderMaterial;
  private wallBases: BaseMatrix[] = [];
  private wallIds: number[] = [];

  private sweeperMat?: THREE.ShaderMaterial;
  private sweeperVisuals: Array<{ group: THREE.Group; blade: THREE.Mesh; sw: SweeperObstacle }> = [];

  constructor(track: TrackData, profile: QualityProfile) {
    this.track = track;
    this.profile = profile;
    this.buildSats();
    this.buildNonces();
    this.buildBoosts();
    this.buildBarriers();
    this.buildWalls();
    this.buildSweepers();
  }

  private trackMatrix(s: number, x: number, y: number): THREE.Matrix4 {
    const f = sampleFrame(this.track.path, s);
    const pos = pathPos(this.track.path, s, x, y);
    const quat = pathQuat(f);
    return new THREE.Matrix4().compose(pos, quat, ONE);
  }

  private buildSats(): void {
    const sats = this.track.sats;
    const geo = new THREE.OctahedronGeometry(0.33, 0);
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffb54a,
      emissive: 0xff7d16,
      emissiveIntensity: 1.55,
      metalness: 0.55,
      roughness: 0.22,
    });
    const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, sats.length));
    mesh.count = sats.length;
    mesh.frustumCulled = false;
    this.satIds = sats.map((s) => s.id);
    this.satS = sats.map((s) => s.s);
    for (let i = 0; i < sats.length; i++) {
      const sat = sats[i];
      const pos = pathPos(this.track.path, sat.s, sat.x, sat.y);
      const m = new THREE.Matrix4().compose(pos, new THREE.Quaternion(), ONE);
      this.satBase.push({ matrix: m });
      mesh.setMatrixAt(i, m);
    }
    mesh.instanceMatrix.needsUpdate = true;
    this.satMesh = mesh;
    this.group.add(mesh);
  }

  private buildNonces(): void {
    const coreGeo = new THREE.OctahedronGeometry(0.64, 0);
    coreGeo.scale(1, 1.38, 1);
    const coreMat = new THREE.MeshStandardMaterial({
      color: 0xffc35a,
      emissive: 0xff8418,
      emissiveIntensity: 2.0,
      metalness: 0.65,
      roughness: 0.16,
    });
    const ringGeo = new THREE.TorusGeometry(1.02, 0.045, 6, 44);
    const ringMat = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(2.4, 1.1, 0.32) });
    const groundGeo = new THREE.TorusGeometry(1.45, 0.05, 5, 48);
    const groundMat = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(2.0, 0.78, 0.16), transparent: true, opacity: 0.8 });
    const beamGeo = new THREE.CylinderGeometry(0.55, 0.95, 38, 20, 1, true);

    for (const nonce of this.track.nonces) {
      const f = sampleFrame(this.track.path, nonce.s);
      const g = new THREE.Group();
      pathPos(this.track.path, nonce.s, nonce.x, 0, g.position);
      g.quaternion.copy(pathQuat(f));

      const beamMat = new THREE.ShaderMaterial({
        vertexShader: BEAM_VERT,
        fragmentShader: BEAM_FRAG,
        uniforms: { uTime: { value: 0 }, uColor: { value: new THREE.Vector3(1.35, 0.52, 0.12) } },
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });
      const beam = new THREE.Mesh(beamGeo, beamMat);
      beam.position.y = 19;
      g.add(beam);

      const ground = new THREE.Mesh(groundGeo, groundMat);
      ground.rotation.x = -Math.PI / 2;
      ground.position.y = 0.075;
      g.add(ground);

      const core = new THREE.Mesh(coreGeo, coreMat);
      core.position.y = nonce.y;
      g.add(core);

      const rings: THREE.Mesh[] = [];
      for (let k = 0; k < 2; k++) {
        const ring = new THREE.Mesh(ringGeo, ringMat);
        ring.position.y = nonce.y;
        ring.rotation.x = Math.PI / 2 + (k === 0 ? 0.25 : -0.35);
        ring.scale.setScalar(k === 0 ? 1.0 : 1.22);
        g.add(ring);
        rings.push(ring);
      }

      this.group.add(g);
      this.nonceVisuals.push({ group: g, core, rings, beamMat, baseY: nonce.y, index: nonce.sector });
    }
  }

  private buildBoosts(): void {
    const pads = this.track.boosts;
    if (pads.length === 0) return;
    const geo = new THREE.PlaneGeometry(2.02, 3.9);
    const mat = new THREE.ShaderMaterial({
      vertexShader: BOOST_VERT,
      fragmentShader: BOOST_FRAG,
      uniforms: { uTime: { value: 0 } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    this.boostMat = mat;
    const mesh = new THREE.InstancedMesh(geo, mat, pads.length);
    mesh.frustumCulled = false;
    mesh.renderOrder = 2;
    const flatQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0));
    for (let i = 0; i < pads.length; i++) {
      const pad = pads[i];
      const f = sampleFrame(this.track.path, pad.s);
      const pos = pathPos(this.track.path, pad.s, pad.x, 0.075);
      const q = pathQuat(f).multiply(flatQ);
      const m = new THREE.Matrix4().compose(pos, q, ONE);
      mesh.setMatrixAt(i, m);
    }
    mesh.instanceMatrix.needsUpdate = true;
    this.boostMesh = mesh;
    this.group.add(mesh);
  }

  private buildBarriers(): void {
    const items = this.track.barriers;
    if (items.length === 0) return;
    this.barrierMat = makeObstacleMaterial(BARRIER_FRAG);
    const bodyGeo = new THREE.BoxGeometry(2.05, 1.0, 0.62);
    const mesh = new THREE.InstancedMesh(bodyGeo, this.barrierMat, items.length);
    mesh.frustumCulled = false;
    const topGeo = new THREE.BoxGeometry(2.16, 0.11, 0.72);
    const topMat = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(2.3, 0.5, 0.18) });
    const topMesh = new THREE.InstancedMesh(topGeo, topMat, items.length);
    topMesh.frustumCulled = false;
    for (let i = 0; i < items.length; i++) {
      const o = items[i];
      const base = this.trackMatrix(o.s, o.x, 0.5);
      this.barrierBases.push({ matrix: base });
      this.barrierIds.push(o.id);
      mesh.setMatrixAt(i, base);
      const top = base.clone().multiply(this.barrierTopOffset);
      topMesh.setMatrixAt(i, top);
    }
    mesh.instanceMatrix.needsUpdate = true;
    topMesh.instanceMatrix.needsUpdate = true;
    this.barrierMesh = mesh;
    this.barrierTopMesh = topMesh;
    this.group.add(mesh, topMesh);
  }

  private buildWalls(): void {
    const items = this.track.walls;
    if (items.length === 0) return;
    this.wallMat = makeObstacleMaterial(WALL_FRAG);
    const geo = new THREE.BoxGeometry(2.15, 4.2, 0.5);
    const mesh = new THREE.InstancedMesh(geo, this.wallMat, items.length);
    mesh.frustumCulled = false;
    for (let i = 0; i < items.length; i++) {
      const o = items[i];
      const base = this.trackMatrix(o.s, o.x, 2.1);
      this.wallBases.push({ matrix: base });
      this.wallIds.push(o.id);
      mesh.setMatrixAt(i, base);
    }
    mesh.instanceMatrix.needsUpdate = true;
    this.wallMesh = mesh;
    this.group.add(mesh);
  }

  private buildSweepers(): void {
    const items = this.track.sweepers;
    if (items.length === 0) return;
    this.sweeperMat = makeObstacleMaterial(SWEEPER_FRAG);
    const bladeGeo = new THREE.BoxGeometry(1.82, 1.34, 0.2);
    const finGeo = new THREE.BoxGeometry(0.16, 1.62, 0.44);
    const finMat = new THREE.MeshStandardMaterial({ color: 0x12090d, metalness: 0.8, roughness: 0.35, emissive: 0x5a0c12, emissiveIntensity: 0.9 });
    for (const sw of items) {
      const g = new THREE.Group();
      const blade = new THREE.Mesh(bladeGeo, this.sweeperMat);
      g.add(blade);
      for (const side of [-1, 1]) {
        const fin = new THREE.Mesh(finGeo, finMat);
        fin.position.set(side * 0.92, 0, 0);
        g.add(fin);
      }
      // A soft red floor glow plane beneath the blade.
      const glowMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color().setRGB(1.4, 0.12, 0.08),
        transparent: true,
        opacity: 0.24,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const glow = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 2.0), glowMat);
      glow.rotation.x = -Math.PI / 2;
      glow.position.y = -0.66;
      g.add(glow);
      this.group.add(g);
      this.sweeperVisuals.push({ group: g, blade, sw });
    }
  }

  update(elapsed: number, sim: RunSim | null, cameraPos?: THREE.Vector3): void {
    const broken = sim?.brokenObstacles;
    const takenSats = sim?.takenSats;
    const takenNonces = sim?.takenNonces;
    const simTime = sim ? sim.time : elapsed;
    const sNow = sim ? sim.s : 0;

    if (this.barrierMat) this.barrierMat.uniforms.uTime.value = elapsed;
    if (this.wallMat) this.wallMat.uniforms.uTime.value = elapsed;
    if (this.sweeperMat) this.sweeperMat.uniforms.uTime.value = elapsed;
    if (this.boostMat) this.boostMat.uniforms.uTime.value = elapsed;

    // Sats: hide collected ones, otherwise bob + spin.
    if (this.satMesh) {
      const d = this.satDummy;
      for (let i = 0; i < this.satBase.length; i++) {
        const id = this.satIds[i];
        const m = this.satBase[i].matrix;
        // Hide collected pickups and anything already behind the runner so nothing
        // can drift right into the camera lens as a giant foreground blob.
        if (takenSats?.has(id) || this.satS[i] < sNow - 1.2) {
          d.matrix.makeScale(0, 0, 0);
          d.matrix.setPosition(0, -999, 0);
        } else {
          const px = m.elements[12];
          const py = m.elements[13];
          const pz = m.elements[14];
          const near = cameraPos ? Math.abs(pz - cameraPos.z) < 190 : true;
          if (!near) {
            d.matrix.copy(m);
          } else {
            const bob = Math.sin(elapsed * 3.0 + id * 1.37) * 0.14;
            _e.set(0, elapsed * 2.4 + id * 0.7, 0.35);
            _q.setFromEuler(_e);
            d.position.set(px, py + bob, pz);
            d.quaternion.copy(_q);
            const sc = 1 + 0.07 * Math.sin(elapsed * 4.0 + id);
            d.scale.set(sc, sc, sc);
            d.updateMatrix();
          }
        }
        this.satMesh.setMatrixAt(i, d.matrix);
      }
      this.satMesh.instanceMatrix.needsUpdate = true;
    }

    // Nonces: hover, spin, beam. Hide when taken.
    for (const nv of this.nonceVisuals) {
      const nonce = this.track.nonces[nv.index];
      const taken = takenNonces?.has(nonce.id) ?? false;
      const passedBehind = nonce.s < sNow - 2.4;
      nv.group.visible = !taken && !passedBehind;
      if (taken || passedBehind) continue;
      const bob = Math.sin(elapsed * 2.2 + nv.index * 1.8) * 0.16;
      nv.core.position.y = nv.baseY + bob;
      nv.core.rotation.y = elapsed * 1.7 + nv.index;
      nv.core.rotation.x = Math.sin(elapsed * 0.9 + nv.index) * 0.16;
      nv.rings[0].position.y = nv.baseY + bob;
      nv.rings[1].position.y = nv.baseY + bob;
      nv.rings[0].rotation.z = elapsed * 1.1;
      nv.rings[1].rotation.z = -elapsed * 0.8;
      nv.beamMat.uniforms.uTime.value = elapsed;
      // Gentle pulse on the ring.
      _e.set(Math.PI / 2 + 0.25, 0, 0);
      void _e;
    }

    // Barriers.
    if (this.barrierMesh && this.barrierTopMesh) {
      const d = TMP;
      for (let i = 0; i < this.barrierBases.length; i++) {
        const isBroken = broken?.has(this.barrierIds[i]) ?? false;
        const base = this.barrierBases[i].matrix;
        if (isBroken) {
          d.matrix.makeScale(0, 0, 0);
          d.matrix.setPosition(0, -999, 0);
          this.barrierMesh.setMatrixAt(i, d.matrix);
          this.barrierTopMesh.setMatrixAt(i, d.matrix);
        } else {
          this.barrierMesh.setMatrixAt(i, base);
          d.matrix.copy(base).multiply(this.barrierTopOffset);
          this.barrierTopMesh.setMatrixAt(i, d.matrix);
        }
      }
      this.barrierMesh.instanceMatrix.needsUpdate = true;
      this.barrierTopMesh.instanceMatrix.needsUpdate = true;
    }

    // Walls.
    if (this.wallMesh) {
      const d = TMP;
      for (let i = 0; i < this.wallBases.length; i++) {
        const isBroken = broken?.has(this.wallIds[i]) ?? false;
        if (isBroken) {
          d.matrix.makeScale(0, 0, 0);
          d.matrix.setPosition(0, -999, 0);
          this.wallMesh.setMatrixAt(i, d.matrix);
        } else {
          this.wallMesh.setMatrixAt(i, this.wallBases[i].matrix);
        }
      }
      this.wallMesh.instanceMatrix.needsUpdate = true;
    }

    // Sweepers.
    for (const sv of this.sweeperVisuals) {
      const x = sweeperX(sv.sw, simTime);
      const f = sampleFrame(this.track.path, sv.sw.s);
      pathPos(this.track.path, sv.sw.s, x, 0.82, sv.group.position);
      sv.group.quaternion.copy(pathQuat(f));
      sv.group.visible = Math.abs(sv.sw.s - sNow) < 300;
      sv.blade.rotation.z = Math.sin(elapsed * 9.0) * 0.025;
    }
    _e.set(0, 0, 0);
    void ZERO;
    void framePoint;
  }

  /** World-space position of a pickup/obstacle, useful for particles and tests. */
  worldPos(s: number, x: number, y: number): THREE.Vector3 {
    return pathPos(this.track.path, s, x, y);
  }

  dispose(): void {
    disposeObject(this.group);
  }
}
