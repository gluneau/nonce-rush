/** Local persistence: settings, run history, local leaderboards + benchmark ghosts. */
import { Rng } from "./rng";
import type { GradeKey } from "./format";
import type { TrackData, TrackMode } from "./track";

export type QualitySetting = "auto" | "low" | "medium" | "high";

export interface Settings {
  quality: QualitySetting;
  music: number;
  sfx: number;
  screenShake: boolean;
  haptics: boolean;
  reducedMotion: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  quality: "auto",
  music: 0.72,
  sfx: 0.85,
  screenShake: true,
  haptics: true,
  reducedMotion: false,
};

export interface RunRecord {
  id: string;
  name: string;
  time: number;
  nonces: number;
  sats: number;
  score: number;
  reorgs: number;
  mode: TrackMode;
  seedString: string;
  seedLabel: string;
  parTime: number;
  par: number; // alias kept for convenience in older stored records
  dateKey: string;
  timestamp: number;
  benchmark?: boolean;
  grade?: GradeKey;
}

export interface LeaderboardRow {
  id: string;
  name: string;
  time: number;
  nonces: number;
  score: number;
  isYou: boolean;
  isBenchmark: boolean;
  dateLabel?: string;
  seedLabel?: string;
}

const SETTINGS_KEY = "nonce-rush.settings.v1";
const RUNS_KEY = "nonce-rush.runs.v1";
const MAX_RUNS = 120;

function hasStorage(): boolean {
  return typeof window !== "undefined" && !!window.localStorage;
}

export function loadSettings(): Settings {
  if (!hasStorage()) return { ...DEFAULT_SETTINGS };
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<Settings>;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      music: clamp01(parsed.music ?? DEFAULT_SETTINGS.music),
      sfx: clamp01(parsed.sfx ?? DEFAULT_SETTINGS.sfx),
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0));
}

export function saveSettings(settings: Settings): void {
  if (!hasStorage()) return;
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    /* storage may be unavailable in private mode */
  }
}

export function loadRuns(): RunRecord[] {
  if (!hasStorage()) return [];
  try {
    const raw = localStorage.getItem(RUNS_KEY);
    if (!raw) return [];
    const list = JSON.parse(raw) as RunRecord[];
    if (!Array.isArray(list)) return [];
    return list
      .filter((r) => r && Number.isFinite(r.time) && r.time > 0 && r.time < 3600)
      .map((r) => ({ ...r, par: r.par ?? r.parTime }))
      .sort((a, b) => a.time - b.time)
      .slice(0, MAX_RUNS);
  } catch {
    return [];
  }
}

export function saveRuns(runs: RunRecord[]): void {
  if (!hasStorage()) return;
  try {
    localStorage.setItem(RUNS_KEY, JSON.stringify(runs.slice(0, MAX_RUNS)));
  } catch {
    /* ignore quota errors */
  }
}

export function makeRunId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function bestForSeed(runs: RunRecord[], seedString: string): RunRecord | null {
  let best: RunRecord | null = null;
  for (const r of runs) {
    if (r.seedString === seedString && !r.benchmark) {
      if (!best || r.time < best.time) best = r;
    }
  }
  return best;
}

export function bestOverall(runs: RunRecord[]): RunRecord | null {
  let best: RunRecord | null = null;
  for (const r of runs) {
    if (r.benchmark) continue;
    if (!best || r.time < best.time) best = r;
  }
  return best;
}

const BENCH_NAMES = ["SYBIL-07", "HASH_HOUND", "ORPHAN_9", "COLDKEY", "DEGEN_21", "MEMP00L", "GENESIS_JR", "LIGHTNING", "FULLNODE", "SATOSHI_K"];

/** Deterministic benchmark rivals for the Daily Block, so a first run already has a ladder to climb. */
export function dailyBenchmarks(track: TrackData): RunRecord[] {
  const rng = new Rng(track.seedU32 ^ 0xbe4c4);
  const names = rng.shuffle([...BENCH_NAMES]).slice(0, 5);
  const offsets = [-2.15, -1.35, -0.45, 0.65, 1.85];
  return offsets.map((off, i) => {
    const time = Math.max(30, track.parTime + off + rng.range(-0.18, 0.18));
    const nonces = i < 2 ? 3 : i === 2 ? 2 + (rng.chance(0.6) ? 1 : 0) : i === 3 ? 3 : 1 + (rng.chance(0.5) ? 1 : 0);
    const sats = 22 + Math.floor(rng.next() * 26);
    const score = Math.round(sats * 27 + nonces * 500 + Math.max(0, (track.parTime - time) * 200));
    return {
      id: `bench-${track.seedU32}-${i}`,
      name: names[i],
      time,
      nonces,
      sats,
      score,
      reorgs: i >= 3 ? 1 : 0,
      mode: "daily",
      seedString: track.seedString,
      seedLabel: track.label,
      parTime: track.parTime,
      par: track.parTime,
      dateKey: track.dateKey,
      timestamp: 0,
      benchmark: true,
    };
  });
}

export function buildLeaderboard(track: TrackData, runs: RunRecord[], limit = 10): LeaderboardRow[] {
  const local = runs.filter((r) => r.seedString === track.seedString && !r.benchmark);
  const benches = track.mode === "daily" ? dailyBenchmarks(track) : [];
  const all = [...benches, ...local].sort((a, b) => a.time - b.time);
  return all.slice(0, limit).map((r) => ({
    id: r.id,
    name: r.benchmark ? r.name : "YOU",
    time: r.time,
    nonces: r.nonces,
    score: r.score,
    isYou: !r.benchmark,
    isBenchmark: !!r.benchmark,
    dateLabel: r.benchmark ? undefined : r.dateKey.slice(5),
    seedLabel: r.seedLabel,
  }));
}

export function buildAllTimeLeaderboard(runs: RunRecord[], limit = 10): LeaderboardRow[] {
  return runs
    .filter((r) => !r.benchmark)
    .slice()
    .sort((a, b) => a.time - b.time)
    .slice(0, limit)
    .map((r) => ({
      id: r.id,
      name: "YOU",
      time: r.time,
      nonces: r.nonces,
      score: r.score,
      isYou: true,
      isBenchmark: false,
      dateLabel: r.dateKey.slice(5),
      seedLabel: r.seedLabel,
    }));
}

export interface RunRecordResult {
  record: RunRecord;
  isPB: boolean;
  previousBest: number | null;
}

export function recordRun(runs: RunRecord[], input: Omit<RunRecord, "id" | "timestamp" | "name" | "par"> & { grade?: GradeKey }): RunRecordResult {
  const seedRuns = runs.filter((r) => r.seedString === input.seedString && !r.benchmark);
  const previousBest = seedRuns.length ? Math.min(...seedRuns.map((r) => r.time)) : null;
  const record: RunRecord = {
    ...input,
    par: input.parTime,
    id: makeRunId(),
    name: "YOU",
    timestamp: Date.now(),
  };
  const isPB = previousBest === null || record.time < previousBest;
  runs.push(record);
  runs.sort((a, b) => a.time - b.time);
  if (runs.length > MAX_RUNS) runs.length = MAX_RUNS;
  saveRuns(runs);
  return { record, isPB, previousBest };
}
