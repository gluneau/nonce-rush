# NONCE RUSH

**One block. One nonce. Outrun the chain.**

A cinematic, ~45-second 3D WebGL roguelite speedrun inspired by Bitcoin's mempool, mining and block-sealing culture. Built to feel like a premium arcade title, load like a web page, and play properly with your thumbs.

**Protocol 21** is the current build: every one of the 20 game-design systems below is implemented in the live game, not just described.

- **Play (web):** https://gluneau.github.io/nonce-rush/
- **Play (local Tailscale preview):** http://100.127.173.49:4173/
- **Dev server:** http://100.127.173.49:5173/

![Nonce Rush title screen](docs/screenshots/desktop-title.png)

> Nonce Rush is an independent, fan-made game inspired by Bitcoin culture. It is not affiliated with Bitcoin Core, the Bitcoin Foundation, or any exchange. In-game "sats", "pot" and "Ion" are points only — no real money, crypto, tokens, wallets, purchases or wagering are involved.

---

## What it is

You are the **Block Runner**: a lone courier sprinting down a living chain toward the next **Block Seal** before the target closes. In roughly 45 seconds you must:

- weave through three lanes of a winding neon megastructure across **MEMPOOL → HASHRATE → GENESIS**,
- jump, double-jump (with a front-flip) and **dash** through firewalls,
- decide when to **bank** your unconfirmed pot before a hit wipes it,
- earn and spend a single **Ion** bar on a **Shield** or a **Pulse**,
- read **telegraphed** enemy attacks and counter **three enemy classes** with the right verb,
- **draft one of three Protocol cards** at each sector seal and build **synergies**,
- grab the rare **Overdrive** core, latch the three **Ion Vaults**, find the **Hidden Sidechain**,
- collect **three golden Nonces** and **seal the block** before the 43.5 s target.

Every run is one deterministic **block** (~1,020 m). A fall triggers a **REORG** respawn just past the gap and the clock never stops.

| 45-second loop | Details |
| --- | --- |
| **Daily Block** | One globally identical block per UTC day, with five house benchmark rivals to chase. |
| **Free Run** | A fresh random block every run. |
| **Challenge links** | Share results as `?seed=…&autostart=1` links so friends race the exact same chain layout. |
| **Grades** | **S — Genesis Seal** (under target + all 3 nonces), **A — Block Sealed**, **B — Block Confirmed**, **C — Block Accepted**. |
| **Score** | Your **banked pot** (plus any finish bonus). Everything you collect — sats, fees, nonces, vaults, chests, shatters, perfects, shortcut — lands in the unconfirmed pot, scaled by Sync and Overdrive; manual banking secures it, hazards wipe it. Rank on the ladder is by block time. |
| **Drafts** | Two mid-run stops (Sector 1 and Sector 2 seals) pause the clock and offer one of three Protocol upgrades. |
| **Ghost** | Your personal best is sampled at 20 Hz and replays as a see-through ghost with a live time gap. |

### Screens

| Gameplay (Protocol 21 HUD) | Protocol Draft |
| --- | --- |
| ![Gameplay](docs/screenshots/desktop-gameplay.png) | ![Draft](docs/screenshots/desktop-draft.png) |

| Result with So Close | Finish |
| --- | --- |
| ![Result](docs/screenshots/desktop-result.png) | ![Finish](docs/screenshots/desktop-finish.png) |

| Mobile landscape | Mobile draft | Mobile portrait |
| --- | --- | --- |
| ![Mobile gameplay](docs/screenshots/mobile-gameplay.png) | ![Mobile draft](docs/screenshots/mobile-draft.png) | ![Mobile portrait gameplay](docs/screenshots/mobile-portrait-gameplay.png) |

More captures are in [`docs/screenshots/`](docs/screenshots/).

---

## Protocol 21 — the 20 systems

Every item from the "20 game design tricks" brief is in the playable build:

| # | System | How Nonce Rush implements it |
| --- | --- | --- |
| 1 | **Risk and Reward** | White-gold **high-fee packets** (300 base, ×Sync ≈ 3×+ a sat) hover over barriers, gaps and sweepers or sit behind firewall gates. Safe sat lines run beside them; the glow and placement always show the danger before you commit. |
| 2 | **Press Your Luck** | Every pickup feeds the **UNCONFIRMED pot**. Press **B / BANK** any time to lock it into your banked score. Any hit or fall wipes the unconfirmed pot; the closing zone bleeds it. The Block Seal auto-banks whatever is left (no manual-bank bonus). |
| 3 | **Combo Meter** | **SYNC** is a 2.2 s timer refilled by sats, fees, nonces, vaults, perfects and shatters. Each step raises the global pot multiplier (up to ×2.2 at 30 Sync); sat pickup pitch rises with the streak and expiry fires a "SYNC DROPPED" warning. Desktop meter, touch-deck meter and HUD text all track it live. |
| 4 | **Perfect Timing** | **Perfect Vault** for crossing a barrier at jump apex (≥ 2.05 m, ~100 ms window) and **Perfect Dash** for starting a dash within 120 ms of impact. Both pay **×3 base**, extra Ion and Sync, with a white-gold burst and a dedicated rising SFX. Normal jumps and dashes still work. |
| 5 | **Pick One of Three** | At the Sector 1 and Sector 2 seals the simulation stops, the run clock freezes and three deterministic **Protocol** cards are dealt (never three of the same primary tag, owned perks excluded). Pick with click / tap / `1` `2` `3` / `Enter`; the perk permanently changes the run. |
| 6 | **Synergy** | Nine perks carry eight tags (`AIR SPEED RISK LOOT CHAIN SAFE BANK SKILL`) and seven named synergies: **Apex Loop, Afterburner, Max Extract, Golden Pull, Hash Storm, Escrow, Feedback Loop**. Cards preview the synergy, an owned partner flips it to active, and completion is announced with its own sound. |
| 7 | **Hard Counters** | A clear RPS loop with readable shapes and colours: **Bulwark** (red square, Heavy) bounces Dash and jumps → break it with **Pulse** (Ranged); **Spitter** (teal diamond, Ranged) fires lane beams → close in with **Dash** (Fast); **Zipper** (lime arrow, Fast) rushes at you and phases past Dash → **jump** (Heavy) to stomp it. Every block's three mixed groups rotate through all three pairings and always leave one lane free. |
| 8 | **One Resource, Two Uses** | A single **ION** bar (0–100, starts at 25; +5 per sat, more for perfects, nonces, vaults, chests and the tool unlock). **50 Ion** buys **Cold Shield** (absorbs one hazard or gap and preserves the pot) **or** **Ion Pulse** (ranged shatter + a 42 m latch on every vault). Regular play rarely funds both back-to-back. |
| 9 | **Telegraphed Danger** | Spitters give a 0.62 s wind-up — teal halo, pulsing lane ribbon, rising sonar ping and a lane callout — then a 0.14 s lane beam strike, followed by a 0.85 s recovery opening. |
| 10 | **The Power Spike** | A rare **Overdrive core** sits in a calm Genesis breather. For **10 s** you are unstoppable: contact shatters every hazard and enemy, pot gains are **×2**, speed is +8%, Sync is frozen and the score opens up. The last 3 s flash a warning banner with 3-2-1 audio ticks. |
| 11 | **The Comeback** | Falling behind the target pace builds a tailwind over 3 s of deficit: up to **+8% speed, +25% pot gains, +30% boost duration**, fading smoothly as you catch up. It helps; it never guarantees the win. |
| 12 | **The Closing Space** | From 860 m the safe corridor shrinks in **five announced steps** (8.4 m → 6.5 m → 4.6 m → 3.1 m → 1.8 m) with glowing force-field walls, threshold bars, zone-step audio and HUD zone counter. Outside the safe corridor drains the unconfirmed pot (22–39%/s); banked score stays safe. |
| 13 | **So Close** | The result screen plots **YOU** against **TARGET** and your previous **PB** (or "—") on one bar with target/best/you markers, a kicker ("SO CLOSE", "NEW PB · SO CLOSE", "TARGET CLEARED · NEW PB"…) and the exact gap ("+0.184s off target · +0.412s off PB"). **RUN AGAIN** sits directly beneath it. |
| 14 | **Instant Retry** | **RUN AGAIN**, **R** or **Enter** on the result (and Restart in pause) restarts the same block immediately: no countdown, no reload, clean sim/HUD/ghost/draft/toast reset. E2E asserts the screen is live in under one second and the run is at time < 1 s. |
| 15 | **The Surprise Reward** | Six gold "?" chests per block: common **+120 pot / +12 Ion** (×Sync), rare **5% jackpot** for **+1,200 pot / +50 Ion / +1.5 s boost** with a bright fanfare and jackpot pop. A persistent **pity timer guarantees a jackpot by the 30th chest**. The 0.56 s spin → short reveal is non-blocking and never monetised. |
| 16 | **Race Your Ghost** | Your personal best is sampled at **20 Hz** (`t, s, x, y`) and stored per seed. On the next run a see-through spectral **GhostRig** replays it while the HUD shows **AHEAD / BEHIND** live time gap and a ghost diamond on the progress bar. With no PB yet, a gold **Pacer** runs the target pace. |
| 17 | **The Hidden Shortcut** | In Sector 2, a cyan/gold ring floats 5 m above a boost pad. A double jump through it (y ≥ 2.75 m) warps you **104–160 m ahead** (10–16% of the chain; today's Daily = 122.6 m) with +500 pot, +15 Ion and +2 Sync, a camera snap and a warp flare. A glint hint only appears as the pad approaches. |
| 18 | **Tension and Release** | **BREATHE** rests (26–30 m, no hazards) cut drums and lead, close the music low-pass, switch the HUD phase label to cyan BREATHE and keep the pad/bass breathing; **SURGE** brings the full score back. Genesis is the hardest stretch: mixed counters, Overdrive and the Closing Space. |
| 19 | **Tools That Open the World** | Three locked **Ion Vaults** hang in the Genesis approach. At the Sector 2→3 gate the **Ion Latch** comes online (+50 Ion, Pulse unlocked): it latches all three vaults from any lane within 42 m (+350 base each) and works everywhere as the Ranged counter to Bulwarks and a ranged shatter for obstacles. No keys, one new verb. |
| 20 | **Systems That Collide** | Pot, Sync, Ion, Overdrive, perks, shields, zone and enemies share one rule set: Overdrive multiplies/absorbs everything (including Bulwarks and Spitters), Escrow turns a Shield break into a bank, Golden Pull vacuums sats on fee pickup, Hash Storm/Feedback Loop chain sats, Shield can break a Bulwark, zone drains only unconfirmed pot, and Pulse clears both the obstacle and the vault behind it. Emergent combinations are left in. |

---

## Controls

| Action | Keyboard | Gamepad | Touch |
| --- | --- | --- | --- |
| Switch lane | `A` / `D` or `←` / `→` | Left stick / D-pad | ◀ ▶ buttons, or swipe left/right on the play field |
| Jump / Double-jump | `Space`, `W` or `↑` | A / B | **JUMP** button, or swipe up / tap the play field |
| Dash (Fast — breaks Spitters & firewalls) | `Shift`, `S` or `↓` | X / RB / RT | **DASH** button, or swipe down |
| **Bank** unconfirmed pot | `B` | — | **BANK** in the action deck |
| **Ion Pulse** (Ranged) | `E` | — | **PULSE** |
| **Cold Shield** | `Q` | — | **SHIELD** |
| Draft pick | `1` `2` `3` or `Enter` | — | tap a card |
| Pause / back | `Esc` or `P` | Start | Pause button |
| **Instant Retry** | `R` or `Enter` (result screen) | — | **RUN AGAIN** |
| Start daily from title | `Enter` | — | **START RUN** |
| Fullscreen / mute | `F` / `M` | — | Top-right icons |

Quick taps still produce a satisfying jump (190 ms minimum-hold boost); holding jump goes higher, and a second press in the air double-jumps and flips. Desktop HUD protocol buttons are also clickable; on phones, BANK / PULSE / SHIELD live in the bottom action deck beside POT, ION and SYNC.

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
- **Protocol 21 systems** in the sim, HUD and renderer: unconfirmed pot / bank, Sync meter, Perfect Vault & Perfect Dash windows, draft perks & synergies, Ion bar with Shield/Pulse, counter-enemy state machines, telegraphed Spitter beams, Zipper rush, Overdrive power spike, Comeback tailwind, five-step Closing Space, chests with pity, 20 Hz ghost, double-jump Sidechain warp, BREATHE rests, Ion Latch / Vaults and So Close results.
- **Obstacles & pickups** (all simulated in track space):
  - **Barriers** — low blocks; jump for a Perfect Vault or dash through.
  - **Firewalls** — tall brick-grid walls; switch lanes or dash/pulse to shatter (+220).
  - **Hash sweepers** — red blades sweeping across the lanes.
  - **Gaps** — broken spans with glowing red hazard chevrons; jump or get reorged, or let Shield lift you out.
  - **Boost pads** — cyan/orange flowing chevrons; free speed for 1.25 s (longer with Comeback).
  - **Sats, high-fee prisms, three Nonces, six chests, three Ion Vaults, Overdrive core, Sidechain ring** — all procedurally placed per seed.
  - **Bulwarks, Spitters, Zippers** — three readable counter-enemy silhouettes in mixed RPS groups.

### World & art direction
- Fully procedural 3D chain: a curved, banked ribbon road with neon rails, curbs, underside keel, support pylons, warning lips, gates, hoops, holographic ticker boards, hero monoliths and a colossal Genesis block at the finish.
- **Eclipse sun** and deep-space sky rendered with a custom procedural shader (stars, nebula bands, horizon glow, corona rays and lens streak).
- **1,000+ GPU-instanced megastructure cubes** with a bespoke edge-glow/panel-seam shader, scattered in seeded clusters with zero runtime asset downloads.
- **Holographic sector boards** with Bitcoin-native copy: nonce targets, block reward 3.125 BTC, difficulty adjustment, reorg warning, "not your keys, not your coins".
- Protocol 21 props: gold treasure chests with billboarded "?" marks, caged Ion Vaults (dim teal locked → gold/cyan online), molten Bulwark plates, hovering Spitter eyes with halos and lane warning ribbons, lime arrow Zippers, the gold/cyan Overdrive core, the Sidechain ring, translucent force-field zone walls with threshold bars, and a see-through spectral GhostRig.

### Rendering pipeline (WebGL2)
- Three.js `WebGLRenderer` → `EffectComposer`
  - `RenderPass` (HDR half-float target with 8-bit fallback on older GPUs)
  - `UnrealBloomPass` with its mip chain internally scaled (55% / 45% / 38% by quality) so bloom costs a fraction of full-res
  - custom **cinema grade** pass: radial chromatic aberration, 5-tap radial speed blur (dash/boost), vignette, impact flash, damage vignette, cool dash tint, subtle film grain
  - `OutputPass` (ACES Filmic tone mapping + sRGB)
  - **FXAA** on high/medium (cheaper and faster than MSAA on integrated GPUs)
- Sky dome drawn after opaque geometry with depth testing so early-z rejects sky pixels hidden behind the world.
- Custom shaders for road, rails, blocks, sky, hazards, pickups, scanners, zone force-fields, Spitter lane telegraphs, Bulwark plates, scarf, wake trail, particles, dust, speed lines and grade.
- Hand-built hero rig: a layered rounded-box / capsule robot with ~60 parts, procedurally animated run cycle, air pose, dash pose, double-jump flip, stumble recoil, victory stance, reactor glow, plasma scarf shader, companion drone, camera-facing wake trail, blob shadow.
- Perf guardrails for the new systems: zone walls and new prop groups are distance-culled outside fog range, the ghost rig is hidden until the run starts, HUD DOM writes are change-cached and always-on HUD chrome avoids compositor backdrop blurs.

### Audio (100% procedural — no audio files)
- **126 BPM dark synthwave score** in D minor built from a Web Audio sequencer: 4-on-the-floor kick with sidechain pumping on pad and bass, snare, hats, rolling 16th-note saw/square bass, detuned saw pads, delayed 16th-note arpeggio, an 8-bar saw/triangle lead melody, and a dotted-eighth feedback delay + generated convolution reverb.
- The score changes across title / run / finish / paused modes (layer gating, low-pass muting on pause, intensity layer in sector 3). **BREATHE** rests duck drums/lead, close the low-pass and lift pad/bass; **Overdrive** opens the filter and pushes lead/arp/bass/drums.
- **Synthesized SFX** for every action: lane whoosh, jump/double-jump, dash, denied dash, land, combo-pitched sat pickups, nonce fanfare, boost, hits, firewall/barrier shatter, split chimes, reorg, respawn, countdown ticks, finish, plus Protocol 21 cues: bank arpeggio, pot-lost, Perfect flash, Pulse boom, denied, Shield up/break, chest spin/reveal/jackpot, Spitter ping/strike, Zipper stomp, Ion Latch online, Sidechain warp, Vault latch, chain zap, Overdrive start/warning/end, zone step/warn, draft open/pick.
- Master bus compressor + limiter keeps the mix healthy.
- Live capture QA: ~12 s of running gameplay recorded from the master bus at 48 kHz stereo Opus measured **mean −18.5 dB / peak −1.7 dB** with no clipping.

### Modes, persistence & sharing
- **Local ladders** (`localStorage`, no backend): daily ladder merges five deterministic house benchmarks with your runs; "All runs" shows every finished block; seed leaderboards list local runs for shared challenge seeds.
- **Personal bests** per seed; title daily briefing updates after every run.
- **PB ghosts** per seed (20 Hz samples, last 24 seeds kept); a PB run automatically replaces the ghost.
- **Chest pity** persisted across runs (guaranteed jackpot by the 30th chest).
- **Share result** copies / invokes the native share sheet with a challenge URL containing the exact seed and autostart flag.
- **Settings**: render quality (Auto / Low / Medium / High), music + SFX volume, screen shake, haptics, reduced motion. Quality rebuilds rendering resources without restarting a paused run.
- **Adaptive quality**: Auto starts at the best profile for the device (desktop high, touch medium, low on constrained devices) and steps down one level if average frame rate stays below 46 fps during play.

### Mobile
- True touch controls with multi-touch pointer capture: lane ◀ ▶, large JUMP, DASH with a live radial fill, plus swipe/tap support on the playfield.
- **Protocol action deck**: POT (unconfirmed), **BANK**, **PULSE**, **SHIELD**, ION bar and a compact **SYNC**/BREATHE meter live in the bottom deck between the steering and jump clusters — above the thumb row in portrait, centre-bottom in landscape.
- **Protocol Draft** adapts to three compact columns in landscape and a vertical card stack in portrait; all cards fit inside 844×390 and 390×844.
- **Overdrive banner**, chest reveal, zone counter and So Close result all fit on phone viewports; long toasts wrap cleanly in portrait.
- `data-touch` detection drives layout, hints and onboarding automatically; the HUD rail moves under the timer and the touch deck sits inside `env(safe-area-inset-*)`.
- Both **landscape (844×390)** and **portrait (390×844)** layouts are covered by automated tests and screenshots; the title screen, HUD, draft, pause, settings, how-to-play, and result screen all adapt.
- Portrait mode compacts the HUD into a utility row, centred timer, and top progress rail; result screen scrolls as a single column; modals and title allow native vertical panning.
- WebAudio unlocks on first gesture; iOS prefixed audio, `-webkit-backdrop-filter`, `100dvh`, and touch-action edge cases handled.

### Accessibility & guardrails
- Full keyboard navigation, focus-visible rings, `aria-label`s, live regions for countdown/toasts/chest reveal, modal dialog roles; draft cards are real buttons with descriptive labels and keyboard shortcuts.
- Reduced-motion mode (in-app and `prefers-reduced-motion`) removes camera shake, cuts post blur/aberration, and disables UI animations (including bank pulse, overdrive warning flash and zone flash).
- Independent fan project; no real-money mechanics, tokens, wallets, loot boxes with purchases, or play-to-earn.

---

## Performance

Measured on this machine with headless Chromium using the real GPU path (`ANGLE OpenGL`, **Intel UHD Graphics 630**, 16 logical cores, no SwiftShader), 6-second rAF cadence windows after warm-up. The host is shared, so figures carry roughly ±4 fps run-to-run noise; the A/B below was measured in the same process back-to-back against the v1 build.

| Profile | Desktop 1440×900 | Mobile viewport 844×390 @ DPR 2 |
| --- | --- | --- |
| **High** | ~52 fps (p95 33.4 ms; v1 A/B 53.7 → 52.0) | ~52 fps* |
| **Medium** | ~52 fps (p95 33.4 ms; v1 A/B 53.5 → 51.7) | ~60 fps† |
| **Low** | ~56–59 fps (p95 16.8–33.3 ms) | ~60 fps† |

\* Mobile high was measured while the shared host was under external load; treat it as a floor rather than a quiet-host number.
† Mobile medium/low measured ~60 fps on the v1 build. During this pass the shared host hit external load averages of 30–95, so those two cells were not re-measured cleanly; the same-process desktop A/B (above) is the controlled comparison and shows the added Protocol 21 content costs ~3%.

Protocol 21 adds a ~3% frame cost versus v1 in same-process A/B. The new content stays cheap because:
1. zone force-field walls render only within 340 m (fog range) — typically 1–2 small groups instead of 25 meshes;
2. chest, vault, enemy, fee, Sidechain and Overdrive props are distance-culled outside ~230–240 m and hidden once collected;
3. always-on HUD chrome (protocol panel, ghost chip, toasts) uses dense fills instead of compositor backdrop blurs, and HUD writes are change-cached;
4. the ghost rig is hidden outside active runs.

Quality presets:
- **High** — DPR cap 2, FXAA, bloom 0.40 @ 0.55 scale, 980 blocks, 720 dust motes, 2 star layers, speed lines, 48 sprite budget.
- **Medium** — DPR cap 1.5, FXAA, bloom 0.36 @ 0.45 scale, 640 blocks, 360 dust, 1 star layer.
- **Low** — DPR cap 1, no FXAA, bloom 0.32 @ 0.38 scale, 330 blocks, 160 dust.

Initial payload: ~827 KB JS (~216 KB gzip), ~76 KB CSS (~15 KB gzip), three self-hosted WOFF2 fonts (~103 KB total) plus the social card/icons. No runtime network calls after load.

---

## Verification

### Unit tests — 77 passing (5 files)
```bash
pnpm test
```
- **Track generation** (250 seeded blocks): determinism, daily seed identity, three clean nonce pockets, gaps 5.4–9.2 m and spaced apart, never a triple firewall gate, at least one open lane at every metre, bounds, sane targets, **all three counter-enemy classes every block with a free lane per group**, and Protocol 21 structures (fee packets, chests, 3 vaults, rests, 5 zone steps, Overdrive core, Sidechain shortcut exit 80–170 m ahead).
- **Simulation core**: start ramp, lane edges, full vs tapped jump height, double jump, dash-shatter scoring, wall/barrier stumble + invulnerability, sweeper hit, dash cooldown/denial, gap fall + respawn + reorg, clean gap clear, sat combo scoring, non-collection of raised sats, nonce scoring, boost, interpolated splits + frozen finish state, determinism, and a 70-second random-input fuzz for NaN safety.
- **Protocol 21 (23 tests)**: Press Your Luck pot/bank/potLost; Sync timer, multiplier, expiry; Perfect Vault + Perfect Dash windows and 3× rewards; high-fee packets; draft offers (200 seeds, unique, mixed tags, deterministic, owned excluded); synergy getters and card labels; Bulwark/Spitter/Zipper RPS counters and Spitter telegraph phases; Ion two-use economy, denials, Shield save and Escrow; tool unlock at 680 (+50 Ion), vault latch from any lane within 42 m; Overdrive 10 s / ×2 gains / contact shatter / 3-2-1 warnings; Comeback fade and gain/speed boost; Closing Space steps and pot drain with banked safety; chest common / jackpot / 30th-chest pity / ~5% rate across 250 blocks; double-jump shortcut vs single jump; BREATHE rest zones; ghost 20 Hz sampling/interpolation/persistence and chest pity clamping.
- **Autopilot completability**: 150 diverse blocks finished with **zero falls** (`avg 41.23 s`, min 40.23 s, max 41.85 s); **240/240 nonces** collected across 80 blocks (80/80 perfect runs); target beaten **40/40** (avg −2.34 s); works at 30, 60 and 120 Hz; title showcase and daily blocks complete.
- **Storage + formatting**: time/delta formatting, grade thresholds, seed label sanitisation, settings clamping, deterministic benchmark generation, merged daily ladder ranking, challenge blocks without benchmarks, all-time ordering, corrupted-storage recovery, ghost/chest persistence.

### Browser E2E — 17 passing (desktop + mobile landscape + mobile portrait)
```bash
pnpm exec playwright test
```
- **Desktop (11 tests)**: title screen + live attract mode; how-to-play modal + Escape; settings apply/persist/rebuild quality; leaderboard modal + tabs; **full lifecycle** (countdown, audio output, keyboard lane/jump/dash, pause freeze, settings inside pause, resume, **instant retry from pause**, finish cinematic, result fields, So Close, ladder, clipboard share with seed URL, result ladder, **`R` instant retry**, quit to title with PB/rank updated); **full real-time autopilot run with both drafts auto-picked, PB ghost saved, So Close markers, then one-click Instant Retry loading the PB ghost ("PB" chip)**; **Protocol draft overlay** (clock paused, 3 cards with tags + synergy, keyboard pick, second draft auto-picked, finish); **Protocol HUD** (bank button, Q shield, E locked → Ion denied → Pulse, chest reveal with jackpot styling, Overdrive banner + Sync meter); challenge link autostart; free-run random seed; high-quality screenshot pass including the Protocol 21 gameplay capture.
- **Mobile landscape (5 tests)**: touch detection + layout fit; real run via on-screen buttons for lane/jump/dash; pause + how-to + settings sheets; finish → compact result with So Close fits 844×390 → share → **instant Run Again**; **Protocol touch deck** (BANK, SHIELD, PULSE feedback, Sync meter, all in viewport; draft overlay 3 cards in viewport → tap pick → applied).
- **Mobile portrait (1 test)**: 390×844 title fit, run with touch jump and the full action deck, result panel fit, no console errors.

Every E2E test fails on any unexpected `pageerror` or `console.error`.

### Audio QA
- Live capture via `tools/audio-probe.mjs` (12 s): 11.91 s, stereo 48 kHz Opus, 192 kb/s, **mean −18.5 dB, peak −1.7 dB** — no clipping, with the Protocol 21 SFX and rest/overdrive score layers active.
- Automated checks inside the lifecycle tests verify the AudioContext is `running`, the sequencer step advances, and master RMS is non-zero.

### Real-time play evidence
- `tools/capture.mjs` drives a full unattended run through the actual game loop: title → countdown → running → live autopilot across all three sectors (auto-picking both drafts) → finish → result: **41.41 s, 3/3 nonces, 68 sats, zero console errors** (1280×720, low profile).
- Screenshots from automated runs live in [`docs/screenshots/`](docs/screenshots/).

---

## Local development

Requirements: Node 22+ and pnpm (lockfile v9).

```bash
pnpm install
pnpm dev            # http://localhost:5173 (also binds 0.0.0.0 for Tailscale)
pnpm build          # production build in dist/
pnpm preview        # preview production build
pnpm typecheck      # strict TypeScript, no emit (includes tests)
pnpm test           # Vitest simulation/track/storage/Protocol 21 suite
pnpm exec playwright test   # desktop + mobile E2E (starts/reuses dev server)
```

Useful test/debug parameters (only active with `?debug=1`):
- `?debug=1&seed=NR-FRIEND-77&autostart=1` — auto-start a shared challenge block.
- `?debug=1&quality=…` is persisted via localStorage; debug-only overrides `msaa`, `bloom`, `blocks`, `dust`, `dpr` are supported for profiling (e.g. `tools/perf.mjs`).
- `window.__NONCE_RUSH__` exposes `state()` (snapshot, draft offers, ghost samples, chest state, track layout), `startDaily/startFree/startChallenge`, `skipCountdown`, `finishWithBot`, `autoplay(on, autoPick)`, `pickDraft(i)`, `giveIon(n)`, `stepSim(sec)`, `enterTitle`, `openModal`, `setPausedForTest`; `window.__game` exposes the live Game for tests (e.g. `debugFrozen`).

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
src/styles.css            Full design system, responsive + touch layouts, Protocol 21 chrome
src/game/
  config.ts               Palette, quality profiles, device detection
  rng.ts                  Mulberry32 PRNG + helpers (no Math.random in generation)
  format.ts               Time/delta/grade/seed formatting
  track.ts                Pure deterministic track + path generation (obstacles, counters, fees, chests, vaults, rests, zone steps, shortcut, Overdrive)
  draft.ts                Perks, tags, named synergies, deterministic 3-card offers
  sim.ts                  Pure fixed-step run simulation (movement, pot/bank, Sync, perfect windows, Ion, counters, Overdrive, Comeback, Closing Space, chests, shortcut, drafts' effects)
  autopilot.ts            Benchmark driver (tests, attract mode, E2E, perf tooling)
  storage.ts              Settings + run history + ladders + house benchmarks + PB ghosts + chest pity
  input.ts                Keyboard, touch buttons, swipe recognition, gamepad
  audio.ts                Procedural 126 BPM sequencer (rest/Overdrive layers) + full synthesized SFX suite
  ui.ts                   DOM screens, HUD, protocol panel, touch deck, draft, chest reveal, So Close result, modals
  game.ts                 Orchestrator: state machine, fixed-step loop, events, draft phase, ghost recording/replay, instant retry, quality, share
  render/
    frame.ts              Track-space → world transforms
    camera.ts             Title shots, countdown→chase blend, chase, finish orbit, shake
    world.ts              Sky, road, rails, curbs, gates, hoops, megablocks, monuments, signs, Closing Space zone walls
    props.ts              Instanced pickups, nonces, boosts, barriers, firewalls, sweepers, chests, vaults, Bulwarks, Spitters (+telegraph), Zippers, Sidechain ring, Overdrive core
    ghost.ts              See-through PB / Pacer ghost rig
    player.ts             Hero rig, procedural animation, scarf, drone, shadow, wake trail
    fx.ts                 Pooled additive particles, dust field, camera-space speed lines
    postfx.ts             Composer chain: bloom, cinema grade, output, FXAA
tests/                    Vitest pure-logic tests (track, sim, protocol21, autopilot, storage)
e2e/                      Playwright desktop + mobile tests
tools/                    Capture/perf/audio helper scripts
docs/screenshots/         Captured evidence (desktop, mobile, portrait)
```

The separation is deliberate: **`track.ts` + `draft.ts` + `sim.ts` import no Three.js**. The renderer, the autopilot, the unit tests and the E2E suite all consume the same deterministic simulation, so a run verified headlessly is the same run the player gets in the browser.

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
