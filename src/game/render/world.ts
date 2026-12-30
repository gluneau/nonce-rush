/**
 * World — the 3D "chain" that Nonce Rush runs on.
 * Everything here is procedural: sky shader, road, megastructure, gates, megablocks.
 */
import * as THREE from "three";
import {
  FOG_FAR,
  FOG_NEAR,
  HDR,
  PALETTE,
  type QualityProfile,
} from "../config";
import { Rng } from "../rng";
import {
  FINISH_S,
  LANE_X,
  ROAD_HALF_WIDTH,
  SECTORS,
  framePoint,
  sampleFrame,
  type Gap,
  type TrackData,
} from "../track";
import { pathPos, pathQuat } from "./frame";

const UP = new THREE.Vector3(0, 1, 0);

export function spansForTrack(track: TrackData): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  let cursor = -34;
  for (const gap of [...track.gaps].sort((a, b) => a.s - b.s)) {
    if (gap.s - cursor > 0.2) spans.push([cursor, gap.s]);
    cursor = gap.end;
  }
  spans.push([cursor, track.length + 132]);
  return spans;
}

type Vec2 = { x: number; y: number };

/** Build a quad strip along the track for a cross-section (local x = lateral, y = height). */
export function buildRibbon(
  track: TrackData,
  spans: Array<[number, number]>,
  sections: Vec2[],
  step = 3,
  uvS = true,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const cols = sections.length;
  for (const [a, b] of spans) {
    if (b - a < 0.05) continue;
    const rows = Math.max(1, Math.ceil((b - a) / step));
    const base = positions.length / 3;
    for (let r = 0; r <= rows; r++) {
      const s = a + ((b - a) * r) / rows;
      const frame = sampleFrame(track.path, s);
      for (let c = 0; c < cols; c++) {
        const sec = sections[c];
        const p = framePoint(track.path, s, sec.x, sec.y, frame);
        positions.push(p.x, p.y, p.z);
        uvs.push(cols === 1 ? 0 : c / (cols - 1), uvS ? s : r / rows);
      }
    }
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols - 1; c++) {
        const i0 = base + r * cols + c;
        const i1 = i0 + 1;
        const i2 = i0 + cols;
        const i3 = i2 + 1;
        indices.push(i0, i1, i2, i1, i3, i2);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/* ------------------------------------------------------------------ SKY --- */

const SKY_VERT = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SKY_FRAG = /* glsl */ `
  precision highp float;
  varying vec3 vDir;
  uniform float uTime;
  uniform vec3 uSunDir;
  uniform float uStarDetail;

  float hash11(float p) { p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }
  float hash13(vec3 p3) {
    p3 = fract(p3 * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
  vec3 hash33(vec3 p3) {
    p3 = fract(p3 * vec3(0.1031, 0.1030, 0.0973));
    p3 += dot(p3, p3.yxz + 33.33);
    return fract((p3.xxy + p3.yxx) * p3.zyx);
  }
  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float noise2(vec2 p) {
    vec2 i = floor(p); vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
               mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  float fbm(vec2 p) {
    float v = 0.0; float a = 0.5;
    for (int i = 0; i < 4; i++) { v += a * noise2(p); p = p * 2.03 + vec2(11.3, 7.7); a *= 0.5; }
    return v;
  }

  float starLayer(vec3 dir, float scale, float density, float t) {
    vec3 p = dir * scale;
    vec3 cell = floor(p);
    vec3 f = fract(p) - 0.5;
    float rnd = hash13(cell);
    if (rnd < density) return 0.0;
    vec3 jitter = (hash33(cell + 2.7) - 0.5) * 0.7;
    float d = length(f - jitter);
    float bright = smoothstep(0.11, 0.0, d);
    float tw = 0.62 + 0.38 * sin(t * (1.2 + rnd * 3.5) + rnd * 40.0);
    return bright * tw * smoothstep(density, 1.0, rnd);
  }

  void main() {
    vec3 dir = normalize(vDir);
    float h = dir.y;
    vec3 su = normalize(uSunDir);
    vec3 sr = normalize(cross(su, vec3(0.0, 1.0, 0.0)));
    vec3 sU = cross(sr, su);

    float horizAz = dot(normalize(vec3(dir.x, 0.0, dir.z) + 1e-5), normalize(vec3(su.x, 0.0, su.z)));
    float azGlow = pow(clamp(horizAz * 0.5 + 0.5, 0.0, 1.0), 3.0);

    // Deep space gradient.
    float zenith = smoothstep(0.0, 0.8, h);
    vec3 col = mix(vec3(0.012, 0.017, 0.034), vec3(0.002, 0.003, 0.009), zenith);

    // Warm megastructure haze hugging the horizon.
    float horizon = exp(-abs(h) * 8.5);
    col += vec3(0.42, 0.145, 0.036) * horizon * (0.025 + 0.6 * azGlow);
    col += vec3(0.09, 0.032, 0.011) * exp(-abs(h) * 22.0) * (0.08 + 0.55 * azGlow);

    // Nebula / faint aurora bands.
    vec2 sph = vec2(atan(dir.z, dir.x), asin(clamp(dir.y, -1.0, 1.0)));
    vec2 nuv = vec2(sph.x * 1.15, sph.y * 2.3);
    float n1 = fbm(nuv + vec2(uTime * 0.004, 0.25));
    float n2 = fbm(nuv * 2.2 + vec2(4.2, -1.7) + vec2(-uTime * 0.003, 0.0));
    float band = smoothstep(0.38, 0.78, n1) * smoothstep(-0.08, 0.25, h) * smoothstep(0.95, 0.25, h);
    col += mix(vec3(0.012, 0.05, 0.09), vec3(0.16, 0.06, 0.02), smoothstep(0.35, 0.72, n2)) * band * 0.5;
    float dustBand = smoothstep(0.62, 0.9, n1 * 0.7 + n2 * 0.45) * exp(-abs(h - 0.06) * 9.0);
    col += vec3(0.19, 0.07, 0.022) * dustBand * 0.24;

    // Stars (two layers; skip near horizon murk).
    float starMask = smoothstep(-0.02, 0.2, h);
    float stars = starLayer(dir, 150.0, 0.99, uTime) * 2.1 + starLayer(dir, 64.0, 0.994, uTime + 13.0) * 3.1;
    if (uStarDetail < 0.5) stars *= 0.65;
    col += mix(vec3(0.72, 0.82, 1.0), vec3(1.0, 0.82, 0.62), hash13(floor(dir * 98.0))) * stars * starMask;

    // The eclipse — a black sun with a burning rim.
    float d = acos(clamp(dot(dir, su), -1.0, 1.0));
    float ang = atan(dot(dir, sU), dot(dir, sr));
    float rays = 0.55 + 0.45 * sin(ang * 14.0 + sin(ang * 5.0 + uTime * 0.11) * 1.9);
    rays *= 0.78 + 0.22 * sin(ang * 31.0 - uTime * 0.17);
    float halo = exp(-d * 8.8) * (0.34 + 0.66 * rays);
    col += vec3(0.62, 0.23, 0.055) * halo * 0.62;
    float wideHalo = exp(-d * 2.9) * (0.5 + 0.5 * rays);
    col += vec3(0.26, 0.075, 0.022) * wideHalo * 0.2;
    float ring = smoothstep(0.135, 0.112, d) * smoothstep(0.094, 0.108, d);
    col += vec3(2.0, 0.78, 0.22) * ring * (0.82 + 0.3 * rays);
    float innerRim = smoothstep(0.108, 0.100, d) * smoothstep(0.090, 0.100, d);
    col += vec3(2.5, 1.35, 0.55) * innerRim * 0.62;
    float disc = smoothstep(0.103, 0.094, d);
    vec3 discCol = vec3(0.004, 0.006, 0.011) + vec3(0.045, 0.016, 0.005) * smoothstep(0.0, 0.1, d) * 0.22;
    col = mix(col, discCol + vec3(0.14, 0.045, 0.012) * smoothstep(0.06, 0.1, d), disc);
    // horizontal lens streak
    col += vec3(0.55, 0.2, 0.055) * exp(-abs(dot(dir - su * 0.0, sU)) * 42.0) * exp(-abs(ang) * 1.1) * exp(-d * 2.2) * 0.2;

    // Abyss below the horizon.
    float below = smoothstep(0.01, -0.22, h);
    vec3 abyss = vec3(0.006, 0.009, 0.016) + vec3(0.12, 0.045, 0.016) * exp(-abs(h) * 16.0);
    col = mix(col, abyss, below);

    // Subtle vignette-ish lift keeps HDR highlights punchy for bloom.
    col += vec3(0.008, 0.010, 0.016) * (1.0 - starMask);
    gl_FragColor = vec4(col, 1.0);
  }
`;

/* ---------------------------------------------------------------- ROAD ---- */

const ROAD_VERT = /* glsl */ `
  varying vec2 vUv;
  varying float vFogDepth;
  void main() {
    vUv = uv;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vFogDepth = -mv.z;
    gl_Position = projectionMatrix * mv;
  }
`;

const ROAD_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  varying float vFogDepth;
  uniform float uTime;
  uniform float uBoost;
  uniform float uFinishS;
  uniform float uPulse;
  uniform vec3 uFogColor;
  uniform float uFogNear;
  uniform float uFogFar;
  uniform vec2 uGaps[5];
  uniform int uGapCount;

  float hash21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }

  float lineAA(float d, float halfWidth, float aa) {
    return 1.0 - smoothstep(halfWidth, halfWidth + aa, abs(d));
  }

  void main() {
    float s = vUv.y;
    float u = vUv.x;
    float xm = (u - 0.5) * 2.0 * 4.85;
    float ax = abs(xm);
    float fx = fwidth(xm) + 0.001;
    float fs = fwidth(s) + 0.001;

    // Base graphite metal, slightly lighter toward the middle lane.
    vec3 col = mix(vec3(0.014, 0.018, 0.027), vec3(0.028, 0.035, 0.050), smoothstep(0.0, 0.55, 1.0 - ax / 4.85));
    // Brushed micro variation and large soft sheen.
    float grain = (hash21(vec2(floor(s * 0.5), floor(xm * 3.0))) - 0.5) * 0.014;
    col += grain;
    float sheen = 0.5 + 0.5 * sin(s * 0.085 + xm * 0.22 + uTime * 0.35);
    col += vec3(0.018, 0.022, 0.03) * sheen;

    // Plate seams every 6 m and longitudinal seams along shoulders.
    float seamS = 1.0 - smoothstep(0.02, 0.02 + fs * 1.6, abs(fract(s / 6.0 + 0.5) - 0.5) * 6.0);
    col = mix(col, vec3(0.006, 0.008, 0.013), seamS * 0.82);
    col += vec3(0.10, 0.045, 0.015) * lineAA(ax - 4.12, 0.012, fx) * 0.55;

    // Lane dividers at x = ±1.225, dashed.
    float laneAA = lineAA(ax - 1.225, 0.045, fx);
    float dashPhase = fract(s / 8.0);
    float dash = smoothstep(0.0, 0.04, dashPhase) * smoothstep(0.48, 0.44, dashPhase);
    col += vec3(0.42, 0.47, 0.56) * laneAA * dash * (0.42 + 0.22 * uPulse);
    // tiny lane edge studs
    float stud = smoothstep(0.09, 0.02, length(vec2(ax - 1.225, fract(s / 2.0 + 0.5) * 2.0 - 1.0)));
    col += vec3(0.55, 0.25, 0.08) * stud * 0.25;

    // Subtle forward chevrons inside each lane every 16 m.
    float lc = (xm + 3.675) / 2.45;
    float laneIndex = floor(lc);
    float lx = fract(lc) - 0.5;
    float cyc = fract((s + 2.0) / 16.0);
    float chev = lineAA(abs(lx) - (0.055 + cyc * 0.21), 0.022, fx * 0.6 + 0.004) * smoothstep(0.0, 0.12, cyc) * smoothstep(0.8, 0.58, cyc);
    float insideLane = step(0.0, laneIndex) * step(laneIndex, 2.0);
    // brighter wave crawling toward the horizon
    float wave = 0.5 + 0.5 * sin(cyc * 6.2831 - uTime * 2.2 + laneIndex * 1.7);
    col += vec3(0.95, 0.38, 0.08) * chev * insideLane * (0.12 + 0.10 * wave + 0.16 * uBoost);

    // Shoulder tint + edge neon rails painted on the surface.
    float shoulder = smoothstep(3.92, 4.18, ax);
    col *= 1.0 - shoulder * 0.42;
    float edgePulse = 0.72 + 0.28 * sin(s * 0.22 - uTime * 8.0) + uPulse * 0.55;
    float edgeLine = lineAA(ax - 4.54, 0.085, fx);
    float edgeBloom = exp(-abs(ax - 4.54) * 7.5);
    col += vec3(1.75, 0.6, 0.09) * edgeLine * (0.82 + 0.38 * edgePulse);
    col += vec3(0.32, 0.105, 0.018) * edgeBloom * (0.4 + 0.32 * edgePulse);
    float cyanLine = lineAA(ax - 3.82, 0.032, fx);
    col += vec3(0.13, 0.68, 1.05) * cyanLine * (0.55 + 0.2 * sin(s * 0.31 + uTime * 5.0));

    // Finish gate floor marking (under the Block Seal portal).
    float gateS = uFinishS - 11.0;
    float fin = smoothstep(1.35, 0.0, abs(s - gateS));
    float finInner = smoothstep(0.6, 0.0, abs(s - gateS));
    float finCheck = step(0.5, fract(xm * 0.75 + 0.5));
    col += vec3(1.25, 0.78, 0.3) * fin * (0.3 + 0.25 * finInner + 0.3 * finCheck);
    // Start grid line.
    float start = smoothstep(0.22, 0.0, abs(s - 3.4));
    col += vec3(0.22, 0.95, 1.35) * start * 0.7;

    // Gap hazard chevrons: bright warning stripes on the 3 m before every hole.
    float hazard = 0.0;
    for (int i = 0; i < 5; i++) {
      if (i >= uGapCount) break;
      float gd = uGaps[i].x - s;
      if (gd >= 0.0 && gd < 3.2) {
        float stripe = step(0.5, fract((xm * 1.15 + gd * 1.7) * 1.05));
        float band = smoothstep(3.2, 2.75, gd) * smoothstep(0.0, 0.18, gd);
        hazard = max(hazard, band * (0.35 + 0.65 * stripe));
      }
    }
    col = mix(col, vec3(1.55, 0.22, 0.07), hazard * 0.78);
    col += vec3(1.3, 0.32, 0.09) * hazard * hazard * 0.55;

    // Distance fog matching scene.fog.
    float fog = smoothstep(uFogNear, uFogFar, vFogDepth);
    col = mix(col, uFogColor, fog * 0.97);
    gl_FragColor = vec4(col, 1.0);
  }
`;

/* -------------------------------------------------------------- NEON ------ */

const NEON_VERT = /* glsl */ `
  varying vec2 vUv;
  varying float vFogDepth;
  void main() {
    vUv = uv;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vFogDepth = -mv.z;
    gl_Position = projectionMatrix * mv;
  }
`;

const NEON_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  varying float vFogDepth;
  uniform vec3 uColor;
  uniform float uIntensity;
  uniform float uTime;
  uniform float uPulseFreq;
  uniform float uPulseSpeed;
  uniform float uPhase;
  uniform vec3 uFogColor;
  uniform float uFogNear;
  uniform float uFogFar;
  void main() {
    float s = vUv.y;
    float pulse = 0.78 + 0.22 * sin(s * uPulseFreq - uTime * uPulseSpeed + uPhase);
    float moving = pow(0.5 + 0.5 * sin(s * 0.12 - uTime * 6.5 + uPhase), 6.0);
    vec3 col = uColor * uIntensity * (pulse + moving * 0.42);
    float fog = smoothstep(uFogNear, uFogFar, vFogDepth);
    col = mix(col, uFogColor, fog * 0.92);
    gl_FragColor = vec4(col, 1.0);
  }
`;

function makeNeonMat(color: readonly [number, number, number], intensity: number, pulseFreq = 0.24, pulseSpeed = 7.0, phase = 0): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: NEON_VERT,
    fragmentShader: NEON_FRAG,
    uniforms: {
      uColor: { value: new THREE.Vector3(color[0], color[1], color[2]) },
      uIntensity: { value: intensity },
      uTime: { value: 0 },
      uPulseFreq: { value: pulseFreq },
      uPulseSpeed: { value: pulseSpeed },
      uPhase: { value: phase },
      uFogColor: { value: new THREE.Color(PALETTE.fog) },
      uFogNear: { value: FOG_NEAR },
      uFogFar: { value: FOG_FAR },
    },
  });
}

/* -------------------------------------------------------------- BLOCKS ---- */

const BLOCK_VERT = /* glsl */ `
  varying vec3 vLocal;
  varying vec3 vNormalW;
  varying vec3 vColor;
  varying float vFogDepth;
  varying vec3 vWorld;
  void main() {
    vLocal = position;
    #ifdef USE_INSTANCING
      vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
      vNormalW = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
      vColor = instanceColor;
    #else
      vec4 wp = modelMatrix * vec4(position, 1.0);
      vNormalW = normalize(mat3(modelMatrix) * normal);
      vColor = vec3(2.4, 0.85, 0.2);
    #endif
    vec4 mv = viewMatrix * wp;
    vFogDepth = -mv.z;
    vWorld = wp.xyz;
    gl_Position = projectionMatrix * mv;
  }
`;

const BLOCK_FRAG = /* glsl */ `
  precision highp float;
  varying vec3 vLocal;
  varying vec3 vNormalW;
  varying vec3 vColor;
  varying float vFogDepth;
  varying vec3 vWorld;
  uniform float uTime;
  uniform vec3 uFogColor;
  uniform float uFogNear;
  uniform float uFogFar;
  uniform float uEmissive;
  void main() {
    vec3 p = vLocal * 2.0; // -1..1
    vec3 a = abs(p);
    // Distance to the nearest cube edge (0 at edges, 1 at face centers) — inverted for edge glow.
    float e = 1.0 - max(max(min(a.x, a.y), min(a.y, a.z)), min(a.z, a.x));
    float edge = 1.0 - smoothstep(0.02, 0.055, e);
    float fw = fwidth(e) * 1.2 + 0.003;
    edge = max(edge, (1.0 - smoothstep(0.024, 0.024 + fw, e)) * 0.85);

    // Face base shading.
    vec3 n = normalize(vNormalW);
    float topLight = max(dot(n, normalize(vec3(-0.35, 0.85, 0.4))), 0.0);
    float horizonWarm = 0.5 + 0.5 * n.y;
    vec3 base = mix(vec3(0.004, 0.006, 0.012), vec3(0.024, 0.034, 0.056), topLight * 0.8 + 0.12);
    base += vec3(0.06, 0.024, 0.008) * horizonWarm * 0.22;

    // Panel seams (two subdivisions per face), faded out with distance.
    float seamFade = smoothstep(240.0, 35.0, vFogDepth);
    vec3 t = abs(fract(p * 2.0 + 0.5) - 0.5) * 2.0;
    float grid = 1.0 - smoothstep(0.02, 0.06, min(min(t.x, t.y), t.z));
    float seam = grid * seamFade * 0.22;

    // Flicker pulse travelling over the megastructure.
    float pulse = 0.82 + 0.18 * sin(uTime * 0.9 + vWorld.x * 0.08 + vWorld.z * 0.11 + vWorld.y * 0.05);
    vec3 col = base + vColor * (edge * (0.95 + 0.18 * pulse) + seam * 0.32) * uEmissive;

    float fog = smoothstep(uFogNear, uFogFar, vFogDepth);
    col = mix(col, uFogColor, fog * 0.97);
    gl_FragColor = vec4(col, 1.0);
  }
`;

/* -------------------------------------------------------------- HELPERS --- */

function makeLabelTexture(title: string, sub: string, accent: string, width = 1024, height = 160): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  const g = c.getContext("2d")!;
  g.clearRect(0, 0, width, height);
  // Small corner brackets
  g.strokeStyle = accent;
  g.lineWidth = 3;
  g.globalAlpha = 0.9;
  const m = 10;
  const bl = 26;
  g.beginPath();
  g.moveTo(m, m + bl); g.lineTo(m, m); g.lineTo(m + bl, m);
  g.moveTo(width - m - bl, m); g.lineTo(width - m, m); g.lineTo(width - m, m + bl);
  g.moveTo(m, height - m - bl); g.lineTo(m, height - m); g.lineTo(m + bl, height - m);
  g.moveTo(width - m - bl, height - m); g.lineTo(width - m, height - m); g.lineTo(width - m, height - m - bl);
  g.stroke();
  g.globalAlpha = 1;
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillStyle = "#fff6e6";
  g.font = `900 ${Math.round(height * 0.42)}px Unbounded, sans-serif`;
  g.shadowColor = accent;
  g.shadowBlur = 18;
  g.fillText(title, width / 2, height * 0.42);
  g.shadowBlur = 0;
  g.fillStyle = accent;
  g.font = `700 ${Math.round(height * 0.16)}px "JetBrains Mono", monospace`;
  g.fillText(sub, width / 2, height * 0.78);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function makeHoloTexture(lines: Array<{ text: string; size: number; color: string; weight?: number }>, width = 1024, height = 420): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  const g = c.getContext("2d")!;
  g.clearRect(0, 0, width, height);
  g.fillStyle = "rgba(8, 12, 20, 0.6)";
  g.fillRect(0, 0, width, height);
  // scanlines
  g.globalAlpha = 0.1;
  g.fillStyle = "#ffb347";
  for (let y = 0; y < height; y += 7) g.fillRect(0, y, width, 1);
  g.globalAlpha = 1;
  // border + top accent
  g.strokeStyle = "#ff9a2e";
  g.lineWidth = 3;
  g.strokeRect(10, 10, width - 20, height - 20);
  g.fillStyle = "#ff9a2e";
  g.fillRect(10, 10, width * 0.32, 6);
  g.fillStyle = "#5fe6ff";
  g.fillRect(width - 10 - 86, 10, 86, 6);
  let y = 42;
  g.textAlign = "left";
  g.textBaseline = "top";
  const scale = 1.36;
  for (const line of lines) {
    const px = Math.round(line.size * scale);
    g.font = `${line.weight ?? 700} ${px}px "JetBrains Mono", monospace`;
    g.fillStyle = line.color;
    g.fillText(line.text, 38, y);
    y += Math.round(px * 1.38);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/** Recursively dispose geometries, materials and textures under a root. */
export function disposeObject(root: THREE.Object3D): void {
  const mats = new Set<THREE.Material>();
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    const mat = (mesh as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(mat)) mat.forEach((m) => mats.add(m));
    else if (mat) mats.add(mat);
  });
  mats.forEach((m) => {
    for (const value of Object.values(m)) {
      if (value && (value as THREE.Texture).isTexture) (value as THREE.Texture).dispose();
    }
    const anyMat = m as unknown as Record<string, unknown>;
    for (const key of ["map", "emissiveMap", "alphaMap"]) {
      const v = anyMat[key] as THREE.Texture | undefined;
      if (v && v.isTexture) v.dispose();
    }
    m.dispose();
  });
}

/* ---------------------------------------------------------------- WORLD --- */

interface HeroMonument {
  group: THREE.Group;
  baseY: number;
  basePhase: number;
  rings: THREE.Mesh[];
  floaters: THREE.Mesh[];
  spin: number;
}

export class World {
  readonly group = new THREE.Group();
  readonly track: TrackData;
  readonly profile: QualityProfile;
  readonly sky: THREE.Mesh;
  readonly skyMat: THREE.ShaderMaterial;
  readonly roadMat: THREE.ShaderMaterial;
  readonly neonMats: THREE.ShaderMaterial[] = [];
  readonly blockMat: THREE.ShaderMaterial;
  private zoneMat: THREE.ShaderMaterial | null = null;
  private zoneGroups: Array<{ s0: number; s1: number; group: THREE.Group }> = [];
  readonly gates: THREE.Group;
  finishRingMat: THREE.MeshBasicMaterial;
  private heroMonuments: HeroMonument[] = [];
  private finishOrbit?: THREE.Mesh;
  private finishOrbit2?: THREE.Mesh;
  private bobStart: number;

  constructor(track: TrackData, profile: QualityProfile) {
    this.track = track;
    this.profile = profile;
    this.bobStart = 0;

    // Sky dome follows the camera.
    this.skyMat = new THREE.ShaderMaterial({
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      uniforms: {
        uTime: { value: 0 },
        uSunDir: { value: new THREE.Vector3(-0.27, 0.075, -1.0).normalize() },
        uStarDetail: { value: profile.stars },
      },
      side: THREE.BackSide,
      depthWrite: false,
      // Draw after all opaque geometry and early-z reject every pixel hidden behind the track,
      // cubes and runner — much cheaper than shading a full-screen sky first.
      depthTest: true,
      fog: false,
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(700, 40, 24), this.skyMat);
    this.sky.frustumCulled = false;
    this.sky.renderOrder = 900;
    this.group.add(this.sky);

    const spans = spansForTrack(track);

    // Road.
    this.roadMat = new THREE.ShaderMaterial({
      vertexShader: ROAD_VERT,
      fragmentShader: ROAD_FRAG,
      uniforms: {
        uTime: { value: 0 },
        uBoost: { value: 0 },
        uPulse: { value: 0 },
        uFinishS: { value: track.finishS },
        uFogColor: { value: new THREE.Color(PALETTE.fog) },
        uFogNear: { value: FOG_NEAR },
        uFogFar: { value: FOG_FAR },
      },
    });
    const gapUniforms: THREE.Vector2[] = [];
    for (let i = 0; i < 5; i++) {
      const g = track.gaps[i];
      gapUniforms.push(new THREE.Vector2(g ? g.s : -9999, g ? g.end : -9999));
    }
    this.roadMat.uniforms.uGaps = { value: gapUniforms };
    this.roadMat.uniforms.uGapCount = { value: Math.min(5, track.gaps.length) };
    const roadGeo = buildRibbon(
      track,
      spans,
      [-ROAD_HALF_WIDTH, -ROAD_HALF_WIDTH * 0.5, 0, ROAD_HALF_WIDTH * 0.5, ROAD_HALF_WIDTH].map((x) => ({ x, y: 0 })),
      3,
    );
    const road = new THREE.Mesh(roadGeo, this.roadMat);
    road.frustumCulled = false;
    this.group.add(road);

    this.buildCurbs(spans);
    this.buildNeonRails(spans);
    this.buildGapLips();
    this.buildKeel(spans);
    this.buildPylons(spans);
    this.buildHoops(spans);
    this.gates = new THREE.Group();
    this.finishRingMat = this.buildGates();
    this.group.add(this.gates);
    this.buildZoneWalls();
    this.blockMat = this.buildBlocks();
    this.buildMonuments();
    this.buildSigns();
  }

  private buildCurbs(spans: Array<[number, number]>): void {
    const groups = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({ color: 0x0d131d, metalness: 0.82, roughness: 0.38, side: THREE.DoubleSide });
    const H = ROAD_HALF_WIDTH;
    for (const side of [-1, 1]) {
      const sections: Vec2[] = [
        { x: side * H, y: 0.0 },
        { x: side * H, y: 0.36 },
        { x: side * (H + 0.44), y: 0.48 },
        { x: side * (H + 0.6), y: 0.28 },
        { x: side * (H + 0.6), y: -1.25 },
        { x: side * (H + 0.4), y: -1.6 },
      ];
      // Build with winding corrected for each side so normals face up/out.
      const geo = buildRibbon(this.track, spans, side === 1 ? sections : [...sections].reverse(), 3);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.frustumCulled = false;
      groups.add(mesh);
    }
    this.group.add(groups);
  }

  private buildNeonRails(spans: Array<[number, number]>): void {
    const H = ROAD_HALF_WIDTH;
    const addStrip = (xCenter: number, width: number, y: number, mat: THREE.ShaderMaterial) => {
      const pts: Vec2[] = [
        { x: xCenter - width / 2, y },
        { x: xCenter + width / 2, y },
      ];
      const geo = buildRibbon(this.track, spans, pts, 3);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.frustumCulled = false;
      this.group.add(mesh);
    };
    const mainL = makeNeonMat([2.05, 0.66, 0.095], 1.0, 0.22, 7.2, 0.0);
    const mainR = makeNeonMat([2.05, 0.66, 0.095], 1.0, 0.22, 7.2, 1.2);
    const edgeL = makeNeonMat([1.65, 0.5, 0.07], 0.85, 0.31, 5.5, 2.2);
    const edgeR = makeNeonMat([1.65, 0.5, 0.07], 0.85, 0.31, 5.5, 3.4);
    this.neonMats.push(mainL, mainR, edgeL, edgeR);
    addStrip(-(H + 0.2), 0.125, 0.505, mainL);
    addStrip(H + 0.2, 0.125, 0.505, mainR);
    addStrip(-(H + 0.46), 0.05, 0.5, edgeL);
    addStrip(H + 0.46, 0.05, 0.5, edgeR);
  }

  private buildGapLips(): void {
    const H = ROAD_HALF_WIDTH + 0.42;
    const mat = makeNeonMat([2.9, 0.24, 0.075], 1.0, 0.4, 8.0, 0.0);
    this.neonMats.push(mat);
    const geo = new THREE.BufferGeometry();
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    const xs = [-H, -H * 0.5, 0, H * 0.5, H];
    for (const gap of this.track.gaps) {
      for (const band of [
        [gap.s - 0.34, gap.s - 0.04],
        [gap.end + 0.04, gap.end + 0.34],
      ]) {
        const base = positions.length / 3;
        for (const s of band) {
          const f = sampleFrame(this.track.path, s);
          for (const x of xs) {
            const p = framePoint(this.track.path, s, x, 0.08, f);
            positions.push(p.x, p.y, p.z);
            uvs.push(0, s);
          }
        }
        for (let c = 0; c < xs.length - 1; c++) {
          const a0 = base + c;
          const a1 = a0 + 1;
          const b0 = base + xs.length + c;
          const b1 = b0 + 1;
          indices.push(a0, a1, b0, a1, b1, b0);
        }
      }
    }
    geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    this.group.add(mesh);
  }

  private buildKeel(spans: Array<[number, number]>): void {
    const H = ROAD_HALF_WIDTH;
    // Underside fin so the chain feels like a solid megastructure in side shots.
    const sections: Vec2[] = [
      { x: -(H + 0.4), y: -1.6 },
      { x: -1.2, y: -1.6 },
      { x: 0, y: -5.4 },
      { x: 1.2, y: -1.6 },
      { x: H + 0.4, y: -1.6 },
    ];
    const mat = new THREE.MeshStandardMaterial({ color: 0x0a0f17, metalness: 0.8, roughness: 0.42, side: THREE.DoubleSide });
    const geo = buildRibbon(this.track, spans, sections, 4);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    this.group.add(mesh);
    // Glowing keel line.
    const keelMat = makeNeonMat([1.7, 0.52, 0.08], 0.9, 0.18, 6.0, 0.7);
    this.neonMats.push(keelMat);
    const strip = buildRibbon(
      this.track,
      spans,
      [
        { x: -0.09, y: -5.44 },
        { x: 0.09, y: -5.44 },
      ],
      4,
    );
    const stripMesh = new THREE.Mesh(strip, keelMat);
    stripMesh.frustumCulled = false;
    this.group.add(stripMesh);
  }

  private buildPylons(spans: Array<[number, number]>): void {
    const positions: number[] = [];
    for (let s = 55; s < this.track.length + 60; s += 72) {
      let inGap = false;
      for (const g of this.track.gaps) if (s > g.s - 6 && s < g.end + 6) inGap = true;
      if (!inGap) positions.push(s);
    }
    const geo = new THREE.BoxGeometry(2.6, 44, 2.6);
    const mat = new THREE.MeshStandardMaterial({ color: 0x080c14, metalness: 0.75, roughness: 0.5 });
    const mesh = new THREE.InstancedMesh(geo, mat, positions.length);
    const dummy = new THREE.Object3D();
    positions.forEach((s, i) => {
      const f = sampleFrame(this.track.path, s);
      pathPos(this.track.path, s, 0, -27.6, dummy.position);
      dummy.quaternion.copy(pathQuat(f));
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.frustumCulled = false;
    this.group.add(mesh);
  }

  private buildHoops(spans: Array<[number, number]>): void {
    void spans;
    const mats = [
      new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(0.18, 0.78, 1.08), transparent: true, opacity: 0.5, fog: true, depthWrite: false }),
      new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(1.15, 0.45, 0.1), transparent: true, opacity: 0.44, fog: true, depthWrite: false }),
    ];
    const ringGeo = new THREE.TorusGeometry(6.6, 0.045, 5, 56);
    const tickGeo = new THREE.BoxGeometry(0.22, 0.55, 0.08);
    const tickMat = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(0.95, 0.45, 0.13), transparent: true, opacity: 0.42, fog: true, depthWrite: false });
    const hoopsS = [92, 182, 268, 430, 520, 606, 770, 858, 946];
    const group = new THREE.Group();
    hoopsS.forEach((s, i) => {
      const f = sampleFrame(this.track.path, s);
      const g = new THREE.Group();
      pathPos(this.track.path, s, 0, 0, g.position);
      g.quaternion.copy(pathQuat(f));
      const ring = new THREE.Mesh(ringGeo, mats[i % 2]);
      g.add(ring);
      // little cardinal ticks bring the hoop to life
      for (let k = 0; k < 4; k++) {
        const tick = new THREE.Mesh(tickGeo, tickMat);
        const ang = (k / 4) * Math.PI * 2 + Math.PI / 4;
        tick.position.set(Math.cos(ang) * 6.6, Math.sin(ang) * 6.6, 0);
        tick.rotation.z = ang + Math.PI / 2;
        g.add(tick);
      }
      group.add(g);
    });
    this.group.add(group);
  }

  private buildGates(): THREE.MeshBasicMaterial {
    const dark = new THREE.MeshStandardMaterial({ color: 0x0c111a, metalness: 0.86, roughness: 0.34 });
    const dark2 = new THREE.MeshStandardMaterial({ color: 0x131b2a, metalness: 0.8, roughness: 0.4 });
    const pylonGeo = new THREE.BoxGeometry(1.7, 52, 1.7);
    const clampGeo = new THREE.BoxGeometry(1.1, 0.62, 1.0);

    const addPylons = (group: THREE.Group, radius: number) => {
      for (const side of [-1, 1]) {
        const p = new THREE.Mesh(pylonGeo, dark);
        p.position.set(side * (radius + 2.8), -18.2, 0);
        group.add(p);
        const cap = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.8, 2.6), dark2);
        cap.position.set(side * (radius + 2.8), 7.6, 0);
        group.add(cap);
        const strip = new THREE.Mesh(
          new THREE.BoxGeometry(0.16, 46, 0.1),
          new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(1.9, 0.66, 0.12) }),
        );
        strip.position.set(side * (radius + 1.95), -17, 0.86);
        group.add(strip);
      }
    };

    const addGate = (s: number, title: string, sub: string, accent: string, radius: number, finish = false) => {
      const f = sampleFrame(this.track.path, s);
      const g = new THREE.Group();
      pathPos(this.track.path, s, 0, 0, g.position);
      g.quaternion.copy(pathQuat(f));
      const darkRing = new THREE.Mesh(new THREE.TorusGeometry(radius, 0.4, 10, 72), dark);
      g.add(darkRing);
      const inner = new THREE.Mesh(
        new THREE.TorusGeometry(radius - 0.42, finish ? 0.11 : 0.075, 6, 72),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(sub === "HASHRATE" ? "#5fe6ff" : accent) }),
      );
      // HDR tint via color multiplier
      const innerCol = sub === "HASHRATE" ? new THREE.Color().setRGB(0.26, 1.35, 1.85) : new THREE.Color().setRGB(2.6, 1.05, 0.25);
      (inner.material as THREE.MeshBasicMaterial).color.copy(innerCol);
      g.add(inner);
      const outer = new THREE.Mesh(
        new THREE.TorusGeometry(radius + 0.64, 0.045, 5, 72),
        new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(1.25, 0.52, 0.13), transparent: true, opacity: 0.55 }),
      );
      g.add(outer);
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2 + Math.PI / 8;
        const clamp = new THREE.Mesh(clampGeo, dark2);
        clamp.position.set(Math.cos(a) * (radius + 0.22), Math.sin(a) * (radius + 0.22), 0);
        clamp.rotation.z = a + Math.PI / 2;
        g.add(clamp);
        // tiny emissive pip on each clamp
        const pip = new THREE.Mesh(
          new THREE.BoxGeometry(0.34, 0.08, 0.12),
          new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(2.2, 0.82, 0.18) }),
        );
        pip.position.set(Math.cos(a) * (radius - 0.18), Math.sin(a) * (radius - 0.18), 0.52);
        pip.rotation.z = a;
        g.add(pip);
      }
      const labelTex = makeLabelTexture(title, sub, accent, 1024, 160);
      const labelMat = new THREE.MeshBasicMaterial({ map: labelTex, transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide });
      const label = new THREE.Mesh(new THREE.PlaneGeometry(finish ? 12 : 9.4, finish ? 1.9 : 1.48), labelMat);
      label.position.set(0, radius + 2.55, 0.2);
      g.add(label);
      addPylons(g, radius);
      if (finish) {
        const r2 = new THREE.Mesh(
          new THREE.TorusGeometry(radius - 1.15, 0.045, 5, 64),
          new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(2.6, 1.8, 0.85) }),
        );
        g.add(r2);
        const halo = new THREE.Mesh(
          new THREE.TorusGeometry(radius + 1.5, 0.07, 5, 72),
          new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(0.8, 0.33, 0.09), transparent: true, opacity: 0.42 }),
        );
        g.add(halo);
      }
      this.gates.add(g);
      return { g, inner, outer, group: g };
    };

    addGate(SECTORS[1].start, "HASHRATE", SECTORS[1].name, "#5fe6ff", 6.0);
    addGate(SECTORS[2].start, "GENESIS", SECTORS[2].name, "#ffb347", 6.0);
    // The finish portal sits 11 m before the timing plane so the hero orbit frames it as a backdrop.
    const fin = addGate(FINISH_S - 11.0, "BLOCK SEAL", "NONCE REQUIRED // TARGET 0000", "#ffd37a", 6.35, true);
    this.finishRingMat = fin.inner.material as THREE.MeshBasicMaterial;
    // A slowly rotating double orbit outside the finish ring for a marquee silhouette.
    const orbitMat = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(1.2, 0.5, 0.12), transparent: true, opacity: 0.42, fog: true });
    this.finishOrbit = new THREE.Mesh(new THREE.TorusGeometry(8.6, 0.06, 5, 72), orbitMat);
    this.finishOrbit.position.copy(fin.group.position);
    this.finishOrbit.quaternion.copy(fin.group.quaternion);
    this.finishOrbit.rotateX(0.9);
    this.finishOrbit.rotateZ(0.3);
    this.group.add(this.finishOrbit);
    this.finishOrbit2 = new THREE.Mesh(new THREE.TorusGeometry(10.2, 0.04, 5, 72), orbitMat);
    this.finishOrbit2.position.copy(fin.group.position);
    this.finishOrbit2.quaternion.copy(fin.group.quaternion);
    this.finishOrbit2.rotateY(1.1);
    this.finishOrbit2.rotateX(0.4);
    this.group.add(this.finishOrbit2);
    return fin.inner.material as THREE.MeshBasicMaterial;
  }

  /** The Closing Space: five shrinking force-field walls, one per zone step. */
  private buildZoneWalls(): void {
    const steps = this.track.zoneSteps;
    if (!steps.length) return;
    const mat = new THREE.ShaderMaterial({
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying float vFogDepth;
        void main() {
          vUv = uv;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vFogDepth = -mv.z;
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        varying vec2 vUv;
        varying float vFogDepth;
        uniform float uTime;
        void main() {
          float h = vUv.x; // 0 at road, 1 at top
          float bottom = exp(-h * 8.5);
          float top = smoothstep(0.92, 1.0, h);
          float seam = 1.0 - smoothstep(0.025, 0.065, abs(fract(vUv.y / 4.0 + 0.5) - 0.5));
          float scanPos = fract(vUv.y * 0.035 - uTime * 0.22);
          float scan = exp(-abs(h - scanPos) * 15.0);
          float pulse = 0.74 + 0.2 * sin(uTime * 4.2 + vUv.y * 0.22);
          float alpha = (0.085 + bottom * 0.72 + top * 0.42 + seam * 0.2 + scan * 0.34) * pulse;
          vec3 col = mix(vec3(2.2, 0.3, 0.1), vec3(2.8, 0.95, 0.3), bottom);
          col += vec3(2.5, 0.55, 0.18) * scan * 0.65;
          col += vec3(2.4, 0.4, 0.14) * seam * 0.45;
          alpha *= smoothstep(330.0, 110.0, vFogDepth);
          gl_FragColor = vec4(col * alpha, alpha);
        }
      `,
      uniforms: { uTime: { value: 0 } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    this.zoneMat = mat;
    const lineMat = makeNeonMat([2.75, 0.32, 0.09], 1.0, 0.35, 8.5, 0.4);
    this.neonMats.push(lineMat);
    const finishExtend = this.track.finishS + 18;
    for (let i = 0; i < steps.length; i++) {
      const s0 = steps[i].s;
      const s1 = i + 1 < steps.length ? steps[i + 1].s : finishExtend;
      const half = steps[i].halfWidth;
      // One group per zone step so only the walls near the runner are drawn.
      const zg = new THREE.Group();
      zg.visible = false;
      for (const side of [-1, 1]) {
        const wallPts: Vec2[] = [
          { x: side * half, y: 0.04 },
          { x: side * half, y: 3.6 },
        ];
        const wall = new THREE.Mesh(buildRibbon(this.track, [[s0, s1]], wallPts, 3), mat);
        wall.frustumCulled = false;
        wall.renderOrder = 3;
        zg.add(wall);
        const linePts: Vec2[] = [
          { x: side * half - 0.065, y: 0.075 },
          { x: side * half + 0.065, y: 0.075 },
        ];
        const line = new THREE.Mesh(buildRibbon(this.track, [[s0, s1]], linePts, 3), lineMat);
        line.frustumCulled = false;
        zg.add(line);
      }
      // A threshold bar across the safe lane at the step boundary (marks each new zone).
      const crossPts: Vec2[] = [
        { x: -half, y: 0.08 },
        { x: half, y: 0.08 },
      ];
      const cross = new THREE.Mesh(buildRibbon(this.track, [[s0 - 0.12, s0 + 0.12]], crossPts, 0.2), lineMat);
      cross.frustumCulled = false;
      zg.add(cross);
      this.group.add(zg);
      this.zoneGroups.push({ s0, s1, group: zg });
    }
  }

  private buildBlocks(): THREE.ShaderMaterial {
    const rng = new Rng(this.track.seedU32 ^ 0x51f15e);
    const count = this.profile.blockCount;
    const mat = new THREE.ShaderMaterial({
      vertexShader: BLOCK_VERT,
      fragmentShader: BLOCK_FRAG,
      uniforms: {
        uTime: { value: 0 },
        uFogColor: { value: new THREE.Color(PALETTE.fog) },
        uFogNear: { value: FOG_NEAR },
        uFogFar: { value: FOG_FAR },
        uEmissive: { value: 1.0 },
      },
    });
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), mat, count);
    mesh.frustumCulled = false;
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    const pathLen = this.track.length + 340;
    let placed = 0;
    for (let i = 0; i < count; i++) {
      const s = -120 + rng.next() * pathLen;
      const side = rng.chance(0.5) ? 1 : -1;
      const far = rng.next();
      // Keep a generous corridor around the track clear; scatter chunks of the chain into the abyss.
      const lateral = side * (28 + Math.pow(far, 1.35) * 136);
      const height = rng.range(-36, 48) + (Math.abs(lateral) < 44 ? 6 : 0);
      let scale = 0.55 + Math.pow(rng.next(), 2.8) * 6.2;
      if (Math.abs(lateral) > 68) scale *= 1.3 + rng.next() * 1.25;
      // A few giant slabs, kept well away from the flight corridor.
      if (rng.chance(0.03) && Math.abs(lateral) > 78) scale = rng.range(9, 18);
      const sx = scale * rng.range(0.78, 1.25);
      const sy = scale * rng.range(0.72, 1.35);
      const sz = scale * rng.range(0.78, 1.25);
      const pos = framePoint(this.track.path, s, lateral, height);
      dummy.position.set(pos.x, pos.y, pos.z);
      dummy.rotation.set(rng.range(-0.5, 0.5), rng.range(0, Math.PI * 2), rng.range(-0.35, 0.35));
      dummy.scale.set(sx, sy, sz);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      const roll = rng.next();
      if (roll < 0.72) color.setRGB(rng.range(0.95, 1.55), rng.range(0.24, 0.38), rng.range(0.025, 0.06)); // orange
      else if (roll < 0.87) color.setRGB(rng.range(0.1, 0.22), rng.range(0.42, 0.66), rng.range(0.62, 0.95)); // cyan
      else color.setRGB(rng.range(0.18, 0.32), rng.range(0.22, 0.36), rng.range(0.3, 0.48)); // cold steel
      mesh.setColorAt(i, color);
      placed++;
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.group.add(mesh);
    return mat;
  }

  private buildMonuments(): void {
    const rng = new Rng(this.track.seedU32 ^ 0xa11ce);
    const dark = new THREE.MeshStandardMaterial({ color: 0x0a0f18, metalness: 0.85, roughness: 0.3 });
    const edgeMat = new THREE.LineBasicMaterial({ color: new THREE.Color().setRGB(2.1, 0.74, 0.15), transparent: true, opacity: 0.9 });
    const edgeMatCyan = new THREE.LineBasicMaterial({ color: new THREE.Color().setRGB(0.24, 1.15, 1.65), transparent: true, opacity: 0.85 });
    const ringMatOrange = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(1.9, 0.68, 0.13), transparent: true, opacity: 0.62 });
    const ringMatCyan = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(0.22, 1.05, 1.5), transparent: true, opacity: 0.52 });
    const specs = [
      { s: 108, x: 30, y: 4.5, size: 12, cyan: false },
      { s: 292, x: -36, y: 12, size: 17, cyan: true },
      { s: 476, x: 35, y: 9, size: 15, cyan: false },
      { s: 646, x: -35, y: 14, size: 19, cyan: true },
      { s: 828, x: 33, y: 10, size: 15, cyan: false },
      { s: 1150, x: 0, y: 29, size: 42, cyan: false, genesis: true },
    ];
    for (const spec of specs) {
      const g = new THREE.Group();
      const f = sampleFrame(this.track.path, spec.s);
      pathPos(this.track.path, spec.s, spec.x, spec.y, g.position);
      g.quaternion.copy(pathQuat(f));
      const size = spec.size;
      const box = new THREE.Mesh(new THREE.BoxGeometry(size, size, size), dark);
      g.add(box);
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(size * 1.004, size * 1.004, size * 1.004)), spec.cyan ? edgeMatCyan : edgeMat);
      g.add(edges);
      // inner glowing seams: 4 thin strips on each visible face? Keep clean; rings carry the motion.
      const rings: THREE.Mesh[] = [];
      const ringCount = spec.genesis ? 3 : 2;
      for (let r = 0; r < ringCount; r++) {
        const radius = size * (0.78 + r * 0.16);
        const ring = new THREE.Mesh(
          new THREE.TorusGeometry(radius, spec.genesis ? 0.14 : 0.075, 6, 64),
          r === 0 ? (spec.cyan ? ringMatCyan : ringMatOrange) : ringMatOrange,
        );
        ring.rotation.set(rng.range(0.4, 1.4), rng.range(0.2, 1.2), rng.range(0, Math.PI));
        g.add(ring);
        rings.push(ring);
      }
      const floaters: THREE.Mesh[] = [];
      const nFloaters = spec.genesis ? 6 : 3;
      for (let k = 0; k < nFloaters; k++) {
        const sz = size * rng.range(0.08, 0.16);
        const cube = new THREE.Mesh(new THREE.BoxGeometry(sz, sz, sz), dark);
        const e = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(sz * 1.01, sz * 1.01, sz * 1.01)), spec.cyan ? edgeMat : edgeMatCyan);
        cube.add(e);
        const a = (k / nFloaters) * Math.PI * 2 + rng.range(0, 1);
        cube.position.set(Math.cos(a) * size * 0.95, rng.range(-0.35, 0.35) * size, Math.sin(a) * size * 0.95);
        g.add(cube);
        floaters.push(cube);
      }
      this.group.add(g);
      this.heroMonuments.push({ group: g, baseY: g.position.y, basePhase: rng.range(0, 10), rings, floaters, spin: rng.range(0.08, 0.2) * (rng.chance(0.5) ? 1 : -1) });
    }
    // A few far-away ring arcs for scale.
    const arcMat = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(0.95, 0.38, 0.11), transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide });
    const arcSpecs = [
      { s: 370, x: -120, y: 45, r: 70, tilt: 0.7 },
      { s: 740, x: 135, y: 60, r: 95, tilt: 1.2 },
      { s: 1180, x: -40, y: 72, r: 150, tilt: 1.35 },
    ];
    for (const a of arcSpecs) {
      const m = new THREE.Mesh(new THREE.TorusGeometry(a.r, 0.65, 6, 96, Math.PI * 1.45), arcMat);
      const f = sampleFrame(this.track.path, a.s);
      pathPos(this.track.path, a.s, a.x, a.y, m.position);
      m.quaternion.copy(pathQuat(f));
      m.rotateX(a.tilt);
      m.rotateZ(0.4);
      this.group.add(m);
    }
  }

  private buildSigns(): void {
    const boards = [
      {
        s: 150,
        side: -1,
        lines: [
          { text: "NONCE // 0000000000000000", size: 28, color: "#fff1d6", weight: 700 },
          { text: "TARGET 0000...  HASH 9f2c41e8", size: 22, color: "#ffb347" },
          { text: "FIND IT BEFORE THE BLOCK CLOSES", size: 20, color: "#7fe7ff" },
        ],
      },
      {
        s: 402,
        side: 1,
        lines: [
          { text: "MEMPOOL CLEARANCE 99.7%", size: 28, color: "#fff1d6", weight: 700 },
          { text: "BLOCK REWARD  3.125 BTC", size: 23, color: "#ffb347" },
          { text: "FEES  +0.041 BTC   //   EPOCH LIVE", size: 21, color: "#93e9ff" },
        ],
      },
      {
        s: 566,
        side: -1,
        lines: [
          { text: "DIFFICULTY ADJUSTMENT", size: 27, color: "#fff1d6", weight: 700 },
          { text: "2016 BLOCKS  //  TARGET 10 MIN", size: 22, color: "#ffb347" },
          { text: "HASH RATE RISING — KEEP MOVING", size: 20, color: "#7fe7ff" },
        ],
      },
      {
        s: 742,
        side: 1,
        lines: [
          { text: "REORG DETECTED // RESYNCING", size: 27, color: "#fff1d6", weight: 700 },
          { text: "UNCONFIRMED STATE IS TEMPORARY", size: 22, color: "#ffb347" },
          { text: "CONFIRM YOUR RUN. SEAL THE BLOCK.", size: 20, color: "#93e9ff" },
        ],
      },
      {
        s: 904,
        side: -1,
        lines: [
          { text: "FINALITY APPROACHING", size: 28, color: "#fff1d6", weight: 700 },
          { text: "BLOCK SEAL AHEAD  //  HOLD THE LINE", size: 22, color: "#ffb347" },
          { text: "NOT YOUR KEYS, NOT YOUR COINS", size: 20, color: "#7fe7ff" },
        ],
      },
    ];
    for (const b of boards) {
      const tex = makeHoloTexture(b.lines);
      const mat = new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        opacity: 0.94,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        fog: false,
      });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(6.6, 2.7), mat);
      const f = sampleFrame(this.track.path, b.s);
      pathPos(this.track.path, b.s, b.side * 9.6, 5.2, mesh.position);
      mesh.quaternion.copy(pathQuat(f));
      mesh.rotateY(b.side * -0.42);
      this.group.add(mesh);
      // support stalk
      const stalk = new THREE.Mesh(
        new THREE.BoxGeometry(0.12, 14, 0.12),
        new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(0.85, 0.32, 0.07), transparent: true, opacity: 0.42 }),
      );
      pathPos(this.track.path, b.s, b.side * 9.6, -1.4, stalk.position);
      stalk.quaternion.copy(pathQuat(f));
      this.group.add(stalk);
    }
  }

  update(elapsed: number, camera: THREE.Camera, boost: number, pulse: number, sNow = 0): void {
    this.bobStart += 0.016;
    this.sky.position.copy(camera.position);
    this.skyMat.uniforms.uTime.value = elapsed;
    this.roadMat.uniforms.uTime.value = elapsed;
    this.roadMat.uniforms.uBoost.value = boost;
    this.roadMat.uniforms.uPulse.value = pulse;
    this.blockMat.uniforms.uTime.value = elapsed;
    if (this.zoneMat) this.zoneMat.uniforms.uTime.value = elapsed;
    // Closing Space walls only exist within ~340 m of the runner (fog range).
    for (const zg of this.zoneGroups) {
      zg.group.visible = sNow > zg.s0 - 340 && sNow < zg.s1 + 2;
    }
    for (const m of this.neonMats) m.uniforms.uTime.value = elapsed;
    for (const h of this.heroMonuments) {
      h.group.position.y = h.baseY + Math.sin(elapsed * 0.35 + h.basePhase) * 0.55;
      for (let i = 0; i < h.rings.length; i++) {
        const r = h.rings[i];
        r.rotation.x += 0.0015 * h.spin * (i + 1);
        r.rotation.y += 0.002 * h.spin * (i + 1);
        r.rotation.z += 0.001 * h.spin;
      }
      for (let i = 0; i < h.floaters.length; i++) {
        const fl = h.floaters[i];
        fl.rotation.x += 0.004;
        fl.rotation.y += 0.006;
        fl.position.y += Math.sin(elapsed * 0.9 + i * 1.7) * 0.004;
      }
    }
    if (this.finishOrbit) this.finishOrbit.rotateZ(0.0022);
    if (this.finishOrbit2) this.finishOrbit2.rotateZ(-0.0016);
    // Finish ring breathes.
    this.finishRingMat.color.setRGB(2.5 + 0.3 * Math.sin(elapsed * 2.4), 1.1 + 0.15 * Math.sin(elapsed * 2.4 + 1), 0.26);
  }

  dispose(): void {
    disposeObject(this.group);
  }
}
