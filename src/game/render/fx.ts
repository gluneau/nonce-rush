/**
 * FX — pooled additive particles, ambient data dust, and camera-space speed lines.
 * Everything is GPU-friendly: one draw call for particles, one for dust, one for speed lines.
 */
import * as THREE from "three";
import type { QualityProfile } from "../config";
import { Rng } from "../rng";
import { framePoint, type TrackData } from "../track";

type RGB = [number, number, number];

export const FX_COLORS: Record<string, RGB> = {
  orange: [2.25, 0.74, 0.13],
  gold: [2.5, 1.55, 0.55],
  amber: [2.65, 1.8, 0.82],
  cyan: [0.25, 1.2, 1.7],
  red: [2.3, 0.24, 0.16],
  white: [1.85, 1.7, 1.4],
  steel: [0.5, 0.6, 0.82],
};

const PARTICLE_VERT = /* glsl */ `
  attribute float aSize;
  attribute float aAlpha;
  attribute vec3 aColor;
  varying vec3 vColor;
  varying float vAlpha;
  uniform float uPixelRatio;
  void main() {
    vColor = aColor;
    vAlpha = aAlpha;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    float d = max(1.0, -mv.z);
    gl_PointSize = clamp(aSize * uPixelRatio * 330.0 / d, 1.0, 96.0);
    gl_Position = projectionMatrix * mv;
  }
`;

const PARTICLE_FRAG = /* glsl */ `
  precision highp float;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec2 p = gl_PointCoord - 0.5;
    float d = length(p);
    if (d > 0.5) discard;
    float core = smoothstep(0.5, 0.02, d);
    float hot = smoothstep(0.22, 0.0, d);
    vec3 col = vColor * (0.7 + hot * 0.8);
    float a = core * vAlpha;
    gl_FragColor = vec4(col * a, a);
  }
`;

const DUST_VERT = /* glsl */ `
  attribute float aSize;
  attribute float aPhase;
  attribute vec3 aColor;
  varying vec3 vColor;
  varying float vAlpha;
  uniform float uPixelRatio;
  uniform float uTime;
  void main() {
    vColor = aColor;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    float d = max(1.0, -mv.z);
    float tw = 0.55 + 0.45 * sin(uTime * (1.3 + aPhase * 0.4) + aPhase * 10.0);
    gl_PointSize = clamp(aSize * uPixelRatio * 420.0 / d, 0.6, 22.0);
    vAlpha = tw * smoothstep(150.0, 24.0, d) * smoothstep(0.5, 3.5, d) * 0.7;
    gl_Position = projectionMatrix * mv;
  }
`;

const DUST_FRAG = /* glsl */ `
  precision highp float;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec2 p = gl_PointCoord - 0.5;
    float d = length(p);
    if (d > 0.5) discard;
    float a = smoothstep(0.5, 0.05, d) * vAlpha;
    gl_FragColor = vec4(vColor * a, a);
  }
`;

const SPEED_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const SPEED_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  uniform float uTime;
  uniform float uIntensity;
  float hash11(float p) { p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }
  void main() {
    float n = 72.0;
    float coord = vUv.x * n;
    float id = floor(coord);
    float rnd = hash11(id + 3.7);
    float lx = fract(coord) - 0.5;
    float width = 0.055 + 0.075 * rnd;
    float line = smoothstep(width, 0.0, abs(lx));
    float speed = 2.6 + rnd * 3.4;
    float flow = fract(vUv.y * (1.1 + rnd * 1.5) - uTime * speed + rnd * 5.0);
    float streak = smoothstep(0.0, 0.12, flow) * smoothstep(0.72, 0.22, flow);
    float a = line * streak * uIntensity * (0.35 + 0.65 * rnd) * smoothstep(0.0, 0.12, vUv.y) * smoothstep(0.92, 0.62, vUv.y);
    vec3 col = mix(vec3(2.1, 0.72, 0.13), vec3(0.25, 1.15, 1.65), step(0.8, rnd));
    gl_FragColor = vec4(col * a, a);
  }
`;

interface Particle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
  size: number;
  r: number;
  g: number;
  b: number;
  alpha: number;
  gravity: number;
  drag: number;
  grow: number;
}

export interface BurstOptions {
  count?: number;
  colors?: RGB[];
  speed?: number;
  speedVar?: number;
  spread?: number;
  up?: number;
  size?: number;
  sizeVar?: number;
  life?: number;
  lifeVar?: number;
  gravity?: number;
  drag?: number;
  alpha?: number;
  grow?: number;
  dir?: THREE.Vector3;
  pos?: THREE.Vector3;
}

interface DustMote {
  ds: number;
  lat: number;
  h: number;
  size: number;
  phase: number;
  r: number;
  g: number;
  b: number;
}

const _v = new THREE.Vector3();

export class FX {
  readonly group = new THREE.Group();
  private readonly profile: QualityProfile;
  private readonly track: TrackData;
  private readonly rng: Rng;

  // Pooled particles
  private particles: Particle[] = [];
  private maxParticles: number;
  private pGeo: THREE.BufferGeometry;
  private pMat: THREE.ShaderMaterial;
  private pPositions: Float32Array;
  private pColors: Float32Array;
  private pSizes: Float32Array;
  private pAlphas: Float32Array;
  private pPoints!: THREE.Points;

  // Ambient data dust
  private dustCount: number;
  private dust: DustMote[] = [];
  private dustGeo: THREE.BufferGeometry;
  private dustMat: THREE.ShaderMaterial;
  private dustPositions: Float32Array;
  private dustPoints!: THREE.Points;
  private dustRange = 150;

  // Camera-space speed lines
  private speedMat?: THREE.ShaderMaterial;
  private speedMesh?: THREE.Mesh;
  private speedIntensity = 0;

  constructor(track: TrackData, profile: QualityProfile) {
    this.track = track;
    this.profile = profile;
    this.rng = new Rng(track.seedU32 ^ 0xfeed5);
    this.maxParticles = Math.max(120, profile.sprites * 14);

    // Particles
    this.pGeo = new THREE.BufferGeometry();
    this.pPositions = new Float32Array(this.maxParticles * 3);
    this.pColors = new Float32Array(this.maxParticles * 3);
    this.pSizes = new Float32Array(this.maxParticles);
    this.pAlphas = new Float32Array(this.maxParticles);
    this.pGeo.setAttribute("position", new THREE.BufferAttribute(this.pPositions, 3));
    this.pGeo.setAttribute("aColor", new THREE.BufferAttribute(this.pColors, 3));
    this.pGeo.setAttribute("aSize", new THREE.BufferAttribute(this.pSizes, 1));
    this.pGeo.setAttribute("aAlpha", new THREE.BufferAttribute(this.pAlphas, 1));
    this.pGeo.setDrawRange(0, 0);
    this.pGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 100000);
    this.pMat = new THREE.ShaderMaterial({
      vertexShader: PARTICLE_VERT,
      fragmentShader: PARTICLE_FRAG,
      uniforms: { uPixelRatio: { value: 1 } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.pPoints = new THREE.Points(this.pGeo, this.pMat);
    this.pPoints.frustumCulled = false;
    this.pPoints.renderOrder = 5;
    this.group.add(this.pPoints);

    // Dust
    this.dustCount = profile.dustCount;
    this.dustGeo = new THREE.BufferGeometry();
    this.dustPositions = new Float32Array(this.dustCount * 3);
    const dustColors = new Float32Array(this.dustCount * 3);
    const dustSizes = new Float32Array(this.dustCount);
    const dustPhases = new Float32Array(this.dustCount);
    const dustPalette: RGB[] = [
      [1.75, 0.58, 0.11],
      [1.75, 0.58, 0.11],
      [0.22, 0.92, 1.35],
      [1.3, 0.86, 0.4],
      [0.78, 0.82, 0.95],
    ];
    for (let i = 0; i < this.dustCount; i++) {
      const c = dustPalette[Math.floor(this.rng.next() * dustPalette.length)];
      const lat = this.rng.range(-34, 34);
      if (Math.abs(lat) < 6.5) lat + Math.sign(lat || 1) * 6.5;
      const mote: DustMote = {
        ds: this.rng.range(0, this.dustRange),
        lat,
        h: this.rng.range(-7, 19),
        size: this.rng.range(0.055, 0.19),
        phase: this.rng.range(0, 10),
        r: c[0],
        g: c[1],
        b: c[2],
      };
      this.dust.push(mote);
      dustColors[i * 3] = mote.r;
      dustColors[i * 3 + 1] = mote.g;
      dustColors[i * 3 + 2] = mote.b;
      dustSizes[i] = mote.size;
      dustPhases[i] = mote.phase;
    }
    this.dustGeo.setAttribute("position", new THREE.BufferAttribute(this.dustPositions, 3));
    this.dustGeo.setAttribute("aColor", new THREE.BufferAttribute(dustColors, 3));
    this.dustGeo.setAttribute("aSize", new THREE.BufferAttribute(dustSizes, 1));
    this.dustGeo.setAttribute("aPhase", new THREE.BufferAttribute(dustPhases, 1));
    this.dustGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 100000);
    this.dustMat = new THREE.ShaderMaterial({
      vertexShader: DUST_VERT,
      fragmentShader: DUST_FRAG,
      uniforms: { uPixelRatio: { value: 1 }, uTime: { value: 0 } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.dustPoints = new THREE.Points(this.dustGeo, this.dustMat);
    this.dustPoints.frustumCulled = false;
    this.dustPoints.renderOrder = 4;
    this.group.add(this.dustPoints);

    // Speed lines (parented to the camera by Game via attachSpeedLines)
    if (profile.speedLines > 0) {
      const geo = new THREE.CylinderGeometry(10.5, 10.5, 74, 72, 1, true);
      geo.rotateX(Math.PI / 2);
      geo.translate(0, 0, -29);
      this.speedMat = new THREE.ShaderMaterial({
        vertexShader: SPEED_VERT,
        fragmentShader: SPEED_FRAG,
        uniforms: { uTime: { value: 0 }, uIntensity: { value: 0 } },
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.BackSide,
      });
      this.speedMesh = new THREE.Mesh(geo, this.speedMat);
      this.speedMesh.frustumCulled = false;
      this.speedMesh.renderOrder = 8;
    }
  }

  /** Attach speed lines to the active camera (call whenever camera changes). */
  attachSpeedLines(camera: THREE.Camera): void {
    if (!this.speedMesh) return;
    if (this.speedMesh.parent !== camera) camera.add(this.speedMesh);
  }

  setPixelRatio(pr: number): void {
    this.pMat.uniforms.uPixelRatio.value = pr;
    this.dustMat.uniforms.uPixelRatio.value = pr;
  }

  /** Spawn a burst. */
  burst(pos: THREE.Vector3, opts: BurstOptions = {}): void {
    const count = Math.min(opts.count ?? 18, this.maxParticles - this.particles.length);
    if (count <= 0) return;
    const colors = opts.colors ?? [FX_COLORS.orange];
    const speed = opts.speed ?? 6;
    const speedVar = opts.speedVar ?? 0.6;
    const spread = opts.spread ?? 0.25;
    const up = opts.up ?? 0;
    const size = opts.size ?? 0.2;
    const sizeVar = opts.sizeVar ?? 0.5;
    const life = opts.life ?? 0.55;
    const lifeVar = opts.lifeVar ?? 0.35;
    const gravity = opts.gravity ?? -7;
    const drag = opts.drag ?? 1.2;
    const alpha = opts.alpha ?? 1;
    const grow = opts.grow ?? -0.4;
    const dir = opts.dir;
    for (let i = 0; i < count; i++) {
      const c = colors[Math.floor(this.rng.next() * colors.length)];
      const theta = this.rng.next() * Math.PI * 2;
      const phi = Math.acos(2 * this.rng.next() - 1);
      let dx = Math.sin(phi) * Math.cos(theta);
      let dy = Math.cos(phi);
      let dz = Math.sin(phi) * Math.sin(theta);
      if (dir) {
        dx = dx * 0.65 + dir.x;
        dy = dy * 0.65 + dir.y;
        dz = dz * 0.65 + dir.z;
      }
      const sMagnitude = speed * (1 - speedVar + this.rng.next() * speedVar * 2);
      this.particles.push({
        x: pos.x + dx * spread,
        y: pos.y + dy * spread * 0.7,
        z: pos.z + dz * spread,
        vx: dx * sMagnitude,
        vy: dy * sMagnitude + up,
        vz: dz * sMagnitude,
        life: life * (1 - lifeVar + this.rng.next() * lifeVar * 2),
        maxLife: 0,
        size: size * (1 - sizeVar * 0.5 + this.rng.next() * sizeVar),
        r: c[0],
        g: c[1],
        b: c[2],
        alpha,
        gravity,
        drag,
        grow,
      });
      const p = this.particles[this.particles.length - 1];
      p.maxLife = p.life;
    }
  }

  /** Shatter a firewall / barrier. */
  shatter(pos: THREE.Vector3, kind: "wall" | "barrier", forwardDirection?: THREE.Vector3): void {
    const count = kind === "wall" ? 34 : 20;
    const dir = forwardDirection ? forwardDirection.clone().multiplyScalar(0.8) : undefined;
    if (dir) dir.y = Math.max(0.1, dir.y);
    this.burst(pos, {
      count,
      colors: [FX_COLORS.red, FX_COLORS.orange, FX_COLORS.gold, FX_COLORS.white],
      speed: kind === "wall" ? 13 : 9,
      spread: kind === "wall" ? 0.9 : 0.6,
      size: kind === "wall" ? 0.3 : 0.22,
      sizeVar: 0.7,
      life: 0.55,
      gravity: -16,
      drag: 0.7,
      dir,
    });
    // Bright hot flash core
    this.burst(pos, {
      count: 7,
      colors: [FX_COLORS.amber, FX_COLORS.white],
      speed: 3,
      spread: 0.15,
      size: 0.46,
      life: 0.24,
      gravity: 0,
      drag: 2.4,
      grow: 0.8,
      alpha: 0.9,
    });
  }

  pickupBurst(pos: THREE.Vector3, kind: "sat" | "nonce" | "boost"): void {
    if (kind === "sat") {
      this.burst(pos, { count: 7, colors: [FX_COLORS.gold, FX_COLORS.orange], speed: 3.4, spread: 0.2, size: 0.17, life: 0.36, gravity: -2, drag: 2.2, grow: -0.5 });
    } else if (kind === "boost") {
      this.burst(pos, { count: 24, colors: [FX_COLORS.cyan, FX_COLORS.orange, FX_COLORS.white], speed: 10, spread: 0.35, size: 0.26, life: 0.45, gravity: -2, drag: 1.4, dir: new THREE.Vector3(0, 0.8, 0.6) });
    } else {
      this.burst(pos, { count: 36, colors: [FX_COLORS.gold, FX_COLORS.amber, FX_COLORS.orange, FX_COLORS.white], speed: 10, spread: 0.45, size: 0.3, life: 0.8, gravity: -1.5, drag: 1.8, up: 1.2 });
      this.burst(pos, { count: 12, colors: [FX_COLORS.amber, FX_COLORS.white], speed: 2.0, spread: 0.2, size: 0.62, life: 0.34, gravity: 0, drag: 2.8, grow: 0.9, alpha: 0.95 });
    }
  }

  dashBurst(pos: THREE.Vector3, dir: THREE.Vector3): void {
    this.burst(pos, {
      count: 22,
      colors: [FX_COLORS.orange, FX_COLORS.amber, FX_COLORS.cyan],
      speed: 9,
      spread: 0.35,
      size: 0.28,
      life: 0.42,
      gravity: 0,
      drag: 1.6,
      dir: dir.clone().multiplyScalar(-1.1),
      grow: -0.2,
    });
  }

  landDust(pos: THREE.Vector3, hard: boolean): void {
    this.burst(pos, {
      count: hard ? 14 : 7,
      colors: [FX_COLORS.orange, FX_COLORS.steel, FX_COLORS.amber],
      speed: hard ? 4.8 : 2.8,
      spread: 0.35,
      size: hard ? 0.22 : 0.16,
      life: 0.4,
      gravity: 1.2,
      drag: 2.5,
      up: 1.4,
    });
  }

  finishBurst(pos: THREE.Vector3): void {
    this.burst(pos, { count: 80, colors: [FX_COLORS.gold, FX_COLORS.amber, FX_COLORS.orange, FX_COLORS.white, FX_COLORS.cyan], speed: 16, spread: 0.7, size: 0.36, life: 1.5, gravity: -5.5, drag: 1.25, up: 5.5 });
    this.burst(pos, { count: 22, colors: [FX_COLORS.amber, FX_COLORS.white], speed: 3.2, spread: 0.4, size: 0.8, life: 0.55, gravity: 0, drag: 2.6, grow: 1.0, alpha: 0.95 });
  }

  hitBurst(pos: THREE.Vector3): void {
    this.burst(pos, { count: 16, colors: [FX_COLORS.red, FX_COLORS.orange, FX_COLORS.steel], speed: 7, spread: 0.4, size: 0.24, life: 0.42, gravity: -8, drag: 1.4 });
  }

  setSpeedIntensity(value: number): void {
    this.speedIntensity = value;
  }

  update(dt: number, elapsed: number, playerS: number, playerSpeed: number, cameraPos: THREE.Vector3): void {
    // ---- pooled particles ----
    let n = 0;
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.particles[i] = this.particles[this.particles.length - 1];
        this.particles.pop();
        continue;
      }
      const drag = Math.exp(-p.drag * dt);
      p.vx *= drag;
      p.vy = p.vy * drag + p.gravity * dt;
      p.vz *= drag;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
    }
    n = this.particles.length;
    for (let i = 0; i < n; i++) {
      const p = this.particles[i];
      const t = Math.max(0, p.life / p.maxLife);
      this.pPositions[i * 3] = p.x;
      this.pPositions[i * 3 + 1] = p.y;
      this.pPositions[i * 3 + 2] = p.z;
      this.pColors[i * 3] = p.r;
      this.pColors[i * 3 + 1] = p.g;
      this.pColors[i * 3 + 2] = p.b;
      this.pSizes[i] = Math.max(0.02, p.size * Math.max(0.15, 1 + p.grow * (1 - t)));
      this.pAlphas[i] = p.alpha * Math.pow(t, 0.75);
    }
    this.pGeo.setDrawRange(0, n);
    if (n > 0) {
      (this.pGeo.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
      (this.pGeo.getAttribute("aColor") as THREE.BufferAttribute).needsUpdate = true;
      (this.pGeo.getAttribute("aSize") as THREE.BufferAttribute).needsUpdate = true;
      (this.pGeo.getAttribute("aAlpha") as THREE.BufferAttribute).needsUpdate = true;
    }

    // ---- ambient dust ----
    const path = this.track.path;
    const wrap = this.dustRange;
    const rel = Math.max(12, playerSpeed * 0.92);
    for (let i = 0; i < this.dustCount; i++) {
      const m = this.dust[i];
      m.ds -= rel * dt;
      if (m.ds < -10) m.ds += wrap;
      const s = playerS + m.ds;
      // Near particles follow the local frame; far ones gently straighten out for a wider cloud.
      const f = framePoint(path, s, m.lat, m.h);
      this.dustPositions[i * 3] = f.x;
      this.dustPositions[i * 3 + 1] = f.y;
      this.dustPositions[i * 3 + 2] = f.z;
    }
    (this.dustGeo.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
    this.dustMat.uniforms.uTime.value = elapsed;

    // ---- speed lines ----
    if (this.speedMat && this.speedMesh) {
      this.speedMat.uniforms.uTime.value = elapsed;
      const intensity = Math.min(1.15, this.speedIntensity);
      this.speedMat.uniforms.uIntensity.value = intensity;
      this.speedMesh.visible = intensity > 0.02;
    }
    void cameraPos;
  }

  dispose(): void {
    this.pGeo.dispose();
    this.pMat.dispose();
    this.dustGeo.dispose();
    this.dustMat.dispose();
    if (this.speedMesh) {
      this.speedMesh.parent?.remove(this.speedMesh);
      this.speedMesh.geometry.dispose();
      this.speedMat?.dispose();
    }
  }
}
