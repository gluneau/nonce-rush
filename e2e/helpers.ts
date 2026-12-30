import { expect, type Page } from "@playwright/test";

export interface DebugState {
  phase: string;
  screen: string;
  trackLabel: string;
  seedString: string;
  mode: string;
  parTime: number;
  sim: {
    time: number;
    s: number;
    x: number;
    y: number;
    lane: number;
    speed: number;
    score: number;
    combo: number;
    comboTimer: number;
    sats: number;
    nonces: number;
    reorgs: number;
    finished: boolean;
    finishTime: number;
    banked: number;
    unconfirmed: number;
    ion: number;
    shield: number;
    overdrive: number;
    pulseUnlocked: boolean;
    shortcutUsed: boolean;
    outsideZone: boolean;
    zoneIndex: number;
    perks: string[];
  };
  fps: number;
  quality: string;
  pixelRatio: number;
  audio: { state: string; step: number; mode: string; level: number; unlocked: boolean };
  muted: boolean;
  settings: Record<string, unknown>;
  runs: number;
  draft?: { index: number; offers: string[] };
  ghost?: { isPacer: boolean; savedSamples: number; recordedSamples: number };
  chests?: { pity: number; jackpots: number; opened: number };
  perks?: string[];
}

export function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`console.error: ${m.text()}`);
  });
  return errors;
}

export async function openGame(page: Page, query = "?debug=1"): Promise<void> {
  await page.goto(`/${query}`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('#app[data-screen="title"]', { timeout: 30000 });
  await expect(page.locator("#btn-start")).toBeVisible();
  // Wait for the fade-in transition to complete so layout/interaction checks are stable.
  await page.waitForFunction(() => {
    const t = document.getElementById("title-screen");
    return t ? getComputedStyle(t).opacity === "1" : false;
  }, null, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(250);
}

export async function state(page: Page): Promise<DebugState> {
  return page.evaluate(() => (window as unknown as { __NONCE_RUSH__: { state: () => DebugState } }).__NONCE_RUSH__.state());
}

export async function waitForPhase(page: Page, phase: string, timeout = 30000): Promise<void> {
  await page.waitForFunction(
    (p) => (window as unknown as { __NONCE_RUSH__?: { state: () => { phase: string } } }).__NONCE_RUSH__?.state().phase === p,
    phase,
    { timeout },
  );
}

export async function startDailyByClick(page: Page): Promise<void> {
  await page.locator("#btn-start").click();
  await page.waitForSelector('#app[data-screen="countdown"]', { timeout: 5000 });
  await waitForPhase(page, "running", 15000);
}

export async function pinQuality(page: Page, quality: "low" | "medium" | "high"): Promise<void> {
  await page.addInitScript((q) => {
    try {
      localStorage.setItem(
        "nonce-rush.settings.v1",
        JSON.stringify({ quality: q, music: 0.72, sfx: 0.85, screenShake: true, haptics: true, reducedMotion: false }),
      );
    } catch {
      /* ignore */
    }
  }, quality);
}

export async function currentSimExtra(page: Page): Promise<{ dashCooldown: number; dashTimer: number; boostTimer: number; takenNonces: number }> {
  return page.evaluate(() => {
    const g = (window as unknown as { __game: { sim: { dashCooldown: number; dashTimer: number; boostTimer: number; takenNonces: Set<number> } } }).__game;
    return {
      dashCooldown: g.sim.dashCooldown,
      dashTimer: g.sim.dashTimer,
      boostTimer: g.sim.boostTimer,
      takenNonces: g.sim.takenNonces.size,
    };
  });
}
