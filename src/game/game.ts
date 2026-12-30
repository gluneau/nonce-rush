/**
 * Nonce Rush — game orchestrator.
 * Wires the pure simulation to the WebGL world, audio, input, post-processing and UI.
 */
import * as THREE from "three";
import { FOG_FAR, FOG_NEAR, PALETTE, QUALITY, detectDefaultQuality, type QualityLevel, type QualityProfile } from "./config";
import { Autopilot, simulateAutopilot } from "./autopilot";
import { AudioEngine } from "./audio";
import { formatDateLabel, formatDelta, formatInt, formatTime, gradeFor, hashrate, utcDateKey } from "./format";
import { InputManager } from "./input";
import { DASH_DURATION, NO_INPUT, RunSim, type SimEvent } from "./sim";
import { PERKS, autoPickOffer, getDraftOffers, synergyLabelForOffer, type PerkId } from "./draft";
import { clamp } from "./rng";
import {
  bestForSeed,
  buildAllTimeLeaderboard,
  buildLeaderboard,
  dailyBenchmarks,
  ghostSAtTime,
  ghostSampleAt,
  ghostTimeAtS,
  loadChestState,
  loadGhost,
  loadRuns,
  loadSettings,
  recordRun,
  saveChestState,
  saveGhost,
  saveSettings,
  type ChestState,
  type GhostRecord,
  type LeaderboardRow,
  type QualitySetting,
  type RunRecord,
  type Settings,
} from "./storage";
import {
  SECTORS,
  generateDailyTrack,
  generateShowcaseTrack,
  generateTrack,
  sectorAt,
  type TrackData,
  type TrackMode,
} from "./track";
import { UIManager, type BoardData, type DraftCardView, type ModalName, type ResultView, type SoCloseView, type UIHandlers } from "./ui";
import { CameraRig } from "./render/camera";
import { FX, FX_COLORS } from "./render/fx";
import { pathPos } from "./render/frame";
import { GhostRig } from "./render/ghost";
import { PlayerRig } from "./render/player";
import { PostFX } from "./render/postfx";
import { PropManager } from "./render/props";
import { World } from "./render/world";

type Phase = "loading" | "title" | "countdown" | "running" | "paused" | "draft" | "finish" | "result";
type RunMode = "daily" | "free" | "challenge";

const FIXED_DT = 1 / 120;
const COUNTDOWN_STEP = 0.42;
const GO_TIME = 1.26;
const FINISH_SCREEN_TIME = 2.35;

interface CountdownStage {
  at: number;
  text: string;
  sub: string;
}

const CD_STAGES: CountdownStage[] = [
  { at: 0, text: "3", sub: "FIND 3 NONCES · BEAT THE TARGET" },
  { at: COUNTDOWN_STEP, text: "2", sub: "THE CHAIN IS MOVING" },
  { at: COUNTDOWN_STEP * 2, text: "1", sub: "DASH SHATTERS FIREWALLS" },
];

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export class Game {
  private canvas: HTMLCanvasElement;
  private ui!: UIManager;
  private audio = new AudioEngine();
  private input!: InputManager;

  private renderer!: THREE.WebGLRenderer;
  private scene!: THREE.Scene;
  private cameraRig!: CameraRig;
  private postfx!: PostFX;
  private world!: World;
  private props!: PropManager;
  private player!: PlayerRig;
  private fx!: FX;
  private ghostRig!: GhostRig;
  private playerLight!: THREE.PointLight;

  private settings: Settings;
  private runs: RunRecord[];
  private muted = false;
  private autoQuality: QualityLevel;
  private effectiveQuality: QualityLevel;
  private profile: QualityProfile;
  private pixelRatio = 1;
  private viewWidth = 1;
  private viewHeight = 1;

  private phase: Phase = "loading";
  private overlayPhase: Phase = "countdown";

  private track!: TrackData;
  private sim!: RunSim;
  private pilot!: Autopilot;
  private isAttract = true;
  private runMode: RunMode = "daily";
  private lastHudModeLabel = "";
  private debugAutopilot: Autopilot | null = null;
  private debugAutoPickDraft = true;
  private debugFrozen = false;

  // Protocol 21 state
  private draftOffers: PerkId[] = [];
  private draftIndex = 0;
  private pendingDraft: number | null = null;
  private ghost: GhostRecord | null = null;
  private ghostIsPacer = true;
  private ghostSamples: number[] = [];
  private ghostNextSample = 0.05;
  private ghostRecording = true;
  private chestState: ChestState = { pity: 0, jackpots: 0, opened: 0 };
  private shortcutHintShown = false;
  private shortcutHint2Shown = false;

  private lastFrameMs = 0;
  private visualTime = 0;
  private accumulator = 0;
  private titleResetTimer = 0;
  private countdownElapsed = 0;
  private countdownStage = 0;
  private finishElapsed = 0;
  private goTimeout = 0;

  // Transient cinematic state
  private flash = 0;
  private hit = 0;
  private cool = 0;
  private resultView: ResultView | null = null;
  private currentSector = 0;

  // Performance / adaptive quality
  private fps = 60;
  private fpsAccum = 0;
  private fpsFrames = 0;
  private perfWarmup = 0;
  private rafId = 0;
  private started = false;

  private handlers: UIHandlers;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.settings = loadSettings();
    this.runs = loadRuns();
    this.autoQuality = detectDefaultQuality();
    this.effectiveQuality = this.resolveQuality(this.settings.quality);
    this.profile = this.profileWithDebugOverrides(QUALITY[this.effectiveQuality]);

    this.handlers = {
      onStart: (mode) => {
        void this.audio.unlock();
        this.startRun(mode === "daily" ? "daily" : "free");
      },
      onRunAgain: () => {
        void this.audio.unlock();
        this.retryRun();
      },
      onMenu: () => {
        this.enterTitle();
      },
      onPause: () => this.pauseGame(),
      onResume: () => this.resumeGame(),
      onRestart: () => this.retryRun(),
      onShare: () => {
        void this.shareResult();
      },
      onQualityChange: (q) => this.onQualityChange(q),
      onMusicVolume: (v) => this.onVolumeChange("music", v),
      onSfxVolume: (v) => this.onVolumeChange("sfx", v),
      onToggle: (key, value) => this.onToggleSetting(key, value),
      onFullscreen: () => this.toggleFullscreen(),
      onToggleSound: () => this.toggleSound(),
      onLeaderboardOpen: () => {
        this.ui.setBoardData(this.buildBoardData());
        this.ui.setBoardTab("daily");
      },
      onResultBoard: () => {
        if (this.phase !== "result") return;
        this.ui.setBoardData(this.buildBoardData());
        this.ui.setBoardTab(this.track.mode === "daily" ? "daily" : "all");
        this.ui.openModal("leaderboard");
      },
      onTouchLeft: () => {
        void this.audio.unlock();
        this.input.queueLeft();
        this.haptic(5);
      },
      onTouchRight: () => {
        void this.audio.unlock();
        this.input.queueRight();
        this.haptic(5);
      },
      onTouchJumpDown: (id) => {
        void this.audio.unlock();
        this.input.jumpPointerDown(id);
        this.haptic(6);
      },
      onTouchJumpUp: (id) => {
        this.input.jumpPointerUp(id);
      },
      onTouchDash: () => {
        void this.audio.unlock();
        this.input.queueDash();
        this.haptic(10);
      },
      onHudAction: (action) => {
        void this.audio.unlock();
        if (this.phase !== "running") return;
        if (action === "bank") this.input.queueBank();
        else if (action === "pulse") this.input.queuePulse();
        else this.input.queueShield();
        this.haptic(action === "bank" ? 10 : 12);
      },
      onDraftPick: (id) => {
        void this.audio.unlock();
        this.chooseDraft(id);
      },
      onUiSound: (kind) => {
        if (this.muted) return;
        if (this.audio.isUnlocked) {
          if (kind === "hover") this.audio.uiHover();
          else if (kind === "click") this.audio.uiClick();
          else this.audio.uiBack();
        } else if (kind !== "hover") {
          void this.audio.unlock().then(() => {
            if (this.muted) return;
            if (kind === "click") this.audio.uiClick();
            else this.audio.uiBack();
          });
        }
      },
      onModalChanged: (name) => this.onModalChanged(name),
    };

    this.ui = new UIManager(this.handlers);
    this.input = new InputManager({
      onPause: () => this.handleEscape(),
      onFullscreen: () => this.toggleFullscreen(),
      onToggleSound: () => this.toggleSound(),
      onAnyGesture: () => {
        void this.audio.unlock();
      },
    });
    this.input.setEnabled(false);
  }

  /* ================================================================ boot == */

  async init(): Promise<void> {
    this.ui.setScreen("loading");
    this.ui.setLoader(8, "LOADING TYPEFACES");
    await Promise.race([this.loadFonts(), delay(2200)]);
    this.ui.setLoader(26, "BOOTING WEBGL2");
    this.setupRenderer();
    const initial = generateShowcaseTrack();
    this.cameraRig = new CameraRig(initial, 16 / 9);
    this.scene.add(this.cameraRig.camera);
    this.ghostRig = new GhostRig();
    this.scene.add(this.ghostRig.group);
    this.ui.setLoader(46, "FORGING THE CHAIN");
    this.buildWorldForTrack(initial);
    this.track = initial;
    this.sim = new RunSim(initial);
    this.pilot = new Autopilot({ flashy: true });
    this.player.reset(this.sim);
    this.cameraRig.resetTitle(this.sim);
    this.postfx = new PostFX(this.renderer, this.scene, this.cameraRig.camera, this.profile);
    this.ui.setLoader(76, "WARMING THE MEMPOOL");
    this.bindEvents();
    this.resize();
    this.applySettingsToRuntime(false);
    this.ui.setLoader(94, "CALIBRATING LENS");
    this.lastFrameMs = performance.now();
    requestAnimationFrame(this.animate);
    // Let fonts settle, shaders compile and the first title plate render.
    await delay(420);
    this.ui.setLoader(100, "READY");
    await delay(160);

    const params = new URLSearchParams(window.location.search);
    const seed = params.get("seed");
    this.showTitleScreen();
    if (seed && params.get("autostart") !== "0") {
      this.startRun("challenge", seed);
    }
    this.started = true;
    if (params.get("debug") === "1") this.exposeDebug();
  }

  private async loadFonts(): Promise<void> {
    if (!document.fonts) return;
    try {
      await Promise.all([
        document.fonts.load('900 80px "Unbounded"'),
        document.fonts.load('700 20px "Unbounded"'),
        document.fonts.load('500 16px "Space Grotesk"'),
        document.fonts.load('700 16px "Space Grotesk"'),
        document.fonts.load('600 13px "JetBrains Mono"'),
        document.fonts.load('700 13px "JetBrains Mono"'),
        document.fonts.ready,
      ]);
    } catch {
      /* fall back to system fonts */
    }
  }

  private setupRenderer(): void {
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: false,
      alpha: false,
      depth: true,
      stencil: false,
      powerPreference: "high-performance",
      preserveDrawingBuffer: false,
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.92;
    this.renderer.setClearColor(PALETTE.bg, 1);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(PALETTE.bg);
    this.scene.fog = new THREE.Fog(PALETTE.fog, FOG_NEAR, FOG_FAR);

    const hemi = new THREE.HemisphereLight(0x9dbdff, 0x24130a, 1.05);
    this.scene.add(hemi);
    const key = new THREE.DirectionalLight(0xffbe78, 2.5);
    key.position.set(-32, 46, 24);
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(0x5d8cff, 1.15);
    rim.position.set(26, 18, -34);
    this.scene.add(rim);
    const front = new THREE.DirectionalLight(0xff9a55, 0.55);
    front.position.set(0, 8, 20);
    this.scene.add(front);
  }

  private bindEvents(): void {
    window.addEventListener("resize", this.onResize);
    window.addEventListener("orientationchange", this.onResize);
    document.addEventListener("visibilitychange", this.onVisibility);
    window.addEventListener("blur", this.onWindowBlur);
    window.addEventListener("keydown", this.onGlobalKeyDown);
    this.canvas.addEventListener("webglcontextlost", this.onContextLost as EventListener);
    this.canvas.addEventListener("webglcontextrestored", this.onContextRestored as EventListener);
  }

  /* ============================================================== helpers == */

  private resolveQuality(q: QualitySetting): QualityLevel {
    return q === "auto" ? this.autoQuality : q;
  }

  /** Optional ?debug=1&msaa=0&bloom=0&blocks=... overrides for profiling and automated perf checks. */
  private profileWithDebugOverrides(base: QualityProfile): QualityProfile {
    const params = new URLSearchParams(window.location.search);
    if (params.get("debug") !== "1") return base;
    const out: QualityProfile = { ...base };
    const num = (key: string): number | null => {
      const v = params.get(key);
      if (v === null) return null;
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    };
    const msaa = num("msaa");
    if (msaa !== null) out.msaa = Math.max(0, Math.min(4, Math.round(msaa)));
    const bloom = num("bloom");
    if (bloom !== null) out.bloomStrength = Math.max(0, bloom);
    const blocks = num("blocks");
    if (blocks !== null) out.blockCount = Math.max(0, Math.round(blocks));
    const dust = num("dust");
    if (dust !== null) out.dustCount = Math.max(0, Math.round(dust));
    const dpr = num("dpr");
    if (dpr !== null) out.dprCap = Math.max(0.5, dpr);
    return out;
  }

  private qualityNote(): string {
    return this.settings.quality === "auto" ? `Auto · adaptive → ${QUALITY[this.effectiveQuality].label}` : `Pinned · ${QUALITY[this.effectiveQuality].label}`;
  }

  private applySettingsToRuntime(updateModal: boolean): void {
    const motion = this.settings.screenShake && !this.settings.reducedMotion ? 1 : 0;
    this.cameraRig?.setMotionScale(motion);
    this.ui.setReducedMotion(this.settings.reducedMotion, this.settings.screenShake);
    const music = this.muted ? 0 : this.settings.music;
    const sfx = this.muted ? 0 : this.settings.sfx;
    this.audio.setVolumes(music, sfx);
    this.ui.setSoundIcon(this.muted);
    if (updateModal) {
      this.ui.renderSettings(this.settings, QUALITY[this.effectiveQuality].label, this.qualityNote());
    } else {
      this.ui.renderSettings(this.settings, QUALITY[this.effectiveQuality].label, this.qualityNote());
    }
  }

  private haptic(pattern: number | number[]): void {
    if (!this.settings.haptics) return;
    try {
      navigator.vibrate?.(pattern);
    } catch {
      /* not supported */
    }
  }

  private setMusicTone(mode: "title" | "run" | "finish" | "paused"): void {
    this.audio.setMusicMode(mode);
  }

  private activeSynergyNames(): string[] {
    const sim = this.sim;
    const out: string[] = [];
    if (sim.apexLoop) out.push("Apex Loop");
    if (sim.afterburner) out.push("Afterburner");
    if (sim.maxExtract) out.push("Max Extract");
    if (sim.goldenPull) out.push("Golden Pull");
    if (sim.hashStorm) out.push("Hash Storm");
    if (sim.escrow) out.push("Escrow");
    if (sim.feedbackLoop) out.push("Feedback Loop");
    return out;
  }

  /** Reset per-run ghost, draft, hint and chest-recording state. */
  private prepareRunTelemetry(): void {
    const sim = this.sim;
    this.ghost = loadGhost(this.track.seedString);
    this.ghostIsPacer = !this.ghost;
    this.ghostSamples = [0, sim.s, sim.x, sim.y];
    this.ghostNextSample = 0.05;
    this.ghostRecording = true;
    this.pendingDraft = null;
    this.draftOffers = [];
    this.draftIndex = 0;
    this.shortcutHintShown = false;
    this.shortcutHint2Shown = false;
    this.audio.setRest(false);
    this.audio.setOverdrive(false);
    if (this.ghostRig) this.ghostRig.group.visible = false;
  }

  /* ============================================================= world ===== */

  private teardownSceneObjects(): void {
    if (this.world) {
      this.scene.remove(this.world.group);
      this.world.dispose();
    }
    if (this.props) {
      this.scene.remove(this.props.group);
      this.props.dispose();
    }
    if (this.fx) {
      this.scene.remove(this.fx.group);
      this.fx.dispose();
    }
    if (this.player) {
      this.scene.remove(this.player.root, this.player.shadow, this.player.trail);
      this.player.dispose();
    }
    if (this.playerLight) {
      this.playerLight.removeFromParent();
      this.playerLight.dispose();
    }
  }

  private buildWorldForTrack(track: TrackData): void {
    this.teardownSceneObjects();
    this.world = new World(track, this.profile);
    this.scene.add(this.world.group);
    this.props = new PropManager(track, this.profile);
    this.scene.add(this.props.group);
    this.player = new PlayerRig(track);
    this.scene.add(this.player.root, this.player.shadow, this.player.trail);
    this.playerLight = new THREE.PointLight(0xffa14a, 3.5, 8, 2);
    this.playerLight.position.set(0, 1.8, 0.9);
    this.player.root.add(this.playerLight);
    this.fx = new FX(track, this.profile);
    this.scene.add(this.fx.group);
    this.fx.setPixelRatio(this.pixelRatio);
    this.fx.attachSpeedLines(this.cameraRig.camera);
    this.cameraRig.setTrack(track);
  }

  private rebuildPostFx(): void {
    this.postfx?.dispose();
    this.postfx = new PostFX(this.renderer, this.scene, this.cameraRig.camera, this.profile);
    this.resize();
  }

  private onResize = (): void => {
    this.resize();
  };

  private resize(): void {
    if (!this.renderer || !this.postfx) return;
    this.viewWidth = Math.max(1, window.innerWidth);
    this.viewHeight = Math.max(1, window.innerHeight);
    const devicePR = window.devicePixelRatio || 1;
    this.pixelRatio = Math.max(0.7, Math.min(devicePR, this.profile.dprCap));
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(this.viewWidth, this.viewHeight, false);
    this.postfx.setSize(this.viewWidth, this.viewHeight, this.pixelRatio);
    this.fx?.setPixelRatio(this.pixelRatio);
    this.cameraRig?.applyAspect(this.viewWidth / this.viewHeight);
  }

  /* ============================================================= title ===== */

  private showTitleScreen(): void {
    this.phase = "title";
    this.isAttract = true;
    this.overlayPhase = "countdown";
    this.ui.closeAllModals();
    this.ui.setScreen("title");
    this.input.setEnabled(false);
    this.input.clear();
    this.setMusicTone("title");
    this.audio.setIntensity(0);
    this.audio.setRest(false);
    this.audio.setOverdrive(false);
    if (this.ghostRig) this.ghostRig.group.visible = false;
    this.refreshTitleInfo();
    this.accumulator = 0;
    this.flash = this.hit = this.cool = 0;
  }

  private enterTitle(): void {
    // Returning from a run: rebuild the showcase world.
    const showcase = generateShowcaseTrack();
    this.track = showcase;
    this.buildWorldForTrack(showcase);
    this.cameraRig.resetTitle();
    this.sim = new RunSim(showcase);
    this.pilot = new Autopilot({ flashy: true });
    this.player.reset(this.sim);
    this.cameraRig.resetTitle(this.sim);
    this.cameraRig.setTrack(showcase);
    this.cameraRig.resetTitle(this.sim);
    this.titleResetTimer = 0;
    this.resultView = null;
    this.showTitleScreen();
    this.lastFrameMs = performance.now();
  }

  private refreshTitleInfo(): void {
    const daily = generateDailyTrack();
    const boards = buildLeaderboard(daily, this.runs, 50);
    const pb = bestForSeed(this.runs, daily.seedString);
    let rankHint = "SET A TIME TO CLIMB";
    if (pb) {
      const idx = boards.findIndex((r) => r.id === pb.id);
      rankHint = idx >= 0 ? `YOUR BEST RANKS #${idx + 1}` : "NEW PERSONAL BEST";
    }
    this.ui.setTitleInfo({
      dateLabel: formatDateLabel().replace(",", " ·"),
      epochDay: daily.dayNumber,
      seedLabel: "DAILY",
      parTime: daily.parTime,
      pb: pb ? formatTime(pb.time, true) : null,
      leaderTime: boards.length ? formatTime(boards[0].time, true) : null,
      spec: `${daily.nonces.length} NONCES · ${daily.stats.gaps} GAPS`,
      rankHint,
    });
  }

  /* ============================================================ start run == */

  private hudModeLabel(): string {
    if (this.track.mode === "daily") return `DAILY · ${this.track.label}`;
    if (this.track.mode === "showcase") return "SHOWCASE";
    return `BLOCK ${this.track.label}`;
  }

  private startRun(mode: RunMode, seed?: string): void {
    this.ui.closeAllModals();
    this.ui.clearCountdown();
    this.audio.setMusicMode("run");
    this.audio.setIntensity(0);
    let track: TrackData;
    if (mode === "daily") track = generateDailyTrack();
    else if (mode === "challenge" && seed) track = generateTrack({ mode: "custom", seed });
    else {
      track = generateTrack({ mode: seed ? "custom" : "free", seed });
    }
    this.track = track;
    this.runMode = seed && mode === "challenge" ? "challenge" : mode;
    this.isAttract = false;
    this.buildWorldForTrack(track);
    this.chestState = loadChestState();
    this.sim = new RunSim(track, { chestPity: this.chestState.pity });
    this.beginCountdown();
  }

  /** Instant Retry: one button / R key restarts the same block live in well under a second. */
  private retryRun(): void {
    if (this.isAttract || !this.track) {
      this.startRun("daily");
      return;
    }
    // Leaving the pause dialog must not auto-resume before we restart.
    if (this.phase === "paused") this.phase = "countdown";
    this.ui.closeAllModals();
    this.ui.clearCountdown();
    this.ui.hideDraft();
    this.audio.setMusicMode("run");
    this.chestState = loadChestState();
    this.sim = new RunSim(this.track, { chestPity: this.chestState.pity });
    this.startInstantRun();
  }

  /** Reset all run-scoped presentation state and go live with no countdown. */
  private startInstantRun(): void {
    this.ui.closeAllModals();
    this.ui.clearCountdown();
    this.ui.hideDraft();
    this.debugAutopilot = null;
    this.isAttract = false;
    this.phase = "running";
    this.overlayPhase = "running";
    this.input.clear();
    this.input.setEnabled(true);
    this.accumulator = 0;
    this.finishElapsed = 0;
    this.countdownElapsed = 0;
    this.countdownStage = 0;
    this.flash = 0.22;
    this.hit = 0;
    this.cool = 0;
    this.currentSector = 0;
    this.resultView = null;
    this.titleResetTimer = 0;
    if (this.goTimeout) window.clearTimeout(this.goTimeout);
    this.prepareRunTelemetry();
    this.player.reset(this.sim);
    this.cameraRig.beginChase(this.sim, true);
    this.cameraRig.camera.updateMatrixWorld(true);
    this.lastHudModeLabel = this.hudModeLabel();
    this.ui.resetHud(this.track, this.lastHudModeLabel);
    this.ui.setScreen("running");
    this.ui.clearCountdown();
    this.audio.setMusicMode("run");
    this.audio.setIntensity(0);
    this.lastJumpHeld = false;
    this.lastFrameMs = performance.now();
    this.ui.addToast("INSTANT RETRY // CHAIN LIVE", "good", true);
    this.haptic(10);
  }

  private beginCountdown(): void {
    this.ui.closeAllModals();
    this.ui.clearCountdown();
    this.ui.hideDraft();
    this.ui.setScreen("countdown");
    this.phase = "countdown";
    this.overlayPhase = "countdown";
    this.sim.reset();
    this.prepareRunTelemetry();
    this.debugAutopilot = null;
    this.input.setEnabled(false);
    this.input.clear();
    this.accumulator = 0;
    this.countdownElapsed = 0;
    this.countdownStage = 0;
    this.finishElapsed = 0;
    this.flash = this.hit = this.cool = 0;
    this.currentSector = 0;
    this.resultView = null;
    this.titleResetTimer = 0;
    if (this.goTimeout) window.clearTimeout(this.goTimeout);
    this.cameraRig.beginCountdown(this.sim);
    this.cameraRig.camera.updateMatrixWorld(true);
    this.player.reset(this.sim);
    this.lastHudModeLabel = this.hudModeLabel();
    this.ui.resetHud(this.track, this.lastHudModeLabel);
    this.ui.setScreen("countdown");
    this.showCountdownStage(0);
    this.audio.setIntensity(0);
    this.lastFrameMs = performance.now();
  }

  private showCountdownStage(stage: number): void {
    const s = CD_STAGES[stage];
    if (!s) return;
    this.ui.setCountdown(s.text, s.sub, false);
    void this.playSfx(() => this.audio.countdownTick(false));
  }

  private goLive(): void {
    if (this.phase !== "countdown") return;
    this.phase = "running";
    this.overlayPhase = "running";
    this.ui.setScreen("running");
    this.cameraRig.beginChase(this.sim, true);
    this.input.setEnabled(true);
    this.input.clear();
    this.lastJumpHeld = false;
    this.accumulator = 0;
    this.lastFrameMs = performance.now();
    this.ui.setCountdown("GO", "SEAL THE BLOCK", true);
    if (this.goTimeout) window.clearTimeout(this.goTimeout);
    this.goTimeout = window.setTimeout(() => {
      if (this.phase === "running") this.ui.clearCountdown();
    }, 720);
    void this.playSfx(() => this.audio.countdownTick(true));
    const hint =
      this.ui.hasTouch
        ? "<kbd>JUMP</kbd> ×2 DOUBLE-JUMP &nbsp;·&nbsp; <kbd>DASH</kbd> BREAKS SPITTERS &amp; FIREWALLS &nbsp;·&nbsp; <kbd>BANK</kbd> SECURES YOUR POT"
        : "<kbd>A</kbd><kbd>D</kbd> MOVE &nbsp;·&nbsp; <kbd>SPACE</kbd> JUMP ×2 &nbsp;·&nbsp; <kbd>SHIFT</kbd> DASH &nbsp;·&nbsp; <kbd>B</kbd> BANK POT &nbsp;·&nbsp; <kbd>E</kbd> PULSE &nbsp;·&nbsp; <kbd>Q</kbd> SHIELD";
    if (this.ui.hasTouch) {
      // Compact onboarding for phones: the hint rail is hidden in favour of single toasts.
      this.ui.addToast("BANK SECURES YOUR POT", "good", true);
      window.setTimeout(() => {
        if (this.phase === "running") this.ui.addToast("JUMP ×2 · DASH BREAKS SPITTERS", "warn");
      }, 3200);
    } else {
      this.ui.showHint(hint, 5200);
    }
    this.audio.setMusicMode("run");
    this.haptic(12);
  }

  private playSfx(fn: () => void, attempt = 0): Promise<void> {
    if (this.muted) return Promise.resolve();
    return this.audio.unlock().then(() => {
      if (this.muted) return;
      fn();
      if (!this.audio.isUnlocked && attempt < 1) {
        /* context failed to start; silent fallback */
      }
    });
  }

  /* ========================================================== pause/resume == */

  private pauseGame(): void {
    if (this.phase !== "running" && this.phase !== "countdown") return;
    this.overlayPhase = this.phase;
    this.phase = "paused";
    this.input.setEnabled(false);
    this.input.clear();
    this.ui.setPauseTime(this.sim.time);
    this.ui.setScreen("paused");
    this.setMusicTone("paused");
    this.ui.openModal("pause");
    void this.playSfx(() => this.audio.uiClick());
  }

  private resumeGame(): void {
    if (this.phase !== "paused") return;
    // Set the phase first so UI.closeAllModals() cannot re-enter resumeGame().
    const nextPhase = this.overlayPhase === "running" ? "running" : "countdown";
    this.phase = nextPhase;
    this.ui.closeAllModals();
    this.accumulator = 0;
    this.lastFrameMs = performance.now();
    this.ui.setScreen(nextPhase);
    this.setMusicTone("run");
    this.input.setEnabled(nextPhase === "running");
    this.input.clear();
  }

  private handleEscape(): void {
    if (this.ui.modal) {
      this.ui.closeModal();
      return;
    }
    if (this.phase === "running" || this.phase === "countdown") {
      this.pauseGame();
      return;
    }
    if (this.phase === "draft") return;
    if (this.phase === "result") {
      this.enterTitle();
    }
  }

  private onModalChanged(name: ModalName | null): void {
    // Closing the pause dialog (backdrop / Esc / resume) resumes the run.
    if (this.phase === "paused" && name === null) {
      this.resumeGame();
    }
  }

  private onVisibility = (): void => {
    if (document.hidden && (this.phase === "running" || this.phase === "countdown") && !this.ui.modal) {
      this.pauseGame();
    }
    if (!document.hidden) this.lastFrameMs = performance.now();
  };

  private onWindowBlur = (): void => {
    if ((this.phase === "running" || this.phase === "countdown") && !this.ui.modal) {
      this.pauseGame();
    }
  };

  private onGlobalKeyDown = (e: KeyboardEvent): void => {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") return;
    if (this.ui.modal) return;
    if (e.repeat) return;
    if (this.phase === "draft") {
      if (e.code === "Digit1" || e.code === "Numpad1") {
        e.preventDefault();
        this.chooseDraftByIndex(0);
      } else if (e.code === "Digit2" || e.code === "Numpad2") {
        e.preventDefault();
        this.chooseDraftByIndex(1);
      } else if (e.code === "Digit3" || e.code === "Numpad3") {
        e.preventDefault();
        this.chooseDraftByIndex(2);
      } else if (e.code === "Enter" || e.code === "NumpadEnter") {
        e.preventDefault();
        this.chooseDraftByIndex(0);
      }
      return;
    }
    if (this.phase === "title" && (e.code === "Enter" || e.code === "NumpadEnter")) {
      e.preventDefault();
      void this.audio.unlock();
      this.startRun("daily");
    } else if (this.phase === "result") {
      if (e.code === "KeyR" || e.code === "Enter" || e.code === "NumpadEnter") {
        e.preventDefault();
        void this.audio.unlock();
        this.retryRun();
      }
    } else if (this.phase === "running" && e.code === "KeyR" && e.shiftKey) {
      this.retryRun();
    }
  };

  private onContextLost = (e: Event): void => {
    e.preventDefault();
    if (this.phase === "running" || this.phase === "countdown") this.pauseGame();
    this.ui.showGlobalToast("GRAPHICS CONTEXT LOST — RELOAD TO RECOVER", 5000);
  };

  private onContextRestored = (): void => {
    this.ui.showGlobalToast("GRAPHICS RESTORED", 2000);
  };

  /* ============================================================== settings == */

  private onQualityChange(q: QualitySetting): void {
    this.settings.quality = q;
    saveSettings(this.settings);
    if (q === "auto") this.autoQuality = detectDefaultQuality();
    const next = this.resolveQuality(q);
    if (next !== this.effectiveQuality) {
      this.effectiveQuality = next;
      this.profile = QUALITY[next];
      this.applyQuality();
    }
    this.applySettingsToRuntime(true);
    if (q !== "auto") {
      // keep modal open so the user can pick more; close is explicit
    }
    this.ui.renderSettings(this.settings, QUALITY[this.effectiveQuality].label, this.qualityNote());
  }

  private applyQuality(): void {
    const inRunWorld =
      !this.isAttract &&
      (this.phase === "running" || this.phase === "paused" || this.phase === "countdown" || this.phase === "finish" || this.phase === "result");
    if (inRunWorld) {
      // Keep the live run intact; only rendering resources are rebuilt.
      const wasPaused = this.phase === "paused";
      this.buildWorldForTrack(this.track);
      this.player.reset(this.sim);
      if (wasPaused || this.phase === "running") {
        this.cameraRig.beginChase(this.sim, true);
      }
    } else {
      const showcase = generateShowcaseTrack();
      this.track = showcase;
      this.buildWorldForTrack(showcase);
      this.sim = new RunSim(showcase);
      this.pilot = new Autopilot({ flashy: true });
      this.player.reset(this.sim);
      this.cameraRig.resetTitle(this.sim);
      this.titleResetTimer = 0;
    }
    this.fx.setPixelRatio(this.pixelRatio);
    this.rebuildPostFx();
    this.setMusicTone(this.phase === "title" || this.phase === "loading" ? "title" : this.phase === "paused" ? "paused" : this.phase === "result" || this.phase === "finish" ? "finish" : "run");
    this.ui.showGlobalToast(`QUALITY // ${this.profile.label}`, 1500);
  }

  private onVolumeChange(kind: "music" | "sfx", value: number): void {
    const v = Math.max(0, Math.min(1, value));
    if (kind === "music") {
      this.settings.music = v;
      this.audio.setMusicVolumeOnly(this.muted ? 0 : v);
    } else {
      this.settings.sfx = v;
      this.audio.setSfxVolumeOnly(this.muted ? 0 : v);
    }
    saveSettings(this.settings);
    if (!this.muted) {
      void this.audio.unlock().then(() => {
        if (kind === "sfx" && this.audio.isUnlocked) this.audio.uiClick();
      });
    }
  }

  private onToggleSetting(key: "screenShake" | "haptics" | "reducedMotion", value: boolean): void {
    this.settings[key] = value;
    saveSettings(this.settings);
    this.applySettingsToRuntime(true);
    if (key === "haptics" && value) this.haptic(12);
  }

  private toggleSound(): void {
    this.muted = !this.muted;
    void this.audio.unlock().then(() => {
      this.audio.setVolumes(this.muted ? 0 : this.settings.music, this.muted ? 0 : this.settings.sfx);
      if (!this.muted) this.audio.uiClick();
    });
    this.ui.setSoundIcon(this.muted);
    this.ui.showGlobalToast(this.muted ? "SOUND OFF" : "SOUND ON", 1200);
  }

  private toggleFullscreen(): void {
    const doc = document as Document & { webkitFullscreenElement?: Element; webkitExitFullscreen?: () => Promise<void> };
    const root = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => Promise<void> };
    try {
      if (document.fullscreenElement || doc.webkitFullscreenElement) {
        void (document.exitFullscreen?.() ?? doc.webkitExitFullscreen?.());
      } else if (root.requestFullscreen || root.webkitRequestFullscreen) {
        const p = root.requestFullscreen?.() ?? root.webkitRequestFullscreen?.();
        void p?.catch?.(() => this.ui.showGlobalToast("FULLSCREEN UNAVAILABLE ON THIS BROWSER", 1800));
      } else {
        this.ui.showGlobalToast("FULLSCREEN UNAVAILABLE ON THIS BROWSER", 1800);
      }
    } catch {
      this.ui.showGlobalToast("FULLSCREEN UNAVAILABLE ON THIS BROWSER", 1800);
    }
    void this.audio.unlock();
  }

  /* ============================================================== results == */

  private buildBoardData(): BoardData {
    const dailyTrack = generateDailyTrack();
    const daily = buildLeaderboard(dailyTrack, this.runs, 10);
    const all = buildAllTimeLeaderboard(this.runs, 10);
    return {
      daily,
      all,
      dailyNote: `House benchmarks race today's Daily Block (${dailyTrack.dateLabel}). Your runs are saved locally on this device.`,
      allNote: "Every finished block on this device, fastest first. Race a friend with a shared challenge link to compare on the same chain.",
    };
  }

  private shareResult(): void {
    if (!this.resultView || !this.track) return;
    const v = this.resultView;
    const url = new URL(window.location.href);
    url.search = "";
    url.searchParams.set("seed", this.track.seedString);
    url.searchParams.set("autostart", "1");
    const label = this.track.mode === "daily" ? `Daily Block ${this.track.dateLabel}` : `Block ${this.track.label}`;
    const text = `NONCE RUSH // ${label} — ${formatTime(v.time, true)} · ${v.nonces}/3 nonces · ${v.gradeLabel}. Beat my block:`;
    const shareText = `${text} ${url.toString()}`;
    const afterCopy = (): void => {
      this.ui.setShareLabel("COPIED ✓");
      this.ui.showGlobalToast("RESULT + CHALLENGE LINK COPIED", 2300);
    };
    const copyFallback = (): boolean => {
      try {
        const ta = document.createElement("textarea");
        ta.value = shareText;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        ta.style.pointerEvents = "none";
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand("copy");
        ta.remove();
        return ok;
      } catch {
        return false;
      }
    };
    const nativeShare = (navigator as Navigator & { share?: (data: { title?: string; text?: string; url?: string }) => Promise<void> }).share;
    if (this.ui.hasTouch && nativeShare) {
      void nativeShare
        .call(navigator, { title: "Nonce Rush", text, url: url.toString() })
        .then(() => this.ui.setShareLabel("SHARED ✓"))
        .catch((err: unknown) => {
          if ((err as { name?: string })?.name === "AbortError") return;
          this.copyToClipboard(shareText).then((ok) => {
            if (ok) afterCopy();
            else this.ui.showGlobalToast("COPY BLOCKED — LONG-PRESS THE URL BAR TO SHARE", 2600);
          });
        });
      return;
    }
    void this.copyToClipboard(shareText).then((ok) => {
      if (ok) afterCopy();
      else {
        const ok2 = copyFallback();
        if (ok2) afterCopy();
        else this.ui.showGlobalToast("COPY BLOCKED BY BROWSER", 2200);
      }
    });
  }

  private async copyToClipboard(text: string): Promise<boolean> {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      /* fall through to execCommand */
    }
    return false;
  }

  private handleFinish(): void {
    if (this.phase !== "running") return;
    this.phase = "finish";
    this.finishElapsed = 0;
    this.input.setEnabled(false);
    this.input.clear();
    this.ui.clearCountdown();
    this.ui.hideHint();
    this.ui.setScreen("finish");
    this.cameraRig.beginFinish(this.sim);
    this.audio.setRest(false);
    this.audio.setOverdrive(false);
    this.setMusicTone("finish");
    this.ui.hideDraft();

    const track = this.track;
    const sim = this.sim;
    const time = sim.finishTime;
    const grade = gradeFor(time, track.parTime, sim.nonces, track.nonces.length);
    const rec = recordRun(this.runs, {
      time,
      nonces: sim.nonces,
      sats: sim.sats,
      score: sim.score,
      reorgs: sim.reorgs,
      mode: track.mode,
      seedString: track.seedString,
      seedLabel: track.label,
      parTime: track.parTime,
      dateKey: track.dateKey,
      grade: grade.key,
    });
    const prevBestTime = rec.previousBest;
    // Race Your Ghost: a new personal best becomes the ghost for future runs (20 Hz samples + finish line).
    if (rec.isPB && this.ghostRecording && this.ghostSamples.length >= 40) {
      const samples = this.ghostSamples.slice();
      samples.push(time, track.finishS, sim.x, 0);
      saveGhost(track.seedString, time, samples);
    }
    const board = buildLeaderboard(track, this.runs, 500);
    const idx = board.findIndex((r) => r.id === rec.record.id);
    const rank = idx >= 0 ? idx + 1 : board.length + 1;
    const total = board.length;
    const splits: ResultView["splits"] = [];
    for (let i = 0; i < 2; i++) {
      const sp = sim.splits[i];
      splits.push({
        label: `S${i + 1}`,
        time: sp ? sp.time : 0,
        delta: sp ? sp.delta : 0,
        target: track.targetSplits[i] ?? 0,
      });
    }
    // So Close: place the run against the target, your previous PB and the goal on one bar.
    const target = track.parTime;
    const best = prevBestTime;
    const offTarget = time - target;
    const values = [time, target, ...(best !== null ? [best] : [])];
    const lo = Math.min(...values) - 1.6;
    const hi = Math.max(...values) + 1.6;
    let kicker: string;
    let gap: string;
    if (time <= target) {
      kicker = rec.isPB ? (best === null ? "TARGET CLEARED · FIRST SEAL" : "TARGET CLEARED · NEW PB") : "TARGET CLEARED";
      gap = `${formatDelta(offTarget, 3)}s under target`;
      if (!rec.isPB && best !== null) gap += ` · ${formatDelta(time - best, 3)}s vs PB`;
    } else if (rec.isPB) {
      kicker = best === null ? "FIRST SEAL · SO CLOSE" : "NEW PB · SO CLOSE";
      gap = `+${offTarget.toFixed(3)}s off target`;
    } else {
      kicker = "SO CLOSE";
      gap = `+${offTarget.toFixed(3)}s off target`;
      if (best !== null) gap += ` · +${(time - best).toFixed(3)}s off PB`;
    }
    const soClose: SoCloseView = {
      kicker,
      gap,
      min: lo,
      max: hi,
      target,
      best,
      you: time,
    };
    const view: ResultView = {
      gradeKey: grade.key,
      gradeLabel: grade.label,
      gradeSub: grade.sub,
      time,
      parTime: track.parTime,
      isPB: rec.isPB,
      rank,
      seedLabel: track.mode === "daily" ? `DAILY · ${track.dateLabel}` : `BLOCK ${track.label}`,
      nonces: sim.nonces,
      totalNonces: track.nonces.length,
      sats: sim.sats,
      score: sim.score,
      banked: sim.banked,
      maxCombo: sim.maxCombo,
      reorgs: sim.reorgs,
      boardLabel: track.mode === "daily" ? `DAILY · ${track.dateLabel}` : `SEED ${track.label}`,
      board: buildLeaderboard(track, this.runs, 5),
      splits,
      soClose,
    };
    this.resultView = view;
    void total;

    this.flash = 0.9;
    this.cool = 0.4;
    this.haptic([28, 34, 18, 34, 46]);
    void this.playSfx(() => this.audio.finish());
    this.cameraRig.addShake(0.42);
    const pos = pathPos(track.path, sim.s, sim.x, 1.3);
    this.fx.finishBurst(pos);
    this.fx.setSpeedIntensity(0);
  }

  private showResultScreen(): void {
    if (!this.resultView || this.phase !== "finish") return;
    this.ui.showResult(this.resultView);
    this.ui.setScreen("result");
    this.phase = "result";
    this.input.setEnabled(false);
    this.lastFrameMs = performance.now();
  }

  /* ================================================================ draft == */

  /** Pick One of Three: pause the sim at a sector seal and present three Protocol cards. */
  private openDraft(index: number): void {
    this.phase = "draft";
    this.draftIndex = index;
    this.input.setEnabled(false);
    this.input.clear();
    this.ui.hideHint();
    const offers = getDraftOffers(this.track.seedU32, index, this.sim.perks);
    this.draftOffers = offers;
    if (!offers.length) {
      this.chooseDraftByIndex(0);
      return;
    }
    if (this.debugAutopilot && this.debugAutoPickDraft) {
      this.chooseDraft(autoPickOffer(offers));
      return;
    }
    const cards: DraftCardView[] = offers.map((id, i) => {
      const def = PERKS[id];
      return {
        id,
        index: i + 1,
        name: def.name,
        glyph: def.glyph,
        primary: def.primary,
        tags: def.tags,
        description: def.description,
        synergy: synergyLabelForOffer(id, this.sim.perks),
      };
    });
    this.audio.draftOpen();
    this.ui.renderDraft({
      eyebrow: index === 0 ? "SECTOR 01 SEALED // PROTOCOL DRAFT" : "SECTOR 02 SEALED // PROTOCOL DRAFT",
      sub: "RUN CLOCK PAUSED · KEEP ONE · THE OTHER TWO ARE GONE",
      cards,
    });
    this.haptic(14);
  }

  private chooseDraftByIndex(i: number): void {
    if (this.phase !== "draft") return;
    const id = this.draftOffers[i];
    if (id) this.chooseDraft(id);
  }

  private chooseDraft(id: PerkId): void {
    if (this.phase !== "draft") return;
    if (!this.draftOffers.includes(id)) return;
    const sim = this.sim;
    const draftIdx = this.draftIndex;
    const synBefore = this.activeSynergyNames();
    sim.applyPerk(id);
    const newlyActive = this.activeSynergyNames().filter((n) => !synBefore.includes(n));
    this.draftOffers = [];
    this.pendingDraft = null;
    this.ui.hideDraft();
    this.phase = "running";
    this.overlayPhase = "running";
    this.ui.setScreen("running");
    this.input.setEnabled(true);
    this.input.clear();
    this.accumulator = 0;
    this.lastFrameMs = performance.now();
    this.audio.draftPick();
    this.haptic(16);
    this.flash = Math.max(this.flash, 0.24);
    const def = PERKS[id];
    this.ui.addToast(`PROTOCOL EQUIPPED // ${def.name}`, "gold", true);
    for (const name of newlyActive) {
      this.ui.addToast(`SYNERGY ONLINE // ${name}`, "gold", true);
      void this.playSfx(() => this.audio.perfect());
    }
    if (draftIdx === 1 && sim.pulseUnlocked) {
      window.setTimeout(() => {
        if (this.phase === "running") {
          this.ui.addToast("ION LATCH ONLINE // E · PULSE LATCHES ALL 3 VAULTS", "gold", true);
        }
      }, 1700);
    }
  }

  /* =============================================================== ghost === */

  private ghostHud(): { text: string; state: "ahead" | "behind" | "even"; progress: number; visible: boolean } {
    const sim = this.sim;
    const track = this.track;
    const label = this.ghostIsPacer ? "PACER" : "PB";
    const ghost = this.ghost && this.ghost.samples.length >= 8 ? this.ghost : null;
    let targetTime: number;
    if (ghost) {
      const tt = ghostTimeAtS(ghost, sim.s);
      targetTime = tt === null ? ghost.time : tt;
    } else {
      targetTime = (sim.s / track.finishS) * track.parTime;
    }
    const gap = sim.time - targetTime;
    let state: "ahead" | "behind" | "even";
    let text: string;
    if (gap < -0.03) {
      state = "ahead";
      text = `${label} · AHEAD ${Math.abs(gap).toFixed(2)}s`;
    } else if (gap > 0.03) {
      state = "behind";
      text = `${label} · BEHIND ${gap.toFixed(2)}s`;
    } else {
      state = "even";
      text = `${label} · EVEN`;
    }
    const gs = ghost ? ghostSAtTime(ghost, sim.time) : (sim.time / track.parTime) * track.finishS;
    const progress = clamp(gs / track.finishS, 0, 1);
    return { text, state, progress, visible: sim.time > 0.35 && !sim.finished };
  }

  private updateGhostRig(active: boolean): void {
    if (!this.ghostRig) return;
    const sim = this.sim;
    if (!active || this.isAttract || sim.finished || sim.time <= 0.45) {
      this.ghostRig.update(this.visualTime, this.track, false, 0, 0, 0, this.ghostIsPacer);
      return;
    }
    const track = this.track;
    const ghost = this.ghost && this.ghost.samples.length >= 8 ? this.ghost : null;
    let gs: number;
    let gx = 0;
    let gy = 0;
    if (ghost) {
      const smp = ghostSampleAt(ghost, sim.time);
      gs = smp?.s ?? track.finishS;
      gx = smp?.x ?? 0;
      gy = smp?.y ?? 0;
    } else {
      gs = clamp(sim.time / track.parTime, 0, 1.02) * track.finishS;
    }
    const done = gs >= track.finishS - 0.02;
    this.ghostRig.update(this.visualTime, track, !done, gs, gx, Math.max(0, gy), this.ghostIsPacer);
  }

  /* ============================================================== events === */

  private handleSimEvents(events: SimEvent[], live: boolean): void {
    const track = this.track;
    const path = track.path;
    const sim = this.sim;
    for (const ev of events) {
      switch (ev.type) {
        case "lane":
          if (live) this.audio.lane();
          break;
        case "jump": {
          if (live) this.audio.jump(ev.double);
          const p = pathPos(path, sim.s, sim.x, Math.max(0.1, sim.y + 0.05));
          this.fx.burst(p, {
            count: ev.double ? 18 : 10,
            colors: ev.double ? [FX_COLORS.amber, FX_COLORS.cyan, FX_COLORS.orange] : [FX_COLORS.orange, FX_COLORS.steel],
            speed: ev.double ? 6.5 : 4.2,
            spread: 0.28,
            size: 0.2,
            life: 0.36,
            gravity: -4,
            drag: 1.9,
            up: 1.0,
          });
          if (live) this.haptic(ev.double ? 8 : 5);
          break;
        }
        case "dash": {
          if (live) this.audio.dash();
          const p = pathPos(path, sim.s, sim.x, sim.y + 1.0);
          const ahead = pathPos(path, sim.s + 4, sim.x, sim.y + 1.0);
          const dashDir = ahead.clone().sub(p).normalize();
          this.fx.dashBurst(p, dashDir);
          this.cameraRig.addShake(0.28);
          this.flash = Math.max(this.flash, 0.34);
          this.cool = 1;
          if (live) this.haptic(14);
          break;
        }
        case "dashDenied":
          if (live) this.audio.dashDenied();
          break;
        case "land": {
          if (live) this.audio.land(ev.hard);
          const p = pathPos(path, sim.s, sim.x, 0.08);
          this.fx.landDust(p, ev.hard);
          if (live && ev.hard) this.cameraRig.addShake(0.1);
          break;
        }
        case "hit": {
          if (live) {
            this.audio.hit();
            const p = pathPos(path, sim.s, sim.x, 1.0);
            this.fx.hitBurst(p);
            this.cameraRig.addShake(0.58);
            this.hit = 1;
            this.flash = Math.max(this.flash, 0.1);
            this.haptic([24, 24, 16]);
            const msg =
              ev.kind === "wall"
                ? "FIREWALL HIT // STUMBLED"
                : ev.kind === "barrier"
                  ? "BARRIER HIT // STUMBLED"
                  : ev.kind === "sweeper"
                    ? "SWEEPER HIT // STUMBLED"
                    : ev.kind === "bulwark"
                      ? "BULWARK BOUNCED YOU // USE PULSE"
                      : ev.kind === "spitter"
                        ? "SPITTER STRUCK // DASH IT"
                        : "ZIPPER RAMMED YOU // JUMP STOMP IT";
            this.ui.addToast(msg, "danger");
          }
          break;
        }
        case "shatter": {
          if (live) this.audio.shatter(ev.kind);
          const y = ev.kind === "wall" ? 2.1 : 0.55;
          const p = pathPos(path, ev.s, ev.x, y);
          const dir = pathPos(path, ev.s + 3, ev.x, y).sub(p).normalize();
          this.fx.shatter(p, ev.kind, dir);
          this.cameraRig.addShake(ev.kind === "wall" ? 0.3 : 0.16);
          this.flash = Math.max(this.flash, ev.kind === "wall" ? 0.42 : 0.25);
          if (live) {
            this.haptic(ev.kind === "wall" ? 12 : 8);
            this.ui.addToast(`${ev.kind === "wall" ? "FIREWALL SHATTERED" : "BARRIER SMASHED"} +${ev.score}`, "good");
          }
          break;
        }
        case "boost": {
          if (live) this.audio.boost();
          const p = pathPos(path, ev.s, ev.x, 0.35);
          this.fx.pickupBurst(p, "boost");
          if (live) {
            this.flash = Math.max(this.flash, 0.3);
            this.cameraRig.addShake(0.1);
            this.ui.addToast("HASH BOOST // +SPEED", "good");
            this.haptic(10);
          }
          break;
        }
        case "sat": {
          if (live) this.audio.sat(ev.combo);
          const p = pathPos(path, ev.s, ev.x, ev.y);
          this.fx.pickupBurst(p, "sat");
          break;
        }
        case "nonce": {
          if (live) {
            this.audio.nonce();
            this.flash = Math.max(this.flash, 0.6);
            this.cameraRig.addShake(0.2);
            this.haptic([18, 26, 26]);
          }
          const p = pathPos(path, ev.s, ev.x, ev.y);
          this.fx.pickupBurst(p, "nonce");
          if (live) this.ui.addToast(`NONCE SECURED ${ev.index}/3 // ${SECTORS[ev.id]?.name ?? ""}`, "gold", true);
          break;
        }
        case "split": {
          if (live) {
            this.audio.split(ev.delta <= 0);
            this.flash = Math.max(this.flash, 0.2);
            this.cameraRig.addShake(0.06);
            const sec = SECTORS[ev.sectorIndex] ?? SECTORS[2];
            this.ui.addToast(`SECTOR ${sec.id} ${sec.name}  ${formatTime(ev.time, true)}  ${formatDelta(ev.delta, 2)}`, ev.delta <= 0 ? "good" : "warn", true);
            this.audio.setIntensity(ev.sectorIndex);
            // Pick One of Three: draft after sector 1 (split index 1) and sector 2 (split index 2).
            if (ev.sectorIndex === 1 || ev.sectorIndex === 2) {
              this.pendingDraft = ev.sectorIndex - 1;
            }
          }
          break;
        }
        case "fall": {
          if (live) {
            this.audio.fall();
            this.cameraRig.addShake(0.2);
            this.hit = Math.max(this.hit, 0.4);
            this.ui.addToast("REORG // RESYNCING CHAIN", "danger");
            this.haptic([18, 20, 18]);
          }
          break;
        }
        case "respawn": {
          if (live) {
            this.audio.respawn();
            this.cameraRig.snapChase(sim);
            this.player.reset(sim);
            this.flash = Math.max(this.flash, 0.35);
            this.cool = 1;
            const p = pathPos(path, ev.s, ev.x, 1.0);
            this.fx.burst(p, { count: 24, colors: [FX_COLORS.cyan, FX_COLORS.orange, FX_COLORS.white], speed: 8, spread: 0.5, size: 0.26, life: 0.6, gravity: 0, drag: 2 });
          }
          break;
        }
        case "potLost": {
          if (live) {
            this.audio.potLost();
            this.ui.addToast(`UNCONFIRMED LOST −${formatInt(ev.amount)}`, "danger", ev.amount >= 300);
            this.flash = Math.max(this.flash, 0.16);
          }
          break;
        }
        case "bank": {
          if (live) {
            this.audio.bank();
            this.flash = Math.max(this.flash, 0.24);
            this.haptic(10);
            const insured = ev.bonus > 0 ? ` (+${formatInt(ev.bonus)} INSURED)` : "";
            const ionNote = ev.ionGain > 0 ? ` · +${ev.ionGain} ION` : "";
            this.ui.addToast(`BANKED +${formatInt(ev.amount)}${insured}${ionNote}`, "gold", true);
          }
          const bp = pathPos(path, sim.s, sim.x, 1.4);
          this.fx.burst(bp, { count: 22, colors: [FX_COLORS.amber, FX_COLORS.white, FX_COLORS.orange], speed: 6.5, spread: 0.5, size: 0.24, life: 0.6, gravity: -2, drag: 1.6 });
          break;
        }
        case "perfect": {
          if (live) {
            this.audio.perfect();
            this.cameraRig.addShake(0.18);
            this.flash = Math.max(this.flash, 0.42);
            this.haptic([10, 16, 10]);
            this.ui.addToast(ev.kind === "vault" ? `PERFECT VAULT ×3 +${formatInt(ev.bonus)}` : `PERFECT DASH ×3 +${formatInt(ev.bonus)}`, "gold", true);
          }
          const pp = pathPos(path, ev.s, ev.x, ev.kind === "vault" ? 1.7 : 1.2);
          this.fx.burst(pp, { count: 26, colors: [FX_COLORS.white, FX_COLORS.amber, FX_COLORS.gold], speed: 9, spread: 0.5, size: 0.26, life: 0.55, gravity: -1, drag: 1.8 });
          break;
        }
        case "fee": {
          if (live) {
            this.audio.sat(ev.combo + 4);
            if (ev.id >= 0) this.ui.addToast(`HIGH-FEE PACKET +${formatInt(ev.gain)}`, "gold");
          }
          if (ev.id >= 0) {
            const fp = pathPos(path, ev.s, ev.x, ev.y);
            this.fx.burst(fp, { count: 16, colors: [FX_COLORS.gold, FX_COLORS.white], speed: 5.6, spread: 0.35, size: 0.24, life: 0.45, gravity: -2, drag: 1.8 });
          }
          break;
        }
        case "chain": {
          if (live) this.audio.chainZap();
          for (const id of ev.ids) {
            const sat = track.sats.find((s) => s.id === id);
            if (!sat) continue;
            const sp = pathPos(path, sat.s, sat.x, sat.y);
            this.fx.burst(sp, { count: 8, colors: [FX_COLORS.cyan, FX_COLORS.white], speed: 6, spread: 0.4, size: 0.18, life: 0.3, gravity: 0, drag: 2 });
          }
          break;
        }
        case "chest": {
          if (live) {
            this.audio.chestTick();
            this.ui.showChestReveal(ev.jackpot, ev.gain, ev.ion);
            this.flash = Math.max(this.flash, ev.jackpot ? 0.68 : 0.28);
            this.cameraRig.addShake(ev.jackpot ? 0.32 : 0.12);
            this.haptic(ev.jackpot ? [24, 30, 22, 30, 40] : 12);
            this.chestState.jackpots += ev.jackpot ? 1 : 0;
            this.chestState.opened += 1;
            this.chestState.pity = sim.chestPity;
            saveChestState(this.chestState);
            const jackpot = ev.jackpot;
            window.setTimeout(() => {
              if (!this.muted && this.phase === "running") this.audio.chestReveal(jackpot);
            }, 520);
          }
          const cp = pathPos(path, ev.s, ev.x, ev.y + 0.5);
          if (ev.jackpot) this.fx.pickupBurst(cp, "nonce");
          else this.fx.pickupBurst(cp, "sat");
          break;
        }
        case "vault": {
          if (live) {
            this.audio.vaultLatch();
            this.flash = Math.max(this.flash, 0.36);
            this.cameraRig.addShake(0.14);
            this.haptic(14);
            this.ui.addToast(`ION VAULT LATCHED +${formatInt(ev.bonus)}`, "gold", true);
          }
          const vp = pathPos(path, ev.s, ev.x, ev.y);
          this.fx.pickupBurst(vp, "nonce");
          break;
        }
        case "pulse": {
          if (live) {
            this.audio.pulse();
            this.cameraRig.addShake(0.22);
            this.flash = Math.max(this.flash, 0.3);
            this.haptic(14);
            const n = ev.hits + ev.vaults;
            if (n === 0) this.ui.addToast("ION PULSE // NO TARGETS IN RANGE", "warn");
            else this.ui.addToast(`ION PULSE // ${n} TARGET${n === 1 ? "" : "S"} LOCKED`, "good");
          }
          const wave = pathPos(path, ev.s, ev.x, 1.1);
          this.fx.burst(wave, { count: 26, colors: [FX_COLORS.cyan, FX_COLORS.white], speed: 9, spread: 0.85, size: 0.24, life: 0.48, gravity: 0, drag: 2.1 });
          break;
        }
        case "pulseDenied": {
          if (live) {
            this.audio.pulseDenied();
            this.ui.addToast(ev.reason === "locked" ? "ION LATCH LOCKED // ONLINE AT GENESIS GATE" : "PULSE NEEDS 50 ION", "warn");
          }
          break;
        }
        case "shield": {
          if (live) {
            this.audio.shieldUp();
            this.flash = Math.max(this.flash, 0.26);
            this.haptic(12);
            this.ui.addToast("COLD SHIELD ONLINE // ABSORBS ONE HIT", "good");
          }
          const sp = pathPos(path, ev.s, sim.x, 1.3);
          this.fx.burst(sp, { count: 24, colors: [FX_COLORS.cyan, FX_COLORS.white], speed: 5, spread: 0.7, size: 0.2, life: 0.55, gravity: 0, drag: 2.2 });
          break;
        }
        case "shieldDenied": {
          if (live) {
            this.audio.pulseDenied();
            this.ui.addToast(ev.reason === "active" ? "SHIELD ALREADY ACTIVE" : "SHIELD NEEDS 50 ION", "warn");
          }
          break;
        }
        case "shieldBreak": {
          if (live) {
            this.audio.shieldBreak();
            this.cameraRig.addShake(0.4);
            this.hit = Math.max(this.hit, 0.6);
            this.flash = Math.max(this.flash, 0.2);
            this.haptic([20, 18, 20]);
            this.ui.addToast(
              ev.savedPot > 0
                ? `SHIELD ABSORBED ${ev.gap ? "THE FALL" : "THE HIT"} // ${formatInt(ev.savedPot)} POT SAVED`
                : `SHIELD BROKEN // ${ev.gap ? "FALL ABSORBED" : "HIT ABSORBED"}`,
              "good",
              ev.savedPot > 0,
            );
          }
          const bp = pathPos(path, ev.s, ev.x, 1.2);
          this.fx.hitBurst(bp);
          break;
        }
        case "tool": {
          if (live) {
            this.audio.toolOnline();
            this.flash = Math.max(this.flash, 0.48);
            this.cameraRig.addShake(0.14);
            this.haptic([16, 18, 26]);
            this.ui.addToast("ION LATCH ONLINE // PULSE UNLOCKED", "gold", true);
          }
          break;
        }
        case "shortcut": {
          if (live) {
            this.audio.shortcut();
            this.flash = Math.max(this.flash, 0.6);
            this.cameraRig.addShake(0.26);
            this.haptic([20, 30]);
            this.ui.addToast(`SIDECHAIN WARP // +${ev.warp} m`, "gold", true);
          }
          const entry = pathPos(path, ev.entryS, ev.x, 1.6);
          const exit = pathPos(path, ev.exitS, 0, 1.2);
          this.fx.burst(entry, { count: 30, colors: [FX_COLORS.amber, FX_COLORS.cyan, FX_COLORS.white], speed: 10, spread: 0.8, size: 0.26, life: 0.6, gravity: 0, drag: 2 });
          this.fx.pickupBurst(exit, "nonce");
          if (live) {
            this.cameraRig.snapChase(sim);
            this.player.reset(sim);
          }
          break;
        }
        case "overdriveStart": {
          if (live) {
            this.audio.overdriveStart();
            this.audio.setOverdrive(true);
            this.flash = Math.max(this.flash, 0.65);
            this.cameraRig.addShake(0.34);
            this.haptic([18, 24, 34, 24, 40]);
            this.ui.addToast("OVERDRIVE // UNSTOPPABLE · 2× POT · 10s", "gold", true);
            this.ui.hideHint();
          }
          const op = pathPos(path, ev.s, ev.x, 1.6);
          this.fx.finishBurst(op);
          break;
        }
        case "overdriveWarning": {
          if (live) {
            this.audio.overdriveWarning();
            if (ev.secondsLeft >= 3) this.ui.addToast("OVERDRIVE ENDING IN 3s", "warn");
          }
          break;
        }
        case "overdriveEnd": {
          if (live) {
            this.audio.overdriveEnd();
            this.audio.setOverdrive(false);
            this.ui.addToast("OVERDRIVE COMPLETE", "default");
          }
          break;
        }
        case "telegraph": {
          if (live) {
            this.audio.telegraph();
            this.haptic(6);
            const laneName = ev.lane < 0 ? "LEFT" : ev.lane > 0 ? "RIGHT" : "CENTER";
            this.ui.addToast(`SPITTER LOCKING ${laneName} LANE // MOVE OR DASH IN`, "warn");
          }
          break;
        }
        case "spitterStrike": {
          if (live) {
            this.audio.spitterStrike();
            this.cameraRig.addShake(0.16);
          }
          const a = pathPos(path, ev.s, ev.x, 1.3);
          const b = pathPos(path, Math.max(2, ev.s - 30), ev.x, 1.3);
          this.fx.burst(a, { count: 16, colors: [FX_COLORS.cyan, FX_COLORS.white], speed: 8, spread: 0.3, size: 0.22, life: 0.34, gravity: 0, drag: 2 });
          this.fx.burst(b, { count: 12, colors: [FX_COLORS.orange, FX_COLORS.amber], speed: 6, spread: 0.3, size: 0.2, life: 0.3, gravity: 0, drag: 2 });
          break;
        }
        case "enemyKill": {
          const label = ev.kind === "bulwark" ? "BULWARK BROKEN" : ev.kind === "spitter" ? "SPITTER SMASHED" : "ZIPPER STOMPED";
          if (live) {
            if (ev.by === "jump") this.audio.stomp();
            else if (ev.by === "dash") this.audio.shatter("wall");
            else if (ev.by === "overdrive" || ev.by === "shield") this.audio.shatter("barrier");
            // "pulse" kills already get their boom from the following pulse event.
            this.cameraRig.addShake(0.26);
            this.flash = Math.max(this.flash, 0.34);
            this.haptic(14);
            this.ui.addToast(`${label} +${formatInt(ev.score)}${ev.perfect ? " ×3 PERFECT" : ""}`, ev.perfect ? "gold" : "good", ev.perfect);
          }
          const y = ev.kind === "zipper" ? 1.0 : 1.5;
          const ep = pathPos(path, ev.s, ev.x, y);
          const dir = pathPos(path, ev.s + 3, ev.x, y).sub(ep).normalize();
          this.fx.shatter(ep, "wall", dir);
          break;
        }
        case "zoneStep": {
          if (live) {
            this.audio.zoneStep();
            this.cameraRig.addShake(0.12);
            this.haptic([12, 14, 12]);
            this.ui.addToast(`CLOSING ZONE ${ev.index}/5 // SAFE CORRIDOR ${(ev.halfWidth * 2).toFixed(1)}m`, "warn", true);
          }
          break;
        }
        case "zoneStatus": {
          if (live) {
            if (ev.outside) {
              this.audio.zoneWarn();
              this.haptic([16, 16, 16]);
              this.ui.addToast("OUTSIDE SAFE ZONE // POT BLEEDING — BANK NOW", "danger", true);
            } else {
              this.ui.addToast("BACK INSIDE SAFE ZONE", "good");
            }
          }
          break;
        }
        case "comboEnd": {
          if (live && ev.combo >= 6) this.ui.addToast(`SYNC DROPPED ×${ev.combo}`, "warn");
          break;
        }
        case "finish": {
          if (live) this.handleFinish();
          else {
            // Attract-loop finish flourish.
            const p = pathPos(path, sim.s, sim.x, 1.3);
            this.fx.finishBurst(p);
            this.flash = Math.max(this.flash, 0.5);
          }
          break;
        }
      }
    }
  }

  /* ================================================================ loop === */

  private animate = (nowMs: number): void => {
    this.rafId = requestAnimationFrame(this.animate);
    if (!this.started && this.phase === "loading") {
      // Title scene already renders behind the loader; keep visuals alive.
    }
    const rawDt = (nowMs - this.lastFrameMs) / 1000;
    this.lastFrameMs = nowMs;
    const dt = Math.min(0.05, Math.max(0.0005, Number.isFinite(rawDt) ? rawDt : 0.016));
    this.trackFps(dt);

    switch (this.phase) {
      case "loading":
      case "title":
        this.updateTitleAttract(dt);
        break;
      case "countdown":
        this.updateCountdown(dt);
        break;
      case "running":
        this.updateRunning(dt);
        break;
      case "paused":
      case "draft":
        this.postfx?.render(0);
        break;
      case "finish":
        this.updateFinish(dt);
        break;
      case "result":
        this.updateResult(dt);
        break;
    }
  };

  private trackFps(dt: number): void {
    this.fpsAccum += dt;
    this.fpsFrames += 1;
    if (this.fpsAccum >= 0.5) {
      this.fps = this.fpsFrames / this.fpsAccum;
      this.fpsAccum = 0;
      this.fpsFrames = 0;
      if (this.started && this.phase === "running") this.perfWarmup += 0.5;
      // Adaptive auto quality: step down once per ~4 s of sustained low FPS.
      if (
        this.started &&
        this.settings.quality === "auto" &&
        (this.phase === "running" || this.phase === "title") &&
        this.perfWarmup > 3.5 &&
        this.fps < 46 &&
        this.autoQuality !== "low"
      ) {
        const next: QualityLevel = this.autoQuality === "high" ? "medium" : "low";
        this.autoQuality = next;
        this.effectiveQuality = next;
        this.profile = QUALITY[next];
        this.perfWarmup = 0;
        this.applyQuality();
        this.applySettingsToRuntime(true);
        this.ui.showGlobalToast(`AUTO QUALITY → ${this.profile.label}`, 1800);
      }
    }
  }

  private updateTitleAttract(dt: number): void {
    this.visualTime += dt;
    // Attract simulation runs the real game with the benchmark autopilot.
    if (this.sim.finished) {
      this.titleResetTimer -= dt;
      if (this.titleResetTimer <= 0) {
        this.sim.reset();
        this.player.reset(this.sim);
        this.cameraRig.resetTitle(this.sim);
        this.titleResetTimer = 0;
        this.flash = 0;
        this.hit = 0;
      }
    } else {
      this.accumulator += dt;
      let steps = 0;
      while (this.accumulator >= FIXED_DT && steps < 8) {
        const inp = this.pilot.decide(this.sim);
        this.sim.step(FIXED_DT, inp);
        this.handleSimEvents(this.sim.events, false);
        this.accumulator -= FIXED_DT;
        steps += 1;
        if (this.sim.finished) {
          this.titleResetTimer = 1.35;
          break;
        }
      }
      if (steps === 8) this.accumulator = 0;
    }
    this.cameraRig.updateTitle(dt, this.visualTime, this.sim);
    this.cameraRig.camera.updateMatrixWorld(true);
    this.fx.setSpeedIntensity(0);
    this.world.update(this.visualTime, this.cameraRig.camera, 0, 0, this.sim.s);
    this.props.update(this.visualTime, this.sim, this.cameraRig.camera.position, this.cameraRig.camera);
    this.updateGhostRig(false);
    this.player.update(dt, this.visualTime, this.sim, this.cameraRig.camera);
    this.audio.setRest(this.sim.inRest);
    this.audio.setOverdrive(this.sim.overdriveTimer > 0);
    const pSpeed = this.sim.finished ? 3 : this.sim.speed;
    this.fx.update(dt, this.visualTime, this.sim.s, pSpeed, this.cameraRig.camera.position);
    this.flash = Math.max(0, this.flash - dt * 2.8);
    this.hit = 0;
    this.cool = Math.max(0, this.cool - dt * 2.2);
    const grade = {
      aberration: 0.0007,
      blur: 0.0,
      flash: this.flash * 0.8,
      hit: 0,
      coolShift: this.cool * 0.6,
      vignette: 0.9,
    };
    this.postfx.applyState(this.visualTime, grade);
    this.postfx.render(dt);
  }

  private updateCountdown(dt: number): void {
    this.visualTime += dt;
    this.countdownElapsed += dt;
    const nextStage = Math.floor(this.countdownElapsed / COUNTDOWN_STEP);
    if (nextStage > this.countdownStage && nextStage < CD_STAGES.length) {
      this.countdownStage = nextStage;
      this.showCountdownStage(nextStage);
    }
    this.cameraRig.updateCountdown(this.sim, dt);
    this.cameraRig.camera.updateMatrixWorld(true);
    this.fx.setSpeedIntensity(0);
    this.world.update(this.visualTime, this.cameraRig.camera, 0, 0, this.sim.s);
    this.props.update(this.visualTime, this.sim, this.cameraRig.camera.position, this.cameraRig.camera);
    this.updateGhostRig(false);
    this.player.update(dt, this.visualTime, this.sim, this.cameraRig.camera);
    this.fx.update(dt, this.visualTime, this.sim.s, this.sim.speed, this.cameraRig.camera.position);
    this.flash = Math.max(0, this.flash - dt * 2.8);
    this.hit = Math.max(0, this.hit - dt * 2.2);
    this.cool = Math.max(0, this.cool - dt * 2.2);
    this.postfx.applyState(this.visualTime, {
      aberration: 0.0008 + (1 - Math.min(1, this.countdownElapsed / GO_TIME)) * 0 + this.countdownElapsed * 0.0004,
      blur: 0,
      flash: this.flash,
      hit: 0,
      coolShift: 0,
      vignette: 0.9,
    });
    this.postfx.render(dt);
    if (this.countdownElapsed >= GO_TIME) {
      this.goLive();
    }
  }

  private updateRunning(dt: number): void {
    this.visualTime += dt;
    this.input.pollGamepad();
    this.accumulator += dt;
    if (this.debugFrozen) this.accumulator = 0;
    let steps = 0;
    let ran = false;
    while (!this.debugFrozen && this.accumulator >= FIXED_DT && steps < 10) {
      let stepInput;
      if (this.debugAutopilot) {
        stepInput = this.debugAutopilot.decide(this.sim);
        this.lastJumpHeld = stepInput.jumpHeld;
        ran = true;
      } else if (!ran) {
        // Drain edge inputs only when a physics step will consume them.
        stepInput = this.input.consume();
        this.lastJumpHeld = stepInput.jumpHeld;
        ran = true;
      } else {
        stepInput = { ...NO_INPUT, jumpHeld: this.lastJumpHeld };
      }
      this.sim.step(FIXED_DT, stepInput);
      // Race Your Ghost: 20 Hz sampling of (t, s, x, y) for the personal-best ghost.
      if (this.sim.time >= this.ghostNextSample && this.ghostSamples.length < 4 * 20 * 240) {
        this.ghostSamples.push(this.sim.time, this.sim.s, this.sim.x, this.sim.y);
        this.ghostNextSample += 0.05;
      }
      this.handleSimEvents(this.sim.events, true);
      this.accumulator -= FIXED_DT;
      steps += 1;
      if (this.pendingDraft !== null && this.phase === "running") {
        const idx = this.pendingDraft;
        this.pendingDraft = null;
        this.openDraft(idx);
        break;
      }
      if (this.phase !== "running") break;
      if (this.sim.finished) break;
    }
    if (steps === 10) this.accumulator = 0;
    if (this.phase === "finish") {
      // Finish event already switched phase; render the first finish frame.
      this.cameraRig.updateFinish(0, this.visualTime, this.sim);
      this.renderWorldFrame(0, "finish");
      return;
    }
    if (this.phase !== "running") return;
    const sim = this.sim;
    const sec = sectorAt(sim.s);
    if (sec.index !== this.currentSector) {
      this.currentSector = sec.index;
      this.audio.setIntensity(sec.index);
    }
    this.audio.setRest(sim.inRest);
    this.audio.setOverdrive(sim.overdriveTimer > 0);
    // Hidden shortcut clue: a small glint hint as the boost pad approaches.
    const sc = this.track.shortcut;
    if (sc && !sim.shortcutUsed) {
      if (!this.shortcutHintShown && sim.s > sc.s - 85 && sim.s < sc.s - 40) {
        this.shortcutHintShown = true;
        this.ui.addToast("GLINT ABOVE THE BOOST PAD // DOUBLE-JUMP THE RING", "warn");
      }
      if (!this.shortcutHint2Shown && sim.s > sc.s - 40 && sim.s < sc.s + 2) {
        this.shortcutHint2Shown = true;
        this.ui.showHint(
          this.ui.hasTouch
            ? "<kbd>JUMP</kbd><kbd>JUMP</kbd> THROUGH THE GOLD-CYAN RING"
            : "<kbd>SPACE</kbd><kbd>SPACE</kbd> THROUGH THE GOLD-CYAN RING // SIDECHAIN SHORTCUT",
          2600,
        );
      }
    }
    // HUD
    const ghost = this.ghostHud();
    const zoneIdx = sim.zoneStepIndex;
    this.ui.updateHud({
      time: sim.time,
      parTime: this.track.parTime,
      nonces: sim.nonces,
      totalNonces: this.track.nonces.length,
      sats: sim.sats,
      banked: sim.banked,
      pot: sim.unconfirmed,
      combo: sim.combo,
      comboRatio: sim.comboRatio,
      ion: sim.ion,
      shield: sim.shieldCharges,
      pulseUnlocked: sim.pulseUnlocked,
      progress: sim.progress,
      dashRatio: sim.dashReadyRatio,
      sectorNum: sec.id,
      sectorName: sec.name,
      sectorPhase: sim.inRest ? "BREATHE" : "SURGE",
      inRest: sim.inRest,
      zoneText: zoneIdx === 0 ? "ZONE 0/5 · OPEN" : `ZONE ${zoneIdx}/5 · ${sim.outsideSafeZone ? "OUTSIDE" : "SAFE"}`,
      zoneClosing: zoneIdx > 0,
      zoneOutside: sim.outsideSafeZone,
      ghostText: ghost.text,
      ghostState: ghost.state,
      ghostProgress: ghost.progress,
      ghostVisible: ghost.visible,
      overdrive: sim.overdriveTimer,
      overdriveWarn: sim.overdriveWarningActive,
      speedText: hashrate(sim.speed),
    });
    // Camera + world
    this.cameraRig.updateChase(dt, this.visualTime, sim);
    this.renderWorldFrame(dt, "running");
  }

  private lastJumpHeld = false;

  private renderWorldFrame(dt: number, mode: "running" | "finish" | "result"): void {
    const sim = this.sim;
    const cam = this.cameraRig.camera;
    cam.updateMatrixWorld(true);
    const speedRatio = sim.speed / Math.max(1, sim.baseSpeed);
    const dashFactor = sim.dashTimer > 0 ? sim.dashTimer / DASH_DURATION : 0;
    const boostFactor = sim.boostTimer > 0 ? 1 : 0;
    const speedNorm = Math.max(0, speedRatio - 1);
    const rm = this.settings.reducedMotion ? 0.3 : 1;

    if (mode === "running") {
      const speedLine = Math.min(1.1, speedNorm * 1.15 + dashFactor * 0.95 + boostFactor * 0.28);
      this.fx.setSpeedIntensity(speedLine);
      this.world.update(this.visualTime, cam, Math.min(2, speedNorm * 1.4 + dashFactor * 0.9), Math.min(1, dashFactor + boostFactor * 0.4), sim.s);
    } else {
      this.fx.setSpeedIntensity(0);
      this.world.update(this.visualTime, cam, 0, 0, sim.s);
    }
    this.props.update(this.visualTime, sim, cam.position, cam);
    this.updateGhostRig(mode === "running");
    this.player.update(dt, this.visualTime, sim, cam);
    const pSpeed = mode === "running" ? sim.speed : 4;
    this.fx.update(dt, this.visualTime, sim.s, pSpeed, cam.position);

    this.flash = Math.max(0, this.flash - dt * 2.8);
    this.hit = Math.max(0, this.hit - dt * 2.35);
    this.cool = Math.max(0, this.cool - dt * 2.3);

    const aberrationBase = mode === "running" ? 0.0009 + speedNorm * 0.0014 + dashFactor * 0.0034 : 0.0008;
    const blur = mode === "running" ? (dashFactor * 0.78 + boostFactor * 0.18 + speedNorm * 0.26) * rm : 0;
    this.postfx.applyState(this.visualTime, {
      aberration: aberrationBase * (this.settings.reducedMotion ? 0.5 : 1),
      blur,
      flash: this.flash * (0.75 + 0.25 * rm),
      hit: this.hit * rm,
      coolShift: this.cool * rm,
      vignette: 0.85,
    });
    this.postfx.render(dt);
  }

  private updateFinish(dt: number): void {
    this.visualTime += dt;
    this.finishElapsed += dt;
    this.cameraRig.updateFinish(dt, this.visualTime, this.sim);
    this.renderWorldFrame(dt, "finish");
    if (this.finishElapsed >= FINISH_SCREEN_TIME) {
      this.showResultScreen();
    }
  }

  private updateResult(dt: number): void {
    this.visualTime += dt;
    this.cameraRig.updateFinish(dt, this.visualTime, this.sim);
    this.renderWorldFrame(dt, "result");
  }

  /* ========================================================= debug + E2E === */

  private debugAutoFinish(): void {
    if (this.phase === "countdown") this.goLive();
    if (this.phase !== "running") return;
    const finished = simulateAutopilot(this.track, { flashy: false });
    // Keep only the finished sim running the same track; no ghost is banked from a synthetic run.
    this.ghostRecording = false;
    this.sim = finished;
    this.cameraRig.beginChase(this.sim, true);
    this.player.reset(this.sim);
    this.handleFinish();
  }

  private exposeDebug(): void {
    const api = {
      state: () => ({
        phase: this.phase,
        screen: this.ui.screen,
        trackLabel: this.track?.label,
        seedString: this.track?.seedString,
        mode: this.track?.mode,
        parTime: this.track?.parTime,
        sim: this.sim?.snapshot(),
        simTime: this.sim?.time,
        noncesTotal: this.track?.nonces.length,
        fps: this.fps,
        quality: this.effectiveQuality,
        pixelRatio: this.pixelRatio,
        drawCalls: this.renderer.info.render.calls,
        triangles: this.renderer.info.render.triangles,
        audio: { state: this.audio.contextState, step: this.audio.currentStep, mode: this.audio.currentMode, level: this.audio.getOutputLevel(), unlocked: this.audio.isUnlocked },
        muted: this.muted,
        settings: { ...this.settings },
        runs: this.runs.length,
        draft: { index: this.draftIndex, offers: [...this.draftOffers] },
        ghost: {
          isPacer: this.ghostIsPacer,
          savedSamples: (() => {
            const g = this.ghost ?? (this.track ? loadGhost(this.track.seedString) : null);
            return g ? Math.floor(g.samples.length / 4) : 0;
          })(),
          recordedSamples: Math.floor(this.ghostSamples.length / 4),
        },
        chests: { ...this.chestState },
        perks: [...this.sim?.perks ?? []],
        layout: {
          chests: this.track?.chests.map((c) => ({ s: c.s, x: c.x, jackpot: c.jackpot })) ?? [],
          vaults: this.track?.vaults.map((v) => ({ s: v.s, x: v.x, y: v.y })) ?? [],
          bulwarks: this.track?.bulwarks.map((b) => ({ s: b.s, x: b.x, lane: b.lane })) ?? [],
          spitters: this.track?.spitters.map((b) => ({ s: b.s, x: b.x, lane: b.lane })) ?? [],
          zippers: this.track?.zippers.map((b) => ({ s: b.s, x: b.x, lane: b.lane })) ?? [],
          shortcut: this.track?.shortcut ? { ...this.track.shortcut } : null,
          overdrive: this.track?.overdrivePickup ? { ...this.track.overdrivePickup } : null,
          rests: this.track?.rests.map((r) => ({ s0: r.s0, s1: r.s1 })) ?? [],
          zoneSteps: this.track?.zoneSteps.map((z) => ({ s: z.s, halfWidth: z.halfWidth })) ?? [],
        },
      }),
      startDaily: () => this.startRun("daily"),
      startFree: () => this.startRun("free"),
      startChallenge: (seed: string) => this.startRun("challenge", seed),
      skipCountdown: () => this.goLive(),
      finishWithBot: () => this.debugAutoFinish(),
      stepSim: (seconds: number) => {
        // Step the live simulation without requiring renders (test helper; no events processed).
        const n = Math.round(seconds / FIXED_DT);
        for (let i = 0; i < n && !this.sim.finished; i++) this.sim.step(FIXED_DT, NO_INPUT);
        return this.sim.snapshot();
      },
      openModal: (name: ModalName) => this.ui.openModal(name),
      enterTitle: () => this.enterTitle(),
      autoplay: (on: boolean, autoPick = true) => {
        this.debugAutoPickDraft = autoPick;
        this.debugAutopilot = on ? new Autopilot({ flashy: false }) : null;
        if (on && autoPick && this.phase === "draft" && this.draftOffers.length) {
          this.chooseDraft(this.draftOffers[0]);
        }
      },
      pickDraft: (index: number) => this.chooseDraftByIndex(index),
      giveIon: (amount: number) => {
        if (this.sim) this.sim.ion = Math.max(0, Math.min(100, this.sim.ion + amount));
      },
      titleShot: (index: number) => this.cameraRig.jumpToTitleShot(index),
      setPausedForTest: (paused: boolean) => {
        if (paused) this.pauseGame();
        else this.resumeGame();
      },
      settle: () => Promise.resolve(),
    };
    (window as unknown as { __NONCE_RUSH__?: typeof api }).__NONCE_RUSH__ = api;
  }

  /** Dispose everything (used by HMR / tests). */
  dispose(): void {
    cancelAnimationFrame(this.rafId);
    if (this.goTimeout) window.clearTimeout(this.goTimeout);
    window.removeEventListener("resize", this.onResize);
    window.removeEventListener("orientationchange", this.onResize);
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.removeEventListener("blur", this.onWindowBlur);
    window.removeEventListener("keydown", this.onGlobalKeyDown);
    this.input?.dispose();
    this.teardownSceneObjects();
    this.ghostRig?.dispose();
    this.postfx?.dispose();
    this.audio.dispose();
    this.renderer?.dispose();
  }
}
