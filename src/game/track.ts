/**
 * Nonce Rush — deterministic track generation ("one block").
 *
 * Pure TypeScript: no Three.js imports, so the same track data drives the
 * browser renderer, the simulation tests and the autopilot benchmark.
 *
 * Protocol 21 layout:
 *   • three sectors, each with a clean Nonce pocket,
 *   • deliberate peak / rest pacing ("breathe" stretches),
 *   • a hidden high-altitude Sidechain shortcut in sector 2,
 *   • three locked Ion Vaults in sector 3 (opened by the Ion Latch earned at the
 *     sector 2 gate), mixed counter-enemy pairs, a closing safe zone and an
 *     Overdrive core.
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
export const TOOL_UNLOCK_S = 680;
export const SHORTCUT_RING_Y = 5.0;
export const MAX_ZONE_STEPS = 5;

export interface ZoneStep {
  s: number;
  halfWidth: number;
}

/** Final-furlong closing safe zone: five announced steps, last 148 m to the seal. */
export const ZONE_STEPS: ZoneStep[] = [
  { s: 860, halfWidth: 4.2 },
  { s: 898, halfWidth: 3.25 },
  { s: 932, halfWidth: 2.3 },
  { s: 962, halfWidth: 1.55 },
  { s: 986, halfWidth: 0.9 },
];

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
  let rx = -tz;
  let ry = 0;
  let rz = tx;
  const rl = Math.hypot(rx, rz) || 1;
  rx /= rl;
  rz /= rl;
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

/* ------------------------------------------------------------- hazards ---- */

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

/** Heavy counter-enemy: a red square bulwark. Immune to Dash and jumping; Pulse (Ranged) breaks it. */
export interface BulwarkEnemy {
  kind: "bulwark";
  id: number;
  s: number;
  lane: Lane;
  x: number;
  sector: number;
}

/** Ranged counter-enemy: a teal diamond spitter. Telegraphs, strikes, recovers. Dash (Fast) closes and breaks it. */
export interface SpitterEnemy {
  kind: "spitter";
  id: number;
  s: number;
  lane: Lane;
  x: number;
  sector: number;
}

/** Fast counter-enemy: a lime arrow zipper. Ignores Dash, flies at the runner; jump (Heavy) to stomp it. */
export interface ZipperEnemy {
  kind: "zipper";
  id: number;
  s: number;
  lane: Lane;
  x: number;
  sector: number;
}

export type EnemyKind = "bulwark" | "spitter" | "zipper";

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

/** High-fee packet: worth 3× a sat, parked next to (or above) a hazard. Risk & Reward. */
export interface FeePacket {
  id: number;
  s: number;
  x: number;
  y: number;
  sector: number;
}

export interface ChestPickup {
  id: number;
  s: number;
  x: number;
  y: number;
  lane: Lane;
  sector: number;
  /** 5% seeded chance; the live game also applies a 30-chest pity timer. */
  jackpot: boolean;
}

export interface VaultPickup {
  id: number;
  s: number;
  x: number;
  y: number;
  lane: Lane;
  sector: number;
}

export interface ShortcutGate {
  /** Entry ring position; requires a double jump (high above the centre lane). */
  s: number;
  x: number;
  y: number;
  /** Safe landing further down the chain. */
  exitS: number;
  warp: number;
}

export interface OverdrivePickup {
  s: number;
  x: number;
  y: number;
  lane: Lane;
}

export interface RestZone {
  s0: number;
  s1: number;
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
  bulwarks: number;
  spitters: number;
  zippers: number;
  chests: number;
  vaults: number;
  rests: number;
  fees: number;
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
  bulwarks: BulwarkEnemy[];
  spitters: SpitterEnemy[];
  zippers: ZipperEnemy[];
  gaps: Gap[];
  boosts: BoostPad[];
  sats: SatPickup[];
  feePackets: FeePacket[];
  nonces: NoncePickup[];
  chests: ChestPickup[];
  vaults: VaultPickup[];
  shortcut: ShortcutGate | null;
  overdrivePickup: OverdrivePickup | null;
  rests: RestZone[];
  zoneSteps: ZoneStep[];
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
  | "wallThenBarrier"
  | "noncePocket"
  | "rest"
  | "breathePower"
  | "shortcutGate"
  | "rpsPair";

/**
 * Peak / rest / special plans per sector. Mandatory anchors (nonce pockets,
 * shortcut, rests, Overdrive, counter-pairs) sit early in each plan so variation
 * in gap widths / rest lengths only ever drops optional tail patterns.
 */
const SECTOR_PLANS: PatternKind[][] = [
  ["lowSingle", "lowDouble", "noncePocket", "gapSingle", "wallSingle", "rest", "sweeper", "slalom2", "wallDouble", "lowSingle"],
  ["wallDouble", "gapSingle", "noncePocket", "shortcutGate", "rest", "staggerLow", "slalom2", "sweeper", "rest", "gapBoost", "wallThenBarrier", "lowDouble"],
  ["noncePocket", "rpsPair", "breathePower", "wallDouble", "rpsPair", "sweeper", "gapSingle", "rpsPair", "lowDouble", "wallThenBarrier"],
];

const CONTENT_START = [78, 350, 690];
const CONTENT_END = [326, 664, 986];
const REST_RANGE: [number, number][] = [
  [13, 16],
  [11, 14],
  [11, 14],
];
const BREATHE_LEN = [26, 26, 30];
const VAULT_SPECS: Array<{ s: number; lane: Lane }> = [
  { s: 734, lane: -1 },
  { s: 800, lane: 0 },
  { s: 864, lane: 1 },
];
const CHEST_PREFERENCES = [116, 288, 394, 524, 804, 918];

class TrackBuilder {
  obstacles: Obstacle[] = [];
  barriers: BarrierObstacle[] = [];
  walls: WallObstacle[] = [];
  sweepers: SweeperObstacle[] = [];
  bulwarks: BulwarkEnemy[] = [];
  spitters: SpitterEnemy[] = [];
  zippers: ZipperEnemy[] = [];
  gaps: Gap[] = [];
  boosts: BoostPad[] = [];
  sats: SatPickup[] = [];
  feePackets: FeePacket[] = [];
  nonces: NoncePickup[] = [];
  chests: ChestPickup[] = [];
  rests: RestZone[] = [];
  pockets: Array<number | null> = [null, null, null];
  shortcut: ShortcutGate | null = null;
  overdrivePickup: OverdrivePickup | null = null;
  /** Shuffled RPS pair order so every track meets all three enemy classes. */
  rpsOrder: Array<[EnemyKind, EnemyKind]> | null = null;
  rpsCount = 0;
  private obstacleId = 1;
  private gapId = 1;
  private boostId = 1;
  private chestId = 1;
  private feeId = 1;
  pickupId = 1;
  private enemyIds: Record<EnemyKind, number> = { bulwark: 1, spitter: 1, zipper: 1 };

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

  addBulwark(s: number, lane: Lane, sector: number): BulwarkEnemy {
    const o: BulwarkEnemy = { kind: "bulwark", id: this.enemyIds.bulwark++, s, lane, x: LANE_X[lane], sector };
    this.bulwarks.push(o);
    return o;
  }

  addSpitter(s: number, lane: Lane, sector: number): SpitterEnemy {
    const o: SpitterEnemy = { kind: "spitter", id: this.enemyIds.spitter++, s, lane, x: LANE_X[lane], sector };
    this.spitters.push(o);
    return o;
  }

  addZipper(s: number, lane: Lane, sector: number): ZipperEnemy {
    const o: ZipperEnemy = { kind: "zipper", id: this.enemyIds.zipper++, s, lane, x: LANE_X[lane], sector };
    this.zippers.push(o);
    return o;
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

  addFee(lane: Lane, s: number, y: number, sector: number): void {
    this.feePackets.push({ id: this.feeId++, s, x: LANE_X[lane], y, sector });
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
      // Risk & Reward: a high-fee packet above the jump arc, right over the barrier.
      b.addFee(lane, s0, 3.65, sector);
      return 12;
    }
    case "lowDouble": {
      const open = rng.pick(LANES);
      const [a, bb] = otherLanes(open);
      b.addBarrier(s0, a, sector);
      b.addBarrier(s0, bb, sector);
      b.addLine(open, s0 - 4.5, 4, 3, sector);
      b.addBarrierArc(a, s0, sector);
      b.addFee(a, s0, 3.65, sector);
      return 12;
    }
    case "wallSingle": {
      const lane = rng.pick(LANES);
      b.addWall(s0, lane, sector);
      const safe = rng.pick(otherLanes(lane));
      b.addLine(safe, s0 - 4.2, 4, 2.8, sector);
      // High-fee packet parked just behind the wall: dash through, or eat the hit first.
      b.addFee(lane, s0 + 2.6, 1.3, sector);
      return 10;
    }
    case "wallDouble": {
      const open = rng.pick(LANES);
      const [a, bb] = otherLanes(open);
      b.addWall(s0, a, sector);
      b.addWall(s0, bb, sector);
      b.addLine(open, s0 - 4.2, 4, 2.8, sector);
      b.addFee(a, s0 + 2.6, 1.3, sector);
      return 10;
    }
    case "slalom2":
    case "slalom3": {
      const gates = kind === "slalom2" ? 2 : 3;
      let prevOpen: Lane | null = null;
      let lastWallLane: Lane = -1;
      let lastGateS = s0;
      for (let i = 0; i < gates; i++) {
        const gateS = s0 + i * 12;
        const options: Lane[] = prevOpen === null ? LANES : LANES.filter((l: Lane) => l !== prevOpen);
        const open: Lane = rng.pick(options);
        const [a, bb] = otherLanes(open);
        b.addWall(gateS, a, sector);
        b.addWall(gateS, bb, sector);
        b.addLine(open, gateS - 3.2, 3, 3.2, sector);
        lastWallLane = a;
        lastGateS = gateS;
        prevOpen = open;
      }
      b.addFee(lastWallLane, lastGateS + 2.6, 1.3, sector);
      return (gates - 1) * 12 + 9;
    }
    case "gapSingle": {
      const lane = rng.pick(LANES);
      const width = sector === 0 ? rng.range(5.4, 6.6) : sector === 1 ? rng.range(6.6, 8.0) : rng.range(7.5, 9.2);
      const gs = s0 + 6;
      const gap = b.addGap(gs, width, sector);
      b.addGapArc(lane, gap.s, gap.end, sector);
      b.addFee(lane, gap.s + width * 0.5, 3.65, sector);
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
      b.addFee(lane, gap.s + width * 0.5, 3.65, sector);
      return 16 + width + 8;
    }
    case "sweeper": {
      const sw = s0 + 5;
      b.addSweeper(sw, sector);
      b.addLine(0, s0 - 1.5, 4, 3, sector);
      b.addFee(0, sw + 0.5, 3.25, sector);
      return 12;
    }
    case "staggerLow": {
      const a = rng.pick(LANES);
      const bb = rng.pick(LANES.filter((l) => l !== a));
      const free = LANES.find((l) => l !== a && l !== bb) as Lane;
      b.addBarrier(s0, a, sector);
      b.addBarrier(s0 + 11, bb, sector);
      b.addLine(free, s0 - 3.4, 6, 2.9, sector);
      b.addFee(bb, s0 + 11, 3.65, sector);
      return 20;
    }
    case "wallThenBarrier": {
      const open = rng.pick(LANES);
      const [a, bb] = otherLanes(open);
      b.addWall(s0, a, sector);
      b.addWall(s0, bb, sector);
      b.addLine(open, s0 - 4.2, 3, 2.5, sector);
      b.addFee(a, s0 + 2.6, 1.3, sector);
      b.addBarrier(s0 + 13, open, sector);
      b.addBarrierArc(open, s0 + 13, sector);
      b.addFee(open, s0 + 13, 3.65, sector);
      return 24;
    }
    case "noncePocket": {
      // A clean safe pocket reserved for this sector's Nonce. The Nonce itself is placed later.
      b.pockets[sector] = s0 + 12;
      return 24;
    }
    case "rest": {
      const len = BREATHE_LEN[sector];
      const lane = rng.pick(LANES);
      b.addLine(lane, s0 + 5, 5, 3.6, sector);
      b.rests.push({ s0, s1: s0 + len, sector });
      return len;
    }
    case "breathePower": {
      // A calm stretch with a line of sats and the rare Overdrive core at its heart.
      const lane = rng.pick(LANES);
      b.addLine(lane, s0 + 4, 6, 3.2, sector);
      b.overdrivePickup = { s: s0 + 15, x: LANE_X[lane], y: 1.45, lane };
      b.rests.push({ s0, s1: s0 + 30, sector });
      return 30;
    }
    case "shortcutGate": {
      // Boost pad + high centre ring. A single jump peaks at 2.16 m; the ring needs a double jump.
      b.addBoost(s0 + 2, 0, sector);
      b.addLine(0, s0 + 4.5, 4, 2.2, sector);
      b.shortcut = { s: s0 + 14, x: 0, y: SHORTCUT_RING_Y, exitS: 0, warp: 0 };
      return 30;
    }
    case "rpsPair": {
      // Mixed pair with one free lane. The three pairs rotate through all three RPS match-ups
      // (Bulwark+Spitter, Spitter+Zipper, Bulwark+Zipper) so every block fields all three classes.
      const free = rng.pick(LANES);
      const pairLanes = otherLanes(free);
      if (!b.rpsOrder) {
        b.rpsOrder = rng.shuffle<[EnemyKind, EnemyKind]>([
          ["bulwark", "spitter"],
          ["spitter", "zipper"],
          ["bulwark", "zipper"],
        ]);
      }
      const kinds = b.rpsOrder[b.rpsCount % b.rpsOrder.length];
      b.rpsCount += 1;
      const swap = rng.next() < 0.5;
      for (let i = 0; i < 2; i++) {
        const lane = pairLanes[i];
        const kind = swap ? kinds[1 - i] : kinds[i];
        if (kind === "bulwark") b.addBulwark(s0, lane, sector);
        else if (kind === "spitter") b.addSpitter(s0, lane, sector);
        else b.addZipper(s0, lane, sector);
      }
      b.addLine(free, s0 - 3.6, 4, 2.8, sector);
      return 18;
    }
  }
}

function buildContent(b: TrackBuilder, rng: Rng): void {
  for (let sector = 0; sector < 3; sector++) {
    let cursor = CONTENT_START[sector];
    const end = CONTENT_END[sector];
    const plan = SECTOR_PLANS[sector];
    for (const kind of plan) {
      const snapshot = {
        obstacles: b.obstacles.length,
        barriers: b.barriers.length,
        walls: b.walls.length,
        sweepers: b.sweepers.length,
        bulwarks: b.bulwarks.length,
        spitters: b.spitters.length,
        zippers: b.zippers.length,
        gaps: b.gaps.length,
        boosts: b.boosts.length,
        sats: b.sats.length,
        fees: b.feePackets.length,
        rests: b.rests.length,
        shortcut: b.shortcut,
        overdrivePickup: b.overdrivePickup,
        pockets: [...b.pockets],
      };
      const span = addPattern(b, rng, kind, cursor, sector);
      if (cursor + span > end) {
        b.shortcut = snapshot.shortcut;
        b.overdrivePickup = snapshot.overdrivePickup;
        b.pockets = snapshot.pockets;
        b.obstacles.length = snapshot.obstacles;
        b.barriers.length = snapshot.barriers;
        b.walls.length = snapshot.walls;
        b.sweepers.length = snapshot.sweepers;
        b.bulwarks.length = snapshot.bulwarks;
        b.spitters.length = snapshot.spitters;
        b.zippers.length = snapshot.zippers;
        b.gaps.length = snapshot.gaps;
        b.boosts.length = snapshot.boosts;
        b.sats.length = snapshot.sats;
        b.feePackets.length = snapshot.fees;
        b.rests.length = snapshot.rests;
        break;
      }
      const rest = rng.range(REST_RANGE[sector][0], REST_RANGE[sector][1]);
      cursor += span + rest;
    }
  }
}

/** Attach the three Nonces in their reserved clean pockets. */
function placeNonces(b: TrackBuilder, rng: Rng): void {
  for (let sector = 0; sector < 3; sector++) {
    const mid = (CONTENT_START[sector] + CONTENT_END[sector]) / 2;
    const s = b.pockets[sector] ?? mid;
    const lane = rng.pick([-1, 0, 1] as Lane[]);
    const x = LANE_X[lane];
    // Clear any pickup sitting in the Nonce spot; add a readable lead-in trail.
    b.sats = b.sats.filter((sat) => !(Math.abs(sat.s - s) < 2.6 && sat.x === x));
    for (const ds of [-5.4, -3.4]) {
      b.sats.push({ id: b.pickupId++, s: s + ds, x, y: 1.1, sector });
    }
    b.nonces.push({ id: sector, s, x, y: 1.45, lane, sector });
  }
  b.nonces.sort((a, c) => a.s - c.s);
}

function clearOfHazards(b: TrackBuilder, s: number, margin: number): boolean {
  for (const g of b.gaps) {
    if (s > g.s - margin - 3 && s < g.end + margin + 3) return false;
  }
  for (const o of b.obstacles) {
    if (Math.abs(o.s - s) < margin) return false;
  }
  for (const e of b.bulwarks) if (Math.abs(e.s - s) < margin + 2) return false;
  for (const e of b.spitters) if (Math.abs(e.s - s) < margin + 2) return false;
  for (const e of b.zippers) if (Math.abs(e.s - s) < margin + 2) return false;
  for (const pad of b.boosts) if (Math.abs(pad.s - s) < margin - 1) return false;
  if (b.shortcut && (Math.abs(b.shortcut.s - s) < margin + 2)) return false;
  if (b.overdrivePickup && Math.abs(b.overdrivePickup.s - s) < margin) return false;
  return true;
}

/** Five chests, near the preferred beats, always in clean rest pockets. */
function placeChests(b: TrackBuilder, rng: Rng): void {
  for (const pref of CHEST_PREFERENCES) {
    let chosen: number | null = null;
    const offsets: number[] = [0];
    for (let d = 4; d <= 90; d += 4) offsets.push(d, -d);
    for (const off of offsets) {
      const s = pref + off;
      if (s < 76 || s > 978) continue;
      if (!clearOfHazards(b, s, 8)) continue;
      let clash = false;
      for (const n of b.nonces) if (Math.abs(n.s - s) < 9) clash = true;
      for (const c of b.chests) if (Math.abs(c.s - s) < 12) clash = true;
      if (clash) continue;
      chosen = s;
      break;
    }
    if (chosen === null) continue;
    const sector = chosen < SECTORS[1].start ? 0 : chosen < SECTORS[2].start ? 1 : 2;
    const lane = rng.pick([-1, 0, 1] as Lane[]);
    b.chests.push({
      id: b.chests.length,
      s: chosen,
      x: LANE_X[lane],
      y: 1.25,
      lane,
      sector,
      // seeded 5% jackpot chance; the live game layers a 30-chest pity guarantee on top
      jackpot: rng.chance(0.05),
    });
  }
  b.chests.sort((a, c) => a.s - c.s);
  b.chests.forEach((c, i) => (c.id = i));
}

/** Pick a safe landing point 104–150 m past the shortcut entry, before the sector 2 gate. */
function finalizeShortcut(b: TrackBuilder): void {
  const sc = b.shortcut;
  if (!sc) return;
  const minExit = sc.s + 104;
  const maxExit = Math.min(sc.s + 160, 672);
  let chosen: number | null = null;
  for (let cand = Math.ceil(minExit / 2) * 2; cand <= maxExit; cand += 2) {
    if (clearOfHazards(b, cand, 7)) {
      // Don't land inside a Nonce/chest pickup or rest-edge ambiguity.
      let pickupClash = false;
      for (const c of b.chests) if (Math.abs(c.s - cand) < 3) pickupClash = true;
      if (!pickupClash) {
        chosen = cand;
        break;
      }
    }
  }
  // Fallback: 104 m ahead, clamped before the gate. Layouts always have rest gaps before the sector end.
  if (chosen === null) chosen = Math.min(minExit, 670);
  sc.exitS = chosen;
  sc.warp = chosen - sc.s;
}

function roundHalf(v: number): number {
  return Math.round(v * 2) / 2;
}

function computePar(path: PathParams, finishS: number): number {
  void path;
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
  finalizeShortcut(builder);
  placeNonces(builder, rng);
  placeChests(builder, rng);

  // Ion Vaults: visible locked cages above the sector 3 lanes; the Ion Latch (earned at s=680) latches them.
  const vaults: VaultPickup[] = VAULT_SPECS.map((v, i) => ({
    id: i,
    s: v.s,
    lane: v.lane,
    x: LANE_X[v.lane],
    y: 5.0,
    sector: 2,
  }));

  builder.rests.sort((a, c) => a.s0 - c.s0);

  const parTime = computePar(path, FINISH_S);
  const targetSplits = [parTime * (SECTOR_BOUNDS[1] / FINISH_S), parTime * (SECTOR_BOUNDS[2] / FINISH_S)];

  const stats: TrackStats = {
    barriers: builder.barriers.length,
    walls: builder.walls.length,
    sweepers: builder.sweepers.length,
    gaps: builder.gaps.length,
    boosts: builder.boosts.length,
    sats: builder.sats.length,
    nonces: builder.nonces.length,
    bulwarks: builder.bulwarks.length,
    spitters: builder.spitters.length,
    zippers: builder.zippers.length,
    chests: builder.chests.length,
    vaults: vaults.length,
    rests: builder.rests.length,
    fees: builder.feePackets.length,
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
    bulwarks: builder.bulwarks,
    spitters: builder.spitters,
    zippers: builder.zippers,
    gaps: builder.gaps,
    boosts: builder.boosts,
    sats: builder.sats,
    feePackets: builder.feePackets,
    nonces: builder.nonces,
    chests: builder.chests,
    vaults,
    shortcut: builder.shortcut,
    overdrivePickup: builder.overdrivePickup,
    rests: builder.rests,
    zoneSteps: ZONE_STEPS,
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

/** Current closing-zone step index (0 before the zone starts, 1..5 inside), and its safe half-width. */
export function zoneAt(zoneSteps: ZoneStep[], s: number): { index: number; halfWidth: number; nextS: number | null } {
  let index = 0;
  let halfWidth = ROAD_HALF_WIDTH;
  let nextS: number | null = null;
  for (let i = 0; i < zoneSteps.length; i++) {
    if (s >= zoneSteps[i].s) {
      index = i + 1;
      halfWidth = zoneSteps[i].halfWidth;
    } else {
      nextS = zoneSteps[i].s;
      break;
    }
  }
  return { index, halfWidth, nextS };
}

/** Whether a lateral position is safely inside the closing zone at s. */
export function isInsideZone(zoneSteps: ZoneStep[], s: number, x: number): boolean {
  const z = zoneAt(zoneSteps, s);
  if (z.index === 0) return true;
  return Math.abs(x) <= z.halfWidth + 0.25;
}

export function isInRest(rests: RestZone[], s: number): boolean {
  for (const r of rests) if (s >= r.s0 && s < r.s1) return true;
  return false;
}
