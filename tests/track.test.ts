import { describe, expect, it } from "vitest";
import {
  FINISH_S,
  LANE_X,
  SECTORS,
  generateDailyTrack,
  generateShowcaseTrack,
  generateTrack,
  samplePath,
  type TrackData,
} from "../src/game/track";
import { Rng } from "../src/game/rng";

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

describe("track generation", () => {
  it("is deterministic for the same seed", () => {
    const a = generateTrack({ mode: "custom", seed: "NR-TEST-0001" });
    const b = generateTrack({ mode: "custom", seed: "NR-TEST-0001" });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it("changes with a different seed", () => {
    const a = generateTrack({ mode: "custom", seed: "NR-TEST-0001" });
    const b = generateTrack({ mode: "custom", seed: "NR-TEST-0002" });
    expect(JSON.stringify(a.obstacles)).not.toBe(JSON.stringify(b.obstacles));
  });

  it("daily track uses UTC date and is stable for the day", () => {
    const d1 = new Date("2026-12-30T01:00:00Z");
    const d2 = new Date("2026-12-30T23:59:59Z");
    const a = generateDailyTrack(d1);
    const b = generateDailyTrack(d2);
    expect(a.dateKey).toBe("2026-12-30");
    expect(a.seedString).toBe("nonce-rush-daily-v1:2026-12-30");
    expect(JSON.stringify(a.obstacles)).toBe(JSON.stringify(b.obstacles));
    const next = generateDailyTrack(new Date("2026-12-31T00:00:00Z"));
    expect(next.seedString).not.toBe(a.seedString);
    expect(next.obstacles.length).toBeGreaterThan(5);
  });

  it("showcase track is deterministic and complete", () => {
    const a = generateShowcaseTrack();
    const b = generateShowcaseTrack();
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(a.stats.gaps).toBeGreaterThanOrEqual(2);
  });
});

describe("track fairness properties across 250 seeds", () => {
  const tracks: TrackData[] = [];
  for (let i = 0; i < 250; i++) {
    tracks.push(generateTrack({ mode: "custom", seed: `FAIR-${i}-${i * 7919}` }));
  }

  it("always has 3 nonces, one per sector", () => {
    for (const t of tracks) {
      expect(t.nonces).toHaveLength(3);
      expect(t.nonces.map((n) => n.sector)).toEqual([0, 1, 2]);
      for (const n of t.nonces) {
        const sec = SECTORS[n.sector];
        expect(n.s).toBeGreaterThan(sec.start + 20);
        expect(n.s).toBeLessThan(sec.end - 20);
      }
    }
  });

  it("places every nonce in a clean pocket away from obstacles and gaps", () => {
    for (const t of tracks) {
      for (const n of t.nonces) {
        for (const o of t.obstacles) expect(Math.abs(o.s - n.s)).toBeGreaterThan(6.5);
        for (const g of t.gaps) assert(n.s < g.s - 5 || n.s > g.end + 5, `nonce inside gap for ${t.seedString}`);
      }
    }
  });

  it("keeps gaps jumpable (5.4–9.2 m) and never overlaps an obstacle", () => {
    for (const t of tracks) {
      expect(t.gaps.length).toBeGreaterThanOrEqual(2);
      expect(t.gaps.length).toBeLessThanOrEqual(5);
      for (const g of t.gaps) {
        expect(g.width).toBeGreaterThanOrEqual(5.4);
        expect(g.width).toBeLessThanOrEqual(9.2);
        for (const o of t.obstacles) {
          assert(o.s < g.s - 5 || o.s > g.end + 5, `obstacle inside gap for ${t.seedString}`);
        }
        for (const pad of t.boosts) {
          // Pads may sit 13.5–17 m before their own gap, never inside it.
          assert(pad.s < g.s - 10 || pad.s > g.end + 5, `boost pad too close to gap for ${t.seedString}`);
        }
      }
      const sorted = [...t.gaps].sort((a, b) => a.s - b.s);
      for (let i = 1; i < sorted.length; i++) {
        expect(sorted[i].s - sorted[i - 1].end).toBeGreaterThan(20);
      }
    }
  });

  it("never blocks all three lanes at the same s with tall walls", () => {
    for (const t of tracks) {
      for (let i = 0; i < t.walls.length; i++) {
        for (let j = i + 1; j < t.walls.length; j++) {
          if (Math.abs(t.walls[i].s - t.walls[j].s) < 1.5) {
            expect(t.walls[i].lane).not.toBe(t.walls[j].lane);
            // find a third wall at the same s -> impossible gate
            for (let k = j + 1; k < t.walls.length; k++) {
              if (Math.abs(t.walls[i].s - t.walls[k].s) < 1.5) {
                throw new Error(`triple wall gate at s=${t.walls[i].s} for ${t.seedString}`);
              }
            }
          }
        }
      }
      // Every single obstacle s with 2 tall walls has all 3 lanes covered? verify open lane:
      const byS = new Map<number, Set<number>>();
      for (const w of t.walls) {
        const key = Math.round(w.s * 10) / 10;
        const set = byS.get(key) ?? new Set();
        set.add(w.lane);
        byS.set(key, set);
      }
      for (const set of byS.values()) expect(set.size).toBeLessThanOrEqual(2);
    }
  });

  it("sector plans generate enough variety and at least one boost + sweeper per block", () => {
    for (const t of tracks) {
      expect(t.stats.walls).toBeGreaterThanOrEqual(8);
      expect(t.stats.barriers).toBeGreaterThanOrEqual(4);
      expect(t.stats.boosts).toBeGreaterThanOrEqual(1);
      expect(t.stats.sweepers).toBeGreaterThanOrEqual(2);
      expect(t.stats.sats).toBeGreaterThanOrEqual(25);
    }
  });

  it("puts an open lane on every slalom gate (at least one lane free at every s)", () => {
    for (const t of tracks) {
      for (const w of t.walls) {
        expect([-1, 0, 1]).toContain(w.lane);
        expect(w.x).toBe(LANE_X[w.lane]);
      }
      // Sample every 1 m: walls can only ever occupy 2 lanes at the same s.
      for (let s = 70; s < FINISH_S - 20; s += 1) {
        const lanes = new Set(t.walls.filter((w) => Math.abs(w.s - s) < 0.8).map((w) => w.lane));
        expect(lanes.size).toBeLessThanOrEqual(2);
      }
    }
  });

  it("path starts straight and stays within a scenic envelope", () => {
    for (const t of tracks.slice(0, 50)) {
      const start = samplePath(t.path, 0);
      expect(start.x).toBeCloseTo(0, 5);
      expect(start.y).toBeCloseTo(0, 5);
      let maxX = 0;
      for (let s = 0; s <= t.length; s += 4) {
        const p = samplePath(t.path, s);
        maxX = Math.max(maxX, Math.abs(p.x));
        expect(Math.abs(p.x)).toBeLessThan(26);
        expect(Math.abs(p.y)).toBeLessThan(6.5);
      }
      expect(maxX).toBeGreaterThan(4);
    }
  });

  it("keeps nonce lanes reachable in the open (not in same lane as a 2-wall gate at same s)", () => {
    for (const t of tracks) {
      for (const n of t.nonces) {
        const sameSWalls = t.walls.filter((w) => Math.abs(w.s - n.s) < 2);
        expect(sameSWalls.length).toBe(0);
      }
    }
  });

  it("par time is a sane 40–46 s target", () => {
    for (const t of tracks) {
      expect(t.parTime).toBeGreaterThanOrEqual(41);
      expect(t.parTime).toBeLessThanOrEqual(46);
      expect(t.targetSplits[0]).toBeLessThan(t.targetSplits[1]);
      expect(t.targetSplits[1]).toBeLessThan(t.parTime);
    }
  });

  it("fields all three counter-enemy classes (Bulwark, Spitter, Zipper) and always leaves a free lane", () => {
    for (const t of tracks) {
      expect(t.bulwarks.length).toBeGreaterThanOrEqual(1);
      expect(t.spitters.length).toBeGreaterThanOrEqual(1);
      expect(t.zippers.length).toBeGreaterThanOrEqual(1);
      const all = [...t.bulwarks, ...t.spitters, ...t.zippers];
      const groups = new Map<number, Set<number>>();
      for (const e of all) {
        const key = Math.round(e.s * 10) / 10;
        const set = groups.get(key) ?? new Set<number>();
        set.add(e.lane);
        groups.set(key, set);
      }
      for (const lanes of groups.values()) expect(lanes.size).toBeLessThanOrEqual(2);
    }
  });

  it("includes Protocol 21 structures: fee packets, chests, vaults, rests, zone steps, overdrive and shortcut", () => {
    for (const t of tracks) {
      expect(t.feePackets.length).toBeGreaterThanOrEqual(4);
      expect(t.chests.length).toBeGreaterThanOrEqual(3);
      expect(t.vaults).toHaveLength(3);
      expect(t.zoneSteps).toHaveLength(5);
      expect(t.rests.length).toBeGreaterThanOrEqual(2);
      expect(t.overdrivePickup).not.toBeNull();
      expect(t.shortcut).not.toBeNull();
      if (t.shortcut) {
        expect(t.shortcut.exitS).toBeGreaterThan(t.shortcut.s + 80);
        expect(t.shortcut.exitS - t.shortcut.s).toBeLessThan(170);
      }
    }
  });
});

describe("Rng", () => {
  it("stays in range and deterministic", () => {
    const a = new Rng("abc");
    const b = new Rng("abc");
    for (let i = 0; i < 100; i++) {
      const v = a.next();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
      expect(v).toBe(b.next());
    }
  });
});
