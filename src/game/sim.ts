/**
 * Nonce Rush — pure deterministic run simulation ("Protocol 21").
 *
 * New systems on top of the original movement core:
 *  • Press Your Luck — unconfirmed pot, manual BANK, pot loss on hits
 *  • Combo Meter — 2.2 s Sync timer refilled by every success
 *  • Perfect Timing — 100 ms-class Perfect Vault / Perfect Dash windows (3× reward)
 *  • Pick One of Three + Synergy — draft perks applied through applyPerk()
 *  • Hard Counters — Dash → Spitter, Pulse → Bulwark, Jump → Zipper
 *  • One Resource, Two Uses — Ion Charge powers Pulse (offense) or Shield (defense)
 *  • Telegraphed Danger — Spitter wind-up → strike → recovery
 *  • The Power Spike — rare Overdrive core: unstoppable contact-shatter run
 *  • The Comeback — tailwind + richer pickups when behind target pace
 *  • The Closing Space — shrinking safe zone with pot drain outside
 *  • The Surprise Reward — chests with seeded 5% jackpots + 30-chest pity
 *  • The Hidden Shortcut — high double-jump Sidechain ring skipping 104–160 m
 *  • The Power Spike / Overdrive / vaults / tool unlock at s=680
 *
 * Track-space coordinates:
 *   s = metres along the chain, x = lateral offset, y = height above road.
 */
import {
  BASE_SPEEDS,
  FINISH_S,
  LANE_WIDTH,
  LANE_X,
  SECTOR_BOUNDS,
  TOOL_UNLOCK_S,
  isInRest,
  isOverGap,
  sectorAt,
  sweeperX,
  zoneAt,
  type BarrierObstacle,
  type BulwarkEnemy,
  type ChestPickup,
  type FeePacket,
  type Gap,
  type Lane,
  type NoncePickup,
  type SatPickup,
  type ShortcutGate,
  type SpitterEnemy,
  type TrackData,
  type VaultPickup,
  type ZipperEnemy,
} from "./track";
import { clamp, smoothstep } from "./rng";
import { PERKS, type PerkId } from "./draft";

export const GRAVITY = 38;
export const JUMP_V = 12.8;
export const DOUBLE_JUMP_V = 11.8;
export const JUMP_CUT = 0.52;
export const DASH_DURATION = 0.26;
export const DASH_COOLDOWN = 1.75;
export const DASH_SPEED_BOOST = 0.9;
export const BOOST_DURATION = 1.25;
export const BOOST_MULT = 1.22;
export const STUMBLE_TIME = 0.58;
export const INVULN_TIME = 0.95;
export const FALL_TIME = 0.42;
export const RESPAWN_AHEAD = 3.0;
export const PLAYER_CENTER = 1.0;
export const COYOTE_TIME = 0.11;
export const JUMP_BUFFER_TIME = 0.13;
export const START_RAMP_TIME = 0.7;
export const START_S = 2.0;
export const GAP_JUMP_LEAD = 4.4;

/* Protocol 21 tuning */
export const COMBO_WINDOW = 2.2;
export const PERFECT_VAULT_Y = 2.05;
export const PERFECT_DASH_WINDOW = 0.12;
export const ION_MAX = 100;
export const ION_COST = 50;
export const START_ION = 25;
export const TOOL_UNLOCK_BONUS_ION = 50;
export const OVERDRIVE_DURATION = 10.0;
export const OVERDRIVE_WARNING = 3.0;
export const OVERDRIVE_SPEED_MULT = 1.08;
export const OVERDRIVE_GAIN_MULT = 2.0;
export const PULSE_RANGE = 42;
export const PULSE_LANE_RANGE = 24;
export const VAULT_BASE = 350;
export const FEE_BASE = 300;
export const CHEST_COMMON_BASE = 120;
export const CHEST_COMMON_ION = 12;
export const CHEST_JACKPOT_BASE = 1200;
export const CHEST_JACKPOT_ION = 50;
export const CHEST_JACKPOT_BOOST = 1.5;
export const CHEST_PITY_LIMIT = 30;
export const SHORTCUT_BONUS = 500;
export const COMEBACK_WINDOW = 3.0;
export const COMEBACK_SPEED = 0.08;
export const COMEBACK_GAIN = 0.25;
export const SYNC_STEP = 0.04;
export const SYNC_CAP = 30;
export const SPITTER_TRIGGER = 36;
export const SPITTER_WINDUP = 0.62;
export const SPITTER_STRIKE = 0.14;
export const SPITTER_RECOVERY = 0.85;
export const SPITTER_BEAM_REACH = 44;
export const ZIPPER_SPEED = 6.5;

export interface SimInput {
  leftPressed: boolean;
  rightPressed: boolean;
  jumpHeld: boolean;
  jumpPressed: boolean;
  dashPressed: boolean;
  bankPressed: boolean;
  pulsePressed: boolean;
  shieldPressed: boolean;
}

export const NO_INPUT: SimInput = Object.freeze({
  leftPressed: false,
  rightPressed: false,
  jumpHeld: false,
  jumpPressed: false,
  dashPressed: false,
  bankPressed: false,
  pulsePressed: false,
  shieldPressed: false,
});

export type HitKind = "barrier" | "wall" | "sweeper" | "bulwark" | "spitter" | "zipper";
export type ShatterKind = "barrier" | "wall";
export type EnemyKind = "bulwark" | "spitter" | "zipper";
export type KillBy = "dash" | "pulse" | "jump" | "overdrive" | "shield";
export type PerfectKind = "vault" | "dash";

export type SimEvent =
  | { type: "lane"; lane: Lane }
  | { type: "jump"; double: boolean }
  | { type: "dash" }
  | { type: "dashDenied" }
  | { type: "land"; hard: boolean }
  | { type: "hit"; kind: HitKind; id: number; s: number; x: number }
  | { type: "potLost"; amount: number; reason: HitKind | "fall" }
  | { type: "bank"; amount: number; bonus: number; manual: boolean; ionGain: number }
  | { type: "shatter"; kind: ShatterKind; id: number; s: number; x: number; score: number; perfect: boolean; by: "dash" | "pulse" | "overdrive" | "shield" }
  | { type: "perfect"; kind: PerfectKind; id: number; s: number; x: number; bonus: number }
  | { type: "boost"; id: number; s: number; x: number; score: number }
  | { type: "sat"; id: number; s: number; x: number; y: number; gain: number; combo: number }
  | { type: "fee"; id: number; s: number; x: number; y: number; gain: number; combo: number }
  | { type: "nonce"; id: number; index: number; s: number; x: number; y: number; gain: number }
  | { type: "chest"; id: number; s: number; x: number; y: number; jackpot: boolean; gain: number; ion: number }
  | { type: "chain"; fromId: number; ids: number[]; count: number }
  | { type: "vault"; id: number; s: number; x: number; y: number; bonus: number }
  | { type: "pulse"; s: number; x: number; hits: number; vaults: number }
  | { type: "pulseDenied"; reason: "locked" | "ion" }
  | { type: "shield"; s: number }
  | { type: "shieldDenied"; reason: "ion" | "active" }
  | { type: "shieldBreak"; s: number; x: number; gap: boolean; savedPot: number }
  | { type: "tool"; s: number }
  | { type: "shortcut"; entryS: number; exitS: number; warp: number; x: number }
  | { type: "overdriveStart"; s: number; duration: number; x: number }
  | { type: "overdriveWarning"; secondsLeft: number }
  | { type: "overdriveEnd" }
  | { type: "telegraph"; enemyId: number; s: number; x: number; lane: Lane; windup: number; strike: number; recovery: number }
  | { type: "spitterStrike"; enemyId: number; s: number; x: number }
  | { type: "enemyKill"; kind: EnemyKind; id: number; s: number; x: number; score: number; by: KillBy; perfect: boolean }
  | { type: "zoneStep"; index: number; halfWidth: number; s: number }
  | { type: "zoneStatus"; outside: boolean; index: number }
  | { type: "comboEnd"; combo: number }
  | { type: "split"; boundary: number; time: number; delta: number; sectorIndex: number }
  | { type: "fall" }
  | { type: "respawn"; s: number; x: number }
  | { type: "finish"; time: number };

export interface SplitRecord {
  boundary: number;
  time: number;
  delta: number;
  sectorIndex: number;
}

export interface SimOptions {
  /** Number of chests since the last jackpot (for the 30-chest pity guarantee). */
  chestPity?: number;
}

export interface SpitterRuntime {
  phase: "idle" | "windup" | "strike" | "recovery" | "done";
  timer: number;
  dead: boolean;
}

export interface ZipperRuntime {
  s: number;
  active: boolean;
  dead: boolean;
}

export interface SimSnapshot {
  time: number;
  s: number;
  x: number;
  y: number;
  lane: Lane;
  speed: number;
  score: number;
  banked: number;
  unconfirmed: number;
  combo: number;
  comboTimer: number;
  sats: number;
  fees: number;
  nonces: number;
  chests: number;
  vaults: number;
  reorgs: number;
  ion: number;
  shield: number;
  overdrive: number;
  pulseUnlocked: boolean;
  shortcutUsed: boolean;
  outsideZone: boolean;
  zoneIndex: number;
  comeback: number;
  perks: PerkId[];
  finished: boolean;
  finishTime: number;
}

export class RunSim {
  readonly track: TrackData;
  time = 0;
  s = START_S;
  x = 0;
  y = 0;
  vy = 0;
  lane: Lane = 0;
  speed = 0;
  grounded = true;
  falling = false;
  fallTimer = 0;
  fallGap: Gap | null = null;
  respawnS = START_S;
  respawnX = 0;

  dashCooldown = 0;
  dashTimer = 0;
  boostTimer = 0;
  stumbleTimer = 0;
  invulnTimer = 0;
  coyoteTimer = 0;
  jumpBufferTimer = 0;
  jumpCount = 0;
  jumpCutApplied = false;

  combo = 0;
  comboTimer = 0;
  maxCombo = 0;
  sats = 0;
  fees = 0;
  nonces = 0;
  chestsOpened = 0;
  jackpots = 0;
  chestPity: number;
  banked = 0;
  unconfirmed = 0;
  finishBonus = 0;
  banksUsed = 0;
  reorgs = 0;
  finished = false;
  finishTime = 0;
  splits: SplitRecord[] = [];

  ion = START_ION;
  shieldCharges = 0;
  overdriveTimer = 0;
  pulseUnlocked = false;
  shortcutUsed = false;
  overdriveTaken = false;
  vaultsCollected = 0;

  perks: PerkId[] = [];
  private perkSet = new Set<PerkId>();

  brokenObstacles = new Set<number>();
  vaultedObstacles = new Set<number>();
  takenSats = new Set<number>();
  takenFees = new Set<number>();
  takenNonces = new Set<number>();
  takenBoosts = new Set<number>();
  takenChests = new Set<number>();
  collectedVaults = new Set<number>();
  defeatedBulwarks = new Set<number>();
  defeatedSpitters = new Set<number>();
  defeatedZippers = new Set<number>();

  spitterStates = new Map<number, SpitterRuntime>();
  zipperStates = new Map<number, ZipperRuntime>();

  private zoneIndex = 0;
  private outsideZone = false;
  private overdriveWarned = 0;
  private satChainCounter = 0;
  private nextSplitIndex = 0;

  events: SimEvent[] = [];

  constructor(track: TrackData, options: SimOptions = {}) {
    this.track = track;
    this.chestPity = options.chestPity ?? 0;
    this.initRuntime();
  }

  private initRuntime(): void {
    this.spitterStates.clear();
    for (const sp of this.track.spitters) this.spitterStates.set(sp.id, { phase: "idle", timer: 0, dead: false });
    this.zipperStates.clear();
    for (const z of this.track.zippers) this.zipperStates.set(z.id, { s: z.s, active: false, dead: false });
  }

  reset(): void {
    this.time = 0;
    this.s = START_S;
    this.x = 0;
    this.y = 0;
    this.vy = 0;
    this.lane = 0;
    this.speed = 0;
    this.grounded = true;
    this.falling = false;
    this.fallTimer = 0;
    this.fallGap = null;
    this.respawnS = START_S;
    this.respawnX = 0;
    this.dashCooldown = 0;
    this.dashTimer = 0;
    this.boostTimer = 0;
    this.stumbleTimer = 0;
    this.invulnTimer = 0;
    this.coyoteTimer = 0;
    this.jumpBufferTimer = 0;
    this.jumpCount = 0;
    this.jumpCutApplied = false;
    this.combo = 0;
    this.comboTimer = 0;
    this.maxCombo = 0;
    this.sats = 0;
    this.fees = 0;
    this.nonces = 0;
    this.chestsOpened = 0;
    this.jackpots = 0;
    this.banked = 0;
    this.unconfirmed = 0;
    this.finishBonus = 0;
    this.banksUsed = 0;
    this.reorgs = 0;
    this.finished = false;
    this.finishTime = 0;
    this.splits = [];
    this.ion = START_ION;
    this.shieldCharges = 0;
    this.overdriveTimer = 0;
    this.pulseUnlocked = false;
    this.shortcutUsed = false;
    this.overdriveTaken = false;
    this.vaultsCollected = 0;
    this.perks = [];
    this.perkSet.clear();
    this.brokenObstacles.clear();
    this.vaultedObstacles.clear();
    this.takenSats.clear();
    this.takenFees.clear();
    this.takenNonces.clear();
    this.takenBoosts.clear();
    this.takenChests.clear();
    this.collectedVaults.clear();
    this.defeatedBulwarks.clear();
    this.defeatedSpitters.clear();
    this.defeatedZippers.clear();
    this.zoneIndex = 0;
    this.outsideZone = false;
    this.overdriveWarned = 0;
    this.satChainCounter = 0;
    this.nextSplitIndex = 0;
    this.events = [];
    this.initRuntime();
  }

  /** Apply a draft perk. Safe to call only while the run is not finished. */
  applyPerk(id: PerkId): void {
    if (this.perkSet.has(id)) return;
    this.perks.push(id);
    this.perkSet.add(id);
    if (id === "cold_storage") this.shieldCharges = Math.min(1, this.shieldCharges + 1);
  }

  hasPerk(id: PerkId): boolean {
    return this.perkSet.has(id);
  }

  snapshot(): SimSnapshot {
    return {
      time: this.time,
      s: this.s,
      x: this.x,
      y: this.y,
      lane: this.lane,
      speed: this.speed,
      score: this.score,
      banked: this.banked,
      unconfirmed: this.unconfirmed,
      combo: this.combo,
      comboTimer: this.comboTimer,
      sats: this.sats,
      fees: this.fees,
      nonces: this.nonces,
      chests: this.chestsOpened,
      vaults: this.vaultsCollected,
      reorgs: this.reorgs,
      ion: this.ion,
      shield: this.shieldCharges,
      overdrive: this.overdriveTimer,
      pulseUnlocked: this.pulseUnlocked,
      shortcutUsed: this.shortcutUsed,
      outsideZone: this.outsideZone,
      zoneIndex: this.zoneIndex,
      comeback: this.comeback,
      perks: [...this.perks],
      finished: this.finished,
      finishTime: this.finishTime,
    };
  }

  get score(): number {
    return this.banked + this.unconfirmed;
  }

  get progress(): number {
    return clamp(this.s / this.track.finishS, 0, 1);
  }

  get dashReadyRatio(): number {
    return clamp(1 - this.dashCooldown / DASH_COOLDOWN, 0, 1);
  }

  get comboRatio(): number {
    return clamp(this.comboTimer / COMBO_WINDOW, 0, 1);
  }

  get syncMult(): number {
    return 1 + Math.min(SYNC_CAP, this.combo) * SYNC_STEP;
  }

  get sectorIndex(): number {
    return sectorAt(this.s).index;
  }

  get baseSpeed(): number {
    return BASE_SPEEDS[this.sectorIndex];
  }

  get speedMult(): number {
    return this.speed / Math.max(1, this.baseSpeed);
  }

  /** 0..1 tailwind based on how far behind the target pace the runner is. */
  get comeback(): number {
    const paceTarget = this.track.parTime * (this.s / this.track.finishS);
    return clamp((this.time - paceTarget) / COMEBACK_WINDOW, 0, 1);
  }

  get zoneStepIndex(): number {
    return this.zoneIndex;
  }

  get outsideSafeZone(): boolean {
    return this.outsideZone;
  }

  get overdriveWarningActive(): boolean {
    return this.overdriveTimer > 0 && this.overdriveTimer <= OVERDRIVE_WARNING;
  }

  get inRest(): boolean {
    return isInRest(this.track.rests, this.s);
  }

  get perfectVaultThreshold(): number {
    return PERFECT_VAULT_Y - (this.hasPerk("wide_vault") ? 0.2 : 0) - (this.hasPerk("perfect_focus") ? 0.1 : 0);
  }

  get perfectDashWindow(): number {
    return PERFECT_DASH_WINDOW + (this.hasPerk("perfect_focus") ? 0.035 : 0);
  }

  get perfectBaseMult(): number {
    return 3 * (this.hasPerk("perfect_focus") ? 1.5 : 1);
  }

  get apexLoop(): boolean {
    return this.hasPerk("wide_vault") && this.hasPerk("perfect_focus");
  }

  get afterburner(): boolean {
    return this.hasPerk("overclock") && this.hasPerk("gap_glider");
  }

  get hashStorm(): boolean {
    return this.hasPerk("lightning_link") && this.hasPerk("magnet_hash");
  }

  get feedbackLoop(): boolean {
    return this.hasPerk("lightning_link") && this.hasPerk("perfect_focus");
  }

  get maxExtract(): boolean {
    return this.hasPerk("overclock") && this.hasPerk("fee_sniper");
  }

  get goldenPull(): boolean {
    return this.hasPerk("fee_sniper") && this.hasPerk("magnet_hash");
  }

  get escrow(): boolean {
    return this.hasPerk("cold_storage") && this.hasPerk("insure_pot");
  }

  /* ================================================================ step == */

  step(dt: number, input: SimInput = NO_INPUT): void {
    this.events = [];
    if (this.finished || dt <= 0) return;

    if (this.falling) {
      this.stepFalling(dt);
      return;
    }

    this.time += dt;

    /* --- timers --------------------------------------------------------- */
    this.dashCooldown = Math.max(0, this.dashCooldown - dt);
    this.dashTimer = Math.max(0, this.dashTimer - dt);
    this.boostTimer = Math.max(0, this.boostTimer - dt);
    this.stumbleTimer = Math.max(0, this.stumbleTimer - dt);
    this.invulnTimer = Math.max(0, this.invulnTimer - dt);
    this.coyoteTimer = Math.max(0, this.coyoteTimer - dt);
    this.jumpBufferTimer = Math.max(0, this.jumpBufferTimer - dt);

    // Overdrive countdown + warning ticks.
    if (this.overdriveTimer > 0) {
      const prev = this.overdriveTimer;
      this.overdriveTimer = Math.max(0, this.overdriveTimer - dt);
      // Warn once on each of the last three whole seconds (3, 2, 1).
      const warnSec = Math.ceil(this.overdriveTimer);
      if (this.overdriveTimer > 0 && this.overdriveTimer <= OVERDRIVE_WARNING && prev > warnSec) {
        if (this.overdriveWarned === 0 || warnSec < this.overdriveWarned) {
          this.overdriveWarned = warnSec;
          this.events.push({ type: "overdriveWarning", secondsLeft: warnSec });
        }
      }
      if (this.overdriveTimer <= 0) {
        this.overdriveWarned = 0;
        this.events.push({ type: "overdriveEnd" });
      }
    }

    // Sync (combo) timer only drains outside Overdrive.
    if (this.combo > 0 && this.overdriveTimer <= 0) {
      this.comboTimer = Math.max(0, this.comboTimer - dt);
      if (this.comboTimer <= 0) {
        this.events.push({ type: "comboEnd", combo: this.combo });
        this.combo = 0;
      }
    }

    /* --- lateral lane change -------------------------------------------- */
    if (input.leftPressed && this.lane > -1) {
      this.lane = (this.lane - 1) as Lane;
      this.events.push({ type: "lane", lane: this.lane });
    } else if (input.rightPressed && this.lane < 1) {
      this.lane = (this.lane + 1) as Lane;
      this.events.push({ type: "lane", lane: this.lane });
    }
    const targetX = LANE_X[this.lane];
    this.x += (targetX - this.x) * (1 - Math.exp(-dt * 16));

    /* --- dash ------------------------------------------------------------ */
    if (input.dashPressed) {
      if (this.dashCooldown <= 0) {
        this.dashTimer = DASH_DURATION;
        this.dashCooldown = DASH_COOLDOWN;
        this.jumpCutApplied = true;
        this.events.push({ type: "dash" });
      } else {
        this.events.push({ type: "dashDenied" });
      }
    }

    /* --- Ion abilities --------------------------------------------------- */
    if (input.pulsePressed) this.tryPulse();
    if (input.shieldPressed) this.tryShield();
    if (input.bankPressed) this.bankPot(true);

    /* --- jump ------------------------------------------------------------ */
    if (this.grounded) {
      this.coyoteTimer = COYOTE_TIME;
      this.jumpCount = 0;
    }
    if (input.jumpPressed) this.jumpBufferTimer = JUMP_BUFFER_TIME;
    if (this.jumpBufferTimer > 0) {
      if (this.grounded || this.coyoteTimer > 0) {
        if (this.jumpCount === 0) {
          this.vy = JUMP_V;
          this.grounded = false;
          this.jumpCount = 1;
          this.coyoteTimer = 0;
          this.jumpBufferTimer = 0;
          this.jumpCutApplied = false;
          this.events.push({ type: "jump", double: false });
        }
      } else if (this.jumpCount < 2) {
        this.vy = this.jumpCount === 0 ? JUMP_V : DOUBLE_JUMP_V;
        this.grounded = false;
        this.jumpCount += 1;
        this.jumpBufferTimer = 0;
        this.jumpCutApplied = false;
        this.events.push({ type: "jump", double: this.jumpCount >= 2 });
      }
    }
    if (!this.grounded && !input.jumpHeld && this.vy > 3.5 && !this.jumpCutApplied && this.dashTimer <= 0) {
      this.vy *= JUMP_CUT;
      this.jumpCutApplied = true;
    }

    /* --- vertical integration ------------------------------------------- */
    let landingSpeed = 0;
    if (!this.grounded) {
      const gravityScale = this.dashTimer > 0 ? 0.18 : 1.0;
      this.vy -= GRAVITY * gravityScale * dt;
      this.y += this.vy * dt;
      landingSpeed = -this.vy;
    } else {
      this.y = 0;
      this.vy = 0;
    }

    /* --- forward speed --------------------------------------------------- */
    const base = this.baseSpeed;
    const ramp = 0.25 + 0.75 * smoothstep(0, START_RAMP_TIME, this.time);
    const boost = this.boostTimer > 0 ? BOOST_MULT : 1;
    const dash = this.dashTimer > 0 ? 1 + DASH_SPEED_BOOST * (this.dashTimer / DASH_DURATION) : 1;
    const stumble = this.stumbleTimer > 0 ? 0.42 + 0.58 * (1 - this.stumbleTimer / STUMBLE_TIME) : 1;
    const overclock = this.hasPerk("overclock") ? 1.1 : 1;
    const airBonus = !this.grounded && this.hasPerk("gap_glider") ? (this.afterburner ? 1.18 : 1.1) : 1;
    const overdrive = this.overdriveTimer > 0 ? OVERDRIVE_SPEED_MULT : 1;
    const tailwind = 1 + COMEBACK_SPEED * this.comeback;
    this.speed = base * ramp * boost * dash * stumble * overclock * airBonus * overdrive * tailwind;

    const prevS = this.s;
    this.s += this.speed * dt;

    /* --- spitter AI (telegraph → strike → recovery) ---------------------- */
    this.updateSpitters(dt);

    /* --- zipper drones (Fast) -------------------------------------------- */
    this.updateZippers(dt);

    /* --- gap / landing logic --------------------------------------------- */
    if (this.grounded) {
      if (isOverGap(this.track.gaps, this.s)) {
        this.startFall(prevS);
        if (this.falling) return;
      }
    } else if (this.y <= 0) {
      if (isOverGap(this.track.gaps, this.s)) {
        this.startFall(prevS);
        if (this.falling) return;
      }
      this.y = 0;
      this.vy = 0;
      this.grounded = true;
      this.jumpCount = 0;
      this.jumpCutApplied = false;
      this.events.push({ type: "land", hard: landingSpeed > 10 });
    }

    /* --- Ion Latch tool unlock at the sector 2 gate ---------------------- */
    if (!this.pulseUnlocked && this.s >= TOOL_UNLOCK_S) {
      this.pulseUnlocked = true;
      this.ion = Math.min(ION_MAX, this.ion + TOOL_UNLOCK_BONUS_ION);
      this.events.push({ type: "tool", s: TOOL_UNLOCK_S });
    }

    /* --- closing safe zone step announcements ---------------------------- */
    const z = zoneAt(this.track.zoneSteps, this.s);
    if (z.index > this.zoneIndex) {
      this.zoneIndex = z.index;
      const step = this.track.zoneSteps[this.zoneIndex - 1];
      this.events.push({ type: "zoneStep", index: z.index, halfWidth: z.halfWidth, s: step.s });
    }

    /* --- hidden Sidechain shortcut --------------------------------------- */
    const sc = this.track.shortcut;
    if (sc && !this.shortcutUsed && Math.abs(this.s - sc.s) <= 1.6 && Math.abs(this.x - sc.x) <= 1.7 && this.y >= 2.75) {
      this.useShortcut(sc);
    }

    /* --- Overdrive core pickup ------------------------------------------- */
    const od = this.track.overdrivePickup;
    if (od && !this.overdriveTaken) {
      if (Math.abs(this.s - od.s) <= 1.8 && Math.abs(this.x - od.x) <= 1.8 && Math.abs(this.y + PLAYER_CENTER - od.y) <= 1.9) {
        this.overdriveTaken = true;
        this.overdriveTimer = OVERDRIVE_DURATION;
        this.overdriveWarned = 0;
        this.registerCombo(2, true);
        this.addIon(10);
        const gain = this.addUnconfirmed(200);
        this.events.push({ type: "overdriveStart", s: od.s, duration: OVERDRIVE_DURATION, x: od.x });
        this.events.push({ type: "fee", id: -2, s: od.s, x: od.x, y: od.y, gain, combo: this.combo });
      }
    }

    /* --- boost pads ------------------------------------------------------ */
    for (const pad of this.track.boosts) {
      if (this.takenBoosts.has(pad.id)) continue;
      if (prevS <= pad.s && this.s >= pad.s && this.y < 0.6 && Math.abs(this.x - pad.x) < 1.25) {
        this.takenBoosts.add(pad.id);
        this.boostTimer = BOOST_DURATION * (1 + 0.3 * this.comeback);
        if (this.maxExtract) this.dashCooldown = 0;
        this.addIon(5);
        const gain = this.addUnconfirmed(100);
        this.events.push({ type: "boost", id: pad.id, s: pad.s, x: pad.x, score: gain });
      }
    }

    /* --- obstacles & counters -------------------------------------------- */
    this.handleObstacles(prevS);
    this.handleBulwarks();
    this.handleSpitters();
    this.handleZippers();

    /* --- pickups --------------------------------------------------------- */
    this.handlePickups();

    /* --- closing zone drain ---------------------------------------------- */
    this.handleZone(dt);

    /* --- sector splits --------------------------------------------------- */
    while (this.nextSplitIndex < 2) {
      const boundary = SECTOR_BOUNDS[this.nextSplitIndex + 1];
      if (this.s < boundary) break;
      const overshoot = this.s - boundary;
      const splitTime = Math.max(0, this.time - overshoot / Math.max(this.speed, 1));
      const delta = splitTime - this.track.targetSplits[this.nextSplitIndex];
      const rec: SplitRecord = { boundary, time: splitTime, delta, sectorIndex: this.nextSplitIndex + 1 };
      this.splits.push(rec);
      this.events.push({ type: "split", ...rec });
      this.nextSplitIndex += 1;
    }

    /* --- finish gate ----------------------------------------------------- */
    if (this.s >= this.track.finishS) {
      const finish = this.track.finishS;
      const overshoot = Math.max(0, this.s - finish);
      const finishTime = Math.max(0, this.time - overshoot / Math.max(this.speed, 1));
      this.s = finish;
      this.time = finishTime;
      // Finality: whatever is still unconfirmed auto-banks at the seal (no manual-bank bonus).
      this.bankPot(false);
      this.finished = true;
      this.finishTime = finishTime;
      this.finishBonus = Math.max(0, Math.round((this.track.parTime - finishTime) * 200));
      this.banked += this.finishBonus;
      this.outsideZone = false;
      this.events.push({ type: "finish", time: finishTime });
    }
  }

  /* ============================================================== scoring == */

  private registerCombo(amount = 1, keepTimer = false): void {
    this.combo += amount;
    this.maxCombo = Math.max(this.maxCombo, this.combo);
    if (!keepTimer || this.overdriveTimer <= 0) this.comboTimer = COMBO_WINDOW;
    else this.comboTimer = COMBO_WINDOW;
  }

  private gainMultiplier(): number {
    let m = this.syncMult;
    if (this.overdriveTimer > 0) m *= OVERDRIVE_GAIN_MULT;
    m *= 1 + COMEBACK_GAIN * this.comeback;
    return m;
  }

  /** Add to the unconfirmed pot using shared global multipliers. */
  private addUnconfirmed(base: number): number {
    const gain = Math.max(0, Math.round(base * this.gainMultiplier()));
    this.unconfirmed += gain;
    return gain;
  }

  private addIon(amount: number): void {
    this.ion = clamp(this.ion + amount, 0, ION_MAX);
  }

  /** Bank the whole unconfirmed pot. Manual banks can carry the Insured Vault bonus. */
  bankPot(manual: boolean): void {
    if (this.finished && manual) return;
    if (this.unconfirmed <= 0) return;
    const before = this.unconfirmed;
    const rate = manual && this.hasPerk("insure_pot") ? 0.15 : 0;
    const gross = Math.round(before * (1 + rate));
    this.banked += gross;
    this.unconfirmed = 0;
    let ionGain = 0;
    if (manual) {
      this.banksUsed += 1;
      if (this.hasPerk("insure_pot") && this.banksUsed === 1) {
        ionGain = 15;
        this.addIon(ionGain);
      }
    }
    this.events.push({ type: "bank", amount: gross, bonus: gross - before, manual, ionGain });
  }

  private losePot(reason: HitKind | "fall"): void {
    if (this.unconfirmed > 0) {
      const amount = this.unconfirmed;
      this.unconfirmed = 0;
      this.events.push({ type: "potLost", amount, reason });
    }
  }

  /* ============================================================== abilities */

  private tryPulse(): void {
    if (!this.pulseUnlocked) {
      this.events.push({ type: "pulseDenied", reason: "locked" });
      return;
    }
    if (this.ion < ION_COST) {
      this.events.push({ type: "pulseDenied", reason: "ion" });
      return;
    }
    this.ion -= ION_COST;
    let hits = 0;
    let vaultHits = 0;

    // Ranged counter: destroys Heavy Bulwarks ahead in the runner's lane, out to 42 m.
    for (const b of this.track.bulwarks) {
      if (this.defeatedBulwarks.has(b.id)) continue;
      const d = b.s - this.s;
      if (d >= -0.6 && d <= PULSE_RANGE && Math.abs(b.x - this.x) <= 1.6) {
        if (this.defeatEnemy("bulwark", b.id, b.s, b.x, 350, "pulse", false)) hits++;
      }
    }
    // Ranged utility: shatters ordinary barriers / firewalls in the runner's lane within 24 m.
    for (const o of this.track.obstacles) {
      if (o.kind === "sweeper" || this.brokenObstacles.has(o.id)) continue;
      const d = o.s - this.s;
      if (d < -0.5 || d > PULSE_LANE_RANGE || Math.abs(o.x - this.x) > 1.6) continue;
      const baseVal = o.kind === "wall" ? 220 : 120;
      this.brokenObstacles.add(o.id);
      this.registerCombo(1);
      this.addIon(o.kind === "wall" ? 8 : 4);
      const score = this.addUnconfirmed(baseVal);
      this.events.push({ type: "shatter", kind: o.kind, id: o.id, s: o.s, x: o.x, score, perfect: false, by: "pulse" });
      hits++;
    }
    // Ranged utility + Tool: the Ion Latch pulls every Ion Vault within 42 m — regardless of lane.
    for (const v of this.track.vaults) {
      if (this.collectedVaults.has(v.id)) continue;
      const d = v.s - this.s;
      if (d < -1.2 || d > PULSE_RANGE) continue;
      this.collectedVaults.add(v.id);
      this.vaultsCollected += 1;
      this.registerCombo(1);
      this.addIon(15);
      const baseVal = VAULT_BASE * (this.hasPerk("fee_sniper") ? 1.5 : 1);
      const bonus = this.addUnconfirmed(baseVal);
      this.events.push({ type: "vault", id: v.id, s: v.s, x: v.x, y: v.y, bonus });
      vaultHits++;
    }
    this.events.push({ type: "pulse", s: this.s, x: this.x, hits, vaults: vaultHits });
  }

  private tryShield(): void {
    if (this.shieldCharges > 0) {
      this.events.push({ type: "shieldDenied", reason: "active" });
      return;
    }
    if (this.ion < ION_COST) {
      this.events.push({ type: "shieldDenied", reason: "ion" });
      return;
    }
    this.ion -= ION_COST;
    this.shieldCharges = 1;
    this.events.push({ type: "shield", s: this.s });
  }

  private useShortcut(sc: ShortcutGate): void {
    this.shortcutUsed = true;
    this.registerCombo(2);
    this.addIon(15);
    const gain = this.addUnconfirmed(SHORTCUT_BONUS);
    void gain;
    this.events.push({ type: "shortcut", entryS: sc.s, exitS: sc.exitS, warp: sc.warp, x: sc.x });
    this.s = sc.exitS;
    this.x = 0;
    this.lane = 0;
    this.y = 0;
    this.vy = 0;
    this.grounded = true;
    this.jumpCount = 0;
    this.jumpCutApplied = false;
    this.dashTimer = 0;
    this.invulnTimer = Math.max(this.invulnTimer, 0.45);
  }

  /* ============================================================== counters */

  private breakObstacle(o: BarrierObstacle | { kind: "wall"; id: number; s: number; x: number }, by: "dash" | "overdrive" | "shield", perfect: boolean): number {
    this.brokenObstacles.add(o.id);
    const baseVal = o.kind === "wall" ? 220 : 120;
    const mult = perfect ? this.perfectBaseMult : 1;
    this.registerCombo(1);
    this.addIon(o.kind === "wall" ? 8 : 4);
    if (by === "dash" && perfect) {
      this.addIon(8);
      if (this.apexLoop) this.comboTimer = Math.min(COMBO_WINDOW + 1, this.comboTimer + 1);
    }
    const score = this.addUnconfirmed(baseVal * mult);
    this.events.push({ type: "shatter", kind: o.kind, id: o.id, s: o.s, x: o.x, score, perfect, by });
    if (perfect && by === "dash") {
      this.events.push({ type: "perfect", kind: "dash", id: o.id, s: o.s, x: o.x, bonus: score });
    }
    return score;
  }

  private defeatEnemy(kind: EnemyKind, id: number, s: number, x: number, baseVal: number, by: KillBy, perfect: boolean): boolean {
    if (kind === "bulwark" && this.defeatedBulwarks.has(id)) return false;
    if (kind === "spitter" && this.defeatedSpitters.has(id)) return false;
    if (kind === "zipper" && this.defeatedZippers.has(id)) return false;
    if (kind === "bulwark") this.defeatedBulwarks.add(id);
    if (kind === "spitter") {
      this.defeatedSpitters.add(id);
      const st = this.spitterStates.get(id);
      if (st) {
        st.dead = true;
        st.phase = "done";
      }
    }
    if (kind === "zipper") {
      this.defeatedZippers.add(id);
      const zt = this.zipperStates.get(id);
      if (zt) {
        zt.dead = true;
        zt.active = false;
      }
    }
    this.registerCombo(2);
    this.addIon(10);
    const mult = perfect ? this.perfectBaseMult : 1;
    const score = this.addUnconfirmed(baseVal * mult);
    this.events.push({ type: "enemyKill", kind, id, s, x, score, by, perfect });
    if (perfect) this.events.push({ type: "perfect", kind: "dash", id, s, x, bonus: score });
    return true;
  }

  private consumeShield(s: number, x: number, gap: boolean): void {
    this.shieldCharges = 0;
    const savedPot = this.unconfirmed;
    this.invulnTimer = Math.max(this.invulnTimer, 1.0);
    this.addIon(5);
    this.events.push({ type: "shieldBreak", s, x, gap, savedPot });
    if (this.escrow) this.bankPot(true);
  }

  private startStumble(kind: HitKind, id: number, s: number, x: number): void {
    this.stumbleTimer = STUMBLE_TIME;
    this.invulnTimer = INVULN_TIME;
    this.dashTimer = 0;
    this.combo = 0;
    this.comboTimer = 0;
    this.losePot(kind);
    this.events.push({ type: "hit", kind, id, s, x });
  }

  /* ============================================================== obstacles */

  private handleObstacles(prevS: number): void {
    void prevS;
    const dashing = this.dashTimer > 0;
    const dashWindowOpen = this.dashTimer > DASH_DURATION - this.perfectDashWindow;
    const overdrive = this.overdriveTimer > 0;

    for (const o of this.track.obstacles) {
      if (this.brokenObstacles.has(o.id)) continue;
      if (o.kind === "barrier") {
        const inS = Math.abs(this.s - o.s) <= 0.82;
        const inX = Math.abs(this.x - o.x) <= 1.34;
        if (!inS || !inX) continue;
        if (this.y < 1.08) {
          if (overdrive) {
            this.breakObstacle(o, "overdrive", false);
          } else if (dashing) {
            this.breakObstacle(o, "dash", dashWindowOpen);
          } else if (this.shieldCharges > 0) {
            this.consumeShield(o.s, o.x, false);
            this.breakObstacle(o, "shield", false);
          } else if (this.invulnTimer <= 0) {
            this.brokenObstacles.add(o.id);
            this.startStumble("barrier", o.id, o.s, o.x);
          }
        } else if (!this.vaultedObstacles.has(o.id) && this.y >= 1.08) {
          // Clean jump: base vault reward. Near-apex crossing triggers Perfect Timing (3×+).
          this.vaultedObstacles.add(o.id);
          this.addIon(2);
          if (this.y >= this.perfectVaultThreshold) {
            this.registerCombo(2);
            this.addIon(12 + (this.hasPerk("wide_vault") ? 4 : 0));
            if (this.apexLoop) {
              this.comboTimer = Math.min(COMBO_WINDOW + 1.5, this.comboTimer + 1.0);
              this.addIon(10);
            }
            const bonus = this.addUnconfirmed(100 * (this.perfectBaseMult * (this.hasPerk("wide_vault") ? 1.5 : 1)));
            this.events.push({ type: "perfect", kind: "vault", id: o.id, s: o.s, x: o.x, bonus });
          } else {
            this.registerCombo(1);
            this.addUnconfirmed(100);
          }
        }
      } else if (o.kind === "wall") {
        const hit = Math.abs(this.s - o.s) <= 0.78 && Math.abs(this.x - o.x) <= 1.36 && this.y < 4.4;
        if (!hit) continue;
        if (overdrive) {
          this.breakObstacle(o, "overdrive", false);
        } else if (dashing) {
          this.breakObstacle(o, "dash", dashWindowOpen);
        } else if (this.shieldCharges > 0) {
          this.consumeShield(o.s, o.x, false);
          this.breakObstacle(o, "shield", false);
        } else if (this.invulnTimer <= 0) {
          this.brokenObstacles.add(o.id);
          this.startStumble("wall", o.id, o.s, o.x);
        }
      } else {
        const sx = sweeperX(o, this.time);
        const hit = Math.abs(this.s - o.s) <= 0.85 && Math.abs(this.x - sx) <= 1.18 && this.y < 1.22;
        if (!hit) continue;
        if (overdrive || dashing) continue;
        if (this.shieldCharges > 0) {
          this.consumeShield(o.s, sx, false);
          this.registerCombo(1);
          this.addUnconfirmed(120);
        } else if (this.invulnTimer <= 0) {
          this.startStumble("sweeper", o.id, o.s, sx);
        }
      }
    }
  }

  private handleBulwarks(): void {
    const overdrive = this.overdriveTimer > 0;
    for (const b of this.track.bulwarks) {
      if (this.defeatedBulwarks.has(b.id)) continue;
      const hit = Math.abs(this.s - b.s) <= 0.82 && Math.abs(this.x - b.x) <= 1.45 && this.y < 4.4;
      if (!hit) continue;
      if (overdrive) {
        this.defeatEnemy("bulwark", b.id, b.s, b.x, 350, "overdrive", false);
      } else if (this.shieldCharges > 0) {
        this.consumeShield(b.s, b.x, false);
        this.defeatEnemy("bulwark", b.id, b.s, b.x, 350, "shield", false);
      } else if (this.invulnTimer <= 0) {
        // Hard counter: Dash bounces off the Heavy Bulwark. Only Pulse (or Overdrive/Shield) breaks it.
        this.startStumble("bulwark", b.id, b.s, b.x);
      }
    }
  }

  private updateSpitters(dt: number): void {
    for (const sp of this.track.spitters) {
      const st = this.spitterStates.get(sp.id);
      if (!st || st.dead || st.phase === "done") continue;
      const dist = sp.s - this.s;
      if (st.phase === "idle") {
        if (dist <= SPITTER_TRIGGER && dist > 1.5) {
          st.phase = "windup";
          st.timer = SPITTER_WINDUP;
          this.events.push({
            type: "telegraph",
            enemyId: sp.id,
            s: sp.s,
            x: sp.x,
            lane: sp.lane,
            windup: SPITTER_WINDUP,
            strike: SPITTER_STRIKE,
            recovery: SPITTER_RECOVERY,
          });
        }
      } else if (st.phase === "windup") {
        st.timer -= dt;
        if (st.timer <= 0) {
          st.phase = "strike";
          st.timer = SPITTER_STRIKE;
          this.fireSpitter(sp);
        }
      } else if (st.phase === "strike") {
        st.timer -= dt;
        if (st.timer <= 0) {
          st.phase = "recovery";
          st.timer = SPITTER_RECOVERY;
        }
      } else if (st.phase === "recovery") {
        st.timer -= dt;
        if (st.timer <= 0) st.phase = "done";
      }
    }
  }

  private fireSpitter(sp: SpitterEnemy): void {
    this.events.push({ type: "spitterStrike", enemyId: sp.id, s: sp.s, x: sp.x });
    const inLane = Math.abs(this.x - sp.x) <= 1.35;
    const inRange = this.s >= sp.s - SPITTER_BEAM_REACH && this.s <= sp.s + 0.6;
    if (!inLane || !inRange) return;
    if (this.overdriveTimer > 0 || this.dashTimer > 0) return;
    if (this.shieldCharges > 0) {
      this.consumeShield(sp.s, sp.x, false);
      return;
    }
    if (this.invulnTimer <= 0) this.startStumble("spitter", sp.id, sp.s, sp.x);
  }

  private handleSpitters(): void {
    const dashing = this.dashTimer > 0;
    const dashWindowOpen = this.dashTimer > DASH_DURATION - this.perfectDashWindow;
    const overdrive = this.overdriveTimer > 0;
    for (const sp of this.track.spitters) {
      if (this.defeatedSpitters.has(sp.id)) continue;
      const hit = Math.abs(this.s - sp.s) <= 0.88 && Math.abs(this.x - sp.x) <= 1.35 && this.y < 1.85;
      if (!hit) continue;
      if (dashing) {
        // Fast closes distance to Ranged: close-range Dash smashes the Spitter.
        this.defeatEnemy("spitter", sp.id, sp.s, sp.x, 300, "dash", dashWindowOpen);
      } else if (overdrive) {
        this.defeatEnemy("spitter", sp.id, sp.s, sp.x, 300, "overdrive", false);
      } else if (this.shieldCharges > 0) {
        this.consumeShield(sp.s, sp.x, false);
        this.defeatEnemy("spitter", sp.id, sp.s, sp.x, 300, "shield", false);
      } else if (this.invulnTimer <= 0) {
        const st = this.spitterStates.get(sp.id);
        if (st) {
          st.dead = true;
          st.phase = "done";
        }
        this.defeatedSpitters.add(sp.id);
        this.startStumble("spitter", sp.id, sp.s, sp.x);
      }
    }
  }

  private updateZippers(dt: number): void {
    for (const z of this.track.zippers) {
      const st = this.zipperStates.get(z.id);
      if (!st || st.dead) continue;
      if (!st.active) {
        const d = z.s - this.s;
        if (d <= 56 && d > -2) st.active = true;
      }
      if (st.active) {
        st.s -= ZIPPER_SPEED * dt;
        if (st.s < this.s - 8) {
          st.active = false;
          st.dead = true;
          this.defeatedZippers.add(z.id);
        }
      }
    }
  }

  private handleZippers(): void {
    const dashing = this.dashTimer > 0;
    const overdrive = this.overdriveTimer > 0;
    for (const z of this.track.zippers) {
      if (this.defeatedZippers.has(z.id)) continue;
      const st = this.zipperStates.get(z.id);
      if (!st || st.dead || !st.active) continue;
      const hit = Math.abs(st.s - this.s) <= 0.98 && Math.abs(this.x - z.x) <= 1.35;
      if (!hit) continue;
      if (overdrive) {
        this.defeatEnemy("zipper", z.id, st.s, z.x, 150, "overdrive", false);
      } else if (this.y >= 1.0) {
        // Heavy survives Fast: a jump crushes the Zipper beneath you.
        this.defeatEnemy("zipper", z.id, st.s, z.x, 150, "jump", false);
      } else if (dashing) {
        // Dash is Fast, not Heavy: it phases past the Zipper without destroying it.
      } else if (this.shieldCharges > 0) {
        this.consumeShield(st.s, z.x, false);
        this.defeatEnemy("zipper", z.id, st.s, z.x, 150, "shield", false);
      } else if (this.invulnTimer <= 0) {
        const zt = this.zipperStates.get(z.id);
        if (zt) {
          zt.dead = true;
          zt.active = false;
        }
        this.defeatedZippers.add(z.id);
        this.startStumble("zipper", z.id, st.s, z.x);
      }
    }
  }

  /* ================================================================ pickups */

  private handlePickups(): void {
    // --- sats (Magnetic Hash expands reach) ---
    const magnet = this.hasPerk("magnet_hash");
    const satXTol = 1.25 * (magnet ? 1.5 : 1);
    const satSTol = 1.45 * (magnet ? 1.5 : 1);
    for (const pick of this.track.sats) {
      if (this.takenSats.has(pick.id)) continue;
      if (
        Math.abs(this.s - pick.s) <= satSTol &&
        Math.abs(this.x - pick.x) <= satXTol &&
        Math.abs(this.y + PLAYER_CENTER - pick.y) <= 1.25
      ) {
        this.collectSat(pick, true);
      }
    }

    // --- high-fee packets ---
    for (const fee of this.track.feePackets) {
      if (this.takenFees.has(fee.id)) continue;
      if (
        Math.abs(this.s - fee.s) <= 1.55 &&
        Math.abs(this.x - fee.x) <= 1.35 &&
        Math.abs(this.y + PLAYER_CENTER - fee.y) <= 1.35
      ) {
        this.collectFee(fee);
      }
    }

    // --- nonces ---
    for (const nonce of this.track.nonces) {
      if (this.takenNonces.has(nonce.id)) continue;
      if (
        Math.abs(this.s - nonce.s) <= 1.8 &&
        Math.abs(this.x - nonce.x) <= 1.35 &&
        Math.abs(this.y + PLAYER_CENTER - nonce.y) <= 1.65
      ) {
        this.takenNonces.add(nonce.id);
        this.nonces += 1;
        this.registerCombo(2);
        this.addIon(20);
        const gain = this.addUnconfirmed(500);
        this.events.push({ type: "nonce", id: nonce.id, index: this.nonces, s: nonce.s, x: nonce.x, y: nonce.y, gain });
      }
    }

    // --- Surprise Reward chests ---
    const chestXTol = 1.35 * (magnet ? 1.5 : 1);
    const chestSTol = 1.55 * (magnet ? 1.5 : 1);
    for (const chest of this.track.chests) {
      if (this.takenChests.has(chest.id)) continue;
      if (
        Math.abs(this.s - chest.s) <= chestSTol &&
        Math.abs(this.x - chest.x) <= chestXTol &&
        Math.abs(this.y + PLAYER_CENTER - chest.y) <= 1.6
      ) {
        this.openChest(chest);
      }
    }
  }

  private collectSat(pick: SatPickup, allowChain: boolean): number {
    if (this.takenSats.has(pick.id)) return 0;
    this.takenSats.add(pick.id);
    const comboBefore = this.combo;
    this.registerCombo(1);
    this.sats += 1;
    this.addIon(5);
    let base = 25 + Math.min(75, comboBefore * 3);
    if (this.hasPerk("overclock")) base *= 1.25;
    const gain = this.addUnconfirmed(base);
    this.events.push({ type: "sat", id: pick.id, s: pick.s, x: pick.x, y: pick.y, gain, combo: this.combo });
    if (allowChain && this.hasPerk("lightning_link")) {
      this.satChainCounter += 1;
      const threshold = this.hashStorm ? 3 : 4;
      if (this.satChainCounter >= threshold) {
        this.satChainCounter = 0;
        const maxZaps = this.hashStorm ? 3 : 2;
        const range = this.hashStorm ? 18 : 14;
        const zapped = this.zapNearbySats(pick, maxZaps, range);
        if (zapped.length) this.events.push({ type: "chain", fromId: pick.id, ids: zapped, count: zapped.length });
      }
    }
    return gain;
  }

  private zapNearbySats(from: SatPickup, maxCount: number, range: number): number[] {
    const candidates = this.track.sats
      .filter((s) => !this.takenSats.has(s.id) && s.s > from.s - 1 && s.s <= from.s + range && Math.abs(s.x - from.x) <= 3.8)
      .sort((a, b) => a.s - b.s)
      .slice(0, maxCount);
    const ids: number[] = [];
    for (const c of candidates) {
      this.takenSats.add(c.id);
      const comboBefore = this.combo;
      this.registerCombo(1);
      this.sats += 1;
      this.addIon(5);
      if (this.feedbackLoop) this.comboTimer = Math.min(COMBO_WINDOW + 1.5, this.comboTimer + 0.15);
      let base = 25 + Math.min(75, comboBefore * 3);
      if (this.hasPerk("overclock")) base *= 1.25;
      const gain = this.addUnconfirmed(base);
      this.events.push({ type: "sat", id: c.id, s: c.s, x: c.x, y: c.y, gain, combo: this.combo });
      ids.push(c.id);
    }
    return ids;
  }

  private collectFee(fee: FeePacket): void {
    this.takenFees.add(fee.id);
    this.fees += 1;
    this.registerCombo(1);
    this.addIon(8);
    const base = FEE_BASE * (this.hasPerk("fee_sniper") ? 1.5 : 1);
    const gain = this.addUnconfirmed(base);
    this.events.push({ type: "fee", id: fee.id, s: fee.s, x: fee.x, y: fee.y, gain, combo: this.combo });
    // Golden Pull synergy: high-fee packets vacuum nearby loose sats straight into the pot.
    if (this.goldenPull) {
      const nearby = this.track.sats
        .filter((s) => !this.takenSats.has(s.id) && Math.abs(s.s - fee.s) <= 9 && Math.abs(s.x - fee.x) <= 3.6)
        .sort((a, b) => Math.abs(a.s - fee.s) - Math.abs(b.s - fee.s))
        .slice(0, 5);
      if (nearby.length) {
        const ids: number[] = [];
        for (const c of nearby) {
          this.collectSat(c, false);
          ids.push(c.id);
        }
        this.events.push({ type: "chain", fromId: -1000 - fee.id, ids, count: ids.length });
      }
    }
  }

  private openChest(chest: ChestPickup): void {
    this.takenChests.add(chest.id);
    this.chestsOpened += 1;
    const jackpot = chest.jackpot || this.chestPity >= CHEST_PITY_LIMIT - 1;
    if (jackpot) {
      this.chestPity = 0;
      this.jackpots += 1;
      this.registerCombo(2);
      const ion = CHEST_JACKPOT_ION;
      this.addIon(ion);
      this.boostTimer = Math.max(this.boostTimer, CHEST_JACKPOT_BOOST);
      const gain = this.addUnconfirmed(CHEST_JACKPOT_BASE);
      this.events.push({ type: "chest", id: chest.id, s: chest.s, x: chest.x, y: chest.y, jackpot: true, gain, ion });
    } else {
      this.chestPity += 1;
      this.registerCombo(1);
      const ion = CHEST_COMMON_ION + (this.hasPerk("magnet_hash") ? 10 : 0);
      this.addIon(ion);
      const gain = this.addUnconfirmed(CHEST_COMMON_BASE);
      this.events.push({ type: "chest", id: chest.id, s: chest.s, x: chest.x, y: chest.y, jackpot: false, gain, ion });
    }
  }

  /* ================================================================== zone */

  private handleZone(dt: number): void {
    const z = zoneAt(this.track.zoneSteps, this.s);
    const outside = z.index > 0 && Math.abs(this.x) > z.halfWidth + 0.25;
    if (outside) {
      const rate = 0.22 + 0.035 * z.index;
      this.unconfirmed = Math.max(0, this.unconfirmed - this.unconfirmed * rate * dt);
    }
    if (outside !== this.outsideZone) {
      this.outsideZone = outside;
      this.events.push({ type: "zoneStatus", outside, index: z.index });
    }
  }

  /* ================================================================== gaps */

  /** Returns true if the runner is now falling; false when a Shield rescued them over the gap. */
  private startFall(prevS: number): boolean {
    void prevS;
    let gap: Gap | null = null;
    for (const g of this.track.gaps) {
      if (this.s > g.s && this.s < g.end) {
        gap = g;
        break;
      }
    }
    if (!gap) {
      let best = Infinity;
      for (const g of this.track.gaps) {
        const d = g.s > this.s ? g.s - this.s : this.s - g.end;
        if (d < best && d < 3) {
          best = d;
          gap = g;
        }
      }
    }
    if (this.shieldCharges > 0) {
      // Cold Storage: the shield absorbs the fall and air-lifts the runner to the far lip.
      this.consumeShield(this.s, this.x, true);
      const rescueS = gap ? Math.min(gap.end + 1.6, this.track.finishS - 4) : Math.min(this.s + 2, this.track.finishS - 4);
      this.s = rescueS;
      this.y = 0;
      this.vy = 0;
      this.grounded = true;
      this.jumpCount = 0;
      this.jumpCutApplied = false;
      this.dashTimer = 0;
      this.stumbleTimer = 0;
      this.falling = false;
      return false;
    }
    this.falling = true;
    this.fallTimer = 0;
    this.grounded = false;
    this.dashTimer = 0;
    this.stumbleTimer = 0;
    this.combo = 0;
    this.comboTimer = 0;
    this.losePot("fall");
    this.vy = 0;
    this.fallGap = gap;
    this.events.push({ type: "fall" });
    return true;
  }

  private stepFalling(dt: number): void {
    this.fallTimer += dt;
    this.y -= (6 + this.fallTimer * 26) * dt;
    if (this.fallGap) this.s += this.speed * 0.18 * dt;
    if (this.fallTimer >= FALL_TIME) {
      const gap = this.fallGap;
      const safeS = gap ? gap.end + RESPAWN_AHEAD : this.s + RESPAWN_AHEAD;
      const respawn = Math.min(safeS, this.track.finishS - 6);
      const prevLane = this.lane;
      this.s = respawn;
      this.lane = 0;
      this.x = 0;
      this.y = 0;
      this.vy = 0;
      this.grounded = true;
      this.falling = false;
      this.fallTimer = 0;
      this.fallGap = null;
      this.reorgs += 1;
      this.invulnTimer = 1.1;
      this.dashCooldown = 0;
      this.dashTimer = 0;
      this.boostTimer = 0;
      this.stumbleTimer = 0;
      this.coyoteTimer = COYOTE_TIME;
      this.jumpBufferTimer = 0;
      this.jumpCount = 0;
      this.jumpCutApplied = false;
      this.respawnS = respawn;
      this.respawnX = 0;
      if (prevLane !== 0) this.events.push({ type: "lane", lane: 0 });
      this.events.push({ type: "respawn", s: respawn, x: 0 });
    }
  }
}

/** Lane x for a lane index; exported for AI + renderer. */
export function laneX(lane: Lane): number {
  return lane * LANE_WIDTH;
}

/** Labels for tag chips shown on draft cards. */
export function perkName(id: PerkId): string {
  return PERKS[id]?.name ?? id;
}
