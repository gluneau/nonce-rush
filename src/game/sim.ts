/**
 * Nonce Rush — pure deterministic run simulation.
 *
 * Track-space coordinates:
 *   s  = metres along the chain (forward)
 *   x  = lateral offset from the track centre (lanes at -2.45 / 0 / +2.45)
 *   y  = height above the road surface (0 = grounded)
 *
 * The renderer, autopilot, tests and headless benchmarks all consume this same
 * simulation, so a run verified here is a run that happens in the browser.
 */
import {
  BASE_SPEEDS,
  FINISH_S,
  LANE_WIDTH,
  LANE_X,
  SECTOR_BOUNDS,
  isOverGap,
  sectorAt,
  sweeperX,
  type Gap,
  type Lane,
  type TrackData,
} from "./track";
import { clamp, smoothstep } from "./rng";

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
/** Distance before a gap at which the benchmark autopilot leaves the ground. */
export const GAP_JUMP_LEAD = 4.4;

export interface SimInput {
  leftPressed: boolean;
  rightPressed: boolean;
  jumpHeld: boolean;
  jumpPressed: boolean;
  dashPressed: boolean;
}

export const NO_INPUT: SimInput = Object.freeze({
  leftPressed: false,
  rightPressed: false,
  jumpHeld: false,
  jumpPressed: false,
  dashPressed: false,
});

export type SimEvent =
  | { type: "lane"; lane: Lane }
  | { type: "jump"; double: boolean }
  | { type: "dash" }
  | { type: "dashDenied" }
  | { type: "land"; hard: boolean }
  | { type: "hit"; kind: "barrier" | "wall" | "sweeper"; id: number; s: number; x: number }
  | { type: "shatter"; kind: "barrier" | "wall"; id: number; s: number; x: number; score: number }
  | { type: "boost"; id: number; s: number; x: number }
  | { type: "sat"; id: number; s: number; x: number; y: number; gain: number; combo: number }
  | { type: "nonce"; id: number; index: number; s: number; x: number; y: number }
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

export interface SimSnapshot {
  time: number;
  s: number;
  x: number;
  y: number;
  lane: Lane;
  speed: number;
  score: number;
  combo: number;
  sats: number;
  nonces: number;
  reorgs: number;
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
  maxCombo = 0;
  sats = 0;
  nonces = 0;
  score = 0;
  finishBonus = 0;
  reorgs = 0;
  finished = false;
  finishTime = 0;
  splits: SplitRecord[] = [];

  brokenObstacles = new Set<number>();
  takenSats = new Set<number>();
  takenNonces = new Set<number>();
  takenBoosts = new Set<number>();

  events: SimEvent[] = [];
  private nextSplitIndex = 0;

  constructor(track: TrackData) {
    this.track = track;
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
    this.maxCombo = 0;
    this.sats = 0;
    this.nonces = 0;
    this.score = 0;
    this.finishBonus = 0;
    this.reorgs = 0;
    this.finished = false;
    this.finishTime = 0;
    this.splits = [];
    this.brokenObstacles.clear();
    this.takenSats.clear();
    this.takenNonces.clear();
    this.takenBoosts.clear();
    this.events = [];
    this.nextSplitIndex = 0;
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
      combo: this.combo,
      sats: this.sats,
      nonces: this.nonces,
      reorgs: this.reorgs,
      finished: this.finished,
      finishTime: this.finishTime,
    };
  }

  get progress(): number {
    return clamp(this.s / this.track.finishS, 0, 1);
  }

  get dashReadyRatio(): number {
    return clamp(1 - this.dashCooldown / DASH_COOLDOWN, 0, 1);
  }

  get sectorIndex(): number {
    return sectorAt(this.s).index;
  }

  get baseSpeed(): number {
    return BASE_SPEEDS[this.sectorIndex];
  }

  /** Current speed multiplier from boosts/dash/stumble/ramp, useful for FX. */
  get speedMult(): number {
    return this.speed / Math.max(1, this.baseSpeed);
  }

  step(dt: number, input: SimInput = NO_INPUT): void {
    this.events = [];
    if (this.finished) return;
    if (dt <= 0) return;

    if (this.falling) {
      this.stepFalling(dt);
      return;
    }

    this.time += dt;

    // --- timers -----------------------------------------------------------
    this.dashCooldown = Math.max(0, this.dashCooldown - dt);
    this.dashTimer = Math.max(0, this.dashTimer - dt);
    this.boostTimer = Math.max(0, this.boostTimer - dt);
    this.stumbleTimer = Math.max(0, this.stumbleTimer - dt);
    this.invulnTimer = Math.max(0, this.invulnTimer - dt);
    this.coyoteTimer = Math.max(0, this.coyoteTimer - dt);
    this.jumpBufferTimer = Math.max(0, this.jumpBufferTimer - dt);

    // --- lateral lane change ---------------------------------------------
    if (input.leftPressed && this.lane > -1) {
      this.lane = (this.lane - 1) as Lane;
      this.events.push({ type: "lane", lane: this.lane });
    } else if (input.rightPressed && this.lane < 1) {
      this.lane = (this.lane + 1) as Lane;
      this.events.push({ type: "lane", lane: this.lane });
    }
    const targetX = LANE_X[this.lane];
    this.x += (targetX - this.x) * (1 - Math.exp(-dt * 16));

    // --- dash -------------------------------------------------------------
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

    // --- jump -------------------------------------------------------------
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

    // Variable jump height: releasing early cuts upward velocity once.
    if (!this.grounded && !input.jumpHeld && this.vy > 3.5 && !this.jumpCutApplied && this.dashTimer <= 0) {
      this.vy *= JUMP_CUT;
      this.jumpCutApplied = true;
    }

    // --- vertical integration --------------------------------------------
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

    // --- forward speed ----------------------------------------------------
    const base = this.baseSpeed;
    const ramp = 0.25 + 0.75 * smoothstep(0, START_RAMP_TIME, this.time);
    const boost = this.boostTimer > 0 ? BOOST_MULT : 1;
    const dash = this.dashTimer > 0 ? 1 + DASH_SPEED_BOOST * (this.dashTimer / DASH_DURATION) : 1;
    const stumble = this.stumbleTimer > 0 ? 0.42 + 0.58 * (1 - this.stumbleTimer / STUMBLE_TIME) : 1;
    this.speed = base * ramp * boost * dash * stumble;

    const prevS = this.s;
    this.s += this.speed * dt;

    // --- gap / landing logic ---------------------------------------------
    if (this.grounded) {
      if (isOverGap(this.track.gaps, this.s)) {
        this.startFall();
        return;
      }
    } else if (this.y <= 0) {
      if (isOverGap(this.track.gaps, this.s)) {
        this.startFall();
        return;
      }
      this.y = 0;
      this.vy = 0;
      this.grounded = true;
      this.jumpCount = 0;
      this.jumpCutApplied = false;
      this.events.push({ type: "land", hard: landingSpeed > 10 });
    }

    // --- boost pads -------------------------------------------------------
    for (const pad of this.track.boosts) {
      if (this.takenBoosts.has(pad.id)) continue;
      if (prevS <= pad.s && this.s >= pad.s && this.y < 0.6 && Math.abs(this.x - pad.x) < 1.25) {
        this.takenBoosts.add(pad.id);
        this.boostTimer = BOOST_DURATION;
        this.score += 100;
        this.events.push({ type: "boost", id: pad.id, s: pad.s, x: pad.x });
      }
    }

    // --- obstacle collisions ---------------------------------------------
    const dashing = this.dashTimer > 0;
    for (const obs of this.track.obstacles) {
      if (this.brokenObstacles.has(obs.id)) continue;
      if (obs.kind === "barrier") {
        const hit =
          Math.abs(this.s - obs.s) <= 0.8 && Math.abs(this.x - obs.x) <= 1.34 && this.y < 1.08;
        if (!hit) continue;
        if (dashing) {
          this.breakObstacle(obs.id, "barrier", obs.s, obs.x, 120, true);
        } else if (this.invulnTimer <= 0) {
          this.breakObstacle(obs.id, "barrier", obs.s, obs.x, 0, false);
          this.startStumble("barrier", obs.id, obs.s, obs.x);
        }
      } else if (obs.kind === "wall") {
        const hit =
          Math.abs(this.s - obs.s) <= 0.75 && Math.abs(this.x - obs.x) <= 1.36 && this.y < 4.4;
        if (!hit) continue;
        if (dashing) {
          this.breakObstacle(obs.id, "wall", obs.s, obs.x, 220, true);
        } else if (this.invulnTimer <= 0) {
          this.breakObstacle(obs.id, "wall", obs.s, obs.x, 0, false);
          this.startStumble("wall", obs.id, obs.s, obs.x);
        }
      } else {
        const sx = sweeperX(obs, this.time);
        const hit =
          Math.abs(this.s - obs.s) <= 0.85 && Math.abs(this.x - sx) <= 1.18 && this.y < 1.22;
        if (hit && !dashing && this.invulnTimer <= 0) {
          this.startStumble("sweeper", obs.id, obs.s, sx);
        }
      }
    }

    // --- pickups ----------------------------------------------------------
    for (const pick of this.track.sats) {
      if (this.takenSats.has(pick.id)) continue;
      if (
        Math.abs(this.s - pick.s) <= 1.45 &&
        Math.abs(this.x - pick.x) <= 1.25 &&
        Math.abs(this.y + PLAYER_CENTER - pick.y) <= 1.25
      ) {
        this.takenSats.add(pick.id);
        this.combo += 1;
        this.maxCombo = Math.max(this.maxCombo, this.combo);
        this.sats += 1;
        const gain = 25 + Math.min(25, this.combo - 1);
        this.score += gain;
        this.events.push({ type: "sat", id: pick.id, s: pick.s, x: pick.x, y: pick.y, gain, combo: this.combo });
      }
    }
    for (const nonce of this.track.nonces) {
      if (this.takenNonces.has(nonce.id)) continue;
      if (
        Math.abs(this.s - nonce.s) <= 1.8 &&
        Math.abs(this.x - nonce.x) <= 1.35 &&
        Math.abs(this.y + PLAYER_CENTER - nonce.y) <= 1.65
      ) {
        this.takenNonces.add(nonce.id);
        this.nonces += 1;
        this.combo += 1;
        this.maxCombo = Math.max(this.maxCombo, this.combo);
        this.score += 500;
        this.events.push({ type: "nonce", id: nonce.id, index: this.nonces, s: nonce.s, x: nonce.x, y: nonce.y });
      }
    }

    // --- sector splits ----------------------------------------------------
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

    // --- finish gate ------------------------------------------------------
    if (this.s >= this.track.finishS) {
      const finish = this.track.finishS;
      const overshoot = Math.max(0, this.s - finish);
      const finishTime = Math.max(0, this.time - overshoot / Math.max(this.speed, 1));
      this.s = finish;
      this.time = finishTime;
      this.finished = true;
      this.finishTime = finishTime;
      this.finishBonus = Math.max(0, Math.round((this.track.parTime - finishTime) * 200));
      this.score += this.finishBonus;
      this.events.push({ type: "finish", time: finishTime });
    }
  }

  private breakObstacle(
    id: number,
    kind: "barrier" | "wall",
    s: number,
    x: number,
    score: number,
    byDash: boolean,
  ): void {
    this.brokenObstacles.add(id);
    if (byDash) {
      this.score += score;
      this.events.push({ type: "shatter", kind, id, s, x, score });
    }
  }

  private startStumble(kind: "barrier" | "wall" | "sweeper", id: number, s: number, x: number): void {
    this.stumbleTimer = STUMBLE_TIME;
    this.invulnTimer = INVULN_TIME;
    this.combo = 0;
    this.events.push({ type: "hit", kind, id, s, x });
  }

  private startFall(): void {
    this.falling = true;
    this.fallTimer = 0;
    this.grounded = false;
    this.dashTimer = 0;
    this.stumbleTimer = 0;
    this.combo = 0;
    this.vy = 0;
    let g: Gap | null = null;
    for (const gap of this.track.gaps) {
      if (this.s > gap.s && this.s < gap.end) {
        g = gap;
        break;
      }
    }
    if (!g) {
      // Edge case: landed just inside a gap's boundary. Pick the nearest gap ahead or behind.
      let best = Infinity;
      for (const gap of this.track.gaps) {
        const d = gap.s > this.s ? gap.s - this.s : this.s - gap.end;
        if (d < best && d < 3) {
          best = d;
          g = gap;
        }
      }
    }
    this.fallGap = g;
    this.events.push({ type: "fall" });
  }

  private stepFalling(dt: number): void {
    this.fallTimer += dt;
    this.y -= (6 + this.fallTimer * 26) * dt;
    if (this.fallGap) this.s += this.speed * 0.18 * dt;
    if (this.fallTimer >= FALL_TIME) {
      const gap = this.fallGap;
      // Advance s slightly along the fall; respawn from the gap end.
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
      // If the lane was not the centre lane, the camera should snap; lane change event keeps FX honest.
      if (prevLane !== 0) this.events.push({ type: "lane", lane: 0 });
      this.events.push({ type: "respawn", s: respawn, x: 0 });
    }
  }
}

/** Lane x for a lane index; exported for AI + renderer. */
export function laneX(lane: Lane): number {
  return lane * LANE_WIDTH;
}
