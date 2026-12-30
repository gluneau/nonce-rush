import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CHEST_COMMON_ION,
  CHEST_JACKPOT_ION,
  COMBO_WINDOW,
  FEE_BASE,
  ION_COST,
  NO_INPUT,
  OVERDRIVE_WARNING,
  PULSE_RANGE,
  RunSim,
  SHORTCUT_BONUS,
  START_ION,
  VAULT_BASE,
  type SimEvent,
  type SimInput,
} from "../src/game/sim";
import { PERKS, PERK_ORDER, autoPickOffer, getDraftOffers, synergyLabelForOffer } from "../src/game/draft";
import {
  TOOL_UNLOCK_S,
  generateTrack,
  isInRest,
  zoneAt,
  type PathParams,
  type TrackData,
  type ZoneStep,
} from "../src/game/track";
import {
  ghostSampleAt,
  ghostSAtTime,
  ghostTimeAtS,
  loadChestState,
  loadGhost,
  saveChestState,
  saveGhost,
} from "../src/game/storage";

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

function makeTrack(overrides: Partial<TrackData> = {}): TrackData {
  const base = generateTrack({ mode: "custom", seed: "P21-TEST" });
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
    zoneSteps: [],
    length: 1000,
    finishS: 1000,
    // Generous par keeps the Comeback tailwind at zero in isolated unit tests.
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

function stepUntil(sim: RunSim, cond: () => boolean, inputFn?: InputFn, onEvents?: (events: SimEvent[]) => void, maxSeconds = 60): void {
  const dt = 1 / 120;
  let elapsed = 0;
  while (!sim.finished && !cond() && elapsed < maxSeconds) {
    const custom = inputFn ? inputFn(sim) : {};
    sim.step(dt, { ...NO_INPUT, ...custom });
    if (onEvents) onEvents(sim.events);
    elapsed += dt;
  }
}

/* ================================================================ 1–4 ==== */

describe("Press Your Luck, Sync, Perfect Timing and Risk/Reward", () => {
  it("unconfirmed pot grows, manual bank secures it, and hazards wipe only the unconfirmed part", () => {
    const sats = [
      { id: 1, s: 28, x: 0, y: 1.1, sector: 0 },
      { id: 2, s: 34, x: 0, y: 1.1, sector: 0 },
    ];
    const bankTrack = makeTrack({ sats });
    const sim = new RunSim(bankTrack);
    stepUntil(sim, () => sim.sats === 2);
    const pot = sim.unconfirmed;
    expect(pot).toBeGreaterThan(50);
    expect(sim.banked).toBe(0);
    expect(sim.score).toBe(pot);

    let bankEvents: SimEvent[] = [];
    sim.step(1 / 120, { ...NO_INPUT, bankPressed: true });
    bankEvents = bankEvents.concat(sim.events);
    const bank = bankEvents.find((e) => e.type === "bank") as Extract<SimEvent, { type: "bank" }>;
    expect(bank).toBeTruthy();
    expect(bank.manual).toBe(true);
    expect(bank.amount).toBe(pot);
    expect(sim.banked).toBe(pot);
    expect(sim.unconfirmed).toBe(0);

    // Now the risky hit: fresh run, collect a sat, then run into a wall.
    const wall = { kind: "wall" as const, id: 7, s: 34, x: 0, lane: 0 as const, sector: 0 };
    const hitTrack = makeTrack({
      sats: [{ id: 1, s: 28, x: 0, y: 1.1, sector: 0 }],
      walls: [wall],
      obstacles: [wall],
    });
    const sim2 = new RunSim(hitTrack);
    const events: SimEvent[] = [];
    stepFor(sim2, 2.4, undefined, (e) => events.push(...e));
    expect(sim2.unconfirmed).toBe(0);
    expect(sim2.banked).toBe(0);
    const lost = events.find((e) => e.type === "potLost") as Extract<SimEvent, { type: "potLost" }>;
    expect(lost).toBeTruthy();
    expect(lost.amount).toBeGreaterThan(0);
    expect(lost.reason).toBe("wall");
    expect(events.some((e) => e.type === "hit" && e.kind === "wall")).toBe(true);
  });

  it("Sync meter fills on hits, raises the multiplier, and expires after its window", () => {
    const sats = [28, 32, 36, 40].map((s, i) => ({ id: i + 1, s, x: 0, y: 1.1, sector: 0 }));
    const sim = new RunSim(makeTrack({ sats }));
    const events: SimEvent[] = [];
    stepUntil(sim, () => sim.sats === 4, undefined, (e) => events.push(...e));
    expect(sim.combo).toBe(4);
    expect(sim.comboTimer).toBeGreaterThan(1.5);
    expect(sim.comboTimer).toBeLessThanOrEqual(COMBO_WINDOW);
    const gains = events.filter((e) => e.type === "sat").map((e) => (e as Extract<SimEvent, { type: "sat" }>).gain);
    for (let i = 1; i < gains.length; i++) expect(gains[i]).toBeGreaterThan(gains[i - 1]);
    expect(sim.syncMult).toBeCloseTo(1 + 4 * 0.04, 5);

    stepFor(sim, COMBO_WINDOW + 0.15, undefined, (e) => events.push(...e));
    expect(sim.combo).toBe(0);
    expect(sim.comboTimer).toBe(0);
    const ended = events.find((e) => e.type === "comboEnd") as Extract<SimEvent, { type: "comboEnd" }>;
    expect(ended).toBeTruthy();
    expect(ended.combo).toBe(4);
    expect(sim.maxCombo).toBe(4);
    expect(sim.unconfirmed).toBeGreaterThan(0);
  });

  it("Perfect Vault: crossing a barrier near jump apex pays 3× and emits a perfect event", () => {
    const barrier = { kind: "barrier" as const, id: 1, s: 30, x: 0, lane: 0 as const, sector: 0 };
    const sim = new RunSim(makeTrack({ barriers: [barrier], obstacles: [barrier] }));
    const events: SimEvent[] = [];
    let jumped = false;
    stepFor(
      sim,
      2.4,
      (s) => {
        if (!jumped && s.s >= 22 && s.grounded) {
          jumped = true;
          return { jumpPressed: true, jumpHeld: true };
        }
        return { jumpHeld: true };
      },
      (e) => events.push(...e),
    );
    expect(jumped).toBe(true);
    const perfect = events.find((e) => e.type === "perfect" && e.kind === "vault") as Extract<SimEvent, { type: "perfect" }>;
    expect(perfect).toBeTruthy();
    // base 100 × 3× perfect × 1.08 Sync (combo +2 from the perfect itself)
    expect(perfect.bonus).toBe(324);
    expect(events.some((e) => e.type === "hit")).toBe(false);
    expect(sim.unconfirmed).toBe(324);
  });

  it("Perfect Dash: starting the dash within the late window pays 3×, an early dash does not", () => {
    const run = (dashAt: number): { sim: RunSim; events: SimEvent[] } => {
      const wall = { kind: "wall" as const, id: 7, s: 30, x: 0, lane: 0 as const, sector: 0 };
      const sim = new RunSim(makeTrack({ walls: [wall], obstacles: [wall] }));
      const events: SimEvent[] = [];
      let dashed = false;
      stepFor(
        sim,
        2.4,
        (s) => {
          if (!dashed && s.s >= dashAt) {
            dashed = true;
            return { dashPressed: true };
          }
          return {};
        },
        (e) => events.push(...e),
      );
      return { sim, events };
    };
    const late = run(28.7);
    const perfect = late.events.find((e) => e.type === "perfect" && e.kind === "dash") as Extract<SimEvent, { type: "perfect" }>;
    expect(perfect).toBeTruthy();
    expect(perfect.bonus).toBeGreaterThan(600);
    const shatter = late.events.find((e) => e.type === "shatter") as Extract<SimEvent, { type: "shatter" }>;
    expect(shatter.perfect).toBe(true);

    const early = run(22.0);
    const earlyShatter = early.events.find((e) => e.type === "shatter") as Extract<SimEvent, { type: "shatter" }>;
    expect(earlyShatter).toBeTruthy();
    expect(earlyShatter.perfect).toBe(false);
    expect(early.events.some((e) => e.type === "perfect")).toBe(false);
    expect(early.sim.brokenObstacles.has(7)).toBe(true);
  });

  it("Risk & Reward: high-fee packets pay roughly 3× and are collected only by entering the risky line", () => {
    const fee = { id: 1, s: 30, x: 0, y: 1.3, sector: 0 };
    const sim = new RunSim(makeTrack({ feePackets: [fee] }));
    const events: SimEvent[] = [];
    stepUntil(sim, () => sim.fees === 1, undefined, (e) => events.push(...e));
    const feeEv = events.find((e) => e.type === "fee") as Extract<SimEvent, { type: "fee" }>;
    expect(feeEv).toBeTruthy();
    expect(feeEv.gain).toBeGreaterThanOrEqual(FEE_BASE);
    expect(feeEv.gain).toBeGreaterThan(26 * 3);
    expect(sim.unconfirmed).toBe(feeEv.gain);
    expect(sim.ion).toBe(START_ION + 8);
  });
});

/* ============================================================== 5–6 ====== */

describe("Pick One of Three, Synergy, draft determinism", () => {
  it("offers three unique cards with mixed primary tags, deterministic per seed, and excludes owned perks", () => {
    for (let seed = 0; seed < 200; seed++) {
      for (const idx of [0, 1]) {
        const offers = getDraftOffers(seed, idx, []);
        expect(offers).toHaveLength(3);
        expect(new Set(offers).size).toBe(3);
        expect(new Set(offers.map((id) => PERKS[id].primary)).size).toBeGreaterThan(1);
        expect(getDraftOffers(seed, idx, [])).toEqual(offers);
      }
    }
    const owned = PERK_ORDER.slice(0, 6);
    const offers = getDraftOffers(12345, 0, owned);
    expect(offers).toHaveLength(3);
    for (const id of offers) expect(owned).not.toContain(id);
    expect(getDraftOffers(1, 0, PERK_ORDER.slice(0, 8))).toHaveLength(1);
    expect(getDraftOffers(1, 0, PERK_ORDER)).toHaveLength(0);
    const first = getDraftOffers(42, 0, []);
    expect(autoPickOffer(first)).toBe(first[0]);
    expect(Object.keys(PERKS)).toHaveLength(9);
  });

  it("tags carry named synergies that activate when the partner perk is owned", () => {
    expect(synergyLabelForOffer("perfect_focus", [])).toMatchObject({ name: "Apex Loop", active: false });
    expect(synergyLabelForOffer("perfect_focus", ["wide_vault"])).toMatchObject({ name: "Apex Loop", active: true });
    const sim = new RunSim(makeTrack());
    sim.applyPerk("wide_vault");
    sim.applyPerk("wide_vault");
    expect(sim.perks).toEqual(["wide_vault"]);
    expect(sim.apexLoop).toBe(false);
    expect(sim.perfectVaultThreshold).toBeCloseTo(1.85, 5);
    sim.applyPerk("perfect_focus");
    expect(sim.apexLoop).toBe(true);
    expect(sim.perfectVaultThreshold).toBeCloseTo(1.75, 5);
    expect(sim.perfectBaseMult).toBeCloseTo(4.5, 5);
    sim.applyPerk("lightning_link");
    expect(sim.feedbackLoop).toBe(true);
    expect(sim.hashStorm).toBe(false);
    sim.applyPerk("magnet_hash");
    expect(sim.hashStorm).toBe(true);
    sim.applyPerk("overclock");
    expect(sim.maxExtract).toBe(false);
    sim.applyPerk("fee_sniper");
    expect(sim.maxExtract).toBe(true);
    expect(sim.goldenPull).toBe(true);
    sim.applyPerk("gap_glider");
    expect(sim.afterburner).toBe(true);
    sim.applyPerk("cold_storage");
    expect(sim.shieldCharges).toBe(1);
    sim.applyPerk("insure_pot");
    expect(sim.escrow).toBe(true);
    expect(Object.keys(PERKS)).toHaveLength(9);
    expect(PERK_ORDER).toHaveLength(9);
  });
});

/* ============================================================ 7, 8, 19 === */

describe("Hard Counters and One Resource, Two Uses (Ion)", () => {
  it("Dash bounces off a Heavy Bulwark; Pulse (Ranged) breaks it", () => {
    const bulwark = { kind: "bulwark" as const, id: 1, s: 30, lane: 0 as const, x: 0, sector: 2 };
    // Dash test: position just before the bulwark and dash in.
    const dashSim = new RunSim(makeTrack({ bulwarks: [bulwark] }));
    dashSim.s = 28.6;
    const dashEvents: SimEvent[] = [];
    let dashed = false;
    stepFor(
      dashSim,
      0.35,
      (s) => {
        if (!dashed && s.s >= 28.9) {
          dashed = true;
          return { dashPressed: true };
        }
        return {};
      },
      (e) => dashEvents.push(...e),
    );
    expect(dashed).toBe(true);
    expect(dashSim.defeatedBulwarks.has(1)).toBe(false);
    expect(dashEvents.some((e) => e.type === "hit" && e.kind === "bulwark")).toBe(true);

    // Pulse test: locked denial first, then unlocked ranged break.
    const pulseSim = new RunSim(makeTrack({ bulwarks: [bulwark] }));
    pulseSim.step(1 / 120, { ...NO_INPUT, pulsePressed: true });
    expect(pulseSim.events.some((e) => e.type === "pulseDenied" && e.reason === "locked")).toBe(true);
    pulseSim.pulseUnlocked = true;
    pulseSim.ion = 100;
    pulseSim.step(1 / 120, { ...NO_INPUT, pulsePressed: true });
    expect(pulseSim.defeatedBulwarks.has(1)).toBe(true);
    // 100 − 50 Pulse cost + 10 Ion refunded for breaking the counter-enemy.
    expect(pulseSim.ion).toBe(100 - ION_COST + 10);
    expect(pulseSim.events.some((e) => e.type === "enemyKill" && e.kind === "bulwark" && e.by === "pulse")).toBe(true);
    expect(pulseSim.events.some((e) => e.type === "pulse" && e.hits === 1)).toBe(true);
  });

  it("Spitter telegraphs (wind-up → strike → recovery), hits an idle lane, is dodged by switching lane, and dies to Dash", () => {
    const spitter = { kind: "spitter" as const, id: 1, s: 30, lane: 0 as const, x: 0, sector: 2 };
    // Idle in lane: windup event, then strike damages.
    const sim = new RunSim(makeTrack({ spitters: [spitter] }));
    const events: SimEvent[] = [];
    stepFor(sim, 0.3, undefined, (e) => events.push(...e));
    expect(sim.spitterStates.get(1)?.phase).toBe("windup");
    const tel = events.find((e) => e.type === "telegraph") as Extract<SimEvent, { type: "telegraph" }>;
    expect(tel).toBeTruthy();
    expect(tel.windup).toBeCloseTo(0.62, 5);
    expect(tel.strike).toBeCloseTo(0.14, 5);
    expect(tel.recovery).toBeCloseTo(0.85, 5);
    expect(tel.lane).toBe(0);
    stepFor(sim, 0.45, undefined, (e) => events.push(...e));
    expect(events.some((e) => e.type === "spitterStrike")).toBe(true);
    expect(events.some((e) => e.type === "hit" && e.kind === "spitter")).toBe(true);
    // Recovery → done after the full cycle.
    const simDone = new RunSim(makeTrack({ spitters: [{ ...spitter, s: 90 }] }));
    simDone.s = 60; // within trigger distance (30 m) without reaching the eye
    stepFor(simDone, 1.75);
    expect(simDone.spitterStates.get(1)?.phase).toBe("done");

    // Dodge: switch to the left lane before the strike resolves.
    const dodge = new RunSim(makeTrack({ spitters: [{ ...spitter, s: 90 }] }));
    dodge.s = 60;
    const dodgeEvents: SimEvent[] = [];
    let moved = false;
    stepFor(
      dodge,
      0.85,
      (s) => {
        if (!moved && s.time >= 0.2) {
          moved = true;
          return { leftPressed: true };
        }
        return {};
      },
      (e) => dodgeEvents.push(...e),
    );
    expect(dodgeEvents.some((e) => e.type === "spitterStrike")).toBe(true);
    expect(dodgeEvents.some((e) => e.type === "hit" && e.kind === "spitter")).toBe(false);

    // Dash kills: position close enough that the wind-up never fires before impact.
    const killer = new RunSim(makeTrack({ spitters: [spitter] }));
    killer.s = 28.4;
    killer.x = 0;
    killer.lane = 0;
    let dashed = false;
    const killEvents: SimEvent[] = [];
    stepFor(
      killer,
      0.25,
      (s) => {
        if (!dashed && s.s >= 28.6) {
          dashed = true;
          return { dashPressed: true };
        }
        return {};
      },
      (e) => killEvents.push(...e),
    );
    expect(killer.defeatedSpitters.has(1)).toBe(true);
    expect(killEvents.some((e) => e.type === "enemyKill" && e.kind === "spitter" && e.by === "dash")).toBe(true);
    expect(killEvents.some((e) => e.type === "hit")).toBe(false);
  });

  it("Zipper (Fast): Jump stomps it, Dash only phases past it, idling gets rammed", () => {
    const zipper = { kind: "zipper" as const, id: 1, s: 34, lane: 0 as const, x: 0, sector: 2 };
    // Jump stomp (warm the speed ramp so the collision arrives at jump apex height).
    const jumper = new RunSim(makeTrack({ zippers: [zipper] }));
    jumper.time = 1.2;
    jumper.s = 26;
    let jumped = false;
    const jumpEvents: SimEvent[] = [];
    stepFor(
      jumper,
      0.4,
      (s) => {
        if (!jumped && s.grounded) {
          jumped = true;
          return { jumpPressed: true, jumpHeld: true };
        }
        return { jumpHeld: true };
      },
      (e) => jumpEvents.push(...e),
    );
    expect(jumper.defeatedZippers.has(1)).toBe(true);
    expect(jumpEvents.some((e) => e.type === "enemyKill" && e.kind === "zipper" && e.by === "jump")).toBe(true);
    expect(jumpEvents.some((e) => e.type === "hit")).toBe(false);

    // Dash phases past without destroying it or getting hit.
    const dasher = new RunSim(makeTrack({ zippers: [zipper] }));
    dasher.time = 1.2;
    dasher.s = 27.5;
    let dashed = false;
    const dashEvents: SimEvent[] = [];
    stepFor(
      dasher,
      0.3,
      (s) => {
        if (!dashed && s.grounded) {
          dashed = true;
          return { dashPressed: true };
        }
        return {};
      },
      (e) => dashEvents.push(...e),
    );
    expect(dashed).toBe(true);
    expect(dashEvents.some((e) => e.type === "hit")).toBe(false);
    expect(dashEvents.some((e) => e.type === "enemyKill" && e.kind === "zipper")).toBe(false);

    // Idle runner is rammed.
    const idle = new RunSim(makeTrack({ zippers: [{ ...zipper, s: 30 }] }));
    idle.time = 1.2;
    idle.s = 26;
    const idleEvents: SimEvent[] = [];
    stepFor(idle, 0.4, undefined, (e) => idleEvents.push(...e));
    expect(idleEvents.some((e) => e.type === "hit" && e.kind === "zipper")).toBe(true);
  });

  it("Shield and Pulse share one Ion bar: 50 Ion each, and both cannot be afforded at once", () => {
    // Starting Ion (25) is not enough for either.
    const sim = new RunSim(makeTrack());
    sim.step(1 / 120, { ...NO_INPUT, shieldPressed: true });
    expect(sim.events.some((e) => e.type === "shieldDenied" && e.reason === "ion")).toBe(true);
    sim.step(1 / 120, { ...NO_INPUT, pulsePressed: true });
    expect(sim.events.some((e) => e.type === "pulseDenied")).toBe(true);
    expect(sim.shieldCharges).toBe(0);

    // Exactly enough for one use.
    sim.ion = 60;
    sim.step(1 / 120, { ...NO_INPUT, shieldPressed: true });
    expect(sim.shieldCharges).toBe(1);
    expect(sim.ion).toBe(10);
    sim.step(1 / 120, { ...NO_INPUT, shieldPressed: true });
    expect(sim.events.some((e) => e.type === "shieldDenied" && e.reason === "active")).toBe(true);
    sim.pulseUnlocked = true;
    sim.step(1 / 120, { ...NO_INPUT, pulsePressed: true });
    expect(sim.events.some((e) => e.type === "pulseDenied" && e.reason === "ion")).toBe(true);

    // Shield absorbs a hazard and protects the pot; the wall shatters.
    const wall = { kind: "barrier" as const, id: 4, s: 30, x: 0, lane: 0 as const, sector: 0 };
    const shielded = new RunSim(makeTrack({ barriers: [wall], obstacles: [wall] }));
    shielded.ion = 50;
    shielded.unconfirmed = 500;
    shielded.step(1 / 120, { ...NO_INPUT, shieldPressed: true });
    expect(shielded.shieldCharges).toBe(1);
    expect(shielded.ion).toBe(0);
    const events: SimEvent[] = [];
    stepFor(shielded, 1.7, undefined, (e) => events.push(...e));
    const broke = events.find((e) => e.type === "shieldBreak") as Extract<SimEvent, { type: "shieldBreak" }>;
    expect(broke).toBeTruthy();
    expect(broke.savedPot).toBe(500);
    expect(shielded.shieldCharges).toBe(0);
    // The saved pot survives, and the shattered barrier still pays its +120 × Sync reward (×1.04 = 125).
    expect(shielded.unconfirmed).toBe(625);
    expect(events.some((e) => e.type === "hit")).toBe(false);
    expect(shielded.brokenObstacles.has(4)).toBe(true);
  });

  it("Escrow synergy auto-banks the saved pot when a Shield breaks", () => {
    const wall = { kind: "barrier" as const, id: 4, s: 30, x: 0, lane: 0 as const, sector: 0 };
    const sim = new RunSim(makeTrack({ barriers: [wall], obstacles: [wall] }));
    sim.applyPerk("cold_storage");
    sim.applyPerk("insure_pot");
    expect(sim.shieldCharges).toBe(1);
    sim.unconfirmed = 500;
    const events: SimEvent[] = [];
    stepFor(sim, 1.7, undefined, (e) => events.push(...e));
    expect(events.some((e) => e.type === "shieldBreak")).toBe(true);
    // Escrow banks the saved 500 (+15% Insured Vault = 575); the barrier's own reward stays unconfirmed.
    expect(sim.banked).toBeGreaterThanOrEqual(575);
    expect(sim.unconfirmed).toBeLessThan(500);
    expect(events.some((e) => e.type === "bank")).toBe(true);
  });

  it("Ion Latch unlocks at the Genesis gate (+50 Ion, tool event) and Pulse latches all three Vaults within 42 m from any lane", () => {
    expect(PULSE_RANGE).toBe(42);
    const vaults = [
      { id: 1, s: TOOL_UNLOCK_S + 54, x: -2.45, y: 5, lane: -1 as const, sector: 2 },
      { id: 2, s: TOOL_UNLOCK_S + 120, x: 0, y: 5, lane: 0 as const, sector: 2 },
      { id: 3, s: TOOL_UNLOCK_S + 184, x: 2.45, y: 5, lane: 1 as const, sector: 2 },
    ];
    const track = makeTrack({ vaults, finishS: 1000 });
    const sim = new RunSim(track);
    const events: SimEvent[] = [];
    expect(sim.pulseUnlocked).toBe(false);
    stepUntil(sim, () => sim.s >= TOOL_UNLOCK_S + 2, undefined, (e) => events.push(...e));
    const tool = events.find((e) => e.type === "tool") as Extract<SimEvent, { type: "tool" }>;
    expect(tool).toBeTruthy();
    expect(sim.pulseUnlocked).toBe(true);
    expect(sim.ion).toBe(START_ION + 50);

    // First vault, still in the centre lane — lane doesn't matter for the latch.
    sim.ion = 100;
    stepUntil(sim, () => sim.s >= TOOL_UNLOCK_S + 15);
    sim.step(1 / 120, { ...NO_INPUT, pulsePressed: true });
    expect(sim.vaultsCollected).toBe(1);
    expect(sim.collectedVaults.has(1)).toBe(true);
    expect(sim.collectedVaults.has(2)).toBe(false);
    expect(sim.events.some((e) => e.type === "vault" && e.id === 1)).toBe(true);

    sim.ion = 100;
    stepUntil(sim, () => sim.s >= TOOL_UNLOCK_S + 110);
    sim.step(1 / 120, { ...NO_INPUT, pulsePressed: true });
    expect(sim.vaultsCollected).toBe(2);
    expect(sim.collectedVaults.has(2)).toBe(true);

    sim.ion = 100;
    stepUntil(sim, () => sim.s >= TOOL_UNLOCK_S + 175);
    sim.step(1 / 120, { ...NO_INPUT, pulsePressed: true });
    expect(sim.vaultsCollected).toBe(3);
    expect(sim.collectedVaults.has(3)).toBe(true);
    // Base vault payout is scaled by Sync (combo raised before the payout), so it exceeds VAULT_BASE.
    expect(sim.score).toBeGreaterThan(VAULT_BASE * 3);
  });
});

/* ========================================================= 10–12 ======== */

describe("Power Spike (Overdrive), Comeback and Closing Space", () => {
  it("Overdrive core: 10 s unstoppable, 2× pot, Speed +8%, warning ticks at 3-2-1, contact shatters hazards", () => {
    const wall = { kind: "wall" as const, id: 5, s: 31, lane: 0 as const, x: 0, sector: 0 };
    const track = makeTrack({
      overdrivePickup: { s: 28, x: 0, y: 1.45, lane: 0 },
      walls: [wall],
      obstacles: [wall],
    });
    const sim = new RunSim(track);
    const events: SimEvent[] = [];
    stepUntil(sim, () => sim.overdriveTimer > 0, undefined, (e) => events.push(...e));
    const start = events.find((e) => e.type === "overdriveStart") as Extract<SimEvent, { type: "overdriveStart" }>;
    expect(start).toBeTruthy();
    expect(start.duration).toBe(10);
    expect(sim.overdriveTimer).toBeGreaterThan(9.8);
    expect(sim.snapshot().overdrive).toBeGreaterThan(9.8);

    // Speed +8% and contact shatters the wall without a dash.
    stepFor(sim, 0.25, undefined, (e) => events.push(...e));
    expect(sim.speed / sim.baseSpeed).toBeGreaterThan(1.075);
    expect(sim.brokenObstacles.has(5)).toBe(true);
    expect(events.some((e) => e.type === "shatter" && e.by === "overdrive")).toBe(true);
    expect(events.some((e) => e.type === "hit")).toBe(false);

    // Warning ticks in the final 3 s of a full 10 s Overdrive.
    const warnSim = new RunSim(makeTrack({ overdrivePickup: { s: 28, x: 0, y: 1.45, lane: 0 } }));
    const warnEvents: SimEvent[] = [];
    stepUntil(warnSim, () => warnSim.overdriveTimer > 0, undefined, (e) => warnEvents.push(...e));
    expect(warnSim.overdriveTimer).toBeGreaterThan(OVERDRIVE_WARNING + 6);
    stepFor(warnSim, 10.25, undefined, (e) => warnEvents.push(...e));
    const ticks = warnEvents.filter((e) => e.type === "overdriveWarning").map((e) => (e as Extract<SimEvent, { type: "overdriveWarning" }>).secondsLeft);
    expect(ticks).toEqual([3, 2, 1]);
    expect(warnEvents.filter((e) => e.type === "overdriveEnd")).toHaveLength(1);
    expect(warnSim.overdriveTimer).toBe(0);
  });

  it("Overdrive doubles pot gains (shared global multiplier)", () => {
    const sat = { id: 1, s: 30, x: 0, y: 1.1, sector: 0 };
    const run = (overdrive: boolean): number => {
      const sim = new RunSim(makeTrack({ sats: [sat] }));
      if (overdrive) sim.overdriveTimer = 6;
      const events: SimEvent[] = [];
      stepUntil(sim, () => sim.sats === 1, undefined, (e) => events.push(...e));
      return (events.find((e) => e.type === "sat") as Extract<SimEvent, { type: "sat" }>).gain;
    };
    const normal = run(false);
    const boosted = run(true);
    expect(normal).toBe(26);
    expect(boosted).toBe(52);
  });

  it("Comeback: tailwind fades in behind the target pace (+speed, +gains, longer boosts) and never overshoots 1", () => {
    const track = makeTrack({ parTime: 30, finishS: 900 });
    // pace at s=100 is 30 * 100 / 900 = 3.333 s
    const probe = (time: number): { sim: RunSim; gain: number } => {
      const sim = new RunSim(makeTrack({ parTime: 30, finishS: 900, sats: [{ id: 1, s: 101, x: 0, y: 1.1, sector: 0 }] }));
      sim.s = 100;
      sim.x = 0;
      sim.time = time;
      const events: SimEvent[] = [];
      sim.step(1 / 120, NO_INPUT);
      events.push(...sim.events);
      for (let i = 0; i < 8 && sim.sats === 0; i++) {
        sim.step(1 / 120, NO_INPUT);
        events.push(...sim.events);
      }
      const ev = events.find((e) => e.type === "sat") as Extract<SimEvent, { type: "sat" }>;
      return { sim, gain: ev?.gain ?? 0 };
    };
    const onPace = probe(30 * (100 / 900));
    const behind = probe(30 * (100 / 900) + 3.5);
    expect(onPace.sim.comeback).toBeLessThan(0.01);
    expect(behind.sim.comeback).toBe(1);
    expect(behind.sim.speed / onPace.sim.speed).toBeGreaterThan(1.07);
    expect(behind.gain).toBeGreaterThan(onPace.gain * 1.2);

    const fade = new RunSim(track);
    fade.s = 300; // pace = 10 s
    fade.time = 11.5;
    expect(fade.comeback).toBeCloseTo(0.5, 5);
    fade.time = 9.5;
    expect(fade.comeback).toBe(0);
    fade.time = 20;
    expect(fade.comeback).toBe(1);
  });

  it("Closing Space: five shrinking steps, zone steps fire once, outside drains only unconfirmed pot", () => {
    const steps: ZoneStep[] = [
      { s: 40, halfWidth: 3.2 },
      { s: 60, halfWidth: 1.0 },
    ];
    expect(zoneAt(steps, 30)).toMatchObject({ index: 0, nextS: 40 });
    expect(zoneAt(steps, 50)).toMatchObject({ index: 1, halfWidth: 3.2, nextS: 60 });
    expect(zoneAt(steps, 70)).toMatchObject({ index: 2, halfWidth: 1.0, nextS: null });

    const sim = new RunSim(makeTrack({ zoneSteps: steps }));
    // Build up normal speed first.
    stepFor(sim, 1.2);
    sim.s = 59.4;
    sim.lane = 0;
    sim.x = 0;
    sim.unconfirmed = 1000;
    sim.banked = 500;
    const events: SimEvent[] = [];
    stepFor(sim, 0.12, undefined, (e) => events.push(...e));
    expect(sim.zoneStepIndex).toBe(2);
    // Teleporting from before step 1 crossed both boundaries; index 2 is announced exactly once.
    const step2 = events.filter((e) => e.type === "zoneStep" && e.index === 2);
    expect(step2).toHaveLength(1);
    expect((step2[0] as Extract<SimEvent, { type: "zoneStep" }>).halfWidth).toBe(1.0);
    // Centre lane is safe.
    expect(sim.outsideSafeZone).toBe(false);
    expect(sim.unconfirmed).toBe(1000);

    // Step out to the right lane: pot drains, banked stays safe, status event fires once.
    sim.lane = 1;
    sim.x = 2.45;
    stepFor(sim, 0.1, undefined, (e) => events.push(...e));
    expect(sim.outsideSafeZone).toBe(true);
    expect(events.some((e) => e.type === "zoneStatus" && e.outside)).toBe(true);
    stepFor(sim, 0.5, undefined, (e) => events.push(...e));
    expect(sim.unconfirmed).toBeLessThan(900);
    expect(sim.unconfirmed).toBeGreaterThan(600);
    expect(sim.banked).toBe(500);
    expect(events.filter((e) => e.type === "zoneStatus" && e.outside)).toHaveLength(1);

    // Re-enter the centre lane: drain stops.
    const frozen = sim.unconfirmed;
    sim.lane = 0;
    sim.x = 0;
    stepFor(sim, 0.12, undefined, (e) => events.push(...e));
    expect(sim.outsideSafeZone).toBe(false);
    expect(events.some((e) => e.type === "zoneStatus" && !e.outside)).toBe(true);
    expect(sim.unconfirmed).toBeCloseTo(frozen, 5);
  });
});

/* ========================================================= 15–18 ======== */

describe("Surprise Reward, Hidden Shortcut, Ghost helpers and Tension/Release", () => {
  it("Chests mostly give a small reward; a non-jackpot chest at 29 pity is forced into a jackpot and resets pity", () => {
    const common = new RunSim(makeTrack({ chests: [{ id: 1, s: 30, x: 0, y: 0.9, lane: 0, sector: 0, jackpot: false }] }));
    const commonEvents: SimEvent[] = [];
    stepUntil(common, () => common.chestsOpened === 1, undefined, (e) => commonEvents.push(...e));
    const c = commonEvents.find((e) => e.type === "chest") as Extract<SimEvent, { type: "chest" }>;
    expect(c.jackpot).toBe(false);
    expect(c.gain).toBeGreaterThanOrEqual(120);
    expect(c.gain).toBeLessThan(300);
    expect(c.ion).toBe(12);
    expect(common.chestPity).toBe(1);
    expect(common.ion).toBe(START_ION + CHEST_COMMON_ION);
    expect(common.boostTimer).toBe(0);

    const forced = new RunSim(makeTrack({ chests: [{ id: 1, s: 30, x: 0, y: 0.9, lane: 0, sector: 0, jackpot: false }] }), { chestPity: 29 });
    const forcedEvents: SimEvent[] = [];
    stepUntil(forced, () => forced.chestsOpened === 1, undefined, (e) => forcedEvents.push(...e));
    const j = forcedEvents.find((e) => e.type === "chest") as Extract<SimEvent, { type: "chest" }>;
    expect(j.jackpot).toBe(true);
    expect(j.gain).toBeGreaterThanOrEqual(1200);
    expect(j.ion).toBe(CHEST_JACKPOT_ION);
    expect(forced.chestPity).toBe(0);
    expect(forced.jackpots).toBe(1);
    expect(forced.boostTimer).toBeGreaterThan(1.0);
    expect(forced.ion).toBe(START_ION + CHEST_JACKPOT_ION);
  });

  it("the 5% seeded jackpot rate is rare but present across 250 blocks", () => {
    let chests = 0;
    let jackpots = 0;
    for (let i = 0; i < 250; i++) {
      const t = generateTrack({ mode: "custom", seed: `CHEST-${i}-${i * 3571}` });
      chests += t.chests.length;
      jackpots += t.chests.filter((c) => c.jackpot).length;
    }
    expect(chests).toBeGreaterThan(800);
    const rate = jackpots / chests;
    expect(rate).toBeGreaterThan(0.015);
    expect(rate).toBeLessThan(0.1);
  });

  it("Hidden Sidechain: a double jump through the high ring warps ahead (10–15% saving), a single jump does not", () => {
    const shortcut = { s: 30, x: 0, y: 5, exitS: 140, warp: 110 };
    const track = makeTrack({ shortcut });
    // Double jump: first jump at 22, second at ~25.5, crosses the ring above the 2.75 m gate.
    const sim = new RunSim(track);
    const events: SimEvent[] = [];
    let jump1 = false;
    let jump2 = false;
    stepFor(
      sim,
      1.9,
      (s) => {
        if (!jump1 && s.s >= 22 && s.grounded) {
          jump1 = true;
          return { jumpPressed: true, jumpHeld: true };
        }
        if (jump1 && !jump2 && s.y > 1.35 && s.vy > 0) {
          jump2 = true;
          return { jumpPressed: true, jumpHeld: true };
        }
        return { jumpHeld: true };
      },
      (e) => events.push(...e),
    );
    expect(jump2).toBe(true);
    const ev = events.find((e) => e.type === "shortcut") as Extract<SimEvent, { type: "shortcut" }>;
    expect(ev).toBeTruthy();
    expect(ev.entryS).toBe(30);
    expect(ev.exitS).toBe(140);
    expect(ev.warp).toBe(110);
    expect(sim.shortcutUsed).toBe(true);
    expect(sim.s).toBeGreaterThanOrEqual(140);
    expect(sim.unconfirmed).toBeGreaterThanOrEqual(SHORTCUT_BONUS);

    // Single jump never reaches 2.75 m and passes the ring harmlessly.
    const single = new RunSim(track);
    let jumped = false;
    const singleEvents: SimEvent[] = [];
    stepFor(
      single,
      1.9,
      (s) => {
        if (!jumped && s.s >= 24 && s.grounded) {
          jumped = true;
          return { jumpPressed: true, jumpHeld: true };
        }
        return { jumpHeld: true };
      },
      (e) => singleEvents.push(...e),
    );
    expect(jumped).toBe(true);
    expect(single.shortcutUsed).toBe(false);
    expect(singleEvents.some((e) => e.type === "shortcut")).toBe(false);
    expect(single.s).toBeLessThan(100);
  });

  it("Tension & Release: rest zones register and sim.inRest tracks the quiet stretch", () => {
    const rests = [{ s0: 60, s1: 86, sector: 0 }];
    expect(isInRest(rests, 59)).toBe(false);
    expect(isInRest(rests, 60)).toBe(true);
    expect(isInRest(rests, 85.9)).toBe(true);
    expect(isInRest(rests, 86)).toBe(false);
    const sim = new RunSim(makeTrack({ rests }));
    stepUntil(sim, () => sim.s >= 58);
    expect(sim.inRest).toBe(false);
    stepUntil(sim, () => sim.s >= 62);
    expect(sim.inRest).toBe(true);
    stepUntil(sim, () => sim.s > 88);
    expect(sim.inRest).toBe(false);
  });

});

/* ---------------------------------------------------- localStorage mock -- */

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

describe("protocol storage", () => {
  beforeEach(() => {
    const mem = new MemoryStorage();
    (globalThis as unknown as { window: { localStorage: MemoryStorage } }).window = { localStorage: mem };
    (globalThis as unknown as { localStorage: MemoryStorage }).localStorage = mem;
  });
  afterEach(() => {
    delete (globalThis as unknown as { window?: unknown }).window;
    delete (globalThis as unknown as { localStorage?: unknown }).localStorage;
  });

  it("stores and reloads ghost samples at 20 Hz and interpolates s/time queries", () => {
    // 20 Hz samples: t = i * 0.05, s = 2 + 20 * t (capped at 100)
    const samples: number[] = [];
    for (let i = 0; i < 20; i++) {
      const t = i * 0.05;
      samples.push(t, Math.min(100, 2 + 20 * t), 0, 0);
    }
    saveGhost("SEED-A", 4.9, samples);
    const ghost = loadGhost("SEED-A");
    expect(ghost).not.toBeNull();
    if (!ghost) return;
    expect(ghost.time).toBe(4.9);
    expect(ghost.samples.length).toBe(80);
    expect(ghostSampleAt(ghost, 0.025)?.s).toBeCloseTo(2.5, 3);
    expect(ghostSAtTime(ghost, 0.5)).toBeCloseTo(12, 1);
    expect(ghostTimeAtS(ghost, 12)).toBeCloseTo(0.5, 1);
    expect(loadGhost("MISSING")).toBeNull();
    expect(ghostTimeAtS(ghost, 500)).toBeNull();
  });

  it("persists chest pity state with clamping and tolerates corrupt JSON", () => {
    expect(loadChestState()).toEqual({ pity: 0, jackpots: 0, opened: 0 });
    saveChestState({ pity: 29, jackpots: 2, opened: 41 });
    expect(loadChestState()).toEqual({ pity: 29, jackpots: 2, opened: 41 });
    saveChestState({ pity: 50, jackpots: -1, opened: 3 });
    expect(loadChestState()).toEqual({ pity: 29, jackpots: 0, opened: 3 });
    (globalThis as unknown as { localStorage: MemoryStorage }).localStorage.setItem("nonce-rush.ghosts.v1", "{not json");
    expect(loadGhost("SEED-A")).toBeNull();
    (globalThis as unknown as { localStorage: MemoryStorage }).localStorage.setItem("nonce-rush.chests.v1", "garbage");
    expect(loadChestState()).toEqual({ pity: 0, jackpots: 0, opened: 0 });
  });
});
