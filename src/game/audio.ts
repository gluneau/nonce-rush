/**
 * AudioEngine — 100% procedural Web Audio: a driving 126 BPM synth score with
 * sidechain pump, pads, arps, lead, plus every SFX in the game. No audio files.
 */

export type MusicMode = "title" | "run" | "finish" | "paused";

type LayerName = "pad" | "bass" | "arp" | "drum" | "lead";

const BPM = 126;
const STEP_DUR = 60 / BPM / 4; // 16th note
const STEPS_PER_BAR = 16;
const TOTAL_STEPS = 128; // 8 bars

interface Chord {
  root: number; // bass root MIDI
  notes: number[]; // pad/arp chord tones (MIDI, around octave 3)
  bassPattern?: (number | null)[];
}

const CHORDS: Chord[] = [
  { root: 38, notes: [50, 53, 57] }, // Dm
  { root: 34, notes: [46, 50, 53] }, // Bb
  { root: 41, notes: [53, 57, 60] }, // F
  { root: 36, notes: [48, 52, 55] }, // C
  { root: 38, notes: [50, 53, 57] }, // Dm
  { root: 34, notes: [46, 50, 53] }, // Bb
  { root: 41, notes: [53, 57, 60] }, // F
  { root: 36, notes: [48, 52, 55] }, // C
];

const BASS_PATTERN: (number | null)[] = [0, null, 0, 0, 0, null, 12, 0, 0, null, 0, 0, 0, null, 7, 12];
const ARP_PATTERN = [0, 1, 2, 1, 0, 1, 2, 3, 2, 1, 0, 1, 2, 3, 4, 3];

// 8-bar lead melody in D minor: [step offset in bar, midi, length in steps]
const LEAD: Array<Array<[number, number, number]>> = [
  [[0, 74, 6], [6, 77, 2], [8, 81, 6], [14, 79, 2]],
  [[0, 77, 4], [4, 74, 4], [8, 72, 6], [14, 74, 2]],
  [[0, 77, 6], [6, 81, 2], [8, 84, 6], [14, 81, 2]],
  [[0, 79, 4], [4, 76, 4], [8, 79, 6], [14, 72, 2]],
  [[0, 81, 6], [6, 77, 2], [8, 74, 4], [12, 77, 4]],
  [[0, 82, 6], [6, 81, 2], [8, 77, 6], [14, 74, 2]],
  [[0, 84, 4], [4, 81, 4], [8, 77, 4], [12, 81, 4]],
  [[0, 79, 6], [6, 76, 2], [8, 72, 8]],
];

const LAYER_TARGETS: Record<MusicMode, Record<LayerName, number>> = {
  title: { pad: 0.8, bass: 0.32, arp: 0.6, drum: 0.0, lead: 0.0 },
  run: { pad: 0.72, bass: 1.0, arp: 0.9, drum: 1.0, lead: 1.0 },
  finish: { pad: 0.95, bass: 0.9, arp: 1.05, drum: 0.92, lead: 1.15 },
  paused: { pad: 0.72, bass: 1.0, arp: 0.9, drum: 1.0, lead: 1.0 },
};

function midiToFreq(m: number): number {
  return 440 * Math.pow(2, (m - 69) / 12);
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0));
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private compressor!: DynamicsCompressorNode;
  private analyser!: AnalyserNode;
  private musicGain!: GainNode;
  private musicTone!: BiquadFilterNode;
  private sfxBus!: GainNode;
  private duck!: GainNode;
  private layerGates!: Record<LayerName, GainNode>;
  private layerSums!: Record<LayerName, GainNode>;
  private reverbSend!: GainNode;
  private convolver!: ConvolverNode;
  private delaySend!: GainNode;
  private delay!: DelayNode;
  private delayFeedback!: GainNode;
  private noiseBuffer!: AudioBuffer;
  private timer: number | null = null;
  private nextStepTime = 0;
  private stepIndex = 0;
  private unlocked = false;
  private mode: MusicMode = "title";
  private musicVol = 0.72;
  private sfxVol = 0.85;
  private intensity = 0; // 0..2 (sector)
  private resting = false;
  private overdrive = false;
  private analyserBuf: Float32Array<ArrayBuffer> | null = null;

  get isUnlocked(): boolean {
    return this.unlocked;
  }

  get contextState(): string {
    return this.ctx?.state ?? "uninitialized";
  }

  get currentStep(): number {
    return this.stepIndex;
  }

  get currentMode(): MusicMode {
    return this.mode;
  }

  /** Create the graph and start the sequencer. Safe to call from any user gesture. */
  async unlock(): Promise<void> {
    if (this.unlocked) {
      if (this.ctx && this.ctx.state === "suspended") {
        try {
          await this.ctx.resume();
        } catch {
          /* ignore */
        }
      }
      return;
    }
    const Ctor: typeof AudioContext | undefined =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    try {
      this.ctx = new Ctor({ latencyHint: "interactive" });
    } catch {
      return;
    }
    const ctx = this.ctx;
    this.buildGraph(ctx);
    this.unlocked = true;
    if (ctx.state === "suspended") {
      try {
        await ctx.resume();
      } catch {
        /* ignore */
      }
    }
    this.nextStepTime = ctx.currentTime + 0.08;
    this.stepIndex = 0;
    this.timer = window.setInterval(() => this.schedulerTick(), 25);
  }

  async resume(): Promise<void> {
    if (this.ctx && this.ctx.state === "suspended") {
      try {
        await this.ctx.resume();
      } catch {
        /* ignore */
      }
    }
  }

  private buildGraph(ctx: AudioContext): void {
    this.master = ctx.createGain();
    this.master.gain.value = 0.9;

    this.compressor = ctx.createDynamicsCompressor();
    this.compressor.threshold.value = -12;
    this.compressor.knee.value = 14;
    this.compressor.ratio.value = 4;
    this.compressor.attack.value = 0.004;
    this.compressor.release.value = 0.22;

    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 256;
    this.analyser.smoothingTimeConstant = 0.6;

    this.master.connect(this.compressor);
    this.compressor.connect(this.analyser);
    this.analyser.connect(ctx.destination);

    // Music chain
    this.musicGain = ctx.createGain();
    this.musicGain.gain.value = this.musicVol;
    this.musicGain.connect(this.master);
    this.musicTone = ctx.createBiquadFilter();
    this.musicTone.type = "lowpass";
    this.musicTone.frequency.value = 18000;
    this.musicTone.Q.value = 0.4;
    this.musicTone.connect(this.musicGain);

    this.duck = ctx.createGain();
    this.duck.gain.value = 1;
    this.duck.connect(this.musicTone);

    this.layerGates = {} as Record<LayerName, GainNode>;
    this.layerSums = {} as Record<LayerName, GainNode>;
    (["pad", "bass", "arp", "drum", "lead"] as LayerName[]).forEach((name) => {
      const sum = ctx.createGain();
      sum.gain.value = 1;
      const gate = ctx.createGain();
      gate.gain.value = LAYER_TARGETS[this.mode][name];
      if (name === "pad" || name === "bass") {
        sum.connect(gate);
        gate.connect(this.duck);
      } else {
        sum.connect(gate);
        gate.connect(this.musicTone);
      }
      this.layerSums[name] = sum;
      this.layerGates[name] = gate;
    });

    // Reverb (generated impulse response)
    this.convolver = ctx.createConvolver();
    this.convolver.buffer = this.makeImpulse(ctx, 2.1, 2.6);
    const reverbWet = ctx.createGain();
    reverbWet.gain.value = 0.42;
    this.reverbSend = ctx.createGain();
    this.reverbSend.gain.value = 0.5;
    this.reverbSend.connect(this.convolver);
    this.convolver.connect(reverbWet);
    reverbWet.connect(this.musicTone);
    this.layerSums.pad.connect(this.reverbSend);
    this.layerSums.arp.connect(this.reverbSend);
    this.layerSums.lead.connect(this.reverbSend);
    this.layerSums.drum.connect(this.reverbSend);

    // Dotted-eighth feedback delay
    this.delay = ctx.createDelay(1.5);
    this.delay.delayTime.value = STEP_DUR * 3;
    this.delayFeedback = ctx.createGain();
    this.delayFeedback.gain.value = 0.3;
    const delayWet = ctx.createGain();
    delayWet.gain.value = 0.36;
    this.delaySend = ctx.createGain();
    this.delaySend.gain.value = 0.55;
    this.delaySend.connect(this.delay);
    this.delay.connect(this.delayFeedback);
    this.delayFeedback.connect(this.delay);
    this.delay.connect(delayWet);
    delayWet.connect(this.musicTone);
    this.layerSums.arp.connect(this.delaySend);
    this.layerSums.lead.connect(this.delaySend);

    // SFX bus
    this.sfxBus = ctx.createGain();
    this.sfxBus.gain.value = this.sfxVol;
    this.sfxBus.connect(this.master);

    // White noise buffer for drums & SFX
    const len = Math.floor(ctx.sampleRate * 1.2);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    this.noiseBuffer = buf;
    this.analyserBuf = new Float32Array(new ArrayBuffer(this.analyser.fftSize * 4));
  }

  private makeImpulse(ctx: AudioContext, seconds: number, decay: number): AudioBuffer {
    const rate = ctx.sampleRate;
    const len = Math.floor(rate * seconds);
    const impulse = ctx.createBuffer(2, len, rate);
    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        const t = i / len;
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, decay) * (i < rate * 0.012 ? i / (rate * 0.012) : 1);
      }
    }
    return impulse;
  }

  setVolumes(music: number, sfx: number): void {
    this.musicVol = clamp01(music);
    this.sfxVol = clamp01(sfx);
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const mTarget = this.musicVol * (this.mode === "paused" ? 0.55 : 1);
    this.musicGain.gain.cancelScheduledValues(now);
    this.musicGain.gain.setTargetAtTime(mTarget, now, 0.08);
    this.sfxBus.gain.setTargetAtTime(this.sfxVol, now, 0.05);
  }

  setSfxVolumeOnly(sfx: number): void {
    this.sfxVol = clamp01(sfx);
    if (this.ctx) this.sfxBus.gain.setTargetAtTime(this.sfxVol, this.ctx.currentTime, 0.04);
  }

  setMusicVolumeOnly(music: number): void {
    this.musicVol = clamp01(music);
    if (this.ctx) {
      const mTarget = this.musicVol * (this.mode === "paused" ? 0.55 : 1);
      this.musicGain.gain.setTargetAtTime(mTarget, this.ctx.currentTime, 0.06);
    }
  }

  setMusicMode(mode: MusicMode): void {
    this.mode = mode;
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.applyLayerTargets(0.09);
    const cut = mode === "paused" ? 650 : this.overdrive ? 20000 : this.resting ? 3600 : 18000;
    this.musicTone.frequency.setTargetAtTime(cut, now, 0.14);
    this.musicGain.gain.setTargetAtTime(this.musicVol * (mode === "paused" ? 0.5 : 1), now, 0.1);
    if (mode === "paused") {
      // Mute SFX tails less abruptly
      this.sfxBus.gain.setTargetAtTime(this.sfxVol * 0.6, now, 0.1);
    } else {
      this.sfxBus.gain.setTargetAtTime(this.sfxVol, now, 0.05);
    }
  }

  /** Tension & Release: calmer music through rest stretches (drums/lead duck, low-pass closes). */
  setRest(rest: boolean): void {
    if (this.resting === rest) return;
    this.resting = rest;
    if (!this.ctx) return;
    this.applyLayerTargets(0.22);
    if (this.mode === "run" || this.mode === "finish") {
      const cut = this.overdrive ? 20000 : rest ? 3600 : 18000;
      this.musicTone.frequency.setTargetAtTime(cut, this.ctx.currentTime, 0.25);
    }
  }

  /** The Power Spike: brighter, fuller score while Overdrive is active. */
  setOverdrive(on: boolean): void {
    if (this.overdrive === on) return;
    this.overdrive = on;
    if (!this.ctx) return;
    this.applyLayerTargets(0.1);
    if (this.mode === "run" || this.mode === "finish") {
      const cut = on ? 20000 : this.resting ? 3600 : 18000;
      this.musicTone.frequency.setTargetAtTime(cut, this.ctx.currentTime, 0.16);
    }
  }

  private applyLayerTargets(smooth: number): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const base = LAYER_TARGETS[this.mode];
    const targets: Record<LayerName, number> = { ...base };
    const active = this.mode === "run" || this.mode === "finish" || this.mode === "title";
    if (active && this.resting && !this.overdrive) {
      targets.drum *= 0.18;
      targets.lead *= 0.28;
      targets.arp *= 0.62;
      targets.bass *= 0.8;
      targets.pad *= 1.05;
    }
    if (active && this.overdrive) {
      targets.lead = Math.min(1.5, Math.max(base.lead, 0.6) * 1.35);
      targets.arp = Math.min(1.4, base.arp * 1.25);
      targets.bass = Math.min(1.2, base.bass * 1.12);
      targets.drum = Math.min(1.15, base.drum * 1.08);
    }
    (Object.keys(targets) as LayerName[]).forEach((name) => {
      this.layerGates[name].gain.setTargetAtTime(targets[name], now, smooth);
    });
  }

  setIntensity(sector: number): void {
    this.intensity = Math.max(0, Math.min(2, sector));
  }

  /** RMS output level of the master chain (0..~1) — also used by automated audio checks. */
  getOutputLevel(): number {
    if (!this.ctx || !this.analyserBuf) return 0;
    this.analyser.getFloatTimeDomainData(this.analyserBuf);
    let sum = 0;
    for (let i = 0; i < this.analyserBuf.length; i++) sum += this.analyserBuf[i] * this.analyserBuf[i];
    return Math.sqrt(sum / this.analyserBuf.length);
  }

  /* ------------------------------------------------------------ SEQUENCER -- */

  private schedulerTick(): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== "running") return;
    const now = ctx.currentTime;
    if (this.nextStepTime < now - 0.25) this.nextStepTime = now + 0.05;
    while (this.nextStepTime < now + 0.13) {
      this.scheduleStep(this.stepIndex, this.nextStepTime);
      this.stepIndex = (this.stepIndex + 1) % TOTAL_STEPS;
      this.nextStepTime += STEP_DUR;
    }
  }

  private scheduleStep(step: number, t: number): void {
    const bar = Math.floor(step / STEPS_PER_BAR);
    const s = step % STEPS_PER_BAR;
    const chord = CHORDS[bar];

    // Pad: once at the start of each bar.
    if (s === 0) this.schedulePad(chord, t, STEP_DUR * STEPS_PER_BAR);

    // Bass: rolling 16th-note pulse.
    const bassOff = BASS_PATTERN[s];
    if (bassOff !== null) {
      this.scheduleBass(midiToFreq(chord.root + bassOff + 12), t, s === 0 || s === 8 ? 0.24 : 0.16);
    }

    // Arp: 16th-note pluck through chord tones + upper extensions.
    const arpSet = [chord.notes[0] + 12, chord.notes[1] + 12, chord.notes[2] + 12, chord.notes[0] + 24, chord.notes[1] + 24, chord.notes[2] + 24];
    const arpNote = arpSet[ARP_PATTERN[s] % arpSet.length];
    this.scheduleArp(arpNote, t, s % 4 === 0 ? 0.2 : 0.14);

    // Drums: four-on-the-floor, snare 2 & 4, hats for motion.
    if (s === 0 || s === 4 || s === 8 || s === 12) this.scheduleKick(t);
    if (s === 4 || s === 12) this.scheduleSnare(t);
    if (s % 4 === 2) this.scheduleHat(t, true, 0.11);
    else if (s % 2 === 1) this.scheduleHat(t, false, s % 4 === 3 ? 0.09 : 0.055);
    else if (s === 0 || s === 8) this.scheduleHat(t, false, 0.04);
    // Small snare fill at the end of every 8-bar phrase.
    if (bar === 7 && (s === 14 || s === 15)) this.scheduleSnare(t, 0.15);

    // Lead melody.
    const barNotes = LEAD[bar];
    for (const [noteStep, midi, lenSteps] of barNotes) {
      if (noteStep === s) {
        this.scheduleLead(midiToFreq(midi), t, lenSteps * STEP_DUR);
        if (this.intensity >= 1.5) this.scheduleLead(midiToFreq(midi + 12), t, lenSteps * STEP_DUR, 0.32);
      }
    }
  }

  private env(gainNode: GainNode, t: number, attack: number, hold: number, release: number, peak: number): void {
    const g = gainNode.gain;
    g.cancelScheduledValues(t);
    g.setValueAtTime(0.0001, t);
    g.linearRampToValueAtTime(peak, t + attack);
    g.setValueAtTime(peak, t + attack + hold);
    g.exponentialRampToValueAtTime(0.0001, t + attack + hold + release);
  }

  private scheduleKick(t: number): void {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(165, t);
    osc.frequency.exponentialRampToValueAtTime(48, t + 0.12);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.85, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.27);
    osc.connect(g);
    g.connect(this.layerSums.drum);
    osc.start(t);
    osc.stop(t + 0.3);

    // Click transient.
    const click = ctx.createBufferSource();
    click.buffer = this.noiseBuffer;
    const cf = ctx.createBiquadFilter();
    cf.type = "highpass";
    cf.frequency.value = 1800;
    const cg = ctx.createGain();
    cg.gain.setValueAtTime(0.18, t);
    cg.gain.exponentialRampToValueAtTime(0.0001, t + 0.02);
    click.connect(cf);
    cf.connect(cg);
    cg.connect(this.layerSums.drum);
    click.start(t, 0.1, 0.03);

    // Sidechain pump on bass + pad.
    const d = this.duck.gain;
    d.cancelScheduledValues(t);
    d.setValueAtTime(0.36, t);
    d.linearRampToValueAtTime(0.96, t + 0.2);
    d.linearRampToValueAtTime(1.0, t + 0.3);
  }

  private scheduleSnare(t: number, gain = 0.26): void {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const hp = ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 720;
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = 2100;
    bp.Q.value = 0.7;
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.17);
    src.connect(hp);
    hp.connect(bp);
    bp.connect(g);
    g.connect(this.layerSums.drum);
    g.connect(this.reverbSend);
    src.start(t, Math.random() * 0.4, 0.2);

    const tone = ctx.createOscillator();
    tone.type = "triangle";
    tone.frequency.setValueAtTime(210, t);
    tone.frequency.exponentialRampToValueAtTime(150, t + 0.09);
    const tg = ctx.createGain();
    tg.gain.setValueAtTime(gain * 0.7, t);
    tg.gain.exponentialRampToValueAtTime(0.0001, t + 0.11);
    tone.connect(tg);
    tg.connect(this.layerSums.drum);
    tone.start(t);
    tone.stop(t + 0.12);
  }

  private scheduleHat(t: number, open: boolean, gain: number): void {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const hp = ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = open ? 6500 : 8200;
    const g = ctx.createGain();
    const dur = open ? 0.13 : 0.045;
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(hp);
    hp.connect(g);
    g.connect(this.layerSums.drum);
    src.start(t, Math.random() * 0.5, dur + 0.02);
  }

  private scheduleBass(freq: number, t: number, dur: number): void {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(freq, t);
    const sub = ctx.createOscillator();
    sub.type = "square";
    sub.frequency.setValueAtTime(freq * 0.5, t);
    const filt = ctx.createBiquadFilter();
    filt.type = "lowpass";
    filt.Q.value = 5;
    filt.frequency.setValueAtTime(360, t);
    filt.frequency.exponentialRampToValueAtTime(900, t + 0.03);
    filt.frequency.exponentialRampToValueAtTime(260, t + dur + 0.08);
    const g = ctx.createGain();
    this.env(g, t, 0.008, Math.max(0.02, dur * 0.55), 0.1, 0.27);
    const sg = ctx.createGain();
    sg.gain.setValueAtTime(0.18, t);
    sg.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.08);
    osc.connect(filt);
    sub.connect(sg);
    sg.connect(filt);
    filt.connect(g);
    g.connect(this.layerSums.bass);
    osc.start(t);
    sub.start(t);
    osc.stop(t + dur + 0.2);
    sub.stop(t + dur + 0.2);
  }

  private schedulePad(chord: Chord, t: number, dur: number): void {
    const ctx = this.ctx!;
    const bus = ctx.createGain();
    bus.gain.value = 0.085;
    const filt = ctx.createBiquadFilter();
    filt.type = "lowpass";
    filt.Q.value = 1.2;
    filt.frequency.setValueAtTime(680, t);
    filt.frequency.linearRampToValueAtTime(1500, t + dur * 0.55);
    filt.frequency.linearRampToValueAtTime(900, t + dur + 0.3);
    bus.connect(filt);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(1, t + 0.22);
    env.gain.setValueAtTime(1, t + dur - 0.08);
    env.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.32);
    filt.connect(env);
    env.connect(this.layerSums.pad);
    for (const note of [...chord.notes, chord.notes[0] + 12]) {
      for (const detune of [-7, 7]) {
        const osc = ctx.createOscillator();
        osc.type = "sawtooth";
        osc.frequency.value = midiToFreq(note);
        osc.detune.value = detune;
        const og = ctx.createGain();
        og.gain.value = 0.18;
        osc.connect(og);
        og.connect(bus);
        osc.start(t);
        osc.stop(t + dur + 0.4);
      }
    }
  }

  private scheduleArp(midi: number, t: number, gain: number): void {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(midiToFreq(midi), t);
    const osc2 = ctx.createOscillator();
    osc2.type = "square";
    osc2.frequency.setValueAtTime(midiToFreq(midi) * 1.002, t);
    const filt = ctx.createBiquadFilter();
    filt.type = "lowpass";
    filt.Q.value = 2.5;
    filt.frequency.setValueAtTime(2400, t);
    filt.frequency.exponentialRampToValueAtTime(900, t + 0.16);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.19);
    const g2 = ctx.createGain();
    g2.gain.value = 0.35;
    osc.connect(filt);
    osc2.connect(g2);
    g2.connect(filt);
    filt.connect(g);
    g.connect(this.layerSums.arp);
    osc.start(t);
    osc2.start(t);
    osc.stop(t + 0.24);
    osc2.stop(t + 0.24);
  }

  private scheduleLead(freq: number, t: number, dur: number, gain = 0.16): void {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(freq, t);
    const osc2 = ctx.createOscillator();
    osc2.type = "triangle";
    osc2.frequency.setValueAtTime(freq * 1.003, t);
    const filt = ctx.createBiquadFilter();
    filt.type = "lowpass";
    filt.Q.value = 1.4;
    filt.frequency.setValueAtTime(2600, t);
    filt.frequency.exponentialRampToValueAtTime(1500, t + dur);
    const g = ctx.createGain();
    const hold = Math.max(0.03, dur - 0.12);
    this.env(g, t, 0.03, hold, 0.16, gain);
    const vib = ctx.createOscillator();
    vib.frequency.value = 5.2;
    const vibGain = ctx.createGain();
    vibGain.gain.value = 4.5;
    vib.connect(vibGain);
    vibGain.connect(osc.detune);
    vibGain.connect(osc2.detune);
    osc.connect(filt);
    osc2.connect(filt);
    filt.connect(g);
    g.connect(this.layerSums.lead);
    osc.start(t);
    osc2.start(t);
    vib.start(t);
    const end = t + dur + 0.25;
    osc.stop(end);
    osc2.stop(end);
    vib.stop(end);
  }

  /* ------------------------------------------------------------------ SFX -- */

  private now(): number | null {
    if (!this.ctx || !this.unlocked) return null;
    return this.ctx.currentTime + 0.004;
  }

  private sfxTone(freq: number, freqEnd: number, type: OscillatorType, dur: number, gain: number, delay = 0, filterFreq?: number): void {
    const ctx = this.ctx;
    const t0 = this.now();
    if (!ctx || t0 === null) return;
    const t = t0 + delay;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, freq), t);
    if (freqEnd && freqEnd !== freq) osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    let node: AudioNode = osc;
    if (filterFreq) {
      const f = ctx.createBiquadFilter();
      f.type = "lowpass";
      f.frequency.value = filterFreq;
      node.connect(f);
      node = f;
    }
    node.connect(g);
    g.connect(this.sfxBus);
    osc.start(t);
    osc.stop(t + dur + 0.03);
  }

  private sfxNoise(dur: number, gain: number, type: BiquadFilterType, freq: number, q = 1, freqEnd?: number, delay = 0): void {
    const ctx = this.ctx;
    const t0 = this.now();
    if (!ctx || t0 === null) return;
    const t = t0 + delay;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.setValueAtTime(freq, t);
    if (freqEnd) f.frequency.exponentialRampToValueAtTime(Math.max(30, freqEnd), t + dur);
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f);
    f.connect(g);
    g.connect(this.sfxBus);
    src.start(t, Math.random() * 0.5);
    src.stop(t + dur + 0.03);
  }

  uiHover(): void {
    this.sfxTone(880, 1120, "sine", 0.06, 0.028);
  }
  uiClick(): void {
    this.sfxTone(520, 780, "triangle", 0.075, 0.09);
    this.sfxNoise(0.035, 0.04, "highpass", 3000);
  }
  uiBack(): void {
    this.sfxTone(620, 380, "triangle", 0.08, 0.07);
  }

  lane(): void {
    this.sfxNoise(0.07, 0.05, "bandpass", 1700, 1.4, 900);
  }
  jump(double: boolean): void {
    if (!double) {
      this.sfxTone(260, 640, "triangle", 0.14, 0.11);
      this.sfxNoise(0.06, 0.04, "highpass", 2500);
    } else {
      this.sfxTone(520, 1040, "triangle", 0.16, 0.1);
      this.sfxTone(780, 1560, "sine", 0.2, 0.07, 0.03);
      this.sfxNoise(0.1, 0.05, "bandpass", 3200, 1.2, 5200);
    }
  }
  dash(): void {
    this.sfxNoise(0.32, 0.22, "bandpass", 600, 1.1, 3800);
    this.sfxTone(150, 52, "sine", 0.28, 0.25);
    this.sfxTone(420, 980, "sawtooth", 0.18, 0.05, 0.02, 1400);
  }
  dashDenied(): void {
    this.sfxTone(150, 120, "square", 0.07, 0.045, 0, 700);
  }
  land(hard: boolean): void {
    this.sfxTone(96, 46, "sine", 0.14, hard ? 0.2 : 0.1);
    this.sfxNoise(0.08, hard ? 0.09 : 0.04, "lowpass", 500);
  }
  sat(combo: number): void {
    const scale = [74, 77, 79, 81, 84, 86, 89, 91, 93, 96];
    const midi = scale[(Math.max(1, combo) - 1) % scale.length] + (Math.floor((combo - 1) / scale.length) % 2) * 12;
    const f = midiToFreq(midi);
    this.sfxTone(f, f * 1.005, "triangle", 0.13, 0.07);
    this.sfxTone(f * 2, f * 2, "sine", 0.08, 0.025, 0.01);
  }
  nonce(): void {
    const notes = [74, 81, 86, 90, 93];
    notes.forEach((m, i) => this.sfxTone(midiToFreq(m), midiToFreq(m), "triangle", 0.35, 0.11, i * 0.065));
    this.sfxTone(196, 392, "sawtooth", 0.5, 0.06, 0, 1200);
    this.sfxNoise(0.5, 0.06, "highpass", 5200, 0.8, 8800);
    this.sfxTone(70, 42, "sine", 0.35, 0.22);
  }
  boost(): void {
    this.sfxTone(180, 880, "sawtooth", 0.3, 0.07, 0, 1800);
    this.sfxNoise(0.35, 0.12, "bandpass", 900, 1.2, 3600);
  }
  hit(): void {
    this.sfxTone(190, 58, "sawtooth", 0.28, 0.2, 0, 900);
    this.sfxTone(80, 40, "sine", 0.3, 0.32);
    this.sfxNoise(0.22, 0.2, "bandpass", 900, 0.8, 300);
  }
  shatter(kind: "wall" | "barrier"): void {
    const base = kind === "wall" ? 0.9 : 0.7;
    this.sfxNoise(0.25, 0.2, "highpass", 1600, 0.7, 5200);
    this.sfxNoise(0.18, 0.15, "bandpass", 2600, 0.9, 900);
    this.sfxTone(90, 42, "sine", 0.25, 0.3 * base);
    for (let i = 0; i < 4; i++) {
      const f = 1700 + Math.random() * 2600;
      this.sfxTone(f, f * 0.82, "triangle", 0.11, 0.045, 0.015 + i * 0.022);
    }
  }
  split(good: boolean): void {
    if (good) {
      this.sfxTone(880, 880, "triangle", 0.16, 0.06);
      this.sfxTone(1318, 1318, "sine", 0.22, 0.05, 0.07);
    } else {
      this.sfxTone(330, 294, "triangle", 0.18, 0.05);
    }
  }
  respawn(): void {
    this.sfxTone(300, 90, "square", 0.16, 0.08, 0, 1100);
    this.sfxNoise(0.22, 0.12, "bandpass", 2400, 1.1, 600);
    this.sfxTone(320, 640, "triangle", 0.14, 0.07, 0.15);
  }
  countdownTick(final: boolean): void {
    if (final) {
      this.sfxTone(880, 880, "triangle", 0.34, 0.13);
      this.sfxTone(1318, 1318, "sine", 0.4, 0.07, 0.01);
    } else {
      this.sfxTone(440, 440, "triangle", 0.11, 0.08);
    }
  }
  finish(): void {
    // Impact + rising chord + sparkle run.
    this.sfxTone(72, 34, "sine", 0.9, 0.42);
    this.sfxNoise(0.9, 0.2, "lowpass", 3800, 0.6, 300);
    const chord = [50, 57, 62, 66, 69, 74, 78];
    chord.forEach((m, i) => {
      this.sfxTone(midiToFreq(m), midiToFreq(m), "sawtooth", 1.9, 0.065, 0.02 + i * 0.025, 2400);
      this.sfxTone(midiToFreq(m + 12), midiToFreq(m + 12), "triangle", 1.3, 0.035, 0.05 + i * 0.03);
    });
    const run = [74, 77, 81, 86, 89, 93, 98];
    run.forEach((m, i) => this.sfxTone(midiToFreq(m), midiToFreq(m), "triangle", 0.24, 0.075, 0.28 + i * 0.07));
    this.sfxNoise(1.3, 0.06, "highpass", 5200, 0.8, 9000, 0.1);
  }
  fall(): void {
    this.sfxTone(620, 110, "triangle", 0.38, 0.1);
    this.sfxNoise(0.35, 0.08, "lowpass", 2100, 0.8, 200);
  }

  /* ------------------------------------------------ Protocol 21 additions */

  bank(): void {
    // Satisfying "secure the bag" arpeggio.
    const notes = [74, 78, 81, 86, 90];
    notes.forEach((m, i) => this.sfxTone(midiToFreq(m), midiToFreq(m), "triangle", 0.26, 0.085, i * 0.045));
    this.sfxNoise(0.18, 0.05, "highpass", 4200, 0.7, 6800);
    this.sfxTone(130, 110, "sine", 0.2, 0.12);
  }

  potLost(): void {
    this.sfxTone(560, 110, "sawtooth", 0.38, 0.11, 0, 1200);
    this.sfxTone(320, 80, "square", 0.3, 0.06, 0.03, 900);
    this.sfxNoise(0.25, 0.08, "bandpass", 1400, 0.8, 240);
  }

  perfect(): void {
    // Bright three-note flash that cuts through the mix.
    this.sfxTone(midiToFreq(81), midiToFreq(81), "triangle", 0.24, 0.11);
    this.sfxTone(midiToFreq(86), midiToFreq(86), "triangle", 0.26, 0.1, 0.055);
    this.sfxTone(midiToFreq(93), midiToFreq(93), "sine", 0.36, 0.09, 0.11);
    this.sfxNoise(0.2, 0.07, "highpass", 6200, 0.8, 9000);
    this.sfxTone(65, 48, "sine", 0.16, 0.18);
  }

  pulse(): void {
    this.sfxTone(660, 110, "sawtooth", 0.34, 0.14, 0, 2400);
    this.sfxTone(900, 180, "square", 0.2, 0.05, 0.02, 2600);
    this.sfxNoise(0.4, 0.16, "bandpass", 2800, 0.9, 420);
    this.sfxTone(82, 44, "sine", 0.34, 0.26);
  }

  pulseDenied(): void {
    this.sfxTone(180, 150, "square", 0.09, 0.04, 0, 600);
  }

  shieldUp(): void {
    this.sfxTone(260, 880, "sine", 0.3, 0.09);
    this.sfxTone(520, 1760, "triangle", 0.28, 0.045, 0.03);
    this.sfxNoise(0.24, 0.045, "highpass", 5200, 0.7, 7600);
  }

  shieldBreak(): void {
    this.sfxNoise(0.3, 0.17, "highpass", 2400, 0.7, 6200);
    this.sfxTone(900, 240, "triangle", 0.26, 0.12);
    this.sfxTone(90, 46, "sine", 0.3, 0.26);
    for (let i = 0; i < 3; i++) {
      const f = 2100 + i * 640;
      this.sfxTone(f, f * 0.7, "triangle", 0.12, 0.04, 0.02 + i * 0.025);
    }
  }

  chestTick(): void {
    this.sfxTone(520, 600, "triangle", 0.07, 0.075);
    this.sfxTone(780, 880, "triangle", 0.08, 0.06, 0.11);
  }

  chestReveal(jackpot: boolean): void {
    if (jackpot) {
      const run = [74, 78, 81, 86, 90, 93, 98, 102];
      run.forEach((m, i) => this.sfxTone(midiToFreq(m), midiToFreq(m), "triangle", 0.4, 0.12, i * 0.055));
      run.forEach((m, i) => this.sfxTone(midiToFreq(m - 12), midiToFreq(m - 12), "sawtooth", 0.45, 0.05, i * 0.055, 2000));
      this.sfxTone(70, 40, "sine", 0.5, 0.32);
      this.sfxNoise(0.7, 0.09, "highpass", 5600, 0.7, 9200, 0.05);
    } else {
      this.sfxTone(81, 81, "triangle", 0.2, 0.075);
      this.sfxTone(86, 86, "triangle", 0.24, 0.06, 0.08);
      this.sfxTone(78, 78, "sine", 0.12, 0.06, 0.02);
    }
  }

  telegraph(): void {
    // Sonar-style warning: the visual lane strip is paired with this rising ping.
    this.sfxTone(620, 900, "sine", 0.28, 0.055);
    this.sfxTone(620, 900, "triangle", 0.2, 0.035, 0.12);
  }

  spitterStrike(): void {
    this.sfxTone(1200, 260, "sawtooth", 0.22, 0.11, 0, 3200);
    this.sfxNoise(0.28, 0.15, "bandpass", 3200, 0.9, 900);
    this.sfxTone(120, 60, "square", 0.16, 0.08, 0, 800);
  }

  stomp(): void {
    this.sfxTone(190, 64, "sine", 0.16, 0.22);
    this.sfxNoise(0.14, 0.12, "bandpass", 900, 0.8, 300);
    this.sfxTone(980, 1480, "triangle", 0.12, 0.07, 0.02);
  }

  toolOnline(): void {
    const notes = [62, 69, 74, 81, 86];
    notes.forEach((m, i) => this.sfxTone(midiToFreq(m), midiToFreq(m), "sawtooth", 0.3, 0.065, i * 0.06, 2200));
    this.sfxNoise(0.4, 0.06, "bandpass", 2400, 1.0, 6400);
    this.sfxTone(120, 360, "sine", 0.3, 0.12);
  }

  shortcut(): void {
    this.sfxTone(220, 1500, "sawtooth", 0.36, 0.09, 0, 2600);
    this.sfxTone(1200, 260, "triangle", 0.3, 0.06, 0.05);
    this.sfxNoise(0.45, 0.16, "bandpass", 600, 1.0, 5200);
    this.sfxTone(68, 42, "sine", 0.42, 0.26);
  }

  vaultLatch(): void {
    this.sfxNoise(0.16, 0.1, "highpass", 3600, 0.8, 7000);
    this.sfxTone(420, 1280, "sawtooth", 0.18, 0.075, 0, 2200);
    this.sfxTone(88, 52, "sine", 0.2, 0.18);
    this.sfxTone(midiToFreq(86), midiToFreq(86), "triangle", 0.26, 0.08, 0.14);
  }

  chainZap(): void {
    this.sfxNoise(0.12, 0.06, "bandpass", 4200, 1.4, 1600);
    this.sfxTone(1600, 900, "triangle", 0.08, 0.045);
  }

  overdriveStart(): void {
    this.sfxTone(180, 1400, "sawtooth", 0.55, 0.12, 0, 2600);
    this.sfxNoise(0.6, 0.16, "bandpass", 500, 1.0, 6000);
    this.sfxTone(82, 40, "sine", 0.5, 0.3);
    const chord = [62, 69, 74, 81, 86];
    chord.forEach((m, i) => this.sfxTone(midiToFreq(m), midiToFreq(m), "sawtooth", 0.9, 0.05, 0.2 + i * 0.025, 3000));
  }

  overdriveWarning(): void {
    this.sfxTone(1040, 1040, "square", 0.09, 0.07, 0, 2400);
    this.sfxTone(780, 780, "square", 0.12, 0.055, 0.1, 2000);
  }

  overdriveEnd(): void {
    this.sfxTone(720, 180, "triangle", 0.4, 0.1);
    this.sfxNoise(0.3, 0.07, "lowpass", 1800, 0.7, 300);
  }

  zoneStep(): void {
    this.sfxTone(740, 740, "square", 0.11, 0.065, 0, 2200);
    this.sfxTone(740, 740, "square", 0.11, 0.065, 0.16, 2200);
    this.sfxTone(420, 300, "sawtooth", 0.3, 0.05, 0.02, 900);
  }

  zoneWarn(): void {
    this.sfxTone(230, 190, "sawtooth", 0.22, 0.07, 0, 900);
    this.sfxTone(230, 190, "sawtooth", 0.22, 0.06, 0.26, 900);
  }

  draftOpen(): void {
    this.sfxTone(196, 392, "sine", 0.5, 0.1);
    this.sfxTone(midiToFreq(74), midiToFreq(74), "triangle", 0.5, 0.06, 0.04);
    this.sfxTone(midiToFreq(81), midiToFreq(81), "triangle", 0.5, 0.055, 0.1);
    this.sfxTone(midiToFreq(86), midiToFreq(86), "triangle", 0.6, 0.05, 0.16);
    this.sfxNoise(0.5, 0.035, "highpass", 5200, 0.7, 8200, 0.05);
  }

  draftPick(): void {
    this.sfxTone(620, 1240, "triangle", 0.16, 0.1);
    this.sfxTone(midiToFreq(86), midiToFreq(86), "triangle", 0.3, 0.085, 0.08);
    this.sfxNoise(0.22, 0.06, "highpass", 4600, 0.8, 7600);
    this.sfxTone(110, 160, "sine", 0.2, 0.16);
  }

  dispose(): void {
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = null;
    if (this.ctx) {
      try {
        this.ctx.close();
      } catch {
        /* ignore */
      }
    }
    this.ctx = null;
    this.unlocked = false;
  }
}
