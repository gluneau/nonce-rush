/**
 * UIManager — owns every DOM screen, HUD element, draft overlay and modal.
 * Game logic talks to it through plain data; it never touches WebGL or the simulation.
 */
import { formatDelta, formatInt, formatTime } from "./format";
import type { LeaderboardRow, QualitySetting, Settings } from "./storage";
import type { TrackData } from "./track";
import type { PerkId, PerkTag } from "./draft";

export type ModalName = "pause" | "how" | "settings" | "leaderboard";
export type LeaderboardTab = "daily" | "all";
export type HudAction = "bank" | "pulse" | "shield";

export interface UIHandlers {
  onStart: (mode: "daily" | "free") => void;
  onRunAgain: () => void;
  onMenu: () => void;
  onPause: () => void;
  onResume: () => void;
  onRestart: () => void;
  onShare: () => void;
  onQualityChange: (q: QualitySetting) => void;
  onMusicVolume: (v: number) => void;
  onSfxVolume: (v: number) => void;
  onToggle: (key: "screenShake" | "haptics" | "reducedMotion", value: boolean) => void;
  onFullscreen: () => void;
  onToggleSound: () => void;
  onLeaderboardOpen: () => void;
  onResultBoard: () => void;
  onTouchLeft: () => void;
  onTouchRight: () => void;
  onTouchJumpDown: (pointerId: number, el: HTMLElement) => void;
  onTouchJumpUp: (pointerId: number, el: HTMLElement) => void;
  onTouchDash: () => void;
  onHudAction: (action: HudAction) => void;
  onDraftPick: (id: PerkId) => void;
  onUiSound: (kind: "hover" | "click" | "back") => void;
  onModalChanged: (name: ModalName | null) => void;
}

export interface TitleInfo {
  dateLabel: string;
  epochDay: number;
  seedLabel: string;
  parTime: number;
  pb: string | null;
  leaderTime: string | null;
  spec: string;
  rankHint: string;
}

export interface HudView {
  time: number;
  parTime: number;
  nonces: number;
  totalNonces: number;
  sats: number;
  banked: number;
  pot: number;
  combo: number;
  comboRatio: number;
  ion: number;
  shield: number;
  pulseUnlocked: boolean;
  progress: number;
  dashRatio: number;
  sectorNum: string;
  sectorName: string;
  sectorPhase: string;
  inRest: boolean;
  zoneText: string;
  zoneClosing: boolean;
  zoneOutside: boolean;
  ghostText: string;
  ghostState: "ahead" | "behind" | "even";
  ghostProgress: number;
  ghostVisible: boolean;
  overdrive: number;
  overdriveWarn: boolean;
  speedText: string;
}

export interface SoCloseView {
  kicker: string;
  gap: string;
  min: number;
  max: number;
  target: number;
  best: number | null;
  you: number;
}

export interface ResultView {
  gradeKey: "S" | "A" | "B" | "C";
  gradeLabel: string;
  gradeSub: string;
  time: number;
  parTime: number;
  isPB: boolean;
  rank: number;
  seedLabel: string;
  nonces: number;
  totalNonces: number;
  sats: number;
  score: number;
  banked?: number;
  maxCombo: number;
  reorgs: number;
  boardLabel: string;
  board: LeaderboardRow[];
  splits: Array<{ label: string; time: number; delta: number; target: number }>;
  soClose: SoCloseView;
}

export interface BoardData {
  daily: LeaderboardRow[];
  all: LeaderboardRow[];
  dailyNote: string;
  allNote: string;
}

export interface DraftCardView {
  id: PerkId;
  index: number;
  name: string;
  glyph: string;
  primary: PerkTag;
  tags: PerkTag[];
  description: string;
  synergy: { name: string; text: string; active: boolean } | null;
}

export interface DraftView {
  eyebrow: string;
  sub: string;
  cards: DraftCardView[];
}

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export class UIManager {
  private app: HTMLElement;
  private handlers: UIHandlers;
  private current: ModalName | null = null;
  private modalStack: ModalName[] = [];
  private lastFocus: HTMLElement | null = null;
  private touch = false;
  private muted = false;
  private boardData: BoardData = { daily: [], all: [], dailyNote: "", allNote: "" };
  private boardTab: LeaderboardTab = "daily";
  private toastTimer: number | null = null;
  private hintTimer: number | null = null;
  private shareLabelTimer: number | null = null;
  private chestTimers: number[] = [];
  private cached: Record<string, string> = {};
  private lastNonces = 0;
  private lastIonRatio = -1;
  private lastPulseUi = "";
  private lastShieldUi = "";
  private lastBankReady: boolean | null = null;
  private lastSyncRatio = -1;
  private lastTouchSyncRatio = -1;
  private lastDashRatio = -1;
  private lastProgressRatio = -1;
  private lastGhostProgress = -1;
  private lastOverdriveActive: boolean | null = null;

  constructor(handlers: UIHandlers) {
    this.handlers = handlers;
    this.app = byId("app");
    this.bind();
    this.touch = window.matchMedia?.("(pointer: coarse)").matches || (navigator.maxTouchPoints ?? 0) > 0;
    this.setTouch(this.touch);
    this.renderTitleHints();
  }

  private bind(): void {
    byId("btn-start").addEventListener("click", () => {
      this.uiSound("click");
      this.handlers.onStart("daily");
    });
    byId("btn-free").addEventListener("click", () => {
      this.uiSound("click");
      this.handlers.onStart("free");
    });
    byId("btn-run-again").addEventListener("click", () => {
      this.uiSound("click");
      this.handlers.onRunAgain();
    });
    byId("btn-result-menu").addEventListener("click", () => {
      this.uiSound("back");
      this.handlers.onMenu();
    });
    byId("btn-share").addEventListener("click", () => {
      this.uiSound("click");
      this.handlers.onShare();
    });
    byId("btn-result-board").addEventListener("click", () => {
      this.uiSound("click");
      this.handlers.onResultBoard();
    });
    byId("btn-pause").addEventListener("click", () => {
      this.uiSound("click");
      this.handlers.onPause();
    });
    byId("btn-resume").addEventListener("click", () => {
      this.uiSound("click");
      this.handlers.onResume();
    });
    byId("btn-restart-pause").addEventListener("click", () => {
      this.uiSound("click");
      this.handlers.onRestart();
    });
    byId("btn-quit-pause").addEventListener("click", () => {
      this.uiSound("back");
      this.handlers.onMenu();
    });
    byId("btn-sound").addEventListener("click", () => {
      this.uiSound("click");
      this.handlers.onToggleSound();
    });
    byId("btn-fullscreen-title").addEventListener("click", () => {
      this.uiSound("click");
      this.handlers.onFullscreen();
    });

    // Desktop HUD protocol buttons (pot, bank, pulse, shield).
    document.querySelectorAll<HTMLElement>("[data-hud-act]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.uiSound("click");
        const action = btn.dataset.hudAct as HudAction | undefined;
        if (action) this.handlers.onHudAction(action);
      });
    });

    // Touch protocol action buttons (BANK / PULSE / SHIELD) — fire on pointerdown for zero lag.
    document.querySelectorAll<HTMLElement>("[data-touch-act]").forEach((btn) => {
      const action = btn.dataset.touchAct as HudAction | undefined;
      btn.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        btn.classList.add("is-down");
        if (action) this.handlers.onHudAction(action);
      });
      const up = (): void => btn.classList.remove("is-down");
      btn.addEventListener("pointerup", up);
      btn.addEventListener("pointercancel", up);
      btn.addEventListener("pointerleave", up);
      btn.addEventListener("contextmenu", (e) => e.preventDefault());
    });

    document.querySelectorAll<HTMLElement>("button").forEach((btn) => {
      if (btn.hasAttribute("data-touch") || btn.hasAttribute("data-touch-act")) return;
      btn.addEventListener("pointerenter", (e) => {
        if ((e as PointerEvent).pointerType === "touch") return;
        this.handlers.onUiSound("hover");
      });
    });

    document.querySelectorAll<HTMLElement>("[data-open]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const name = btn.dataset.open as ModalName | undefined;
        if (!name) return;
        this.uiSound("click");
        if (name === "leaderboard") this.handlers.onLeaderboardOpen();
        this.openModal(name);
      });
    });
    document.querySelectorAll<HTMLElement>("[data-close-modal]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.uiSound("back");
        this.closeModal();
      });
    });
    document.querySelectorAll<HTMLElement>(".modal").forEach((modal) => {
      modal.addEventListener("pointerdown", (e) => {
        if (e.target === modal) {
          this.uiSound("back");
          this.closeModal();
        }
      });
    });

    document.querySelectorAll<HTMLElement>(".board-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        const t = (tab.dataset.boardTab as LeaderboardTab) ?? "daily";
        this.uiSound("click");
        this.setBoardTab(t);
      });
    });

    document.querySelectorAll<HTMLButtonElement>("#quality-seg .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const q = (btn.dataset.quality as QualitySetting) ?? "auto";
        this.uiSound("click");
        this.handlers.onQualityChange(q);
      });
    });
    const music = byId<HTMLInputElement>("set-music");
    music.addEventListener("input", () => {
      const v = Number(music.value) / 100;
      byId("music-value").textContent = `${Math.round(v * 100)}%`;
      this.handlers.onMusicVolume(v);
    });
    const sfx = byId<HTMLInputElement>("set-sfx");
    sfx.addEventListener("input", () => {
      const v = Number(sfx.value) / 100;
      byId("sfx-value").textContent = `${Math.round(v * 100)}%`;
      this.handlers.onSfxVolume(v);
    });
    byId<HTMLInputElement>("set-shake").addEventListener("change", (e) => {
      this.handlers.onToggle("screenShake", (e.target as HTMLInputElement).checked);
    });
    byId<HTMLInputElement>("set-haptics").addEventListener("change", (e) => {
      this.handlers.onToggle("haptics", (e.target as HTMLInputElement).checked);
    });
    byId<HTMLInputElement>("set-motion").addEventListener("change", (e) => {
      this.handlers.onToggle("reducedMotion", (e.target as HTMLInputElement).checked);
    });

    this.bindTouchControls();
  }

  private bindTouchControls(): void {
    document.querySelectorAll<HTMLElement>(".touch-btn").forEach((btn) => {
      const action = btn.dataset.touch;
      if (!action) return;
      const press = (e: PointerEvent): void => {
        e.preventDefault();
        e.stopPropagation();
        if (action === "left") {
          btn.classList.add("is-down");
          this.handlers.onTouchLeft();
        } else if (action === "right") {
          btn.classList.add("is-down");
          this.handlers.onTouchRight();
        } else if (action === "dash") {
          btn.classList.add("is-down");
          this.handlers.onTouchDash();
        } else if (action === "jump") {
          btn.classList.add("is-down");
          try {
            btn.setPointerCapture(e.pointerId);
          } catch {
            /* ignore */
          }
          this.handlers.onTouchJumpDown(e.pointerId, btn);
        }
      };
      const release = (e: PointerEvent): void => {
        if (action === "jump") {
          btn.classList.remove("is-down");
          this.handlers.onTouchJumpUp(e.pointerId, btn);
        } else {
          btn.classList.remove("is-down");
        }
      };
      btn.addEventListener("pointerdown", press);
      btn.addEventListener("pointerup", release);
      btn.addEventListener("pointercancel", release);
      btn.addEventListener("lostpointercapture", release);
      btn.addEventListener("contextmenu", (e) => e.preventDefault());
    });
  }

  private uiSound(kind: "hover" | "click" | "back"): void {
    this.handlers.onUiSound(kind);
  }

  /* ------------------------------------------------------------- screens -- */

  setTouch(touch: boolean): void {
    this.touch = touch;
    this.app.dataset.touch = touch ? "true" : "false";
    this.renderTitleHints();
  }

  private renderTitleHints(): void {
    const box = byId("title-control-hints");
    box.textContent = "";
    const add = (keys: string[], label: string) => {
      const hint = el("span", "hint");
      for (const k of keys) hint.appendChild(el("kbd", undefined, k));
      hint.appendChild(el("strong", undefined, label));
      box.appendChild(hint);
    };
    if (this.touch) {
      add(["◀", "▶"], "LANE");
      add(["JUMP"], "JUMP ×2");
      add(["DASH"], "BREAK");
      add(["BANK", "PULSE", "SHIELD"], "ACTIONS");
    } else {
      add(["A", "D"], "MOVE");
      add(["SPACE"], "JUMP ×2");
      add(["SHIFT"], "DASH");
      add(["B"], "BANK");
      add(["E"], "PULSE");
      add(["Q"], "SHIELD");
      add(["R"], "RETRY");
    }
  }

  setScreen(screen: "loading" | "title" | "countdown" | "running" | "paused" | "finish" | "result"): void {
    this.app.dataset.screen = screen;
    if (screen === "title" || screen === "result") {
      this.hideDraft();
      this.hideChestReveal();
    }
  }

  get screen(): string {
    return this.app.dataset.screen ?? "loading";
  }

  setLoader(progress: number, text: string): void {
    byId("loader-fill").style.width = `${Math.max(0, Math.min(100, progress))}%`;
    byId("loader-text").textContent = text;
  }

  setQualityChip(label: string): void {
    byId("quality-chip").textContent = label;
  }

  setReducedMotion(flag: boolean, shake: boolean): void {
    this.app.dataset.reducedMotion = flag ? "true" : "false";
    void shake;
  }

  setSoundIcon(muted: boolean): void {
    this.muted = muted;
    const use = document.getElementById("sound-icon-use") as SVGUseElement | null;
    use?.setAttribute("href", muted ? "#i-sound-off" : "#i-sound-on");
    const btn = byId("btn-sound");
    btn.setAttribute("aria-label", muted ? "Unmute sound" : "Mute sound");
    btn.title = muted ? "Unmute sound (M)" : "Mute sound (M)";
  }

  /* --------------------------------------------------------------- title -- */

  setTitleInfo(info: TitleInfo): void {
    byId("daily-date").textContent = info.dateLabel;
    byId("daily-epoch").textContent = info.epochDay.toLocaleString("en-US");
    byId("daily-seed").textContent = info.seedLabel;
    byId("start-date").textContent = info.dateLabel;
    byId("daily-target").textContent = formatTime(info.parTime, true);
    byId("daily-pb").textContent = info.pb ?? "—";
    byId("daily-leader-time").textContent = info.leaderTime ?? "—";
    byId("daily-spec").textContent = info.spec;
    byId("daily-rank-hint").textContent = info.rankHint;
  }

  /* ----------------------------------------------------------------- HUD -- */

  resetHud(track: TrackData, modeLabel: string): void {
    this.cached = {};
    this.lastNonces = 0;
    this.lastIonRatio = -1;
    this.lastPulseUi = "";
    this.lastShieldUi = "";
    this.lastBankReady = null;
    this.lastSyncRatio = -1;
    this.lastTouchSyncRatio = -1;
    this.lastDashRatio = -1;
    this.lastProgressRatio = -1;
    this.lastGhostProgress = -1;
    this.lastOverdriveActive = null;
    byId("hud-seed-label").textContent = modeLabel;
    byId("hud-target-label").textContent = `TARGET ${formatTime(track.parTime, true)}`;
    const ticks = byId("hud-progress-ticks");
    ticks.textContent = "";
    const finish = track.finishS;
    for (const s of [track.sectors[1].start, track.sectors[2].start]) {
      const tick = el("div", "tick gate");
      tick.style.left = `${(s / finish) * 100}%`;
      ticks.appendChild(tick);
    }
    track.nonces.forEach((n, i) => {
      const tick = el("div", "tick nonce");
      tick.dataset.nonceTick = String(i);
      tick.style.left = `${(n.s / finish) * 100}%`;
      ticks.appendChild(tick);
    });
    document.querySelectorAll<HTMLElement>(".hud-nonce").forEach((n) => n.classList.remove("is-filled", "is-pop"));
    const toasts = byId("hud-toasts");
    toasts.textContent = "";
    this.hideHint();
    this.clearCountdown();
    this.hideChestReveal();
    this.hideDraft();
    this.app.dataset.overdrive = "false";
    byId("overdrive").hidden = true;
    this.setText("hud-time", "00:00.000");
    this.setText("hud-delta", `${formatDelta(-track.parTime, 2)} vs target`);
    byId("hud-delta").className = "delta-chip is-ahead";
    this.setText("hud-sats", "0");
    this.setText("hud-combo", "×0");
    this.setText("hud-pot", "0");
    this.setText("hud-banked", "0");
    this.setText("hud-ion-num", "25");
    this.setText("hud-ghost", "PACER · EVEN");
    byId("hud-ghost").className = "ghost-chip";
    byId("hud-ghost-dot").classList.remove("is-visible");
    byId("hud-pot").classList.remove("is-hot");
    byId("hud-sector-phase").className = "hud-sector-phase";
    byId("hud-combo").parentElement?.classList.remove("is-hot");
    this.updateSyncFill(0);
    this.setText("touch-sync", "×0");
    this.setText("touch-sync-label", "SYNC");
    byId("touch-sync-box").classList.remove("is-hot", "is-rest");
    this.updateIon(25, 0, false);
    this.updateHudActions(0, false, 0);
    this.setText("hud-nonce-count", `0/${track.nonces.length}`);
    this.setText("hud-speed", "000.0");
    const fill = byId("hud-progress-fill");
    fill.style.transform = "scaleX(0)";
    byId("hud-progress-dot").style.left = "0%";
    byId("hud-ghost-dot").style.left = "0%";
    this.updateDash(1);
    this.setText("hud-zone", "ZONE 0/5 · OPEN");
    this.setText("hud-zone-mobile", "");
    byId("hud-zone").className = "hud-zone";
    byId("hud-zone-mobile").className = "hud-zone-mobile";
    this.setText("hud-sector-phase", "SURGE");
  }

  private setText(id: string, value: string): void {
    if (this.cached[id] === value) return;
    this.cached[id] = value;
    const node = document.getElementById(id);
    if (node) node.textContent = value;
  }

  private updateSyncFill(ratio: number): void {
    const r = Math.round(Math.max(0, Math.min(1, ratio)) * 1000) / 1000;
    if (r === this.lastSyncRatio) return;
    this.lastSyncRatio = r;
    byId("hud-sync-fill").style.transform = `scaleX(${r})`;
  }

  private updateIon(ion: number, shield: number, pulseUnlocked: boolean): void {
    const ratio = Math.round(Math.max(0, Math.min(1, ion / 100)) * 200) / 200;
    if (ratio !== this.lastIonRatio) {
      this.lastIonRatio = ratio;
      const tf = `scaleX(${ratio})`;
      byId("hud-ion-fill").style.transform = tf;
      byId("touch-ion-fill").style.transform = tf;
    }
    this.setText("hud-ion-num", String(Math.round(ion)));

    let pState: "locked" | "need" | "ready" = "need";
    if (!pulseUnlocked) pState = "locked";
    else if (ion >= 50) pState = "ready";
    if (pState !== this.lastPulseUi) {
      this.lastPulseUi = pState;
      const pulse = byId("hud-pulse-btn");
      pulse.classList.toggle("is-locked", pState === "locked");
      pulse.classList.toggle("is-empty", pState === "need");
      pulse.classList.toggle("is-ready", pState === "ready");
      byId("hud-pulse-state").textContent = pState === "locked" ? "LOCKED" : pState === "ready" ? "READY" : "NEED ION";
      const touchPulse = byId("touch-pulse");
      touchPulse.classList.toggle("is-locked", pState === "locked");
      touchPulse.classList.toggle("is-ready", pState === "ready");
      byId("touch-pulse-state").textContent = pState === "locked" ? "LOCK" : pState === "ready" ? "READY" : "ION";
    }

    const sActive = shield > 0;
    const sReady = !sActive && ion >= 50;
    const sKey = sActive ? "active" : sReady ? "ready" : "need";
    if (sKey !== this.lastShieldUi) {
      this.lastShieldUi = sKey;
      const shieldBtn = byId("hud-shield-btn");
      shieldBtn.classList.toggle("is-ready", sReady);
      shieldBtn.classList.toggle("is-empty", !sActive && !sReady);
      byId("hud-shield-state").textContent = sActive ? "ACTIVE" : sReady ? "READY" : "NEED ION";
      const touchShield = byId("touch-shield");
      touchShield.classList.toggle("is-ready", sReady);
      touchShield.classList.toggle("is-active", sActive);
    }
  }

  private updateHudActions(pot: number, pulseUnlocked: boolean, ion: number): void {
    const bankReady = pot > 0;
    if (bankReady === this.lastBankReady) return;
    this.lastBankReady = bankReady;
    const bank = byId("hud-bank-btn");
    bank.classList.toggle("is-ready", bankReady);
    bank.classList.toggle("is-empty", !bankReady);
    const touchBank = byId("touch-bank");
    touchBank.classList.toggle("is-ready", bankReady);
    touchBank.classList.toggle("is-empty", !bankReady);
    void pulseUnlocked;
    void ion;
  }

  updateHud(v: HudView): void {
    this.setText("hud-time", formatTime(v.time, true));
    const delta = v.time - v.parTime;
    this.setText("hud-delta", `${formatDelta(delta, 2)} vs target`);
    const deltaEl = byId("hud-delta");
    const cls = delta <= 0 ? "delta-chip is-ahead" : "delta-chip is-behind";
    if (deltaEl.className !== cls) deltaEl.className = cls;

    // Ghost (or target Pacer) gap chip.
    this.setText("hud-ghost", v.ghostText);
    const ghostEl = byId("hud-ghost");
    const gCls = `ghost-chip ${v.ghostState === "ahead" ? "is-ahead" : v.ghostState === "behind" ? "is-behind" : ""}`.trim();
    if (ghostEl.className !== gCls) ghostEl.className = gCls;
    const gdot = byId("hud-ghost-dot");
    gdot.classList.toggle("is-visible", v.ghostVisible);
    const gp = Math.round(Math.max(0, Math.min(1, v.ghostProgress)) * 2000) / 2000;
    if (gp !== this.lastGhostProgress) {
      this.lastGhostProgress = gp;
      gdot.style.left = `${gp * 100}%`;
    }

    // Pot / Bank.
    this.setText("hud-sats", String(v.sats));
    this.setText("hud-pot", formatInt(v.pot));
    this.setText("hud-banked", formatInt(v.banked));
    this.setText("touch-pot", formatInt(v.pot));
    const potEl = byId("hud-pot");
    potEl.classList.toggle("is-hot", v.pot > 0);
    this.updateHudActions(v.pot, v.pulseUnlocked, v.ion);
    this.updateIon(v.ion, v.shield, v.pulseUnlocked);

    // Sync meter (desktop HUD + touch action deck).
    this.setText("hud-combo", `×${v.combo}`);
    this.updateSyncFill(v.comboRatio);
    const hot = v.combo >= 8 && v.comboRatio > 0;
    byId("hud-combo").parentElement?.classList.toggle("is-hot", hot);
    this.setText("touch-sync", `×${v.combo}`);
    this.setText("touch-sync-label", v.inRest ? "BREATHE" : "SYNC");
    const tsr = Math.round(Math.max(0, Math.min(1, v.comboRatio)) * 1000) / 1000;
    if (tsr !== this.lastTouchSyncRatio) {
      this.lastTouchSyncRatio = tsr;
      byId("touch-sync-fill").style.transform = `scaleX(${tsr})`;
    }
    const touchSync = byId("touch-sync-box");
    touchSync.classList.toggle("is-hot", hot && !v.inRest);
    touchSync.classList.toggle("is-rest", v.inRest);

    this.setText("hud-nonce-count", `${v.nonces}/${v.totalNonces}`);
    this.setText("hud-progress-pct", `${Math.round(v.progress * 100)}%`);
    this.setText("hud-sector-num", `SECTOR ${v.sectorNum}`);
    this.setText("hud-sector-name", v.sectorName);
    this.setText("hud-sector-phase", v.sectorPhase);
    const phaseEl = byId("hud-sector-phase");
    phaseEl.classList.toggle("is-rest", v.inRest);
    this.setText("hud-speed", v.speedText);
    this.setText("hud-zone", v.zoneText);
    this.setText("hud-zone-mobile", v.zoneText.replace("ZONE ", "Z"));
    const zCls = v.zoneOutside ? "is-outside" : v.zoneClosing ? "is-closing" : "";
    byId("hud-zone").className = `hud-zone ${zCls}`.trim();
    byId("hud-zone-mobile").className = `hud-zone-mobile ${zCls || (v.zoneClosing ? "" : "is-safe")}`.trim();

    // Overdrive banner.
    const odEl = byId("overdrive");
    const odActive = v.overdrive > 0;
    if (odActive !== this.lastOverdriveActive) {
      this.lastOverdriveActive = odActive;
      odEl.hidden = !odActive;
      this.app.dataset.overdrive = odActive ? "true" : "false";
      if (!odActive) odEl.classList.remove("is-warning");
    }
    if (odActive) {
      odEl.classList.toggle("is-warning", v.overdriveWarn);
      this.setText("overdrive-time", `${v.overdrive.toFixed(1)}s`);
      const max = 10;
      byId("overdrive-fill").style.transform = `scaleX(${Math.max(0, Math.min(1, v.overdrive / max))})`;
    }

    const pr = Math.round(Math.max(0, Math.min(1, v.progress)) * 2000) / 2000;
    if (pr !== this.lastProgressRatio) {
      this.lastProgressRatio = pr;
      byId("hud-progress-fill").style.transform = `scaleX(${pr})`;
      byId("hud-progress-dot").style.left = `${pr * 100}%`;
    }

    if (v.nonces !== this.lastNonces) {
      document.querySelectorAll<HTMLElement>(".hud-nonce").forEach((node, i) => {
        const filled = i < v.nonces;
        node.classList.toggle("is-filled", filled);
        if (filled && i >= this.lastNonces) {
          node.classList.remove("is-pop");
          void node.offsetWidth;
          node.classList.add("is-pop");
        }
      });
      document.querySelectorAll<HTMLElement>(".tick.nonce").forEach((node, i) => {
        node.classList.toggle("is-collected", i < v.nonces);
      });
      this.lastNonces = v.nonces;
    }
    this.updateDash(v.dashRatio);
  }

  private updateDash(ratio: number): void {
    const clamped = Math.max(0, Math.min(1, ratio));
    const key = Math.round(clamped * 200) / 200;
    if (key === this.lastDashRatio) return;
    this.lastDashRatio = key;
    const dashFill = byId("hud-dash-fill");
    dashFill.style.transform = `scaleX(${key})`;
    dashFill.parentElement?.classList.toggle("is-ready", key >= 0.995);
    document.documentElement.style.setProperty("--dash", key.toFixed(3));
    const dashBtn = document.querySelector<HTMLElement>(".touch-dash");
    dashBtn?.classList.toggle("is-ready", key >= 0.995);
    const touchFill = document.getElementById("touch-dash-fill");
    if (touchFill) touchFill.style.transform = `scaleY(${key})`;
  }

  addToast(text: string, variant: "default" | "gold" | "good" | "danger" | "warn" = "default", big = false): void {
    const container = byId("hud-toasts");
    while (container.children.length > 3) container.firstElementChild?.remove();
    const node = el("div", `hud-toast ${variant}${big ? " big" : ""}`, text);
    container.appendChild(node);
    window.setTimeout(() => node.remove(), 2400);
  }

  showHint(html: string, duration = 4200): void {
    const hint = byId("hud-hint");
    hint.innerHTML = html;
    hint.classList.add("is-visible");
    if (this.hintTimer !== null) window.clearTimeout(this.hintTimer);
    this.hintTimer = window.setTimeout(() => this.hideHint(), duration);
  }

  hideHint(): void {
    byId("hud-hint").classList.remove("is-visible");
    if (this.hintTimer !== null) window.clearTimeout(this.hintTimer);
    this.hintTimer = null;
  }

  setCountdown(text: string, sub = "", go = false): void {
    const box = byId("countdown");
    box.textContent = "";
    if (!text) return;
    if (go) box.classList.add("is-go");
    else box.classList.remove("is-go");
    const num = el("div", `cd-num${go ? " go" : ""}`, text);
    box.appendChild(num);
    if (sub) box.appendChild(el("div", "cd-sub", sub));
    void num.offsetWidth;
  }

  clearCountdown(): void {
    byId("countdown").textContent = "";
  }

  /* ---------------------------------------------------------------- draft -- */

  renderDraft(view: DraftView): void {
    byId("draft-eyebrow").textContent = view.eyebrow;
    byId("draft-sub").textContent = view.sub;
    const box = byId("draft-cards");
    box.textContent = "";
    for (const card of view.cards) {
      const btn = el("button", "draft-card") as HTMLButtonElement;
      btn.type = "button";
      btn.dataset.perk = card.id;
      btn.setAttribute("aria-label", `${card.name}: ${card.description}`);
      btn.appendChild(el("span", "draft-index", `${card.index}`));
      btn.appendChild(el("span", "draft-glyph", card.glyph));
      const tags = el("span", "draft-tags");
      card.tags.forEach((tag, ti) => tags.appendChild(el("span", `tag-chip${ti === 0 ? " primary" : ""}`, tag)));
      btn.appendChild(tags);
      btn.appendChild(el("h3", undefined, card.name));
      btn.appendChild(el("p", "draft-desc", card.description));
      if (card.synergy) {
        const syn = el("div", `draft-synergy${card.synergy.active ? " is-active" : ""}`);
        syn.appendChild(el("span", "syn-name", `${card.synergy.active ? "SYNERGY ACTIVE" : "SYNERGY"} // ${card.synergy.name}`));
        const txt = el("span");
        txt.appendChild(el("strong", undefined, card.synergy.text));
        syn.appendChild(txt);
        btn.appendChild(syn);
      }
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        this.handlers.onDraftPick(card.id);
      });
      box.appendChild(btn);
    }
    byId("draft-overlay").hidden = false;
    this.app.dataset.draft = "true";
    void view;
  }

  hideDraft(): void {
    const node = document.getElementById("draft-overlay");
    if (node) node.hidden = true;
    this.app.dataset.draft = "false";
  }

  /* ---------------------------------------------------------- chest reveal -- */

  showChestReveal(jackpot: boolean, gain: number, ion: number): void {
    for (const t of this.chestTimers) window.clearTimeout(t);
    this.chestTimers = [];
    const box = byId("chest-reveal");
    const glyph = byId("chest-glyph");
    const kicker = byId("chest-kicker");
    const result = byId("chest-result");
    box.hidden = false;
    box.className = "chest-reveal is-opening";
    glyph.textContent = "?";
    kicker.textContent = "MEMPOOL CHEST // OPENING";
    result.textContent = "…";
    const t1 = window.setTimeout(() => {
      box.classList.remove("is-opening");
      box.classList.add("is-revealed");
      if (jackpot) box.classList.add("is-jackpot");
      glyph.textContent = jackpot ? "★" : "✓";
      kicker.textContent = jackpot ? "JACKPOT // RARE BLOCK" : "MEMPOOL CHEST";
      result.textContent = jackpot ? `JACKPOT +${formatInt(gain)} POT · +${ion} ION` : `+${formatInt(gain)} POT · +${ion} ION`;
    }, 560);
    const t2 = window.setTimeout(() => this.hideChestReveal(), 2300);
    this.chestTimers.push(t1, t2);
  }

  hideChestReveal(): void {
    for (const t of this.chestTimers) window.clearTimeout(t);
    this.chestTimers = [];
    const box = document.getElementById("chest-reveal");
    if (box) {
      box.hidden = true;
      box.className = "chest-reveal";
    }
  }

  /* -------------------------------------------------------------- result -- */

  showResult(view: ResultView): void {
    byId("result-seed").textContent = view.seedLabel;
    const badge = byId("result-grade");
    badge.textContent = view.gradeKey;
    badge.className = `grade-badge grade-${view.gradeKey}`;
    byId("result-grade-label").textContent = view.gradeLabel;
    byId("result-grade-sub").textContent = view.gradeSub;
    byId("result-time").textContent = formatTime(view.time, true);
    const delta = view.time - view.parTime;
    const deltaEl = byId("result-delta");
    deltaEl.textContent = `${formatDelta(delta, 3)} vs target ${formatTime(view.parTime, true)}`;
    deltaEl.className = `delta-chip ${delta <= 0 ? "is-ahead" : "is-behind"}`;
    byId("result-pb").hidden = !view.isPB;
    byId("result-nonces").textContent = `${view.nonces}/${view.totalNonces}`;
    byId("result-sats").textContent = `${view.sats}`;
    byId("result-score").textContent = formatInt(view.score);
    byId("result-combo").textContent = `×${view.maxCombo}`;
    byId("result-reorgs").textContent = `${view.reorgs}`;
    byId("result-rank").textContent = `#${view.rank}`;
    byId("result-board-seed").textContent = view.boardLabel;

    // So Close bar: where you finished, relative to target, PB and the goal.
    const sc = view.soClose;
    byId("so-close-kicker").textContent = sc.kicker;
    byId("so-close-gap").textContent = sc.gap;
    const max = Math.max(sc.min + 0.001, sc.max);
    const span = max - sc.min;
    const pos = (v: number): string => `${Math.max(0, Math.min(100, ((v - sc.min) / span) * 100)).toFixed(2)}%`;
    byId("so-close-fill").style.transform = `scaleX(${Math.max(0.02, Math.min(1, (sc.you - sc.min) / span))})`;
    byId("so-close-target").style.left = pos(sc.target);
    byId("so-close-you").style.left = pos(sc.you);
    const bestMark = byId("so-close-best");
    if (sc.best !== null) {
      bestMark.hidden = false;
      bestMark.style.left = pos(sc.best);
    } else {
      bestMark.hidden = true;
    }
    byId("so-close-target-l").textContent = formatTime(sc.target, true);
    byId("so-close-best-l").textContent = sc.best !== null ? formatTime(sc.best, true) : "—";
    byId("so-close-you-l").textContent = formatTime(sc.you, true);

    const board = byId("result-board");
    board.textContent = "";
    if (view.board.length === 0) {
      board.appendChild(el("div", "board-empty", "No runs on this block yet. Set the first time."));
    } else {
      view.board.slice(0, 5).forEach((row, i) => board.appendChild(this.buildBoardRow(row, i + 1, false)));
    }

    const splits = byId("result-splits");
    splits.textContent = "";
    for (const sp of view.splits) {
      const node = el("div", "split");
      node.appendChild(el("span", undefined, `${sp.label} ${formatTime(sp.time, true)}`));
      const d = el("span", `split-delta ${sp.delta <= 0 ? "ahead" : "behind"}`);
      d.textContent = `${formatDelta(sp.delta, 2)}`;
      node.appendChild(d);
      splits.appendChild(node);
    }
    this.setShareLabel("SHARE RESULT");
  }

  setShareLabel(label: string): void {
    this.setText("btn-share-label", label);
    if (this.shareLabelTimer !== null) window.clearTimeout(this.shareLabelTimer);
    this.shareLabelTimer = window.setTimeout(() => {
      this.setText("btn-share-label", "SHARE RESULT");
    }, 2600);
  }

  /* ------------------------------------------------------------ modals ---- */

  openModal(name: ModalName): void {
    if (this.current) {
      if (this.current === name) return;
      this.modalStack.push(this.current);
      this.hideModalEl(this.current);
    }
    this.lastFocus = (document.activeElement as HTMLElement | null) ?? null;
    this.current = name;
    const node = byId(`modal-${name}`);
    node.hidden = false;
    this.handlers.onModalChanged(name);
    const focusTarget = node.querySelector<HTMLElement>("[data-close-modal], button");
    focusTarget?.focus({ preventScroll: true });
    if (name === "leaderboard") this.renderBoardTab();
  }

  closeModal(): void {
    if (!this.current) return;
    const closing = this.current;
    this.hideModalEl(closing);
    const prev = this.modalStack.pop() ?? null;
    this.current = prev;
    if (prev) {
      byId(`modal-${prev}`).hidden = false;
    }
    this.handlers.onModalChanged(prev);
    if (this.lastFocus && document.contains(this.lastFocus) && !prev) {
      this.lastFocus.focus?.({ preventScroll: true });
      this.lastFocus = null;
    }
    if (this.current === "leaderboard") this.renderBoardTab();
  }

  closeAllModals(): void {
    if (this.current) this.hideModalEl(this.current);
    for (const m of this.modalStack) this.hideModalEl(m);
    this.current = null;
    this.modalStack = [];
    this.handlers.onModalChanged(null);
  }

  private hideModalEl(name: ModalName): void {
    byId(`modal-${name}`).hidden = true;
  }

  get modal(): ModalName | null {
    return this.current;
  }

  setBoardData(data: BoardData): void {
    this.boardData = data;
    if (this.current === "leaderboard") this.renderBoardTab();
  }

  setBoardTab(tab: LeaderboardTab): void {
    this.boardTab = tab;
    document.querySelectorAll<HTMLElement>(".board-tab").forEach((t) => {
      t.classList.toggle("is-active", t.dataset.boardTab === tab);
    });
    if (this.current === "leaderboard") this.renderBoardTab();
  }

  private renderBoardTab(): void {
    const list = byId("board-list");
    list.textContent = "";
    const rows = this.boardTab === "daily" ? this.boardData.daily : this.boardData.all;
    const note = this.boardTab === "daily" ? this.boardData.dailyNote : this.boardData.allNote;
    if (rows.length === 0) {
      list.appendChild(el("div", "board-empty", this.boardTab === "all" ? "No runs saved yet. Every block you finish lands here." : "No daily runs yet."));
    } else {
      rows.forEach((row, i) => list.appendChild(this.buildBoardRow(row, i + 1, true)));
    }
    byId("board-note").textContent = note;
  }

  private buildBoardRow(row: LeaderboardRow, rank: number, withScore: boolean): HTMLElement {
    const node = el("div", `board-row${row.isYou ? " is-you" : ""}${row.isBenchmark ? " is-benchmark" : ""}`);
    node.appendChild(el("span", "board-rank", `${String(rank).padStart(2, "0")}`));
    const nameWrap = el("span", "board-name");
    nameWrap.appendChild(el("span", "board-name-text", row.name));
    if (row.isBenchmark) nameWrap.appendChild(el("span", "bench-tag", "BENCH"));
    node.appendChild(nameWrap);
    node.appendChild(el("span", "board-time", formatTime(row.time, true)));
    node.appendChild(el("span", "board-nonces", `${row.nonces}/3`));
    if (withScore) node.appendChild(el("span", "board-score", formatInt(row.score)));
    return node;
  }

  /* ------------------------------------------------------------- settings -- */

  renderSettings(settings: Settings, effectiveQuality: string, qualityNote: string): void {
    document.querySelectorAll<HTMLButtonElement>("#quality-seg .seg-btn").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.quality === settings.quality);
    });
    byId("quality-note").textContent = qualityNote;
    byId("quality-chip").textContent = settings.quality === "auto" ? `AUTO → ${effectiveQuality}` : effectiveQuality;
    const music = byId<HTMLInputElement>("set-music");
    music.value = String(Math.round(settings.music * 100));
    byId("music-value").textContent = `${Math.round(settings.music * 100)}%`;
    const sfx = byId<HTMLInputElement>("set-sfx");
    sfx.value = String(Math.round(settings.sfx * 100));
    byId("sfx-value").textContent = `${Math.round(settings.sfx * 100)}%`;
    byId<HTMLInputElement>("set-shake").checked = settings.screenShake;
    byId<HTMLInputElement>("set-haptics").checked = settings.haptics;
    byId<HTMLInputElement>("set-motion").checked = settings.reducedMotion;
    this.setReducedMotion(settings.reducedMotion, settings.screenShake);
  }

  setPauseTime(time: number): void {
    byId("pause-time").textContent = formatTime(time, true);
  }

  /* --------------------------------------------------------------- toast -- */

  showGlobalToast(text: string, ms = 2200): void {
    const t = byId("global-toast");
    t.textContent = text;
    t.classList.add("is-visible");
    if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => t.classList.remove("is-visible"), ms);
  }

  get isMuted(): boolean {
    return this.muted;
  }

  get hasTouch(): boolean {
    return this.touch;
  }
}
