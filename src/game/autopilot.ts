/**
 * Benchmark autopilot.
 *
 * Drives the same RunSim the player drives. Used for:
 *  - proving every generated block is completable (unit tests),
 *  - the title-screen attract run,
 *  - E2E tests and a fair pacing reference.
 */
import { GRAVITY, JUMP_V, DOUBLE_JUMP_V, NO_INPUT, RunSim, type SimInput } from "./sim";
import { LANE_X, sweeperX, type Lane, type TrackData } from "./track";
import { clamp } from "./rng";
import type { SimEvent } from "./sim";

const HORIZON = 62;
const LANES: Lane[] = [-1, 0, 1];

export interface AutopilotOptions {
  /** Use dashes on clear straights for style (attract mode). */
  flashy?: boolean;
}

export class Autopilot {
  private flashy: boolean;

  constructor(options: AutopilotOptions = {}) {
    this.flashy = options.flashy ?? false;
  }

  decide(sim: RunSim): SimInput {
    if (sim.finished || sim.falling) return { ...NO_INPUT, jumpHeld: true };

    const input: SimInput = {
      leftPressed: false,
      rightPressed: false,
      jumpHeld: true,
      jumpPressed: false,
      dashPressed: false,
      bankPressed: false,
      pulsePressed: false,
      shieldPressed: false,
    };

    const want = this.chooseLane(sim);
    if (want < sim.lane) input.leftPressed = true;
    else if (want > sim.lane) input.rightPressed = true;

    // --- jump triggers ---------------------------------------------------
    const speed = Math.max(sim.speed, 10);
    const triggerDist = speed * 0.33 + 0.2;
    let shouldJump = false;

    // Low barriers in our actual path: full jump so the apex lands on them.
    for (const b of sim.track.barriers) {
      if (sim.brokenObstacles.has(b.id)) continue;
      const d = b.s - sim.s;
      if (d < -0.5 || d > triggerDist + 2) continue;
      if (Math.abs(sim.x - b.x) > 1.42) continue;
      if (d <= triggerDist && sim.jumpCount === 0 && (sim.grounded || sim.coyoteTimer > 0)) shouldJump = true;
    }

    // Spitters (Ranged): if we cannot avoid the lane, jump clean over the hovering eye.
    for (const sp of sim.track.spitters) {
      if (sim.defeatedSpitters.has(sp.id)) continue;
      const d = sp.s - sim.s;
      if (d < -0.5 || d > triggerDist + 2) continue;
      if (Math.abs(sim.x - sp.x) > 1.42) continue;
      if (d <= triggerDist && sim.jumpCount === 0 && (sim.grounded || sim.coyoteTimer > 0)) shouldJump = true;
    }

    // Zippers (Fast): jump to stomp them before they reach us.
    for (const z of sim.track.zippers) {
      if (sim.defeatedZippers.has(z.id)) continue;
      const st = sim.zipperStates.get(z.id);
      if (!st || st.dead) continue;
      const zs = st.active ? st.s : z.s;
      const d = zs - sim.s;
      if (d < -0.5 || d > triggerDist + 6) continue;
      if (Math.abs(sim.x - z.x) > 1.42) continue;
      if (d <= triggerDist + 2.5 && sim.jumpCount === 0 && (sim.grounded || sim.coyoteTimer > 0)) shouldJump = true;
    }

    // Gaps: jump lead is clamped so the landing always clears the far lip.
    for (const g of sim.track.gaps) {
      const d = g.s - sim.s;
      if (d < -0.2) continue;
      const lead = clamp(0.674 * speed - g.width - 2.4, 2.4, 5.6);
      if (d <= lead && d > -0.1 && sim.jumpCount === 0 && (sim.grounded || sim.coyoteTimer > 0)) shouldJump = true;
      if (d > 18) break;
    }

    // Sweepers: jump if the blade will be in our lane as we arrive.
    for (const sw of sim.track.sweepers) {
      const d = sw.s - sim.s;
      if (d < -0.6 || d > 16) continue;
      const tArr = Math.max(0, d) / speed;
      const bladeX = sweeperX(sw, sim.time + tArr);
      if (Math.abs(bladeX - sim.x) < 1.55 && d <= triggerDist && sim.jumpCount === 0 && (sim.grounded || sim.coyoteTimer > 0)) {
        shouldJump = true;
      }
    }

    // Air rescue: if the current arc lands in a gap or on a barrier, double jump.
    if (!sim.grounded && sim.vy < -1 && sim.jumpCount < 2) {
      const tLand = (sim.vy + Math.sqrt(sim.vy * sim.vy + 2 * GRAVITY * Math.max(0, sim.y))) / GRAVITY;
      const landS = sim.s + speed * Math.max(0, tLand);
      let rescue = false;
      for (const g of sim.track.gaps) {
        if (landS > g.s - 0.8 && landS < g.end + 1.0) rescue = true;
      }
      for (const b of sim.track.barriers) {
        if (sim.brokenObstacles.has(b.id)) continue;
        if (Math.abs(landS - b.s) < 1.0 && Math.abs(sim.x - b.x) < 1.42) rescue = true;
      }
      // If already descending inside the beginning of a gap, bail out now.
      for (const g of sim.track.gaps) {
        if (sim.s > g.s - 0.5 && sim.s < g.end && sim.y + sim.vy * 0.16 < 0.8) rescue = true;
      }
      if (rescue) {
        shouldJump = true;
      }
    }

    if (shouldJump && sim.jumpBufferTimer <= 0) input.jumpPressed = true;

    // --- dash fallback / flashy straight-line dash ------------------------
    for (const w of sim.track.walls) {
      if (sim.brokenObstacles.has(w.id)) continue;
      const d = w.s - sim.s;
      if (d > -0.4 && d <= speed * 0.27 && Math.abs(sim.x - w.x) < 1.5 && sim.dashCooldown <= 0) {
        input.dashPressed = true;
      }
    }
    if (this.flashy && sim.dashCooldown <= 0 && sim.grounded && sim.s > 70) {
      // Only dash on a clear straight with no jumpable obstacle or counter-enemy nearby.
      let blocked = false;
      for (const o of sim.track.obstacles) {
        const d = o.s - sim.s;
        const near = o.kind === "sweeper" ? 20 : 26;
        if (d > -2 && d < near) blocked = true;
      }
      for (const g of sim.track.gaps) {
        if (g.s - sim.s > -2 && g.s - sim.s < 24) blocked = true;
      }
      for (const b of sim.track.bulwarks) if (!sim.defeatedBulwarks.has(b.id) && b.s - sim.s > -2 && b.s - sim.s < 30) blocked = true;
      for (const sp of sim.track.spitters) if (!sim.defeatedSpitters.has(sp.id) && sp.s - sim.s > -2 && sp.s - sim.s < 30) blocked = true;
      for (const z of sim.track.zippers) {
        if (sim.defeatedZippers.has(z.id)) continue;
        const st = sim.zipperStates.get(z.id);
        const zs = st?.active ? st.s : z.s;
        if (zs - sim.s > -2 && zs - sim.s < 30) blocked = true;
      }
      for (const v of sim.track.vaults) if (Math.abs(v.s - sim.s) < 12) blocked = true;
      if (!blocked) input.dashPressed = true;
    }

    return input;
  }

  private chooseLane(sim: RunSim): Lane {
    const s = sim.s;
    const nextNonce = sim.track.nonces.find((n) => !sim.takenNonces.has(n.id) && n.s > s - 1.2 && n.s - s < 58);
    let bestLane: Lane = sim.lane;
    let bestScore = -Infinity;

    for (const lane of LANES) {
      const lx = LANE_X[lane];

      // Nearest un-jumpable blocker in this lane: firewall, Heavy Bulwark, Ranged Spitter or active Fast Zipper.
      let wallD = HORIZON;
      for (const w of sim.track.walls) {
        if (sim.brokenObstacles.has(w.id) || w.lane !== lane) continue;
        const d = w.s - s;
        if (d > -0.5 && d < wallD) wallD = Math.max(0, d);
      }
      for (const b of sim.track.bulwarks) {
        if (sim.defeatedBulwarks.has(b.id) || b.lane !== lane) continue;
        const d = b.s - s;
        if (d > -0.7 && d < wallD) wallD = Math.max(0, d);
      }
      for (const sp of sim.track.spitters) {
        if (sim.defeatedSpitters.has(sp.id) || sp.lane !== lane) continue;
        const d = sp.s - s;
        if (d > -0.8 && d < wallD) wallD = Math.max(0, d);
      }
      for (const z of sim.track.zippers) {
        if (sim.defeatedZippers.has(z.id) || z.lane !== lane) continue;
        const st = sim.zipperStates.get(z.id);
        if (st?.dead) continue;
        // Zippers rush toward the runner, so look a little further down-chain for them.
        const zs = st?.active ? st.s : z.s;
        const d = zs - s;
        if (d > -1.0 && d < wallD) wallD = Math.max(0, d);
      }

      // Nearest barrier in this lane (jumpable, but nicer to avoid when free).
      let barrierD = 28;
      for (const b of sim.track.barriers) {
        if (sim.brokenObstacles.has(b.id) || b.lane !== lane) continue;
        const d = b.s - s;
        if (d > -0.5 && d < barrierD) barrierD = Math.max(0, d);
      }

      let score = Math.min(wallD, HORIZON) * 14;

      if (barrierD < 23) score -= 24;

      // Sweeper prediction: prefer lanes the blade is not sweeping through as we arrive.
      for (const sw of sim.track.sweepers) {
        const d = sw.s - s;
        if (d < -1 || d > 36) continue;
        const tArr = Math.max(0, d) / Math.max(sim.speed, 8);
        const bladeX = Math.sin((sim.time + tArr) * sw.angularSpeed + sw.phase) * sw.amplitude;
        if (Math.abs(bladeX - lx) < 1.55) score -= 30;
      }

      // Mild hysteresis so we do not twitch between equal lanes.
      if (lane === sim.lane) score += 12;

      // Chase the next nonce if its lane is clear of un-jumpable blockers up to the pickup.
      // Hazards *after* the nonce do not matter: the bot can collect, then switch lanes.
      if (nextNonce && lane === nextNonce.lane) {
        let blockedBefore = false;
        const limit = nextNonce.s - 2.4;
        for (const w of sim.track.walls) {
          if (sim.brokenObstacles.has(w.id) || w.lane !== lane) continue;
          if (w.s > s - 0.5 && w.s < limit) blockedBefore = true;
        }
        for (const b of sim.track.bulwarks) {
          if (sim.defeatedBulwarks.has(b.id) || b.lane !== lane) continue;
          if (b.s > s - 0.5 && b.s < limit) blockedBefore = true;
        }
        for (const sp of sim.track.spitters) {
          if (sim.defeatedSpitters.has(sp.id) || sp.lane !== lane) continue;
          if (sp.s > s - 0.5 && sp.s < limit) blockedBefore = true;
        }
        for (const z of sim.track.zippers) {
          if (sim.defeatedZippers.has(z.id) || z.lane !== lane) continue;
          const st = sim.zipperStates.get(z.id);
          if (st?.dead) continue;
          const zs = st?.active ? st.s : z.s;
          if (zs > s - 1.0 && zs < limit) blockedBefore = true;
        }
        if (!blockedBefore) score += 1050;
      }

      if (score > bestScore) {
        bestScore = score;
        bestLane = lane;
      }
    }

    return bestLane;
  }
}

/** Run a whole block headlessly with the autopilot; returns the finished sim. */
export function simulateAutopilot(
  track: TrackData,
  options: { autopilot?: Autopilot; dt?: number; maxTime?: number; flashy?: boolean } = {},
): RunSim {
  const sim = new RunSim(track);
  const pilot = options.autopilot ?? new Autopilot({ flashy: options.flashy });
  const dt = options.dt ?? 1 / 120;
  const maxTime = options.maxTime ?? 180;
  let guard = 0;
  while (!sim.finished && sim.time < maxTime && guard < 120 * 240) {
    sim.step(dt, pilot.decide(sim));
    guard++;
  }
  return sim;
}

/** Per-step autopilot helper for live rendering (attract mode and tests). */
export function attachAutopilot(track: TrackData, options: AutopilotOptions = {}): { sim: RunSim; pilot: Autopilot } {
  return { sim: new RunSim(track), pilot: new Autopilot(options) };
}

// Keep JUMP_V / DOUBLE_JUMP_V referenced in bundles for tuning tools; values live in sim.ts.
export const AUTOPILOT_JUMP_REFERENCE = { JUMP_V, DOUBLE_JUMP_V };
