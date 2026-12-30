/**
 * InputManager — keyboard, gamepad, on-screen buttons and optional swipe gestures.
 * Edge-triggered actions are queued and drained by the fixed-step simulation.
 */
import type { SimInput } from "./sim";

export interface InputHooks {
  onPause?: () => void;
  onToggleSound?: () => void;
  onFullscreen?: () => void;
  onAnyGesture?: () => void;
}

export interface TouchButtons {
  left: HTMLElement;
  right: HTMLElement;
  jump: HTMLElement;
  dash: HTMLElement;
}

export class InputManager {
  private leftQueued = false;
  private rightQueued = false;
  private jumpQueued = false;
  private dashQueued = false;
  private bankQueued = false;
  private pulseQueued = false;
  private shieldQueued = false;
  private jumpHeld = false;
  /** Quick taps still get a full, satisfying hop: keep jump "held" for a beat after any press. */
  private jumpBoostUntil = 0;
  private keyboardJumpKeys = new Set<string>();
  private activeJumpPointers = new Set<number>();

  // Gamepad edge tracking
  private padJumpWasDown = false;
  private padDashWasDown = false;
  private padLeftWasDown = false;
  private padRightWasDown = false;
  private padStartWasDown = false;
  private padConnected = false;

  readonly hasTouch: boolean;
  private swipeStart: { x: number; y: number; t: number; id: number; active: boolean } | null = null;
  private hooks: InputHooks;
  private enabled = true;

  constructor(hooks: InputHooks = {}) {
    this.hooks = hooks;
    this.hasTouch =
      typeof window !== "undefined" &&
      (window.matchMedia?.("(pointer: coarse)").matches || (navigator.maxTouchPoints ?? 0) > 0);
    window.addEventListener("keydown", this.onKeyDown, { passive: false });
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("blur", this.onBlur);
    document.addEventListener("visibilitychange", this.onVisibility);
    window.addEventListener("gamepadconnected", this.onGamepadConnected);
    window.addEventListener("gamepaddisconnected", this.onGamepadDisconnected);
    window.addEventListener("pointerdown", this.onPointerDown, { passive: true });
    window.addEventListener("pointerup", this.onPointerUp, { passive: true });
    window.addEventListener("pointercancel", this.onPointerCancel, { passive: true });
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.clear();
  }

  private onGamepadConnected = (): void => {
    this.padConnected = true;
  };
  private onGamepadDisconnected = (): void => {
    this.padConnected = false;
  };

  private onBlur = (): void => {
    this.clear();
  };
  private onVisibility = (): void => {
    if (document.hidden) this.clear();
  };

  private isTypingTarget(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null;
    if (!el) return false;
    const tag = el.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (this.isTypingTarget(e.target)) return;
    this.hooks.onAnyGesture?.();
    const code = e.code;
    if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(code)) {
      // Stop the page from scrolling only while the game is handling input.
      if (this.enabled) e.preventDefault();
    }
    if (e.repeat) return;
    if (code === "Escape" || code === "KeyP") {
      this.hooks.onPause?.();
      return;
    }
    if (code === "KeyF") {
      this.hooks.onFullscreen?.();
      return;
    }
    if (code === "KeyM") {
      this.hooks.onToggleSound?.();
      return;
    }
    if (!this.enabled) return;
    switch (code) {
      case "ArrowLeft":
      case "KeyA":
        this.queueLeft();
        break;
      case "ArrowRight":
      case "KeyD":
        this.queueRight();
        break;
      case "Space":
      case "ArrowUp":
      case "KeyW":
        this.keyboardJumpKeys.add(code);
        this.queueJump();
        this.jumpHeld = true;
        break;
      case "ShiftLeft":
      case "ShiftRight":
      case "ArrowDown":
      case "KeyS":
        this.queueDash();
        break;
      case "KeyB":
        this.queueBank();
        break;
      case "KeyE":
        this.queuePulse();
        break;
      case "KeyQ":
        this.queueShield();
        break;
    }
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    const code = e.code;
    if (this.keyboardJumpKeys.has(code)) {
      this.keyboardJumpKeys.delete(code);
      if (this.keyboardJumpKeys.size === 0 && this.activeJumpPointers.size === 0) this.jumpHeld = false;
    }
  };

  private onPointerDown = (e: PointerEvent): void => {
    if (e.pointerType === "touch") this.hooks.onAnyGesture?.();
    if (e.pointerType !== "touch" || !this.enabled) return;
    const target = e.target as HTMLElement | null;
    // Only interpret swipes that begin on the canvas / empty game background.
    if (!target || target.closest("button, [data-no-swipe], input, .modal, .screen")) return;
    this.swipeStart = { x: e.clientX, y: e.clientY, t: performance.now(), id: e.pointerId, active: true };
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (!this.swipeStart || !this.swipeStart.active || e.pointerId !== this.swipeStart.id) return;
    const start = this.swipeStart;
    this.swipeStart = null;
    if (e.pointerType !== "touch") return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    const dt = performance.now() - start.t;
    const absX = Math.abs(dx);
    const absY = Math.abs(dy);
    const threshold = Math.max(22, Math.min(window.innerWidth, window.innerHeight) * 0.045);
    if (absX < threshold && absY < threshold) {
      // Tap = jump (only for quick taps, so resting a thumb doesn't hop).
      if (dt < 320) this.queueJump();
      return;
    }
    if (absX > absY * 1.25) {
      if (dx < 0) this.queueLeft();
      else this.queueRight();
    } else if (absY > absX * 1.15) {
      if (dy < 0) this.queueJump();
      else this.queueDash();
    }
  };

  private onPointerCancel = (e: PointerEvent): void => {
    if (this.swipeStart && e.pointerId === this.swipeStart.id) this.swipeStart = null;
  };

  queueLeft(): void {
    if (this.enabled) this.leftQueued = true;
  }
  queueRight(): void {
    if (this.enabled) this.rightQueued = true;
  }
  queueJump(): void {
    if (!this.enabled) return;
    this.jumpQueued = true;
    this.jumpBoostUntil = performance.now() + 190;
  }
  queueDash(): void {
    if (this.enabled) this.dashQueued = true;
  }
  queueBank(): void {
    if (this.enabled) this.bankQueued = true;
  }
  queuePulse(): void {
    if (this.enabled) this.pulseQueued = true;
  }
  queueShield(): void {
    if (this.enabled) this.shieldQueued = true;
  }
  setJumpHeld(held: boolean): void {
    this.jumpHeld = held;
  }

  /** Touch jump button pointer tracking (supports multi-touch with lane buttons). */
  jumpPointerDown(pointerId: number): void {
    this.activeJumpPointers.add(pointerId);
    this.jumpHeld = true;
    this.queueJump();
  }
  jumpPointerUp(pointerId: number): void {
    this.activeJumpPointers.delete(pointerId);
    if (this.activeJumpPointers.size === 0 && this.keyboardJumpKeys.size === 0) this.jumpHeld = false;
  }

  /** Poll the first connected gamepad once per frame. */
  pollGamepad(): void {
    if (!this.enabled) return;
    const pads = navigator.getGamepads?.();
    if (!pads) return;
    const pad = Array.from(pads).find((p) => p && p.connected);
    if (!pad) return;
    this.padConnected = true;
    const b = (i: number): boolean => !!pad.buttons[i]?.pressed;
    const jumpDown = b(0) || b(1); // A or B
    const dashDown = b(2) || b(5) || b(7); // X, RB, RT
    const leftDown = b(14) || (pad.axes[0] ?? 0) < -0.55;
    const rightDown = b(15) || (pad.axes[0] ?? 0) > 0.55;
    const startDown = b(9);
    const anyDown = jumpDown || dashDown || leftDown || rightDown || startDown;
    if (anyDown) this.hooks.onAnyGesture?.();
    if (leftDown && !this.padLeftWasDown) this.queueLeft();
    if (rightDown && !this.padRightWasDown) this.queueRight();
    if (jumpDown && !this.padJumpWasDown) this.queueJump();
    if (dashDown && !this.padDashWasDown) this.queueDash();
    if (startDown && !this.padStartWasDown) this.hooks.onPause?.();
    this.padJumpWasDown = jumpDown;
    this.padDashWasDown = dashDown;
    this.padLeftWasDown = leftDown;
    this.padRightWasDown = rightDown;
    this.padStartWasDown = startDown;
    // Gamepad jump hold mirrors the button.
    if (jumpDown) this.jumpHeld = true;
    else if (this.activeJumpPointers.size === 0 && this.keyboardJumpKeys.size === 0) this.jumpHeld = false;
  }

  get gamepadConnected(): boolean {
    return this.padConnected;
  }

  /** Drain queued edges into a SimInput snapshot. */
  consume(): SimInput {
    const out: SimInput = {
      leftPressed: this.leftQueued,
      rightPressed: this.rightQueued,
      jumpPressed: this.jumpQueued,
      jumpHeld: this.jumpHeld || performance.now() < this.jumpBoostUntil,
      dashPressed: this.dashQueued,
      bankPressed: this.bankQueued,
      pulsePressed: this.pulseQueued,
      shieldPressed: this.shieldQueued,
    };
    this.leftQueued = false;
    this.rightQueued = false;
    this.jumpQueued = false;
    this.dashQueued = false;
    this.bankQueued = false;
    this.pulseQueued = false;
    this.shieldQueued = false;
    return out;
  }

  clear(): void {
    this.leftQueued = false;
    this.rightQueued = false;
    this.jumpQueued = false;
    this.dashQueued = false;
    this.bankQueued = false;
    this.pulseQueued = false;
    this.shieldQueued = false;
    this.jumpHeld = false;
    this.jumpBoostUntil = 0;
    this.keyboardJumpKeys.clear();
    this.activeJumpPointers.clear();
    this.swipeStart = null;
  }

  dispose(): void {
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("blur", this.onBlur);
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.removeEventListener("gamepadconnected", this.onGamepadConnected);
    window.removeEventListener("gamepaddisconnected", this.onGamepadDisconnected);
    window.removeEventListener("pointerdown", this.onPointerDown);
    window.removeEventListener("pointerup", this.onPointerUp);
    window.removeEventListener("pointercancel", this.onPointerCancel);
  }
}
