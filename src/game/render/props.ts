/**
 * PropManager — everything the simulation touches: barriers, firewalls, sweepers,
 * boost pads, sats and the three Nonces. Stateless objects are GPU-instanced.
 */
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { FOG_FAR, FOG_NEAR, PALETTE, type QualityProfile } from "../config";
import {
  framePoint,
  sampleFrame,
  sweeperX,
  type BulwarkEnemy,
  type ChestPickup,
  type SpitterEnemy,
  type SweeperObstacle,
  type TrackData,
  type VaultPickup,
  type ZipperEnemy,
} from "../track";
import type { RunSim } from "../sim";
import { clamp } from "../rng";
import { buildRibbon, disposeObject } from "./world";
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

const BULWARK_FRAG = /* glsl */ `
  precision highp float;
  varying vec3 vLocal;
  varying vec3 vNormalW;
  varying float vFogDepth;
  uniform float uTime;
  uniform vec3 uFogColor;
  uniform float uFogNear;
  uniform float uFogFar;
  void main() {
    // Box 2.1 x 3.1 x 0.86. Local x -1.05..1.05, y -1.55..1.55.
    float x = vLocal.x / 1.05;
    float y = vLocal.y / 1.55;
    float front = smoothstep(0.2, 0.5, abs(vNormalW.z));
    // Chunky armour plates (2 x 3 grid).
    float px = abs(vLocal.x) / 0.52;
    float py = abs(vLocal.y) / 0.52;
    float seamX = 1.0 - smoothstep(0.025, 0.075, abs(vLocal.x)); // center column
    float seamY = 1.0 - smoothstep(0.03, 0.09, abs(vLocal.y));
    vec3 base = mix(vec3(0.022, 0.012, 0.016), vec3(0.085, 0.026, 0.022), smoothstep(-1.5, 1.5, vLocal.y) * 0.5 + 0.4);
    vec3 col = base;
    // Heavy molten lattice seams.
    float seam = max(seamX, seamY);
    float pulse = 0.8 + 0.2 * sin(uTime * 3.2 + vLocal.y * 1.5 + vLocal.x);
    vec3 hot = vec3(2.35, 0.38, 0.16);
    col += hot * seam * 0.85 * pulse * mix(0.7, 1.0, front);
    // Big central chevron sigil: PULSE (Ranged) is its weakness, dash bounces off.
    float sig = smoothstep(0.13, 0.04, abs(abs(x) + abs(y) * 0.85 - 0.62)) * front;
    col += vec3(2.6, 0.72, 0.2) * sig * 0.85 * pulse;
    // Warning stripes along the bottom skirt and a hard bright top crown.
    float skirt = smoothstep(-1.25, -1.55, vLocal.y);
    float stripe = step(0.5, fract((x * 2.4 + y * 1.8) * 1.6));
    col = mix(col, vec3(0.36, 0.09, 0.03) + vec3(1.4, 0.5, 0.15) * stripe, skirt * (0.55 + 0.35 * front));
    col += vec3(2.2, 0.55, 0.2) * smoothstep(1.32, 1.53, abs(vLocal.y));
    // Studs on corners.
    float stud = smoothstep(0.72, 0.86, max(abs(x), abs(y)));
    col += vec3(0.9, 0.24, 0.1) * stud * front * 0.4;
    col *= mix(0.75, 1.0, front);
    float fog = smoothstep(uFogNear, uFogFar, vFogDepth);
    col = mix(col, uFogColor, fog * 0.92);
    gl_FragColor = vec4(col, 1.0);
  }
`;

const SPITTER_WARN_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const SPITTER_WARN_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  uniform float uTime;
  uniform float uLevel;
  uniform float uStrike;
  void main() {
    // vUv.x across lane width, vUv.y = s coordinate (metres).
    float across = 1.0 - smoothstep(0.0, 0.5, abs(vUv.x - 0.5));
    float edge = smoothstep(0.0, 0.12, vUv.y);
    // moving pulse chevrons pointing toward the spitter (increasing s)
    float flow = fract(vUv.y * 0.16 - uTime * 1.3);
    float chev = smoothstep(0.16, 0.02, abs(abs(vUv.x - 0.5) * 2.0 - (0.2 + flow * 0.62)));
    float base = 0.14 + 0.34 * chev;
    vec3 teal = vec3(0.28, 1.35, 1.75);
    vec3 red = vec3(2.8, 0.5, 0.2);
    vec3 col = mix(teal, red, uStrike);
    float a = across * (base * uLevel + uStrike * 0.9) * edge;
    gl_FragColor = vec4(col * a, a);
  }
`;

function makeQuestionTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const g = c.getContext("2d")!;
  g.clearRect(0, 0, 128, 128);
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.font = '900 104px "Unbounded", sans-serif';
  g.shadowColor = "#ffc14a";
  g.shadowBlur = 18;
  g.fillStyle = "#ffe9b8";
  g.fillText("?", 64, 68);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

interface ChestVisual {
  group: THREE.Group;
  question: THREE.Mesh;
  chest: ChestPickup;
}

interface VaultVisual {
  group: THREE.Group;
  rings: THREE.Mesh[];
  cage: THREE.LineSegments;
  core: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
  cageMat: THREE.LineBasicMaterial;
  coreMat: THREE.MeshStandardMaterial;
  beamMat: THREE.MeshBasicMaterial;
  vault: VaultPickup;
}

interface SpitterVisual {
  group: THREE.Group;
  eye: THREE.Mesh;
  ringA: THREE.Mesh;
  ringB: THREE.Mesh;
  halo: THREE.Mesh;
  haloMat: THREE.MeshBasicMaterial;
  eyeMat: THREE.MeshStandardMaterial;
  warning: THREE.Mesh;
  warnMat: THREE.ShaderMaterial;
  sp: SpitterEnemy;
}

interface ZipperVisual {
  group: THREE.Group;
  body: THREE.Mesh;
  z: ZipperEnemy;
}

interface BulwarkVisual {
  group: THREE.Group;
  b: BulwarkEnemy;
}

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

  // Protocol 21 visuals
  private feeMesh?: THREE.InstancedMesh;
  private feeBase: BaseMatrix[] = [];
  private feeIds: number[] = [];
  private feeS: number[] = [];
  private chestVisuals: ChestVisual[] = [];
  private chestTex?: THREE.CanvasTexture;
  private vaultVisuals: VaultVisual[] = [];
  private bulwarkMat?: THREE.ShaderMaterial;
  private bulwarkVisuals: BulwarkVisual[] = [];
  private spitterVisuals: SpitterVisual[] = [];
  private zipperVisuals: ZipperVisual[] = [];
  private shortcutGroup: THREE.Group | null = null;
  private shortcutMats: THREE.MeshBasicMaterial[] = [];
  private overdriveGroup: THREE.Group | null = null;
  private overdriveRings: THREE.Mesh[] = [];

  constructor(track: TrackData, profile: QualityProfile) {
    this.track = track;
    this.profile = profile;
    this.buildSats();
    this.buildFees();
    this.buildNonces();
    this.buildBoosts();
    this.buildBarriers();
    this.buildWalls();
    this.buildSweepers();
    this.buildChests();
    this.buildVaults();
    this.buildBulwarks();
    this.buildSpitters();
    this.buildZippers();
    this.buildShortcut();
    this.buildOverdrive();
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

  private buildFees(): void {
    const fees = this.track.feePackets;
    if (!fees.length) return;
    const geo = new THREE.OctahedronGeometry(0.4, 0);
    geo.scale(1, 1.25, 0.75);
    const mat = new THREE.MeshStandardMaterial({
      color: 0xfff1c7,
      emissive: 0xffb32e,
      emissiveIntensity: 2.0,
      metalness: 0.5,
      roughness: 0.2,
    });
    const mesh = new THREE.InstancedMesh(geo, mat, fees.length);
    mesh.frustumCulled = false;
    this.feeIds = fees.map((f) => f.id);
    this.feeS = fees.map((f) => f.s);
    for (let i = 0; i < fees.length; i++) {
      const f = fees[i];
      const pos = pathPos(this.track.path, f.s, f.x, f.y);
      const m = new THREE.Matrix4().compose(pos, new THREE.Quaternion(), ONE);
      this.feeBase.push({ matrix: m });
      mesh.setMatrixAt(i, m);
    }
    mesh.instanceMatrix.needsUpdate = true;
    this.feeMesh = mesh;
    this.group.add(mesh);
  }

  private buildChests(): void {
    const chests = this.track.chests;
    if (!chests.length) return;
    this.chestTex = makeQuestionTexture();
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0x4a3417, metalness: 0.72, roughness: 0.34, emissive: 0x1a0e03, emissiveIntensity: 0.5 });
    const lidMat = new THREE.MeshStandardMaterial({ color: 0x7d5a22, metalness: 0.68, roughness: 0.3, emissive: 0x201304, emissiveIntensity: 0.5 });
    const trimMat = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(2.2, 1.45, 0.46) });
    const lockMat = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(0.28, 1.35, 1.85) });
    for (const chest of chests) {
      const g = new THREE.Group();
      const f = sampleFrame(this.track.path, chest.s);
      pathPos(this.track.path, chest.s, chest.x, 0, g.position);
      g.quaternion.copy(pathQuat(f));
      const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number): THREE.Mesh => {
        const m = new THREE.Mesh(geo, mat);
        m.position.set(x, y, z);
        g.add(m);
        return m;
      };
      add(new RoundedBoxGeometry(1.02, 0.68, 0.72, 3, 0.1), bodyMat, 0, 0.92, 0);
      add(new RoundedBoxGeometry(1.08, 0.22, 0.78, 3, 0.09), lidMat, 0, 1.3, 0);
      add(new RoundedBoxGeometry(0.1, 0.82, 0.77, 2, 0.035), trimMat, -0.34, 1.06, 0);
      add(new RoundedBoxGeometry(0.1, 0.82, 0.77, 2, 0.035), trimMat, 0.34, 1.06, 0);
      add(new RoundedBoxGeometry(1.14, 0.075, 0.8, 2, 0.03), trimMat, 0, 1.18, 0);
      const lock = add(new THREE.CylinderGeometry(0.125, 0.125, 0.07, 14), lockMat, 0, 1.02, -0.375);
      lock.rotation.x = Math.PI / 2;
      add(new THREE.BoxGeometry(0.08, 0.15, 0.06), lockMat, 0, 0.98, -0.415);
      add(new RoundedBoxGeometry(0.22, 0.07, 0.42, 2, 0.03), trimMat, 0, 1.46, 0);
      g.userData.baseY = g.position.y;
      this.group.add(g);

      const qMat = new THREE.MeshBasicMaterial({
        map: this.chestTex,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        color: new THREE.Color().setRGB(1.2, 1.1, 0.9),
      });
      const question = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.62), qMat);
      question.renderOrder = 6;
      this.group.add(question);
      this.chestVisuals.push({ group: g, question, chest });
    }
  }

  private buildVaults(): void {
    const vaults = this.track.vaults;
    if (!vaults.length) return;
    for (const vault of vaults) {
      const g = new THREE.Group();
      const f = sampleFrame(this.track.path, vault.s);
      pathPos(this.track.path, vault.s, vault.x, 0, g.position);
      g.quaternion.copy(pathQuat(f));
      const ringMat = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(0.14, 0.52, 0.68), transparent: true, opacity: 0.8 });
      const cageMat = new THREE.LineBasicMaterial({ color: new THREE.Color().setRGB(0.14, 0.52, 0.68), transparent: true, opacity: 0.6 });
      const coreMat = new THREE.MeshStandardMaterial({
        color: 0x6fe6f5,
        emissive: 0x1f97b8,
        emissiveIntensity: 1.0,
        metalness: 0.45,
        roughness: 0.25,
      });
      const beamMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color().setRGB(0.16, 0.65, 0.9),
        transparent: true,
        opacity: 0.065,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });
      const rings: THREE.Mesh[] = [];
      const ringSpecs: Array<[number, number, number, number, number]> = [
        [1.42, 0.07, 0, 0, 0],
        [1.75, 0.035, 0.5, 0.9, 0.4],
        [1.2, 0.04, Math.PI / 2, 0.2, 0],
      ];
      for (const [r, tube, rx, ry, rz] of ringSpecs) {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(r, tube, 6, 44), ringMat);
        ring.position.y = vault.y;
        ring.rotation.set(rx, ry, rz);
        g.add(ring);
        rings.push(ring);
      }
      const cage = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1.32, 1.32, 1.32)), cageMat);
      cage.position.y = vault.y;
      g.add(cage);
      const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.58, 0), coreMat);
      core.position.y = vault.y;
      core.scale.set(1, 1.18, 1);
      g.add(core);
      const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.86, 10.5, 14, 1, true), beamMat);
      beam.position.y = vault.y - 1.0;
      g.add(beam);
      this.group.add(g);
      this.vaultVisuals.push({ group: g, rings, cage, core, ringMat, cageMat, coreMat, beamMat, vault });
    }
  }

  private buildBulwarks(): void {
    const items = this.track.bulwarks;
    if (!items.length) return;
    this.bulwarkMat = makeObstacleMaterial(BULWARK_FRAG);
    const bodyGeo = new THREE.BoxGeometry(2.1, 3.1, 0.86);
    const sideGeo = new THREE.BoxGeometry(0.11, 3.16, 0.94);
    const topGeo = new THREE.BoxGeometry(1.7, 0.13, 0.94);
    const sideMat = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(2.3, 0.42, 0.15) });
    const topMat = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(2.55, 0.76, 0.28) });
    for (const b of items) {
      const g = new THREE.Group();
      const base = this.trackMatrix(b.s, b.x, 1.6);
      g.position.setFromMatrixPosition(base);
      g.quaternion.setFromRotationMatrix(base);
      const body = new THREE.Mesh(bodyGeo, this.bulwarkMat);
      g.add(body);
      for (const side of [-1, 1]) {
        const strip = new THREE.Mesh(sideGeo, sideMat);
        strip.position.set(side * 1.075, 0, 0);
        g.add(strip);
      }
      const top = new THREE.Mesh(topGeo, topMat);
      top.position.set(0, 1.58, 0);
      g.add(top);
      this.group.add(g);
      this.bulwarkVisuals.push({ group: g, b });
    }
  }

  private buildSpitters(): void {
    const items = this.track.spitters;
    if (!items.length) return;
    const eyeGeo = new THREE.OctahedronGeometry(0.55, 0);
    eyeGeo.scale(1, 1, 1.3);
    const ringGeo = new THREE.TorusGeometry(0.9, 0.055, 6, 36);
    const haloGeo = new THREE.TorusGeometry(1.42, 0.06, 6, 46);
    for (const sp of items) {
      const g = new THREE.Group();
      const f = sampleFrame(this.track.path, sp.s);
      pathPos(this.track.path, sp.s, sp.x, 1.46, g.position);
      g.quaternion.copy(pathQuat(f));
      const eyeMat = new THREE.MeshStandardMaterial({
        color: 0x9af5ff,
        emissive: 0x1fc7ef,
        emissiveIntensity: 1.7,
        metalness: 0.35,
        roughness: 0.2,
      });
      const ringMat = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(0.28, 1.25, 1.75) });
      const eye = new THREE.Mesh(eyeGeo, eyeMat);
      g.add(eye);
      const ringA = new THREE.Mesh(ringGeo, ringMat);
      ringA.rotation.y = Math.PI / 2;
      ringA.rotation.x = 0.35;
      g.add(ringA);
      const ringB = new THREE.Mesh(ringGeo, ringMat);
      ringB.rotation.x = Math.PI / 2;
      ringB.rotation.z = 0.3;
      g.add(ringB);
      const haloMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color().setRGB(0.35, 1.45, 1.95),
        transparent: true,
        opacity: 0.0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const halo = new THREE.Mesh(haloGeo, haloMat);
      halo.position.z = -0.15;
      g.add(halo);
      // A dark spine/housing behind the eye makes the diamond silhouette read from afar.
      const spine = new THREE.Mesh(new RoundedBoxGeometry(0.28, 1.18, 0.2, 2, 0.07), new THREE.MeshStandardMaterial({ color: 0x0d1c27, metalness: 0.75, roughness: 0.32 }));
      spine.position.z = 0.26;
      g.add(spine);
      this.group.add(g);

      // Telegraphed lane attack strip along the road, from 40 m behind the Spitter up to its lane.
      const warnGeo = buildRibbon(
        this.track,
        [[Math.max(2, sp.s - 40), sp.s - 0.15]],
        [
          { x: sp.x - 1.15, y: 0.1 },
          { x: sp.x, y: 0.1 },
          { x: sp.x + 1.15, y: 0.1 },
        ],
        2,
      );
      const warnMat = new THREE.ShaderMaterial({
        vertexShader: SPITTER_WARN_VERT,
        fragmentShader: SPITTER_WARN_FRAG,
        uniforms: { uTime: { value: 0 }, uLevel: { value: 0 }, uStrike: { value: 0 } },
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });
      const warning = new THREE.Mesh(warnGeo, warnMat);
      warning.frustumCulled = false;
      warning.visible = false;
      warning.renderOrder = 3;
      this.group.add(warning);
      this.spitterVisuals.push({ group: g, eye, ringA, ringB, halo, haloMat, eyeMat, warning, warnMat, sp });
    }
  }

  private buildZippers(): void {
    const items = this.track.zippers;
    if (!items.length) return;
    const bodyGeo = new THREE.ConeGeometry(0.58, 1.72, 3);
    bodyGeo.rotateX(Math.PI / 2); // point +Z, toward the runner
    const finGeo = new THREE.BoxGeometry(0.86, 0.1, 0.48);
    const bodyMat = new THREE.MeshStandardMaterial({
      color: 0xd8ff66,
      emissive: 0x9dff1f,
      emissiveIntensity: 1.55,
      metalness: 0.35,
      roughness: 0.3,
    });
    const finMat = new THREE.MeshStandardMaterial({ color: 0x261f0a, metalness: 0.7, roughness: 0.35, emissive: 0x4a3a05, emissiveIntensity: 0.6 });
    for (const z of items) {
      const g = new THREE.Group();
      const f = sampleFrame(this.track.path, z.s);
      pathPos(this.track.path, z.s, z.x, 1.05, g.position);
      g.quaternion.copy(pathQuat(f));
      const body = new THREE.Mesh(bodyGeo, bodyMat);
      g.add(body);
      for (const side of [-1, 1]) {
        const fin = new THREE.Mesh(finGeo, finMat);
        fin.position.set(side * 0.38, 0, 0.32);
        fin.rotation.z = side * 0.28;
        g.add(fin);
      }
      // A pair of bright lime eyes near the arrow tip.
      const eyeMat = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(0.3, 1.6, 1.9) });
      for (const side of [-1, 1]) {
        const eye = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 6), eyeMat);
        eye.position.set(side * 0.17, 0.16, 0.5);
        g.add(eye);
      }
      this.group.add(g);
      this.zipperVisuals.push({ group: g, body, z });
    }
  }

  private buildShortcut(): void {
    const sc = this.track.shortcut;
    if (!sc) return;
    const g = new THREE.Group();
    const f = sampleFrame(this.track.path, sc.s);
    pathPos(this.track.path, sc.s, sc.x, 0, g.position);
    g.quaternion.copy(pathQuat(f));
    const gold = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(2.45, 1.75, 0.55) });
    const cyan = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(0.32, 1.45, 1.95) });
    this.shortcutMats.push(gold, cyan);
    const ring1 = new THREE.Mesh(new THREE.TorusGeometry(1.15, 0.085, 6, 46), gold);
    ring1.position.y = sc.y;
    g.add(ring1);
    const ring2 = new THREE.Mesh(new THREE.TorusGeometry(1.58, 0.04, 6, 52), cyan);
    ring2.position.y = sc.y;
    ring2.rotation.x = 0.4;
    ring2.rotation.y = 0.4;
    g.add(ring2);
    const ring3 = new THREE.Mesh(new THREE.TorusGeometry(1.32, 0.035, 6, 46), cyan);
    ring3.position.y = sc.y;
    ring3.rotation.x = Math.PI / 2 - 0.25;
    g.add(ring3);
    const gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.42, 0), gold);
    gem.position.y = sc.y;
    gem.scale.set(1, 1.25, 1);
    g.add(gem);
    const beam = new THREE.Mesh(
      new THREE.CylinderGeometry(0.5, 0.86, 12.5, 14, 1, true),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color().setRGB(0.45, 1.35, 1.85),
        transparent: true,
        opacity: 0.07,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      }),
    );
    beam.position.y = sc.y + 4.5;
    g.add(beam);
    const ground = new THREE.Mesh(new THREE.TorusGeometry(1.6, 0.04, 6, 44), cyan);
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = 0.08;
    g.add(ground);
    g.name = "shortcut";
    this.group.add(g);
    this.shortcutGroup = g;
  }

  private buildOverdrive(): void {
    const od = this.track.overdrivePickup;
    if (!od) return;
    const g = new THREE.Group();
    const f = sampleFrame(this.track.path, od.s);
    pathPos(this.track.path, od.s, od.x, 0, g.position);
    g.quaternion.copy(pathQuat(f));
    const gold = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(2.7, 1.95, 0.7) });
    const cyan = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(0.35, 1.55, 2.1) });
    const coreMat = new THREE.MeshStandardMaterial({
      color: 0xfff4d0,
      emissive: 0xffb52a,
      emissiveIntensity: 2.3,
      metalness: 0.55,
      roughness: 0.18,
    });
    const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.6, 0), coreMat);
    core.position.y = 1.55;
    core.scale.set(1, 1.25, 1);
    g.add(core);
    const core2 = new THREE.Mesh(new THREE.OctahedronGeometry(0.46, 0), cyan);
    core2.position.y = 1.55;
    core2.rotation.y = Math.PI / 4;
    core2.scale.set(1, 1.3, 1);
    g.add(core2);
    const ringSpecs: Array<[number, number, number, number]> = [
      [1.0, 0.06, 0, 0],
      [1.22, 0.04, 0.7, 0.5],
      [1.45, 0.035, Math.PI / 2 - 0.2, 0.2],
    ];
    for (let i = 0; i < ringSpecs.length; i++) {
      const [r, tube, rx, ry] = ringSpecs[i];
      const ring = new THREE.Mesh(new THREE.TorusGeometry(r, tube, 6, 46), i === 1 ? cyan : gold);
      ring.position.y = 1.55;
      ring.rotation.set(rx, ry, 0);
      g.add(ring);
      this.overdriveRings.push(ring);
    }
    const beam = new THREE.Mesh(
      new THREE.CylinderGeometry(0.55, 1.0, 16, 16, 1, true),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color().setRGB(0.55, 1.15, 1.8),
        transparent: true,
        opacity: 0.12,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      }),
    );
    beam.position.y = 8.6;
    g.add(beam);
    const ground = new THREE.Mesh(new THREE.TorusGeometry(1.45, 0.05, 6, 44), gold);
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = 0.08;
    g.add(ground);
    this.group.add(g);
    this.overdriveGroup = g;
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

  update(elapsed: number, sim: RunSim | null, cameraPos?: THREE.Vector3, camera?: THREE.Camera): void {
    const broken = sim?.brokenObstacles;
    const takenSats = sim?.takenSats;
    const takenNonces = sim?.takenNonces;
    const takenFees = sim?.takenFees;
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

    /* ------------------------------------------------ Protocol 21 props --- */

    // High-fee packets: bright white-gold prisms that spin faster than sats.
    if (this.feeMesh) {
      const d = this.satDummy;
      for (let i = 0; i < this.feeBase.length; i++) {
        const id = this.feeIds[i];
        const m = this.feeBase[i].matrix;
        if (takenFees?.has(id) || this.feeS[i] < sNow - 1.2 || this.feeS[i] > sNow + 230) {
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
            const bob = Math.sin(elapsed * 3.4 + id * 1.9) * 0.16;
            _e.set(0.3, elapsed * 3.1 + id, 0.25);
            _q.setFromEuler(_e);
            d.position.set(px, py + bob, pz);
            d.quaternion.copy(_q);
            const sc = 1.05 + 0.08 * Math.sin(elapsed * 5.0 + id);
            d.scale.set(sc, sc, sc);
            d.updateMatrix();
          }
        }
        this.feeMesh.setMatrixAt(i, d.matrix);
      }
      this.feeMesh.instanceMatrix.needsUpdate = true;
    }

    // Surprise Reward chests + billboard question marks.
    for (const cv of this.chestVisuals) {
      const taken = sim?.takenChests.has(cv.chest.id) ?? false;
      const behind = cv.chest.s < sNow - 2.2;
      const farAhead = cv.chest.s > sNow + 230;
      const show = !taken && !behind && !farAhead;
      cv.group.visible = show;
      cv.question.visible = show;
      if (!show) continue;
      const bob = Math.sin(elapsed * 2.4 + cv.chest.id * 1.4) * 0.1;
      cv.group.position.y = (cv.group.userData.baseY as number) + bob;
      cv.group.rotation.z = Math.sin(elapsed * 1.7 + cv.chest.id) * 0.04;
      const qp = pathPos(this.track.path, cv.chest.s, cv.chest.x, 2.35 + bob * 0.7 + Math.sin(elapsed * 3.0 + cv.chest.id) * 0.05);
      cv.question.position.copy(qp);
      if (camera) {
        cv.question.quaternion.copy(camera.quaternion);
      } else {
        cv.question.rotation.y = elapsed * 0.8;
      }
      const pulse = 0.85 + 0.15 * Math.sin(elapsed * 4.2 + cv.chest.id * 2.0);
      cv.question.scale.setScalar(0.92 + 0.08 * pulse);
    }

    // Ion Vaults: dim locked cages → bright gold/cyan when the Ion Latch is online.
    const pulseUnlocked = sim?.pulseUnlocked ?? false;
    for (const vv of this.vaultVisuals) {
      const collected = sim?.collectedVaults.has(vv.vault.id) ?? false;
      const behind = vv.vault.s < sNow - 2.5;
      vv.group.visible = !collected && !behind && vv.vault.s < sNow + 240;
      if (!vv.group.visible) continue;
      const unlocked = pulseUnlocked;
      if (unlocked) {
        vv.ringMat.color.setRGB(2.15 + 0.25 * Math.sin(elapsed * 4 + vv.vault.id), 1.5, 0.52);
        vv.cageMat.color.setRGB(2.0, 1.35, 0.42);
        (vv.cageMat as THREE.LineBasicMaterial).opacity = 0.95;
        vv.coreMat.color.setHex(0xffe6b0);
        vv.coreMat.emissive.setHex(0xffae22);
        vv.coreMat.emissiveIntensity = 2.0 + 0.3 * Math.sin(elapsed * 5 + vv.vault.id);
        vv.beamMat.color.setRGB(2.0, 1.15, 0.3);
        vv.beamMat.opacity = 0.19 + 0.05 * Math.sin(elapsed * 4 + vv.vault.id);
      } else {
        vv.ringMat.color.setRGB(0.12 + 0.05 * Math.sin(elapsed * 2), 0.48, 0.64);
        vv.cageMat.color.setRGB(0.14, 0.52, 0.68);
        (vv.cageMat as THREE.LineBasicMaterial).opacity = 0.55;
        vv.coreMat.color.setHex(0x3aa9c0);
        vv.coreMat.emissive.setHex(0x0d5266);
        vv.coreMat.emissiveIntensity = 0.8;
        vv.beamMat.color.setRGB(0.12, 0.5, 0.72);
        vv.beamMat.opacity = 0.055;
      }
      const bob = Math.sin(elapsed * 2.0 + vv.vault.id * 1.7) * 0.21;
      const y0 = vv.vault.y + bob;
      for (let i = 0; i < vv.rings.length; i++) {
        vv.rings[i].position.y = y0;
        vv.rings[i].rotation.z += 0.004 * (i + 1) * (unlocked ? 2.2 : 0.8);
      }
      vv.cage.position.y = y0;
      vv.cage.rotation.y = elapsed * (unlocked ? 0.7 : 0.25) + vv.vault.id;
      vv.cage.rotation.x = Math.sin(elapsed * 0.7 + vv.vault.id) * 0.25;
      vv.cage.scale.setScalar(unlocked ? 1.08 + 0.04 * Math.sin(elapsed * 4) : 1.0);
      vv.core.position.y = y0;
      vv.core.rotation.y = elapsed * (unlocked ? 2.2 : 0.8);
      // Beam mesh is child index 4 (after 3 rings, cage, core → index 5).
      const beam = vv.group.children[5];
      if (beam) beam.position.y = y0 - 1.0;
    }

    // Heavy Bulwarks.
    if (this.bulwarkMat) this.bulwarkMat.uniforms.uTime.value = elapsed;
    for (const bv of this.bulwarkVisuals) {
      const dead = sim?.defeatedBulwarks.has(bv.b.id) ?? false;
      bv.group.visible = !dead && bv.b.s > sNow - 4 && bv.b.s < sNow + 240;
    }

    // Ranged Spitters: idle → wind-up (halo + lane telegraph) → strike → recovery.
    for (const sv of this.spitterVisuals) {
      const st = sim?.spitterStates.get(sv.sp.id);
      const dead = (sim?.defeatedSpitters.has(sv.sp.id) ?? false) || !st || st.dead || st.phase === "done";
      const passed = sv.sp.s < sNow - 3.5 || sv.sp.s > sNow + 240;
      const show = !dead && !passed;
      sv.group.visible = show;
      sv.warning.visible = false;
      if (!show || !st) continue;
      sv.warnMat.uniforms.uTime.value = elapsed;
      const bob = Math.sin(elapsed * 2.6 + sv.sp.id) * 0.14;
      sv.group.position.y = sv.group.userData.baseY ? (sv.group.userData.baseY as number) + bob : sv.group.position.y;
      if (sv.group.userData.baseY === undefined) sv.group.userData.baseY = sv.group.position.y;
      if (st.phase === "idle") {
        sv.eyeMat.emissiveIntensity = 1.5 + 0.25 * Math.sin(elapsed * 3.0);
        sv.eyeMat.emissive.setHex(0x1fc7ef);
        sv.halo.visible = false;
        sv.haloMat.opacity = 0;
        sv.ringA.rotation.z += 0.012;
        sv.ringB.rotation.y += 0.016;
      } else if (st.phase === "windup") {
        const prog = clamp(1 - st.timer / 0.62, 0, 1);
        sv.halo.visible = true;
        sv.haloMat.opacity = 0.42 + 0.48 * prog;
        sv.haloMat.color.setRGB(0.35 + 1.7 * prog, 1.4 - 0.4 * prog, 1.85 - 0.9 * prog);
        sv.halo.scale.setScalar(1.25 - 0.6 * prog);
        sv.eyeMat.emissiveIntensity = 1.8 + 2.1 * prog;
        sv.eyeMat.emissive.setRGB(0.12 + 0.6 * prog, 0.75 + 0.2 * prog, 0.92 - 0.3 * prog);
        sv.ringA.rotation.z += 0.05;
        sv.ringB.rotation.y += 0.06;
        sv.warning.visible = true;
        sv.warnMat.uniforms.uLevel.value = 0.35 + 0.65 * prog;
        sv.warnMat.uniforms.uStrike.value = 0;
      } else if (st.phase === "strike") {
        sv.halo.visible = true;
        sv.haloMat.opacity = 1;
        sv.haloMat.color.setRGB(2.8, 1.25, 0.45);
        sv.halo.scale.setScalar(1.05 + 0.2 * Math.sin(elapsed * 40));
        sv.eyeMat.emissive.setRGB(2.2, 1.2, 0.5);
        sv.eyeMat.emissiveIntensity = 3.2;
        sv.warning.visible = true;
        sv.warnMat.uniforms.uLevel.value = 1;
        sv.warnMat.uniforms.uStrike.value = 1;
      } else {
        // recovery
        sv.halo.visible = true;
        sv.haloMat.opacity = 0.12;
        sv.haloMat.color.setRGB(0.4, 1.1, 1.5);
        sv.halo.scale.setScalar(1.35);
        sv.eyeMat.emissive.setHex(0x0a3d4e);
        sv.eyeMat.emissiveIntensity = 0.55;
        sv.ringA.rotation.z += 0.01;
        sv.ringB.rotation.y += 0.008;
      }
    }

    // Fast Zippers: lime arrow drones that rush toward the runner.
    for (const zv of this.zipperVisuals) {
      const st = sim?.zipperStates.get(zv.z.id);
      const dead = (sim?.defeatedZippers.has(zv.z.id) ?? false) || !st || st.dead;
      const zs = st?.active ? st.s : zv.z.s;
      const show = !dead && zs > sNow - 10 && zs < sNow + 240;
      zv.group.visible = show;
      if (!show || !st) continue;
      const f = sampleFrame(this.track.path, zs);
      const bob = Math.sin(elapsed * 9 + zv.z.id) * (st.active ? 0.06 : 0.12);
      pathPos(this.track.path, zs, zv.z.x, 1.05 + bob, zv.group.position);
      zv.group.quaternion.copy(pathQuat(f));
      // Local +Z points back down the chain, straight at the approaching runner; twist like a drill.
      zv.body.rotation.z = st.active ? elapsed * 14 + zv.z.id : Math.sin(elapsed * 2 + zv.z.id) * 0.15;
      const scl = st.active ? 1.08 : 0.95;
      zv.group.scale.setScalar(scl);
    }

    // Hidden Sidechain ring.
    if (this.shortcutGroup) {
      const used = sim?.shortcutUsed ?? false;
      const sc = this.track.shortcut;
      this.shortcutGroup.visible = !used && !!sc && sc.s > sNow - 3 && sc.s < sNow + 230;
      if (sc && this.shortcutGroup.visible) {
        const p = 0.82 + 0.18 * Math.sin(elapsed * 4.4);
        this.shortcutMats[0]?.color.setRGB(2.35 * p, 1.65 * p, 0.5 * p);
        this.shortcutMats[1]?.color.setRGB(0.3 * p, 1.35 * p, 1.85 * p);
        const ch = this.shortcutGroup.children;
        if (ch[1]) ch[1].rotation.z = elapsed * 0.55;
        if (ch[2]) ch[2].rotation.z = -elapsed * 0.45;
        if (ch[3]) ch[3].rotation.y = elapsed * 1.5;
        const pulse = 1 + 0.05 * Math.sin(elapsed * 5.0);
        if (ch[0]) ch[0].scale.setScalar(pulse);
      } else if (this.shortcutGroup && sc) {
        this.shortcutGroup.visible = this.shortcutGroup.visible && sc.s > sNow - 3;
      }
    }

    // Rare Overdrive core.
    if (this.overdriveGroup) {
      const taken = sim?.overdriveTaken ?? false;
      const od = this.track.overdrivePickup;
      const show = !taken && !!od && od.s > sNow - 2.2 && od.s < sNow + 230;
      this.overdriveGroup.visible = show;
      if (show) {
        const bob = Math.sin(elapsed * 2.8) * 0.16;
        const ch = this.overdriveGroup.children;
        if (ch[0]) {
          (ch[0] as THREE.Mesh).position.y = 1.55 + bob;
          ch[0].rotation.y = elapsed * 2.1;
        }
        if (ch[1]) {
          (ch[1] as THREE.Mesh).position.y = 1.55 + bob;
          ch[1].rotation.y = -elapsed * 2.6;
          ch[1].rotation.x = elapsed * 0.9;
        }
        for (const ring of this.overdriveRings) {
          ring.position.y = 1.55 + bob;
          ring.rotation.z += 0.03;
        }
      }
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
