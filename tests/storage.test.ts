import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dailySeedString, epochDay, formatDelta, formatInt, formatTime, gradeFor, hashrate, seedLabelFromInput, utcDateKey } from "../src/game/format";
import {
  DEFAULT_SETTINGS,
  bestForSeed,
  bestOverall,
  buildAllTimeLeaderboard,
  buildLeaderboard,
  dailyBenchmarks,
  loadRuns,
  loadSettings,
  recordRun,
  saveRuns,
  saveSettings,
  type RunRecord,
} from "../src/game/storage";
import { generateDailyTrack, generateTrack } from "../src/game/track";

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(k: string): string | null {
    return this.map.has(k) ? (this.map.get(k) as string) : null;
  }
  setItem(k: string, v: string): void {
    this.map.set(k, String(v));
  }
  removeItem(k: string): void {
    this.map.delete(k);
  }
  clear(): void {
    this.map.clear();
  }
}

beforeEach(() => {
  const mem = new MemoryStorage();
  (globalThis as unknown as { window: { localStorage: MemoryStorage } }).window = { localStorage: mem };
  (globalThis as unknown as { localStorage: MemoryStorage }).localStorage = mem;
});
afterEach(() => {
  delete (globalThis as unknown as { window?: unknown }).window;
  delete (globalThis as unknown as { localStorage?: unknown }).localStorage;
});

describe("format helpers", () => {
  it("formats race times with millisecond precision", () => {
    expect(formatTime(0)).toBe("00:00.000");
    expect(formatTime(41.3734)).toBe("00:41.373");
    expect(formatTime(59.9999)).toBe("00:59.999");
    expect(formatTime(61.5)).toBe("01:01.500");
    expect(formatTime(83.2, false)).toBe("01:23");
  });

  it("formats signed deltas", () => {
    expect(formatDelta(-2.127, 3)).toBe("−2.127");
    expect(formatDelta(0.334, 2)).toBe("+0.33");
    expect(formatDelta(0, 2)).toBe("+0.00");
  });

  it("formats thousands and hashrate", () => {
    expect(formatInt(5925)).toMatch(/5[,.]?925/);
    expect(hashrate(23)).toMatch(/^\d{3}\.\d$/);
  });

  it("derives stable daily identity from UTC date", () => {
    const d = new Date("2026-12-30T23:59:59Z");
    expect(utcDateKey(d)).toBe("2026-12-30");
    expect(dailySeedString(d)).toBe("nonce-rush-daily-v1:2026-12-30");
    const genesis = new Date("2009-01-03T12:00:00Z");
    expect(epochDay(genesis)).toBe(1);
    expect(epochDay(new Date("2026-12-30T00:00:00Z"))).toBeGreaterThan(6500);
  });

  it("cleans custom seed input into a short label", () => {
    expect(seedLabelFromInput("  my cool seed!! ")).toBe("MY-COOL-SEED");
    expect(seedLabelFromInput("A".repeat(40))).toHaveLength(14);
    expect(seedLabelFromInput("***")).toBe("CUSTOM");
  });
});

describe("grade thresholds", () => {
  it("awards S only for under-target runs with all nonces", () => {
    expect(gradeFor(42.9, 43.5, 3, 3).key).toBe("S");
    expect(gradeFor(42.9, 43.5, 2, 3).key).toBe("A");
    expect(gradeFor(44.4, 43.5, 3, 3).key).toBe("A");
    expect(gradeFor(48.0, 43.5, 2, 3).key).toBe("B");
    expect(gradeFor(51.0, 43.5, 0, 3).key).toBe("C");
    for (const [t, n] of [[42, 3], [44, 3], [47, 1], [60, 0]] as const) {
      const g = gradeFor(t, 43.5, n, 3);
      expect(g.label.length).toBeGreaterThan(3);
      expect(g.color).toMatch(/^#/);
    }
  });
});

describe("storage + leaderboards", () => {
  it("round-trips settings and clamps bad values", () => {
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
    saveSettings({ ...DEFAULT_SETTINGS, quality: "low", music: 0.3, sfx: 0.4, reducedMotion: true });
    const loaded = loadSettings();
    expect(loaded.quality).toBe("low");
    expect(loaded.music).toBe(0.3);
    expect(loaded.reducedMotion).toBe(true);
    (globalThis as unknown as { window: { localStorage: MemoryStorage } }).window.localStorage.setItem(
      "nonce-rush.settings.v1",
      JSON.stringify({ music: 4, sfx: -2 }),
    );
    const clamped = loadSettings();
    expect(clamped.music).toBe(1);
    expect(clamped.sfx).toBe(0);
  });

  it("daily benchmarks are deterministic, five strong house rivals with valid fields", () => {
    const track = generateDailyTrack(new Date("2026-12-30T10:00:00Z"));
    const a = dailyBenchmarks(track);
    const b = dailyBenchmarks(track);
    expect(a).toHaveLength(5);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(new Set(a.map((r) => r.name)).size).toBe(5);
    for (const row of a) {
      expect(row.benchmark).toBe(true);
      expect(row.time).toBeGreaterThan(38);
      expect(row.time).toBeLessThan(50);
      expect(row.nonces).toBeGreaterThanOrEqual(1);
      expect(row.nonces).toBeLessThanOrEqual(3);
      expect(row.seedString).toBe(track.seedString);
    }
    const sorted = [...a].sort((x, y) => x.time - y.time);
    expect(a.map((r) => r.time)).toEqual(sorted.map((r) => r.time));
  });

  it("builds a merged daily ladder and ranks local runs against benchmarks", () => {
    const track = generateDailyTrack(new Date("2026-12-30T10:00:00Z"));
    const runs: RunRecord[] = [];
    const benches = dailyBenchmarks(track);
    const input = {
      time: benches[0].time - 1.2,
      nonces: 3,
      sats: 80,
      score: 5000,
      reorgs: 0,
      mode: track.mode,
      seedString: track.seedString,
      seedLabel: track.label,
      parTime: track.parTime,
      dateKey: track.dateKey,
      grade: "S" as const,
    };
    const rec = recordRun(runs, input);
    expect(rec.isPB).toBe(true);
    expect(rec.previousBest).toBeNull();
    expect(runs).toHaveLength(1);
    const board = buildLeaderboard(track, runs, 10);
    expect(board).toHaveLength(6);
    expect(board[0].isYou).toBe(true);
    expect(board[0].name).toBe("YOU");
    expect(board.slice(1).every((r) => r.isBenchmark)).toBe(true);
    expect(bestForSeed(runs, track.seedString)?.time).toBe(rec.record.time);
    expect(bestOverall(runs)?.id).toBe(rec.record.id);
    // A slower second run is not a PB but still lands on the ladder.
    const second = recordRun(runs, { ...input, time: input.time + 0.8 });
    expect(second.isPB).toBe(false);
    expect(second.previousBest).toBeCloseTo(rec.record.time, 6);
    expect(loadRuns()).toHaveLength(2);
  });

  it("challenge/non-daily blocks do not add house benchmarks", () => {
    const track = generateTrack({ mode: "custom", seed: "NR-FRIEND-01" });
    const runs: RunRecord[] = [];
    recordRun(runs, {
      time: 42.5,
      nonces: 2,
      sats: 50,
      score: 3000,
      reorgs: 1,
      mode: track.mode,
      seedString: track.seedString,
      seedLabel: track.label,
      parTime: track.parTime,
      dateKey: track.dateKey,
      grade: "A",
    });
    const board = buildLeaderboard(track, runs, 10);
    expect(board).toHaveLength(1);
    expect(board[0].isBenchmark).toBe(false);
    const other = generateDailyTrack(new Date("2026-12-30T10:00:00Z"));
    expect(buildLeaderboard(other, runs, 10).every((r) => r.isBenchmark)).toBe(true);
  });

  it("all-time leaderboard excludes benchmarks and sorts by time", () => {
    const runs: RunRecord[] = [];
    for (const time of [45.2, 41.8, 43.1]) {
      recordRun(runs, {
        time,
        nonces: 2,
        sats: 40,
        score: 2000,
        reorgs: 0,
        mode: "custom",
        seedString: "NR-X",
        seedLabel: "NR-X",
        parTime: 43.5,
        dateKey: "2026-12-30",
        grade: "A",
      });
    }
    const all = buildAllTimeLeaderboard(runs, 10);
    expect(all.map((r) => r.time)).toEqual([41.8, 43.1, 45.2]);
    expect(all.every((r) => r.isYou)).toBe(true);
    // Persistence caps runaway history at 120 records.
    saveRuns(runs);
    expect(loadRuns()).toHaveLength(3);
  });

  it("survives corrupted localStorage", () => {
    const w = (globalThis as unknown as { window: { localStorage: MemoryStorage } }).window;
    w.localStorage.setItem("nonce-rush.settings.v1", "{not json");
    w.localStorage.setItem("nonce-rush.runs.v1", "oops");
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
    expect(loadRuns()).toEqual([]);
  });
});
