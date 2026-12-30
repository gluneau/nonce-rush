/**
 * CameraRig — hand-tuned cinematic camera: live title shots, countdown-to-chase
 * blend, responsive chase cam, and a finish-line hero orbit.
 */
import * as THREE from "three";
import { clamp, damp, lerp, smoothstep } from "../rng";
import { framePoint, sampleFrame, type TrackData } from "../track";
import { DASH_DURATION, type RunSim } from "../sim";

export type CameraMode = "title" | "countdown" | "chase" | "finish";

const UP = new THREE.Vector3(0, 1, 0);

export class CameraRig {
  readonly camera: THREE.PerspectiveCamera;
  mode: CameraMode = "title";
  baseFov = 69;
  motionScale = 1;

  private pos = new THREE.Vector3(0, 5, 12);
  private look = new THREE.Vector3(0, 1.6, -10);
  private fov = 60;
  private roll = 0;

  private trauma = 0;
  private shakeClock = 0;

  // Title attract shots
  private titleShot = 0;
  private titleShotTime = 0;
  private titleShotDuration = 5.6;
  private titleShotCount = 3;

  // Countdown intro
  private introT = 0;
  private introDuration = 1.32;
  private introActive = false;
  private titleNeedsSnap = true;

  // Finish orbit
  private finishT = 0;

  // Scratch
  private v1 = new THREE.Vector3();
  private v2 = new THREE.Vector3();
  private chasePos = new THREE.Vector3();
  private chaseLook = new THREE.Vector3();
  private prevX = 0;
  private lateralVel = 0;
  private track: TrackData;

  constructor(track: TrackData, aspect: number) {
    this.track = track;
    this.camera = new THREE.PerspectiveCamera(this.baseFov, aspect, 0.12, 1700);
    this.applyAspect(aspect);
  }

  setTrack(track: TrackData): void {
    this.track = track;
    this.chaseSnapped = false;
  }

  private chaseSnapped = false;

  applyAspect(aspect: number): void {
    const a = Math.max(0.3, aspect);
    // Slightly wider FOV on portrait / narrow screens so lanes stay readable.
    this.baseFov = a < 0.8 ? 78 : a < 1.2 ? 72 : a < 1.55 ? 67 : 64;
    this.camera.aspect = a;
    if (this.mode === "title" || this.mode === "finish") this.fov = this.baseFov;
    this.camera.updateProjectionMatrix();
  }

  addShake(amount: number): void {
    this.trauma = Math.min(1, this.trauma + amount * this.motionScale);
  }

  setMotionScale(scale: number): void {
    this.motionScale = clamp(scale, 0, 1);
  }

  /* ---------------- Pose builders ---------------- */

  private frameAt(s: number) {
    return sampleFrame(this.track.path, s);
  }

  private computeChase(sim: RunSim, dt: number, desiredPos: THREE.Vector3, desiredLook: THREE.Vector3, immediate = false): void {
    const path = this.track.path;
    const s = sim.s;
    const speedRatio = clamp(sim.speed / Math.max(1, sim.baseSpeed), 0, 2.4);
    const dashing = sim.dashTimer > 0;
    // Close, low hero chase: the runner reads at ~20% of frame height, lanes stay legible.
    const back = 5.25 + Math.max(0, speedRatio - 1) * 0.9 + (dashing ? 0.7 : 0);
    const height = 2.45 + sim.y * 0.24 + (dashing ? -0.1 : 0);
    const ahead = 9.2;
    const fp = framePoint(path, s - back, sim.x * 0.56, height);
    desiredPos.set(fp.x, fp.y, fp.z);
    const fl = framePoint(path, s + ahead, sim.x * 0.42, 1.15 + sim.y * 0.28 + (dashing ? 0.2 : 0));
    desiredLook.set(fl.x, fl.y, fl.z);
    void dt;
    void immediate;
  }

  /** Begin a run: countdown hero intro blending into the chase pose. */
  beginCountdown(sim: RunSim): void {
    this.mode = "countdown";
    this.introActive = true;
    this.introT = 0;
    this.introDuration = 1.32;
    this.chaseSnapped = false;
    this.prevX = sim.x;
    this.lateralVel = 0;
    this.trauma = 0;
    this.updateCountdown(sim, 0);
  }

  beginChase(sim: RunSim, snap = true): void {
    this.mode = "chase";
    this.introActive = false;
    if (snap || !this.chaseSnapped) this.snapChase(sim);
  }

  snapChase(sim: RunSim): void {
    this.computeChase(sim, 0, this.chasePos, this.chaseLook, true);
    this.pos.copy(this.chasePos);
    this.look.copy(this.chaseLook);
    this.chaseSnapped = true;
    this.prevX = sim.x;
    this.lateralVel = 0;
    const targetFov = this.baseFov + clamp((sim.speed / Math.max(1, sim.baseSpeed) - 1) * 7, -2, 12);
    this.fov = targetFov;
    if (sim.dashTimer > 0) this.fov += 11 * (sim.dashTimer / DASH_DURATION);
  }

  resetTitle(sim?: RunSim): void {
    this.mode = "title";
    this.titleShot = 0;
    this.titleShotTime = 0;
    this.trauma = 0;
    this.finishT = 0;
    this.titleNeedsSnap = true;
    if (sim) this.snapTitle(sim);
  }

  nextTitleShot(): void {
    this.titleShot = (this.titleShot + 1) % this.titleShotCount;
    this.titleShotTime = 0;
    this.titleNeedsSnap = true;
  }

  /** Jump to a specific attract shot (used by the debug API and promo capture tooling). */
  jumpToTitleShot(index: number): void {
    this.titleShot = ((index % this.titleShotCount) + this.titleShotCount) % this.titleShotCount;
    this.titleShotTime = 0;
    this.titleNeedsSnap = true;
  }

  /** Compute the title camera pose for the active shot into the provided out vectors. */
  private computeTitlePose(
    sim: RunSim,
    elapsed: number,
    outPos: THREE.Vector3,
    outLook: THREE.Vector3,
  ): { fov: number; roll: number } {
    const path = this.track.path;
    const s = sim.s;
    const f = this.frameAt(s);
    const p = framePoint(path, s, sim.x, sim.y + 1.05, f);
    const P = new THREE.Vector3(p.x, p.y, p.z);
    const R = new THREE.Vector3(f.rx, f.ry, f.rz);
    const T = new THREE.Vector3(f.tx, f.ty, f.tz);
    const U = new THREE.Vector3(f.ux, f.uy, f.uz);
    const sway = Math.sin(elapsed * 0.35) * 0.5;
    const shot = this.titleShot;
    const t = this.titleShotTime / this.titleShotDuration;
    if (shot === 0) {
      // Hero front three-quarter: shows the visor, reactor and plasma scarf wrapping past camera.
      // The runner sits at ~62% of the frame, clear of the logo and above the daily briefing card.
      const angle = 0.62 + t * 0.2 + sway * 0.1;
      outPos.copy(P).addScaledVector(T, 8.9).addScaledVector(R, 1.95 + angle * 0.2).addScaledVector(U, 0.36 + Math.sin(elapsed * 0.4) * 0.05);
      outLook.copy(P).addScaledVector(U, 0.04).addScaledVector(T, -0.25).addScaledVector(R, -0.38 - t * 0.08);
      return { fov: 42, roll: 0.018 };
    }
    if (shot === 1) {
      // Wide horizon follow: runner left of centre, track + eclipse + genesis monolith ahead.
      outPos.copy(P).addScaledVector(T, -10.8 - t * 1.3).addScaledVector(R, -3.6 + sway * 0.5).addScaledVector(U, 3.65 + Math.sin(elapsed * 0.3) * 0.25);
      outLook.copy(P).addScaledVector(T, 22).addScaledVector(R, 1.5).addScaledVector(U, 3.2);
      return { fov: 62, roll: -0.035 };
    }
    // High crane orbit looking down the chain.
    const ang = 0.75 + t * 0.35;
    outPos.copy(P).addScaledVector(T, -15.5).addScaledVector(R, 6.5 + ang * 2.2).addScaledVector(U, 8.8 - t * 1.2);
    outLook.copy(P).addScaledVector(T, 12.5).addScaledVector(U, 1.4).addScaledVector(R, 0.4);
    return { fov: 54, roll: -0.03 };
  }

  snapTitle(sim: RunSim, elapsed = 0): void {
    const pos = new THREE.Vector3();
    const look = new THREE.Vector3();
    const { fov, roll } = this.computeTitlePose(sim, elapsed, pos, look);
    this.pos.copy(pos);
    this.look.copy(look);
    this.fov = fov;
    this.roll = roll;
    this.titleNeedsSnap = false;
    this.applyTransform(elapsed, 0);
  }

  beginFinish(sim: RunSim): void {
    this.mode = "finish";
    this.finishT = 0;
    // Keep the current camera placement so the swing starts seamlessly from the chase pose.
    this.prevX = sim.x;
  }

  /* ---------------- Per-frame updates ---------------- */

  updateTitle(dt: number, elapsed: number, sim: RunSim): void {
    this.titleShotTime += dt;
    if (this.titleShotTime > this.titleShotDuration) this.nextTitleShot();
    const desiredPos = new THREE.Vector3();
    const desiredLook = new THREE.Vector3();
    const { fov, roll } = this.computeTitlePose(sim, elapsed, desiredPos, desiredLook);
    if (this.titleNeedsSnap) {
      this.pos.copy(desiredPos);
      this.look.copy(desiredLook);
      this.fov = fov;
      this.roll = roll;
      this.titleNeedsSnap = false;
    } else {
      // Within a shot, hold close to the computed framing so the runner stays crisp.
      this.pos.lerp(desiredPos, 1 - Math.exp(-dt * 6.5));
      this.look.lerp(desiredLook, 1 - Math.exp(-dt * 8.5));
      this.fov = damp(this.fov, fov, 4, dt);
      this.roll = damp(this.roll, roll, 4, dt);
    }
    this.applyTransform(elapsed, 0);
  }

  updateCountdown(sim: RunSim, dt: number): void {
    this.introT += dt;
    const t = clamp(this.introT / this.introDuration, 0, 1);
    const path = this.track.path;
    const f = this.frameAt(sim.s);
    const p = framePoint(path, sim.s, sim.x, sim.y + 1.0, f);
    const P = this.v1.set(p.x, p.y, p.z);
    const R = new THREE.Vector3(f.rx, f.ry, f.rz);
    const T = new THREE.Vector3(f.tx, f.ty, f.tz);
    const U = new THREE.Vector3(f.ux, f.uy, f.uz);
    // Hero intro: camera in front-left of the runner, eclipse behind.
    const heroPos = new THREE.Vector3().copy(P).addScaledVector(T, 5.0).addScaledVector(R, 2.1).addScaledVector(U, 1.15);
    const heroLook = new THREE.Vector3().copy(P).addScaledVector(U, 0.18).addScaledVector(T, -0.8).addScaledVector(R, 0.1);
    this.computeChase(sim, dt, this.chasePos, this.chaseLook);
    // Hold the hero shot for the first 35%, then sweep behind the runner into chase position.
    const blend = smoothstep(0.3, 1.0, t);
    const ease = blend * blend * (3 - 2 * blend);
    // Arc the camera around the runner's right shoulder instead of lerping through the body.
    const midLift = Math.sin(ease * Math.PI) * 1.2;
    this.pos.lerpVectors(heroPos, this.chasePos, ease);
    this.pos.y += midLift;
    this.look.lerpVectors(heroLook, this.chaseLook, ease);
    const targetFov = lerp(46, this.baseFov, ease);
    this.fov = targetFov;
    this.roll = lerp(0.03, 0, ease);
    this.applyTransform(0, 0);
  }

  updateChase(dt: number, elapsed: number, sim: RunSim): void {
    if (!this.chaseSnapped) this.snapChase(sim);
    this.computeChase(sim, dt, this.chasePos, this.chaseLook);
    const posLambda = 13;
    const lookLambda = 17;
    this.pos.x = damp(this.pos.x, this.chasePos.x, posLambda, dt);
    this.pos.y = damp(this.pos.y, this.chasePos.y, posLambda, dt);
    this.pos.z = damp(this.pos.z, this.chasePos.z, posLambda, dt);
    this.look.x = damp(this.look.x, this.chaseLook.x, lookLambda, dt);
    this.look.y = damp(this.look.y, this.chaseLook.y, lookLambda, dt);
    this.look.z = damp(this.look.z, this.chaseLook.z, lookLambda, dt);

    const speedRatio = clamp(sim.speed / Math.max(1, sim.baseSpeed), 0, 2.4);
    const dashFactor = sim.dashTimer > 0 ? sim.dashTimer / DASH_DURATION : 0;
    const targetFov = this.baseFov + Math.max(0, speedRatio - 0.92) * 8.5 + dashFactor * 12 + (sim.boostTimer > 0 ? 2.5 : 0);
    this.fov = damp(this.fov, targetFov, 7.5, dt);

    // Lateral lean + subtle curve roll.
    const velX = dt > 0 ? (sim.x - this.prevX) / dt : 0;
    this.prevX = sim.x;
    this.lateralVel = damp(this.lateralVel, velX, 9, dt);
    const fA = this.frameAt(sim.s + 2.5);
    const fB = this.frameAt(sim.s - 2.5);
    const curve = fA.tx - fB.tx;
    const targetRoll = clamp(-this.lateralVel * 0.018 - curve * 0.55 * (0.5 + dashFactor), -0.12, 0.12);
    this.roll = damp(this.roll, targetRoll, 5.5, dt);
    this.applyTransform(elapsed, dt);
  }

  updateFinish(dt: number, elapsed: number, sim: RunSim): void {
    this.finishT += dt;
    const path = this.track.path;
    const f = this.frameAt(sim.s);
    const p = framePoint(path, sim.s, sim.x, 0, f);
    const P = this.v1.set(p.x, p.y, p.z);
    const R = new THREE.Vector3(f.rx, f.ry, f.rz);
    const T = new THREE.Vector3(f.tx, f.ty, f.tz);
    const U = new THREE.Vector3(f.ux, f.uy, f.uz);
    const t = this.finishT;
    const swing = smoothstep(0.0, 1.45, t);
    // Tight hero orbit that stays inside the road width (never clips the neon rails):
    // starts at the chase pose, sweeps around the runner and settles front-left with the Block Seal behind.
    const angle = lerp(0.22, 2.28, swing) + (t > 2.2 ? Math.sin((t - 2.2) * 0.35) * 0.14 : 0);
    const radius = lerp(4.5, 4.15, swing) + (t > 2.2 ? Math.sin((t - 2.2) * 0.3) * 0.12 : 0);
    const height = lerp(2.45, 1.58, swing);
    const desiredPos = new THREE.Vector3()
      .copy(P)
      .addScaledVector(T, -Math.cos(angle) * radius)
      .addScaledVector(R, Math.sin(angle) * radius + 0.15)
      .addScaledVector(U, height);
    // Aim slightly past the runner's left shoulder in the settled pose so the Block Seal
    // portal sits directly behind them in the final hero frame.
    const desiredLook = new THREE.Vector3()
      .copy(P)
      .addScaledVector(U, 1.15)
      .addScaledVector(T, lerp(1.4, -0.5, swing))
      .addScaledVector(R, lerp(0.2, -0.95, swing));
    // Smooth follow while swinging.
    const follow = 6.5;
    this.pos.x = damp(this.pos.x, desiredPos.x, follow, dt);
    this.pos.y = damp(this.pos.y, desiredPos.y, follow, dt);
    this.pos.z = damp(this.pos.z, desiredPos.z, follow, dt);
    this.look.x = damp(this.look.x, desiredLook.x, 8, dt);
    this.look.y = damp(this.look.y, desiredLook.y, 8, dt);
    this.look.z = damp(this.look.z, desiredLook.z, 8, dt);
    this.fov = damp(this.fov, lerp(58, 44, swing), 4.5, dt);
    this.roll = damp(this.roll, lerp(-0.04, 0.025, swing), 3, dt);
    this.applyTransform(elapsed, dt);
  }

  /** Chase look-ahead utility for FX (slightly ahead of the runner). */
  get speedLookPoint(): THREE.Vector3 {
    return this.look;
  }

  private applyTransform(elapsed: number, dt: number): void {
    this.trauma = Math.max(0, this.trauma - dt * 1.9);
    this.shakeClock += dt;
    const shake = this.trauma * this.trauma * this.motionScale;
    const sx = Math.sin(this.shakeClock * 61.3 + 1.7) * 0.24 * shake + Math.sin(elapsed * 47.0) * 0.05 * shake;
    const sy = Math.sin(this.shakeClock * 53.7 + 4.1) * 0.2 * shake;
    const sr = Math.sin(this.shakeClock * 49.1 + 2.3) * 0.055 * shake;

    this.camera.position.set(this.pos.x + sx, this.pos.y + sy, this.pos.z);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(this.look.x, this.look.y, this.look.z);
    this.camera.rotateZ(this.roll + sr);
    if (Math.abs(this.camera.fov - this.fov) > 0.001) {
      this.camera.fov = this.fov;
      this.camera.updateProjectionMatrix();
    }
    void UP;
  }
}
