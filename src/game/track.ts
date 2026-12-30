/**
 * Nonce Rush — deterministic track generation ("one block").
 *
 * Pure TypeScript: no Three.js imports, so the same track data drives the
 * browser renderer, the simulation tests and the autopilot benchmark.
 */
import { Rng, hashString, smoothstep } from "./rng";
import { dailySeedString, epochDay, formatDateLabel, seedLabelFromInput, utcDateKey } from "./format";

export type Lane = -1 | 0 | 1;
export type TrackMode = "daily" | "free" | "showcase" | "custom";

export const LANE_WIDTH = 2.45;
export const LANE_X: Record<Lane, number> = { [-1]: -LANE_WIDTH, [0]: 0, [1]: LANE_WIDTH } as Record<Lane, number>;
export const ROAD_HALF_WIDTH = 4.85;
export const TRACK_LENGTH = 1020;
export const FINISH_S = 1008;
export const SECTOR_BOUNDS = [0, 340, 680, FINISH_S] as const;
export const BASE_SPEEDS = [23.0, 24.4, 25.8] as const;

export interface SectorDef {
  index: number;
  id: string;
  name: string;
  start: number;
  end: number;
  color: string;
}

export const SECTORS: SectorDef[] = [
  { index: 0, id: "01", name: "MEMPOOL", start: 0, end: 340, color: "#ff9a2e" },
  { index: 1, id: "02", name: "HASHRATE", start: 340, end: 680, color: "#ffb55c" },
  { index: 2, id: "03", name: "GENESIS", start: 680, end: FINISH_S, color: "#ffd37a" },
];

export interface PathParams {
  length: number;
  amp1: number;
  amp2: number;
  freq1: number;
  freq2: number;
  phase1: number;
  phase2: number;
  yAmp1: number;
  yAmp2: number;
  yFreq1: number;
  yFreq2: number;
  yPhase1: number;
  yPhase2: number;
}

export interface PathSample {
  x: number;
  y: number;
  z: number;
}

/** Sample the track centreline. s runs from 0 to beyond the finish (metres); z = -s. */
export function samplePath(p: PathParams, s: number): PathSample {
  const env = smoothstep(42, 185, s);
  const x = env * (p.amp1 * Math.sin(s * p.freq1 + p.phase1) + p.amp2 * Math.sin(s * p.freq2 + p.phase2));
  const y = env * (p.yAmp1 * Math.sin(s * p.yFreq1 + p.yPhase1) + p.yAmp2 * Math.sin(s * p.yFreq2 + p.yPhase2));
  return { x, y, z: -s };
}

/** Full oriented frame on the chain. right is horizontal; up is perpendicular to the slope. */
export interface TrackFrame extends PathSample {
  tx: number;
  ty: number;
  tz: number;
  rx: number;
  ry: number;
  rz: number;
  ux: number;
  uy: number;
  uz: number;
}

export function sampleFrame(p: PathParams, s: number): TrackFrame {
  const c = samplePath(p, s);
  const ahead = samplePath(p, s + 0.6);
  const behind = samplePath(p, s - 0.6);
  let tx = ahead.x - behind.x;
  let ty = ahead.y - behind.y;
  let tz = ahead.z - behind.z;
  const tl = Math.hypot(tx, ty, tz) || 1;
  tx /= tl;
  ty /= tl;
  tz /= tl;
  // right = normalize(cross(T, worldUp)) -> horizontal, points to +X when T = -Z
  let rx = -tz;
  let ry = 0;
  let rz = tx;
  const rl = Math.hypot(rx, rz) || 1;
  rx /= rl;
  rz /= rl;
  // up = cross(right, T)
  const ux = ry * tz - rz * ty;
  const uy = rz * tx - rx * tz;
  const uz = rx * ty - ry * tx;
  return { ...c, tx, ty, tz, rx, ry, rz, ux, uy, uz };
}

export interface FramePoint {
  x: number;
  y: number;
  z: number;
}

/** World position for track-space (s, lateral x, height y). */
export function framePoint(p: PathParams, s: number, x = 0, y = 0, frame?: TrackFrame): FramePoint {
  const f = frame ?? sampleFrame(p, s);
  return {
    x: f.x + f.rx * x + f.ux * y,
    y: f.y + f.ry * x + f.uy * y,
    z: f.z + f.rz * x + f.uz * y,
  };
}

export interface BarrierObstacle {
  kind: "barrier";
  id: number;
  s: number;
  x: number;
  lane: Lane;
  sector: number;
}

export interface WallObstacle {
  kind: "wall";
  id: number;
  s: number;
  x: number;
  lane: Lane;
  sector: number;
}

export interface SweeperObstacle {
  kind: "sweeper";
  id: number;
  s: number;
  phase: number;
  angularSpeed: number;
  amplitude: number;
  sector: number;
}

export type Obstacle = BarrierObstacle | WallObstacle | SweeperObstacle;

export interface BoostPad {
  id: number;
  s: number;
  x: number;
  lane: Lane;
  sector: number;
}

export interface SatPickup {
  id: number;
  s: number;
  x: number;
  y: number;
  sector: number;
}

export interface NoncePickup {
  id: number;
  s: number;
  x: number;
  y: number;
  lane: Lane;
  sector: number;
}

export interface Gap {
  id: number;
  s: number;
  end: number;
  width: number;
  sector: number;
}

export interface TrackStats {
  barriers: number;
  walls: number;
  sweepers: number;
  gaps: number;
  boosts: number;
  sats: number;
  nonces: number;
}

export interface TrackData {
  mode: TrackMode;
  seedString: string;
  seedU32: number;
  label: string;
  dateLabel: string;
  dateKey: string;
  dayNumber: number;
  length: number;
  finishS: number;
  parTime: number;
  targetSplits: number[];
  sectors: SectorDef[];
  path: PathParams;
  obstacles: Obstacle[];
  barriers: BarrierObstacle[];
  walls: WallObstacle[];
  sweepers: SweeperObstacle[];
  gaps: Gap[];
  boosts: BoostPad[];
  sats: SatPickup[];
  nonces: NoncePickup[];
  stats: TrackStats;
}

export interface GenerateTrackOptions {
  mode?: TrackMode;
  seed?: string;
  date?: Date;
}

/** Build the path shape from a seeded RNG. */
function makePathParams(rng: Rng, length: number): PathParams {
  return {
    length,
    amp1: rng.range(11.5, 15.5) * (rng.chance(0.5) ? 1 : -1),
    amp2: rng.range(3.2, 5.4) * (rng.chance(0.5) ? 1 : -1),
    freq1: (Math.PI * 2) / rng.range(390, 470),
    freq2: (Math.PI * 2) / rng.range(150, 205),
    phase1: rng.range(0, Math.PI * 2),
    phase2: rng.range(0, Math.PI * 2),
    yAmp1: rng.range(2.2, 3.6) * (rng.chance(0.5) ? 1 : -1),
    yAmp2: rng.range(0.7, 1.4) * (rng.chance(0.5) ? 1 : -1),
    yFreq1: (Math.PI * 2) / rng.range(230, 300),
    yFreq2: (Math.PI * 2) / rng.range(95, 135),
    yPhase1: rng.range(0, Math.PI * 2),
    yPhase2: rng.range(0, Math.PI * 2),
  };
}

type PatternKind =
  | "lowSingle"
  | "lowDouble"
  | "wallSingle"
  | "wallDouble"
  | "slalom2"
  | "slalom3"
  | "gapSingle"
  | "gapBoost"
  | "sweeper"
  | "staggerLow"
  | "wallThenBarrier";

/**
 * Hand-ordered pattern plans per sector. Each pattern owns a window of s-space;
 * randomness chooses lanes, widths and rest lengths, never whether a gate is fair.
 */
const SECTOR_PLANS: PatternKind[][] = [
  ["lowSingle", "lowDouble", "gapSingle", "wallSingle", "sweeper", "slalom2", "wallDouble", "lowSingle"],
  ["wallDouble", "gapSingle", "staggerLow", "slalom2", "sweeper", "gapBoost", "wallThenBarrier", "lowDouble", "wallSingle", "staggerLow"],
  ["slalom3", "wallDouble", "sweeper", "gapSingle", "staggerLow", "gapBoost", "wallThenBarrier", "lowDouble", "sweeper", "gapSingle"],
];

const CONTENT_START = [78, 350, 690];
const CONTENT_END = [326, 664, 986];
const REST_RANGE: [number, number][] = [
  [15, 18],
  [13, 16],
  [12, 15],
];

class TrackBuilder {
  obstacles: Obstacle[] = [];
  barriers: BarrierObstacle[] = [];
  walls: WallObstacle[] = [];
  sweepers: SweeperObstacle[] = [];
  gaps: Gap[] = [];
  boosts: BoostPad[] = [];
  sats: SatPickup[] = [];
  nonces: NoncePickup[] = [];
  private obstacleId = 1;
  private gapId = 1;
  private boostId = 1;
  pickupId = 1;

  constructor(private rng: Rng) {}

  addBarrier(s: number, lane: Lane, sector: number): void {
    const o: BarrierObstacle = { kind: "barrier", id: this.obstacleId++, s, x: LANE_X[lane], lane, sector };
    this.barriers.push(o);
    this.obstacles.push(o);
  }

  addWall(s: number, lane: Lane, sector: number): void {
    const o: WallObstacle = { kind: "wall", id: this.obstacleId++, s, x: LANE_X[lane], lane, sector };
    this.walls.push(o);
    this.obstacles.push(o);
  }

  addSweeper(s: number, sector: number): void {
    const angularSpeed = sector === 0 ? 1.28 : sector === 1 ? 1.58 : 1.85;
    const o: SweeperObstacle = {
      kind: "sweeper",
      id: this.obstacleId++,
      s,
      phase: this.rng.range(0, Math.PI * 2),
      angularSpeed,
      amplitude: 2.35,
      sector,
    };
    this.sweepers.push(o);
    this.obstacles.push(o);
  }

  addGap(s: number, width: number, sector: number): Gap {
    const g: Gap = { id: this.gapId++, s, end: s + width, width, sector };
    this.gaps.push(g);
    return g;
  }

  addBoost(s: number, lane: Lane, sector: number): void {
    this.boosts.push({ id: this.boostId++, s, lane, x: LANE_X[lane], sector });
  }

  addSat(s: number, lane: Lane, y: number, sector: number): void {
    this.sats.push({ id: this.pickupId++, s, x: LANE_X[lane], y, sector });
  }

  addLine(lane: Lane, sStart: number, count: number, spacing: number, sector: number, y = 1.1): void {
    for (let i = 0; i < count; i++) this.addSat(sStart + i * spacing, lane, y, sector);
  }

  addBarrierArc(lane: Lane, centerS: number, sector: number, peak = 3.1, halfSpan = 5.2, count = 5): void {
    for (let i = 0; i < count; i++) {
      const t = i / (count - 1);
      const offset = (t * 2 - 1) * halfSpan;
      const height = 1.1 + (peak - 1.1) * Math.sin(t * Math.PI);
      this.addSat(centerS + offset, lane, height, sector);
    }
  }

  addGapArc(lane: Lane, gapStart: number, gapEnd: number, sector: number): void {
    const mid = (gapStart + gapEnd) / 2;
    this.addSat(gapStart - 5.2, lane, 1.1, sector);
    this.addSat(gapStart - 2.5, lane, 1.75, sector);
    this.addSat(mid, lane, 3.1, sector);
    this.addSat(gapEnd + 2.5, lane, 1.75, sector);
    this.addSat(gapEnd + 5.2, lane, 1.1, sector);
  }
}

function otherLanes(open: Lane): [Lane, Lane] {
  return ([-1, 0, 1] as Lane[]).filter((l) => l !== open) as [Lane, Lane];
}

/** Add one pattern at s0; returns the span (metres) the pattern occupies. */
function addPattern(b: TrackBuilder, rng: Rng, kind: PatternKind, s0: number, sector: number): number {
  const LANES: Lane[] = [-1, 0, 1];
  switch (kind) {
    case "lowSingle": {
      const lane = rng.pick(LANES);
      b.addBarrier(s0, lane, sector);
      b.addBarrierArc(lane, s0, sector);
      return 12;
    }
    case "lowDouble": {
      const open = rng.pick(LANES);
      const [a, bb] = otherLanes(open);
      b.addBarrier(s0, a, sector);
      b.addBarrier(s0, bb, sector);
      b.addLine(open, s0 - 4.5, 4, 3, sector);
      if (rng.chance(0.65)) b.addBarrierArc(rng.pick([a, bb]), s0, sector);
      return 12;
    }
    case "wallSingle": {
      const lane = rng.pick(LANES);
      b.addWall(s0, lane, sector);
      const safe = rng.pick(otherLanes(lane));
      b.addLine(safe, s0 - 4.2, 4, 2.8, sector);
      return 10;
    }
    case "wallDouble": {
      const open = rng.pick(LANES);
      const [a, bb] = otherLanes(open);
      b.addWall(s0, a, sector);
      b.addWall(s0, bb, sector);
      b.addLine(open, s0 - 4.2, 4, 2.8, sector);
      return 10;
    }
    case "slalom2":
    case "slalom3": {
      const gates = kind === "slalom2" ? 2 : 3;
      let prevOpen: Lane | null = null;
      for (let i = 0; i < gates; i++) {
        const gateS = s0 + i * 12;
        const options: Lane[] = prevOpen === null ? LANES : LANES.filter((l: Lane) => l !== prevOpen);
        const open: Lane = rng.pick(options);
        const [a, bb] = otherLanes(open);
        b.addWall(gateS, a, sector);
        b.addWall(gateS, bb, sector);
        b.addLine(open, gateS - 3.2, 3, 3.2, sector);
        prevOpen = open;
      }
      return (gates - 1) * 12 + 9;
    }
    case "gapSingle": {
      const lane = rng.pick(LANES);
      const width = sector === 0 ? rng.range(5.4, 6.6) : sector === 1 ? rng.range(6.6, 8.0) : rng.range(7.5, 9.2);
      const gs = s0 + 6;
      const gap = b.addGap(gs, width, sector);
      b.addGapArc(lane, gap.s, gap.end, sector);
      return 6 + width + 8;
    }
    case "gapBoost": {
      const lane = rng.pick(LANES);
      b.addBoost(s0 + 2, lane, sector);
      b.addLine(lane, s0 + 4.5, 4, 2.7, sector);
      const width = sector === 1 ? rng.range(7.4, 8.4) : rng.range(8.0, 9.1);
      const gs = s0 + 16;
      const gap = b.addGap(gs, width, sector);
      b.addGapArc(lane, gap.s, gap.end, sector);
      return 16 + width + 8;
    }
    case "sweeper": {
      const sw = s0 + 5;
      b.addSweeper(sw, sector);
      b.addLine(0, s0 - 1.5, 4, 3, sector);
      return 12;
    }
    case "staggerLow": {
      const a = rng.pick(LANES);
      const bb = rng.pick(LANES.filter((l) => l !== a));
      const free = LANES.find((l) => l !== a && l !== bb) as Lane;
      b.addBarrier(s0, a, sector);
      b.addBarrier(s0 + 11, bb, sector);
      b.addLine(free, s0 - 3.4, 6, 2.9, sector);
      return 20;
    }
    case "wallThenBarrier": {
      const open = rng.pick(LANES);
      const [a, bb] = otherLanes(open);
      b.addWall(s0, a, sector);
      b.addWall(s0, bb, sector);
      b.addLine(open, s0 - 4.2, 3, 2.5, sector);
      b.addBarrier(s0 + 13, open, sector);
      b.addBarrierArc(open, s0 + 13, sector);
      return 24;
    }
  }
}

function buildContent(b: TrackBuilder, rng: Rng): void {
  for (let sector = 0; sector < 3; sector++) {
    let cursor = CONTENT_START[sector];
    const end = CONTENT_END[sector];
    const plan = SECTOR_PLANS[sector];
    for (const kind of plan) {
      // Probe pattern span first (span does not depend on RNG for most patterns, but gap widths do),
      // so temporarily record the lists and roll back if it would overrun the sector.
      const snapshot = {
        obstacles: b.obstacles.length,
        barriers: b.barriers.length,
        walls: b.walls.length,
        sweepers: b.sweepers.length,
        gaps: b.gaps.length,
        boosts: b.boosts.length,
        sats: b.sats.length,
      };
      // Keep RNG stable: patterns only consume RNG while being built; if one overruns we stop entirely,
      // so the remaining plan is never built.
      const span = addPattern(b, rng, kind, cursor, sector);
      if (cursor + span > end) {
        b.obstacles.length = snapshot.obstacles;
        b.barriers.length = snapshot.barriers;
        b.walls.length = snapshot.walls;
        b.sweepers.length = snapshot.sweepers;
        b.gaps.length = snapshot.gaps;
        b.boosts.length = snapshot.boosts;
        b.sats.length = snapshot.sats;
        break;
      }
      const rest = rng.range(REST_RANGE[sector][0], REST_RANGE[sector][1]);
      cursor += span + rest;
    }
  }
}

/** Attach the three Nonces in safe rest pockets, one per sector, with a small sat trail. */
function placeNonces(b: TrackBuilder, rng: Rng): void {
  for (let sector = 0; sector < 3; sector++) {
    const mid = (CONTENT_START[sector] + CONTENT_END[sector]) / 2;
    const lo = CONTENT_START[sector] + 14;
    const hi = CONTENT_END[sector] - 14;
    let chosen: number | null = null;
    const offsets = [0];
    for (let d = 5; d <= 120; d += 5) offsets.push(d, -d);
    for (const off of offsets) {
      const s = mid + off;
      if (s < lo || s > hi) continue;
      let ok = true;
      for (const g of b.gaps) {
        if (s > g.s - 7 && s < g.end + 7) ok = false;
      }
      for (const o of b.obstacles) {
        if (Math.abs(o.s - s) < 7.5) ok = false;
      }
      for (const pad of b.boosts) {
        if (Math.abs(pad.s - s) < 6) ok = false;
      }
      for (const n of b.nonces) {
        if (Math.abs(n.s - s) < 10) ok = false;
      }
      // Keep a clean pocket, not right on top of an existing sat.
      for (const sat of b.sats) {
        if (Math.abs(sat.s - s) < 1.8 && Math.abs(sat.y - 1.45) < 0.8) ok = false;
      }
      if (ok) {
        chosen = s;
        break;
      }
    }
    if (chosen === null) chosen = mid;
    const lane = rng.pick([-1, 0, 1] as Lane[]);
    const x = LANE_X[lane];
    // Clear any sats sitting in the nonce pickup spot; add a short, readable lead-in.
    b.sats = b.sats.filter((sat) => !(Math.abs(sat.s - chosen!) < 2.4 && sat.x === x));
    for (const ds of [-5.4, -3.4]) {
      b.sats.push({ id: b.pickupId++, s: chosen + ds, x, y: 1.1, sector });
    }
    b.nonces.push({ id: sector, s: chosen, x, y: 1.45, lane, sector });
  }
  b.nonces.sort((a, c) => a.s - c.s);
}

function roundHalf(v: number): number {
  return Math.round(v * 2) / 2;
}

function computePar(path: PathParams, finishS: number): number {
  // Pure speed baseline + one second for launch ramp, plus a 1.2 s target cushion.
  // Boosts and dashes make the target beatable; the target still requires clean lines.
  const d0 = SECTORS[0].end;
  const d1 = SECTORS[1].end - SECTORS[0].end;
  const d2 = finishS - SECTORS[1].end;
  const raw = d0 / BASE_SPEEDS[0] + d1 / BASE_SPEEDS[1] + d2 / BASE_SPEEDS[2];
  return roundHalf(raw + 1.0 + 1.2);
}

export function generateTrack(options: GenerateTrackOptions = {}): TrackData {
  const mode = options.mode ?? "daily";
  const date = options.date ?? new Date();
  let seedString: string;
  let label: string;

  if (mode === "daily") {
    seedString = dailySeedString(date);
    label = `EPOCH-${epochDay(date)}`;
  } else if (mode === "showcase") {
    seedString = options.seed ?? "nonce-rush-showcase-21";
    label = "GENESIS-000";
  } else if (mode === "free" && !options.seed) {
    const rng = new Rng(Math.floor(Math.random() * 0xffffffff));
    label = "NR-" + rng.label().slice(0, 4) + "-" + rng.label().slice(5);
    seedString = label;
  } else {
    seedString = options.seed ?? "CUSTOM";
    const dailyPrefix = "nonce-rush-daily-v1:";
    if (seedString.startsWith(dailyPrefix)) {
      label = "DAILY-" + seedString.slice(dailyPrefix.length).replace(/-/g, "");
    } else {
      label = seedLabelFromInput(seedString);
    }
  }

  const seedU32 = hashString(seedString);
  const rng = new Rng(seedU32);
  const path = makePathParams(rng, TRACK_LENGTH);

  const builder = new TrackBuilder(rng);
  buildContent(builder, rng);
  placeNonces(builder, rng);

  const parTime = computePar(path, FINISH_S);
  const targetSplits = [
    parTime * (SECTOR_BOUNDS[1] / FINISH_S),
    parTime * (SECTOR_BOUNDS[2] / FINISH_S),
  ];

  const stats: TrackStats = {
    barriers: builder.barriers.length,
    walls: builder.walls.length,
    sweepers: builder.sweepers.length,
    gaps: builder.gaps.length,
    boosts: builder.boosts.length,
    sats: builder.sats.length,
    nonces: builder.nonces.length,
  };

  return {
    mode,
    seedString,
    seedU32,
    label,
    dateLabel: formatDateLabel(date),
    dateKey: utcDateKey(date),
    dayNumber: epochDay(date),
    length: TRACK_LENGTH,
    finishS: FINISH_S,
    parTime,
    targetSplits,
    sectors: SECTORS,
    path,
    obstacles: builder.obstacles,
    barriers: builder.barriers,
    walls: builder.walls,
    sweepers: builder.sweepers,
    gaps: builder.gaps,
    boosts: builder.boosts,
    sats: builder.sats,
    nonces: builder.nonces,
    stats,
  };
}

export function generateDailyTrack(date = new Date()): TrackData {
  return generateTrack({ mode: "daily", date });
}

export function generateShowcaseTrack(): TrackData {
  return generateTrack({ mode: "showcase" });
}

export function generateFreeTrack(seed?: string): TrackData {
  return generateTrack({ mode: seed ? "custom" : "free", seed });
}

/** Track-local helpers for camera and mesh placement. */
export function sectorAt(s: number): SectorDef {
  if (s < SECTORS[1].start) return SECTORS[0];
  if (s < SECTORS[2].start) return SECTORS[1];
  return SECTORS[2];
}

export function sweeperX(sw: SweeperObstacle, time: number): number {
  return Math.sin(time * sw.angularSpeed + sw.phase) * sw.amplitude;
}

export function isOverGap(gaps: Gap[], s: number): boolean {
  for (const g of gaps) if (s > g.s && s < g.end) return true;
  return false;
}
