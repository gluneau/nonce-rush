# NONCE RUSH

**One block. One nonce. Outrun the chain.**

A cinematic, 45-second 3D WebGL speedrun game inspired by Bitcoin's mempool, mining and block-sealing culture. Built to feel like a premium arcade title, load like a web page, and play properly with your thumbs.

- **Play (web):** https://gluneau.github.io/nonce-rush/
- **Play (local Tailscale preview):** http://100.127.173.49:4173/
- **Dev server:** http://100.127.173.49:5173/

![Nonce Rush title screen](docs/screenshots/desktop-title.png)

> Nonce Rush is an independent, fan-made game inspired by Bitcoin culture. It is not affiliated with Bitcoin Core, the Bitcoin Foundation, or any exchange. In-game "sats" are points only — no real money, crypto, tokens, wallets, or wagering are involved.

---

## What it is

You are the **Block Runner**: a lone courier sprinting down a living chain toward the next **Block Seal** before the target closes. In roughly 45 seconds you must:

- weave through three lanes of a winding neon megastructure,
- jump or double-jump (with a front-flip) over barriers and broken spans,
- **dash** through firewalls for bonus score and a burst of speed,
- collect **three golden Nonces** — one hidden in each sector,
- seal the block before the **43.5 s target** to earn the top grade.

Every run is one deterministic **block** (~1,020 m, three sectors: **MEMPOOL → HASHRATE → GENESIS**). A fall triggers a **REORG** respawn just past the gap and the clock never stops.

| 45-second loop | Details |
| --- | --- |
| **Daily Block** | One globally identical block per UTC day, with five house benchmark rivals to chase. |
| **Free Run** | A fresh random block every run. |
| **Challenge links** | Share results as `?seed=…&autostart=1` links so friends race the exact same chain layout. |
| **Grades** | **S — Genesis Seal** (under target + all 3 nonces), **A — Block Sealed**, **B — Block Confirmed**, **C — Block Accepted**. |
| **Score** | Sats (combo-scaled), dash-shatters, boost pads, nonce bounties and a time bonus. Rank on the ladder is by block time; score and nonces are shown beside it. |

### Screens

| Gameplay | Finish / result |
| --- | --- |
| ![Gameplay](docs/screenshots/desktop-gameplay.png) | ![Result](docs/screenshots/desktop-result.png) |

| Mobile landscape | Mobile portrait |
| --- | --- |
| ![Mobile gameplay](docs/screenshots/mobile-gameplay.png) | ![Mobile portrait gameplay](docs/screenshots/mobile-portrait-gameplay.png) |

More captures are in [`docs/screenshots/`](docs/screenshots/).

---

## Controls

| Action | Keyboard | Gamepad | Touch |
| --- | --- | --- | --- |
| Switch lane | `A` / `D` or `←` / `→` | Left stick / D-pad | ◀ ▶ buttons, or swipe left/right on the play field |
| Jump / Double-jump | `Space`, `W` or `↑` | A / B | **JUMP** button, or swipe up / tap the play field |
| Dash (shatter walls) | `Shift`, `S` or `↓` | X / RB / RT | **DASH** button, or swipe down |
| Pause / back | `Esc` or `P` | Start | Pause button |
| Retry (result screen) | `R` or `Enter` | — | **RUN AGAIN** |
| Start daily from title | `Enter` | — | **START RUN** |
| Fullscreen / mute | `F` / `M` | — | Top-right icons |

Quick taps still produce a satisfying jump (190 ms minimum-hold boost); holding jump goes higher, and a second press in the air double-jumps and flips.

---

## Feature tour

### Title & presentation
- **Live attract-mode title scene**: the real game runs behind the menu with the benchmark autopilot, cycling three cinematic camera shots. It is not a static background.
- Custom **NONCE RUSH** wordmark, emblem, palette and HUD system built for this game — no UI kit, no stock art.
- Live daily briefing card (date, epoch day, target, personal best, ladder #1, block spec).

### Game feel
- Fixed **120 Hz deterministic simulation**, decoupled from render rate, with sub-stepped input draining so inputs never fall between frames.
- Snappy jump physics: variable height, buffered jumps, coyote time, double-jump + somersault, air-dash, landing squash, collision stumble, invulnerability window, REORG respawn.
- **Dash** gives a speed spike, short i-frames, FOV kick, radial blur, chromatic aberration, particles and a shockwave-style flash.
- **Obstacles** (all simulated in track space):
  - **Barriers** — low hazard blocks; jump or dash through.
  - **Firewalls** — tall brick-grid walls that block two lanes; switch lanes or dash to shatter (+220).
  - **Hash sweepers** — red blades sweeping across the lanes.
  - **Gaps** — broken spans with glowing red hazard chevrons; jump or get reorged.
  - **Boost pads** — cyan/orange flowing chevrons; free speed for 1.25 s.
- **Pickups**: 86 sats, three beacons/Nonces, and boost pads are placed procedurally per seed.

### World & art direction
- Fully procedural 3D chain: a curved, banked ribbon road with neon rails, curbs, underside keel, support pylons, warning lips, gates, hoops, holographic ticker boards, hero monoliths and a colossal Genesis block at the finish.
- **Eclipse sun** and deep-space sky rendered with a custom procedural shader (stars, nebula bands, horizon glow, corona rays and lens streak).
- **1,000+ GPU-instanced megastructure cubes** with a bespoke edge-glow/panel-seam shader, scattered in seeded clusters with zero runtime asset downloads.
- **Holographic sector boards** with Bitcoin-native copy: nonce targets, block reward 3.125 BTC, difficulty adjustment, reorg warning, "not your keys, not your coins".

### Rendering pipeline (WebGL2)
- Three.js `WebGLRenderer` → `EffectComposer`
  - `RenderPass` (HDR half-float target with 8-bit fallback on older GPUs)
  - `UnrealBloomPass` with its mip chain internally scaled (55% / 45% / 38% by quality) so bloom costs a fraction of full-res
  - custom **cinema grade** pass: radial chromatic aberration, 5-tap radial speed blur (dash/boost), vignette, impact flash, damage vignette, cool dash tint, subtle film grain
  - `OutputPass` (ACES Filmic tone mapping + sRGB)
  - **FXAA** on high/medium (cheaper and faster than MSAA on integrated GPUs)
- Sky dome drawn after opaque geometry with depth testing so early-z rejects sky pixels hidden behind the world.
- Custom shaders for road, rails, blocks, sky, hazards, pickups, scanners, scarf, wake trail, particles, dust, speed lines and grade.
- Hand-built hero rig: a layered rounded-box / capsule robot with ~60 parts, procedurally animated run cycle, air pose, dash pose, double-jump flip, stumble recoil, victory stance, reactor glow, plasma scarf shader, companion drone, camera-facing wake trail, blob shadow.

### Audio (100% procedural — no audio files)
- **126 BPM dark synthwave score** in D minor built from a Web Audio sequencer: 4-on-the-floor kick with sidechain pumping on pad and bass, snare, hats, rolling 16th-note saw/square bass, detuned saw pads, delayed 16th-note arpeggio, an 8-bar saw/triangle lead melody, and a dotted-eighth feedback delay + generated convolution reverb.
- The score changes across title / run / finish / paused modes (layer gating, low-pass muting on pause, intensity layer in sector 3).
- **Synthesized SFX** for every action: lane whoosh, jump/double-jump, dash, denied dash, land, combo-pitched sat pickups, nonce fanfare, boost, hits, firewall/barrier shatter, split chimes, reorg, respawn, countdown ticks, and a big finish impact/chord/sparkle run.
- Master bus compressor + limiter keeps the mix healthy.
- Live capture QA: 12 s of running gameplay recorded from the master bus at 48 kHz stereo Opus measured **mean −18.1 dB / peak −1.5 dB** with no clipping.

### Modes, persistence & sharing
- **Local ladders** (`localStorage`, no backend): daily ladder merges five deterministic house benchmarks with your runs; "All runs" shows every finished block; seed leaderboards list local runs for shared challenge seeds.
- **Personal bests** per seed; title daily briefing updates after every run.
- **Share result** copies / invokes the native share sheet with a challenge URL containing the exact seed and autostart flag.
- **Settings**: render quality (Auto / Low / Medium / High), music + SFX volume, screen shake, haptics, reduced motion. Quality rebuilds rendering resources without restarting a paused run.
- **Adaptive quality**: Auto starts at the best profile for the device (desktop high, touch medium, low on constrained devices) and steps down one level if average frame rate stays below 46 fps during play.

### Mobile
- True touch controls with multi-touch pointer capture: lane ◀ ▶, large JUMP, DASH with a live radial fill, plus swipe/tap support on the playfield.
- `data-touch` detection drives layout, hints and onboarding automatically; the HUD rail moves under the timer and the touch deck sits inside `env(safe-area-inset-*)`.
- Both **landscape (844×390)** and **portrait (390×844)** layouts are covered by automated tests and screenshots; the title screen, HUD, pause, settings, how-to-play, and result screen all adapt.
- Portrait mode compacts the HUD into a utility row, centred timer, and top progress rail; result screen scrolls as a single column; modals and title allow native vertical panning.
- WebAudio unlocks on first gesture; iOS prefixed audio, `-webkit-backdrop-filter`, `100dvh`, and touch-action edge cases handled.

### Accessibility & guardrails
- Full keyboard navigation, focus-visible rings, `aria-label`s, live regions for countdown/toasts, modal dialog roles.
- Reduced-motion mode (in-app and `prefers-reduced-motion`) removes camera shake, cuts post blur/aberration, and disables UI animations.
- Independent fan project; no real-money mechanics, tokens, wallets, or play-to-earn.

---

## Performance

Measured on this machine with headless Chromium using the real GPU path (`ANGLE OpenGL`, **Intel UHD Graphics 630**, 16 logical cores, no SwiftShader), 5-second rAF cadence windows after warm-up:

| Profile | Desktop 1440×900 | Mobile viewport 844×390 @ DPR 2 |
| --- | --- | --- |
| **High** | ~52.6 fps (p95 frame 33.3 ms) | ~60 fps (DPR capped 2, FXAA, 980 blocks) |
| **Medium** | ~55.5 fps (p95 33.3 ms) | ~60 fps (DPR capped 1.5, FXAA, 640 blocks) |
| **Low** | ~60.1 fps (p95 16.7 ms) | ~60 fps (DPR capped 1, 330 blocks) |

Earlier pre-optimization builds scored ~20 fps high / ~35 fps medium on the same machine. The wins came from:
1. dropping MSAA for FXAA,
2. scaling UnrealBloomPass's internal mip chain to 38–55% of the canvas,
3. drawing the sky after opaque geometry with early-z depth rejection,
4. trimming instance/particle counts and keeping draw-call overhead low.

Quality presets:
- **High** — DPR cap 2, FXAA, bloom 0.40 @ 0.55 scale, 980 blocks, 720 dust motes, 2 star layers, speed lines, 48 sprite budget.
- **Medium** — DPR cap 1.5, FXAA, bloom 0.36 @ 0.45 scale, 640 blocks, 360 dust, 1 star layer.
- **Low** — DPR cap 1, no FXAA, bloom 0.32 @ 0.38 scale, 330 blocks, 160 dust.

Initial payload: ~748 KB JS (~195 KB gzip), ~53 KB CSS (~11 KB gzip), three self-hosted WOFF2 fonts (~103 KB total) plus the social card/icons. No runtime network calls after load.

---

## Verification

### Unit tests — 52 passing (4 files)
```bash
pnpm test
```
- **Track generation** (250 seeded blocks): determinism, daily seed identity, three clean nonce pockets, gaps 5.4–9.2 m and spaced apart, never a triple firewall gate, at least one open lane at every metre, parameter bounds, sane targets.
- **Simulation**: start ramp, lane edges, full vs tapped jump height, double jump, dash-shatter scoring, wall/barrier stumble + invulnerability, sweeper hit, dash cooldown/denial, gap fall + respawn + reorg, clean gap clear, sat combo scoring, non-collection of raised sats, nonce scoring, boost, interpolated splits + frozen finish state, determinism, and a 70-second random-input fuzz for NaN safety.
- **Autopilot completability**: 150 diverse blocks finished with **zero falls** (`avg 41.44 s`, min 40.93 s, max 41.77 s); **240/240 nonces** collected across 80 blocks; target beaten **40/40** (avg −1.98 s); works at 30, 60 and 120 Hz; title showcase and daily blocks complete.
- **Storage + formatting**: time/delta formatting, grade thresholds, seed label sanitisation, settings clamping, deterministic benchmark generation, merged daily ladder ranking, challenge blocks without benchmarks, all-time ordering, corrupted-storage recovery.

### Browser E2E — 14 passing (desktop + mobile landscape + mobile portrait)
```bash
pnpm exec playwright test
```
- **Desktop (9 tests)**: title screen + live attract mode; how-to-play modal + Escape; settings apply/persist/rebuild quality; leaderboard modal + tabs; full lifecycle (countdown, audio output, keyboard lane/jump/dash, pause freeze, settings inside pause, resume, restart, finish cinematic, result fields, ladder, clipboard share with seed URL, result ladder, `R` retry, quit to title with PB/rank updated); **full 45-second real-time run driven through the live render loop by the benchmark autopilot**; challenge link autostart; free-run random seed; high-quality screenshot pass.
- **Mobile landscape (4 tests)**: touch detection + layout fit; real run via on-screen buttons for lane/jump/dash; pause + how-to + settings sheets; finish → compact result fits 844×390 → share → Run Again.
- **Mobile portrait (1 test)**: 390×844 title fit, run with touch jump, result panel fit, no console errors.

Every E2E test fails on any unexpected `pageerror` or `console.error`.

### Audio QA
- Live 12 s capture via `tools/audio-probe.mjs` → 11.88 s, stereo 48 kHz Opus, 183 kb/s, mean −18.1 dB, peak −1.5 dB.
- Automated checks inside the lifecycle tests verify the AudioContext is `running`, the sequencer step advances, and master RMS is non-zero.

### Real-time play evidence
- `tools/capture.mjs` drives a full unattended run through the actual game loop: title → countdown → running → live autopilot across all three sectors → finish → result, collecting all three Nonces and logging no console errors.
- Screenshots from automated runs live in [`docs/screenshots/`](docs/screenshots/).

---

## Local development

Requirements: Node 22+ and pnpm (lockfile v9).

```bash
pnpm install
pnpm dev            # http://localhost:5173 (also binds 0.0.0.0 for Tailscale)
pnpm build          # production build in dist/
pnpm preview        # preview production build
pnpm typecheck      # strict TypeScript, no emit
pnpm test           # Vitest simulation/track/storage suite
pnpm exec playwright test   # desktop + mobile E2E (starts/reuses dev server)
```

Useful test/debug parameters (only active with `?debug=1`):
- `?debug=1&seed=NR-FRIEND-77&autostart=1` — auto-start a shared challenge block.
- `?debug=1&quality=…` is persisted via localStorage; debug-only overrides `msaa`, `bloom`, `blocks`, `dust`, `dpr` are supported for profiling (e.g. `tools/perf.mjs`).

Dev tools (`tools/`, not shipped):
- `tools/perf.mjs <quality> <w> <h> <desktop|mobile> [sec]` — real rAF frame cadence on a live autopilot run.
- `tools/capture.mjs <prefix> <w> <h> <desktop|mobile> <quality>` — full-run screenshot capture.
- `tools/audio-probe.mjs` — record and measure the live audio mix.
- `tools/states.mjs`, `tools/modals.mjs`, `tools/og.mjs`, `tools/shot.mjs` — state/modal/social-card capture helpers.

---

## Architecture

```
index.html                Static shell + icon sprite + all accessible DOM UI
src/main.ts               Bootstrap + friendly WebGL failure fallback
src/styles.css            Full design system, responsive + touch layouts
src/game/
  config.ts               Palette, quality profiles, device detection
  rng.ts                  Mulberry32 PRNG + helpers (no Math.random in generation)
  format.ts               Time/delta/grade/seed formatting
  track.ts                Pure deterministic track + path generation
  sim.ts                  Pure fixed-step run simulation (movement, hazards, splits, finish)
  autopilot.ts            Benchmark driver (tests, attract mode, E2E, perf tooling)
  storage.ts              Settings + run history + ladders + house benchmarks
  input.ts                Keyboard, touch buttons, swipe recognition, gamepad
  audio.ts                Procedural 126 BPM sequencer + full synthesized SFX suite
  ui.ts                   DOM screens, HUD, modals, touch wiring, result rendering
  game.ts                 Orchestrator: state machine, fixed-step loop, events, quality, share
  render/
    frame.ts              Track-space → world transforms
    camera.ts             Title shots, countdown→chase blend, chase, finish orbit, shake
    world.ts              Sky, road, rails, curbs, gates, hoops, megablocks, monuments, signs
    props.ts              Instanced pickups, nonces, boosts, barriers, firewalls, sweepers
    player.ts             Hero rig, procedural animation, scarf, drone, shadow, wake trail
    fx.ts                 Pooled additive particles, dust field, camera-space speed lines
    postfx.ts             Composer chain: bloom, cinema grade, output, FXAA
tests/                    Vitest pure-logic tests
e2e/                      Playwright desktop + mobile tests
tools/                    Capture/perf/audio helper scripts
docs/screenshots/         Captured evidence (desktop, mobile, portrait)
```

The separation is deliberate: **`track.ts` + `sim.ts` import no Three.js**. The renderer, the autopilot, the unit tests and the E2E suite all consume the same deterministic simulation, so a run verified headlessly is the same run the player gets in the browser.

---

## Deployment

- Production is deployed from pushed commits on `main` via GitHub Actions (`.github/workflows/deploy.yml`) to GitHub Pages.
- Build uses Vite with `base: "./"`, so every asset, font and icon works from the `/nonce-rush/` subpath.
- `dist/` is git-ignored and produced only in CI / locally by `pnpm build`.
- If Pages ever needs a manual fallback, upload `dist/` from a pushed commit.

---

## Credits & licences

- Game design, code, procedural art direction, audio synthesis: built for this project.
- Fonts self-hosted from Google Fonts (SIL Open Font License 1.1): **Unbounded** (Google Fonts / NaN), **Space Grotesk** (Florian Karsten), **JetBrains Mono** (JetBrains).
- Built with [Three.js](https://threejs.org/) (MIT), [Vite](https://vite.dev/), [Vitest](https://vitest.dev/), and [Playwright](https://playwright.dev/).
- All visuals, textures, labels, icons and sounds are generated at runtime or authored inline in this repository. No external art, music or stock assets.

*Nonce Rush — Protocol 21. Not financial advice. Definitely not your keys.*
