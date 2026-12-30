import { describe, expect, it } from "vitest";
import {
  BOOST_DURATION,
  DASH_COOLDOWN,
  FALL_TIME,
  NO_INPUT,
  RunSim,
  START_S,
  type SimEvent,
  type SimInput,
} from "../src/game/sim";
import { FINISH_S, generateTrack, type PathParams, type TrackData } from "../src/game/track";

const flatPath: PathParams = {
  length: 200,
  amp1: 0,
  amp2: 0,
  freq1: 0.01,
  freq2: 0.02,
  phase1: 0,
  phase2: 0,
  yAmp1: 0,
  yAmp2: 0,
  yFreq1: 0.01,
  yFreq2: 0.02,
  yPhase1: 0,
  yPhase2: 0,
};

function testTrack(overrides: Partial<TrackData> = {}): TrackData {
  const base = generateTrack({ mode: "custom", seed: "SIM-TEST" });
  return {
    ...base,
    mode: "custom",
    path: flatPath,
    obstacles: [],
    barriers: [],
    walls: [],
    sweepers: [],
    bulwarks: [],
    spitters: [],
    zippers: [],
    gaps: [],
    boosts: [],
    sats: [],
    feePackets: [],
    nonces: [],
    chests: [],
    vaults: [],
    shortcut: null,
    overdrivePickup: null,
    rests: [],
    length: 200,
    finishS: 200,
    // Generous par keeps the Comeback Wind at zero in isolated unit tests.
    parTime: 1000,
    targetSplits: [300, 600],
    ...overrides,
  };
}

type InputFn = (sim: RunSim) => Partial<SimInput>;

function stepFor(sim: RunSim, seconds: number, inputFn?: InputFn, onEvents?: (events: SimEvent[]) => void): void {
  const dt = 1 / 120;
  const steps = Math.round(seconds / dt);
  for (let i = 0; i < steps; i++) {
    const custom = inputFn ? inputFn(sim) : {};
    sim.step(dt, { ...NO_INPUT, ...custom });
    if (onEvents) onEvents(sim.events);
    if (sim.finished) break;
  }
}

function stepUntil(sim: RunSim, cond: () => boolean, inputFn?: InputFn, maxSeconds = 30): void {
  const dt = 1 / 120;
  let elapsed = 0;
  while (!sim.finished && !cond() && elapsed < maxSeconds) {
    const custom = inputFn ? inputFn(sim) : {};
    sim.step(dt, { ...NO_INPUT, ...custom });
    elapsed += dt;
  }
}

describe("RunSim core movement", () => {
  it("accelerates off the start line and ramps to sector speed", () => {
    const sim = new RunSim(testTrack({ finishS: 900, targetSplits: [300, 600] }));
    stepFor(sim, 2);
    expect(sim.s).toBeGreaterThan(START_S + 35);
    expect(sim.speed).toBeGreaterThan(22.5);
    expect(sim.grounded).toBe(true);
  });

  it("switches lanes on edge presses only and smooths lateral movement", () => {
    const sim = new RunSim(testTrack({ finishS: 900, targetSplits: [300, 600] }));
    sim.step(1 / 120, { ...NO_INPUT, rightPressed: true });
    expect(sim.lane).toBe(1);
    expect(sim.x).toBeGreaterThan(0);
    expect(sim.x).toBeLessThan(2.45);
    stepFor(sim, 0.5);
    expect(sim.lane).toBe(1);
    expect(sim.x).toBeCloseTo(2.45, 1);
    sim.step(1 / 120, { ...NO_INPUT, leftPressed: true });
    expect(sim.lane).toBe(0);
    sim.step(1 / 120, { ...NO_INPUT, leftPressed: true });
    sim.step(1 / 120, { ...NO_INPUT, leftPressed: true });
    expect(sim.lane).toBe(-1);
    sim.step(1 / 120, { ...NO_INPUT, leftPressed: true });
    expect(sim.lane).toBe(-1);
  });

  it("jumps with a full hold and clears a low barrier at apex", () => {
    let ev: SimEvent[] = [];
    const barrier = { kind: "barrier" as const, id: 1, s: 30, x: 0, lane: 0 as const, sector: 0 };
    const track = testTrack({ finishS: 900, barriers: [barrier], obstacles: [barrier], targetSplits: [300, 600] });
    const sim = new RunSim(track);
    let maxY = 0;
    let jumped = false;
    stepFor(
      sim,
      3,
      (s) => {
        if (!jumped && s.s >= 22) {
          jumped = true;
          return { jumpPressed: true, jumpHeld: true };
        }
        return { jumpHeld: true };
      },
      (events) => {
        ev = ev.concat(events);
      },
    );
    expect(jumped).toBe(true);
    expect(ev.some((e) => e.type === "jump")).toBe(true);
    expect(ev.some((e) => e.type === "hit")).toBe(false);
    expect(sim.brokenObstacles.has(1)).toBe(false);
  });

  it("tapping jump gives a lower apex than holding jump", () => {
    const run = (hold: boolean): number => {
      const sim = new RunSim(testTrack({ finishS: 900, targetSplits: [300, 600] }));
      sim.step(1 / 120, { ...NO_INPUT, jumpPressed: true, jumpHeld: true });
      let maxY = sim.y;
      for (let i = 0; i < 150; i++) {
        sim.step(1 / 120, { ...NO_INPUT, jumpHeld: hold });
        maxY = Math.max(maxY, sim.y);
      }
      return maxY;
    };
    const full = run(true);
    const tap = run(false);
    expect(full).toBeGreaterThan(2.0);
    expect(tap).toBeLessThan(full * 0.55);
    expect(tap).toBeGreaterThan(0.3);
  });

  it("double jump adds height and a second jump event", () => {
    const sim = new RunSim(testTrack({ finishS: 900, targetSplits: [300, 600] }));
    const events: SimEvent[] = [];
    sim.step(1 / 120, { ...NO_INPUT, jumpPressed: true, jumpHeld: true });
    events.push(...sim.events);
    let maxY = sim.y;
    let doubled = false;
    for (let i = 0; i < 180; i++) {
      let inp = { ...NO_INPUT, jumpHeld: true };
      if (!doubled && sim.vy < 0.5) {
        inp = { ...inp, jumpPressed: true };
        doubled = true;
      }
      sim.step(1 / 120, inp);
      events.push(...sim.events);
      maxY = Math.max(maxY, sim.y);
    }
    expect(doubled).toBe(true);
    expect(maxY).toBeGreaterThan(3.4);
    const jumps = events.filter((e) => e.type === "jump");
    expect(jumps).toHaveLength(2);
    expect((jumps[1] as Extract<SimEvent, { type: "jump" }>).double).toBe(true);
  });
});

describe("RunSim hazards", () => {
  it("dashing through a wall shatters it for +220 and keeps speed", () => {
    const wall = { kind: "wall" as const, id: 7, s: 30, x: 0, lane: 0 as const, sector: 0 };
    const sim = new RunSim(testTrack({ finishS: 900, walls: [wall], obstacles: [wall], targetSplits: [300, 600] }));
    const events: SimEvent[] = [];
    let dashed = false;
    stepFor(
      sim,
      2.5,
      (s) => {
        if (!dashed && s.s >= 25) {
          dashed = true;
          return { dashPressed: true };
        }
        return {};
      },
      (e) => events.push(...e),
    );
    expect(dashed).toBe(true);
    expect(events.some((e) => e.type === "shatter" && e.kind === "wall")).toBe(true);
    expect(events.some((e) => e.type === "hit")).toBe(false);
    expect(sim.brokenObstacles.has(7)).toBe(true);
    expect(sim.score).toBeGreaterThanOrEqual(220);
    expect(sim.stumbleTimer).toBe(0);
  });

  it("hitting a wall without dash stumbles, breaks it, resets combo and grants invulnerability", () => {
    const wall = { kind: "wall" as const, id: 8, s: 30, x: 0, lane: 0 as const, sector: 0 };
    const sim = new RunSim(testTrack({ finishS: 900, walls: [wall], obstacles: [wall], targetSplits: [300, 600] }));
    sim.combo = 12;
    const events: SimEvent[] = [];
    let hitStumble = 0;
    let hitInvuln = 0;
    stepFor(
      sim,
      2.5,
      () => ({}),
      (e) => {
        events.push(...e);
        if (e.some((x) => x.type === "hit") && hitStumble === 0) {
          hitStumble = sim.stumbleTimer;
          hitInvuln = sim.invulnTimer;
        }
      },
    );
    expect(events.filter((e) => e.type === "hit")).toHaveLength(1);
    expect(sim.brokenObstacles.has(8)).toBe(true);
    expect(sim.combo).toBe(0);
    expect(hitStumble).toBeGreaterThan(0);
    expect(hitInvuln).toBeGreaterThan(0);
  });

  it("dashing through a low barrier awards +120 and ignores it", () => {
    const barrier = { kind: "barrier" as const, id: 9, s: 30, x: 0, lane: 0 as const, sector: 0 };
    const sim = new RunSim(testTrack({ finishS: 900, barriers: [barrier], obstacles: [barrier], targetSplits: [300, 600] }));
    const events: SimEvent[] = [];
    let dashed = false;
    stepFor(
      sim,
      2.5,
      (s) => {
        if (!dashed && s.s >= 26) {
          dashed = true;
          return { dashPressed: true };
        }
        return {};
      },
      (e) => events.push(...e),
    );
    expect(events.some((e) => e.type === "shatter" && e.kind === "barrier")).toBe(true);
    expect(events.some((e) => e.type === "hit")).toBe(false);
    expect(sim.score).toBeGreaterThanOrEqual(120);
  });

  it("hitting a barrier without jumping breaks it and stumbles", () => {
    const barrier = { kind: "barrier" as const, id: 10, s: 30, x: 0, lane: 0 as const, sector: 0 };
    const sim = new RunSim(testTrack({ finishS: 900, barriers: [barrier], obstacles: [barrier], targetSplits: [300, 600] }));
    const events: SimEvent[] = [];
    let hitStumble = 0;
    stepFor(
      sim,
      2.5,
      () => ({}),
      (e) => {
        events.push(...e);
        if (e.some((x) => x.type === "hit") && hitStumble === 0) hitStumble = sim.stumbleTimer;
      },
    );
    expect(events.filter((e) => e.type === "hit")).toHaveLength(1);
    expect(sim.brokenObstacles.has(10)).toBe(true);
    expect(hitStumble).toBeGreaterThan(0);
    expect(sim.time).toBeGreaterThan(2);
  });

  it("sweeper strikes an idle runner in its path", () => {
    const sweeper = { kind: "sweeper" as const, id: 11, s: 30, phase: 0, angularSpeed: 0, amplitude: 0, sector: 0 };
    const sim = new RunSim(testTrack({ finishS: 900, sweepers: [sweeper], obstacles: [sweeper], targetSplits: [300, 600] }));
    const events: SimEvent[] = [];
    stepFor(sim, 2.5, () => ({}), (e) => events.push(...e));
    expect(events.some((e) => e.type === "hit" && e.kind === "sweeper")).toBe(true);
  });

  it("dash has cooldown and denies a second immediate dash", () => {
    const sim = new RunSim(testTrack({ finishS: 900, targetSplits: [300, 600] }));
    sim.step(1 / 120, { ...NO_INPUT, dashPressed: true });
    expect(sim.dashCooldown).toBeCloseTo(DASH_COOLDOWN, 2);
    stepFor(sim, 0.5);
    let denied = false;
    sim.step(1 / 120, { ...NO_INPUT, dashPressed: true });
    denied = sim.events.some((e) => e.type === "dashDenied");
    expect(denied).toBe(true);
    stepFor(sim, 1.6);
    sim.step(1 / 120, { ...NO_INPUT, dashPressed: true });
    expect(sim.events.some((e) => e.type === "dash")).toBe(true);
  });
});

describe("RunSim gaps, respawn, pickups and finish", () => {
  const gap = { id: 1, s: 40, end: 48, width: 8, sector: 0 };

  it("falling into a gap respawns after the gap with a reorg penalty and keeps the timer running", () => {
    const sim = new RunSim(testTrack({ finishS: 900, gaps: [gap], targetSplits: [300, 600] }));
    const events: SimEvent[] = [];
    stepFor(sim, 3, () => ({}), (e) => events.push(...e));
    expect(events.some((e) => e.type === "fall")).toBe(true);
    expect(events.some((e) => e.type === "respawn")).toBe(true);
    expect(sim.reorgs).toBe(1);
    expect(sim.falling).toBe(false);
    expect(sim.s).toBeGreaterThan(gap.end + 2);
    expect(sim.time).toBeGreaterThan(FALL_TIME + 2);
  });

  it("jumping a gap clears it cleanly with no reorg", () => {
    const sim = new RunSim(testTrack({ finishS: 900, gaps: [gap], targetSplits: [300, 600] }));
    let jumped = false;
    const events: SimEvent[] = [];
    stepFor(
      sim,
      3,
      (s) => {
        if (!jumped && gap.s - s.s <= 4.4 && gap.s - s.s > 0) {
          jumped = true;
          return { jumpPressed: true, jumpHeld: true };
        }
        return { jumpHeld: true };
      },
      (e) => events.push(...e),
    );
    expect(jumped).toBe(true);
    expect(events.some((e) => e.type === "fall")).toBe(false);
    expect(sim.reorgs).toBe(0);
    expect(sim.s).toBeGreaterThan(gap.end + 5);
  });

  it("collects sats with escalating combo score", () => {
    const sats = [
      { id: 1, s: 28, x: 0, y: 1.1, sector: 0 },
      { id: 2, s: 32, x: 0, y: 1.1, sector: 0 },
      { id: 3, s: 36, x: 0, y: 1.1, sector: 0 },
    ];
    const sim = new RunSim(testTrack({ finishS: 900, sats, targetSplits: [300, 600] }));
    const events: SimEvent[] = [];
    stepFor(sim, 2.5, () => ({}), (e) => events.push(...e));
    expect(sim.sats).toBe(3);
    expect(sim.combo).toBe(3);
    expect(sim.maxCombo).toBe(3);
    // Sync: base grows with the streak (25, 28, 31) and the raised multiplier applies (1.04, 1.08, 1.12).
    const gains = events.filter((e) => e.type === "sat").map((e) => (e as Extract<SimEvent, { type: "sat" }>).gain);
    expect(gains).toEqual([26, 30, 35]);
    expect(sim.score).toBe(91);
    expect(sim.banked).toBe(0);
    expect(sim.unconfirmed).toBe(91);
    expect(sim.comboTimer).toBeGreaterThan(1.0);
    expect(sim.comboTimer).toBeLessThanOrEqual(2.2);
  });

  it("does not collect a raised sat from the ground", () => {
    const sats = [{ id: 1, s: 28, x: 0, y: 3.1, sector: 0 }];
    const sim = new RunSim(testTrack({ finishS: 900, sats, targetSplits: [300, 600] }));
    stepFor(sim, 2.5);
    expect(sim.sats).toBe(0);
  });

  it("collects a nonce, increments counter and awards +500", () => {
    const nonces = [{ id: 0, s: 28, x: 0, y: 1.45, lane: 0 as const, sector: 0 }];
    const sim = new RunSim(testTrack({ finishS: 900, nonces, targetSplits: [300, 600] }));
    const events: SimEvent[] = [];
    stepFor(sim, 2.5, () => ({}), (e) => events.push(...e));
    expect(sim.nonces).toBe(1);
    // Nonce raises Sync by +2 before its 500 base is multiplied (1.08×).
    expect(sim.score).toBe(540);
    expect(events.some((e) => e.type === "nonce" && e.index === 1)).toBe(true);
  });

  it("a boost pad accelerates the runner and lasts its duration", () => {
    const boosts = [{ id: 1, s: 28, x: 0, lane: 0 as const, sector: 0 }];
    const sim = new RunSim(testTrack({ finishS: 900, boosts, targetSplits: [300, 600] }));
    const events: SimEvent[] = [];
    stepFor(sim, 2.2, () => ({}), (e) => events.push(...e));
    expect(events.some((e) => e.type === "boost")).toBe(true);
    expect(sim.score).toBe(100);
    expect(sim.boostTimer).toBeGreaterThan(0);
    expect(sim.speed).toBeGreaterThan(sim.baseSpeed * 1.18);
    expect(BOOST_DURATION).toBeGreaterThan(1);
  });

  it("emits two splits and a finish with an exact interpolated finish time", () => {
    const track = testTrack({ finishS: 700, targetSplits: [26, 52], parTime: 60 });
    const run = new RunSim(track);
    const events: SimEvent[] = [];
    let elapsed = 0;
    while (!run.finished && elapsed < 60) {
      run.step(1 / 120, NO_INPUT);
      events.push(...run.events);
      elapsed += 1 / 120;
    }
    expect(run.finished).toBe(true);
    expect(run.splits).toHaveLength(2);
    expect(run.splits[0].boundary).toBe(340);
    expect(run.splits[1].boundary).toBe(680);
    expect(events.filter((e) => e.type === "split")).toHaveLength(2);
    const finish = events.find((e) => e.type === "finish") as Extract<SimEvent, { type: "finish" }>;
    expect(finish).toBeTruthy();
    expect(Math.abs(finish.time - run.finishTime)).toBeLessThan(1e-9);
    expect(finish.time).toBeLessThanOrEqual(run.time + 1e-9);
    expect(run.s).toBe(700);
    expect(run.finishBonus).toBeGreaterThan(0);
    // After finish the sim is frozen.
    const snap = run.snapshot();
    run.step(1, NO_INPUT);
    expect(run.snapshot()).toEqual(snap);
  });

  it("is deterministic for identical inputs", () => {
    const wall = { kind: "wall" as const, id: 7, s: 30, x: 0, lane: 0 as const, sector: 0 };
    const track = testTrack({ finishS: 200, walls: [wall], obstacles: [wall], targetSplits: [60, 120] });
    const play = (): SimSnapshotLike => {
      const sim = new RunSim(track);
      for (let i = 0; i < 400 && !sim.finished; i++) {
        const inp: SimInput = {
          ...NO_INPUT,
          rightPressed: i === 50,
          leftPressed: i === 80,
          jumpPressed: i === 120,
          jumpHeld: i >= 120 && i < 160,
          dashPressed: i === 140,
        };
        sim.step(1 / 120, inp);
      }
      return sim.snapshot();
    };
    expect(play()).toEqual(play());
  });

  it("never produces NaN across an autopilot-like random input fuzz", () => {
    const track = generateTrack({ mode: "custom", seed: "FUZZ-1" });
    const sim = new RunSim(track);
    for (let i = 0; i < 120 * 70 && !sim.finished; i++) {
      const phase = Math.floor(i / 17) % 5;
      sim.step(1 / 120, {
        leftPressed: phase === 1 && i % 7 === 0,
        rightPressed: phase === 3 && i % 9 === 0,
        jumpPressed: phase === 2 && i % 11 === 0,
        jumpHeld: (i % 23) < 10,
        dashPressed: phase === 4 && i % 31 === 0,
        bankPressed: phase === 0 && i % 53 === 0,
        pulsePressed: phase === 2 && i % 61 === 0,
        shieldPressed: phase === 3 && i % 67 === 0,
      });
      expect(Number.isFinite(sim.s)).toBe(true);
      expect(Number.isFinite(sim.x)).toBe(true);
      expect(Number.isFinite(sim.y)).toBe(true);
      expect(Number.isFinite(sim.speed)).toBe(true);
      expect(Number.isFinite(sim.score)).toBe(true);
    }
  });
});

type SimSnapshotLike = ReturnType<RunSim["snapshot"]>;
