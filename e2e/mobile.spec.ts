import { expect, test, type Page } from "@playwright/test";
import { collectErrors, currentSimExtra, openGame, pinQuality, state, waitForPhase } from "./helpers";

async function tapStart(page: Page): Promise<void> {
  await page.locator("#btn-start").tap();
  await page.waitForSelector('#app[data-screen="countdown"]', { timeout: 5000 });
  await waitForPhase(page, "running", 20000);
}

test.describe("Nonce Rush — mobile landscape (844×390, touch)", () => {
  let errors: string[];

  test.beforeEach(async ({ page }) => {
    errors = collectErrors(page);
    await openGame(page);
  });

  test.afterEach(async () => {
    expect(errors, `unexpected browser errors:\n${errors.join("\n")}`).toEqual([]);
  });

  test("title fits the landscape viewport and detects touch", async ({ page }) => {
    await expect(page.locator("#app")).toHaveAttribute("data-touch", "true");
    await expect(page.locator("#btn-start")).toBeVisible();
    await expect(page.locator("#btn-free")).toBeVisible();
    await expect(page.locator(".daily-card")).toBeHidden();
    await expect(page.locator(".title-ticker")).toBeHidden();
    const box = await page.locator("#btn-start").boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(390);
    const overflow = await page.evaluate(() => ({
      sw: document.documentElement.scrollWidth,
      iw: window.innerWidth,
      sh: document.documentElement.scrollHeight,
      ih: window.innerHeight,
    }));
    expect(overflow.sw).toBeLessThanOrEqual(overflow.iw);
    // Default auto quality on touch is medium or lower (never high).
    const q = (await state(page)).quality;
    expect(["medium", "low"]).toContain(q);
    await page.waitForTimeout(700);
    await page.screenshot({ path: "docs/screenshots/mobile-title.png" });
  });

  test("touch controls drive lane, jump and dash in a real run", async ({ page }) => {
    await pinQuality(page, "medium");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('#app[data-screen="title"]', { timeout: 25000 });
    await tapStart(page);
    await expect(page.locator("#touch-controls")).toBeVisible();

    const a = await state(page);
    expect(a.audio.unlocked).toBe(true);
    expect(["running"]).toContain(a.audio.state);

    // Lane right via touch button.
    await page.locator('[data-touch="right"]').tap();
    await page.waitForTimeout(170);
    let s = await state(page);
    expect(s.sim.lane).toBe(1);
    expect(s.sim.x).toBeGreaterThan(0.8);

    // Lane left twice -> left lane.
    await page.locator('[data-touch="left"]').tap();
    await page.waitForTimeout(60);
    await page.locator('[data-touch="left"]').tap();
    await page.waitForTimeout(170);
    s = await state(page);
    expect(s.sim.lane).toBe(-1);

    // Jump via button tap: quick taps must still hop high enough (min-hold boost).
    await page.locator('[data-touch="jump"]').tap();
    await page.waitForTimeout(260);
    s = await state(page);
    expect(s.sim.y).toBeGreaterThan(1.0);

    // Dash via button.
    await page.locator('[data-touch="dash"]').tap();
    await page.waitForTimeout(50);
    const extra = await currentSimExtra(page);
    expect(extra.dashCooldown).toBeGreaterThan(0.5);

    // No page scroll / pinch zoom triggered by touches.
    const overflow = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
    expect(overflow.sw).toBeLessThanOrEqual(overflow.iw);
    await page.screenshot({ path: "docs/screenshots/mobile-gameplay.png" });
  });

  test("pause, how-to-play and settings modals work on touch", async ({ page }) => {
    // How to play from the title.
    await page.locator('[data-open="how"]').first().tap();
    await expect(page.locator("#modal-how")).toBeVisible();
    await expect(page.locator("#modal-how .touch-only")).toBeVisible();
    await expect(page.locator("#modal-how .desktop-only")).toBeHidden();
    await expect(page.locator("#modal-how")).toContainText("JUMP");
    await page.locator("#modal-how [data-close-modal]").click();
    await expect(page.locator("#modal-how")).toBeHidden();

    // Settings sheet fits and is usable.
    await page.locator('[data-open="settings"]').first().tap();
    await expect(page.locator("#modal-settings")).toBeVisible();
    const sbox = await page.locator("#modal-settings .modal-card").boundingBox();
    expect(sbox!.height).toBeLessThanOrEqual(390);
    expect(sbox!.width).toBeLessThanOrEqual(844);
    await page.locator("#modal-settings [data-close-modal]").click();
    await expect(page.locator("#modal-settings")).toBeHidden();

    // Start, pause, settings-inside-pause, resume.
    await pinQuality(page, "low");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('#app[data-screen="title"]', { timeout: 25000 });
    await tapStart(page);
    await page.locator("#btn-pause").tap();
    await expect(page.locator("#modal-pause")).toBeVisible();
    const pbox = await page.locator("#modal-pause .modal-card").boundingBox();
    expect(pbox!.height).toBeLessThanOrEqual(390);
    const ta = await state(page);
    await page.waitForTimeout(300);
    const tb = await state(page);
    expect(tb.sim.time).toBeCloseTo(ta.sim.time, 5);
    await page.locator('#modal-pause [data-open="settings"]').tap();
    await expect(page.locator("#modal-settings")).toBeVisible();
    await page.locator("#modal-settings [data-close-modal]").click();
    await expect(page.locator("#modal-pause")).toBeVisible();
    await page.locator("#btn-resume").tap();
    await waitForPhase(page, "running", 5000);
    await page.waitForTimeout(250);
    expect((await state(page)).sim.time).toBeGreaterThan(tb.sim.time);
  });

  test("finish with bot renders a compact result screen, sharing works, and Run Again restarts", async ({ page }) => {
    await pinQuality(page, "medium");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('#app[data-screen="title"]', { timeout: 25000 });
    await tapStart(page);
    await page.evaluate(() => (window as any).__NONCE_RUSH__.finishWithBot());
    await waitForPhase(page, "result", 20000);
    await expect(page.locator("#result-screen")).toBeVisible();
    await expect(page.locator("#result-right")).toBeHidden();
    await expect(page.locator("#result-time")).toHaveText(/^00:4[0-2]\.\d{3}$/);
    await expect(page.locator("#result-nonces")).toHaveText("3/3");
    await expect(page.locator(".result-actions")).toBeVisible();
    const panel = await page.locator(".result-panel").boundingBox();
    expect(panel).not.toBeNull();
    expect(panel!.x).toBeGreaterThanOrEqual(0);
    expect(panel!.y).toBeGreaterThanOrEqual(0);
    expect(panel!.x + panel!.width).toBeLessThanOrEqual(844);
    expect(panel!.y + panel!.height).toBeLessThanOrEqual(390);
    await page.waitForTimeout(800);
    await page.screenshot({ path: "docs/screenshots/mobile-result.png" });

    // Share fallback: native share is unavailable in headless, so it copies.
    await page.locator("#btn-share").tap();
    await expect(page.locator("#global-toast")).toBeVisible();

    // Run Again restarts via touch.
    await page.locator("#btn-run-again").tap();
    await page.waitForSelector('#app[data-screen="countdown"]', { timeout: 5000 });
    await waitForPhase(page, "running", 20000);
    const s = await state(page);
    expect(s.sim.time).toBeLessThan(4);
    await expect(page.locator("#touch-controls")).toBeVisible();
  });
});

test.describe("Nonce Rush — mobile portrait (390×844, touch)", () => {
  test("title, run and result are usable in portrait", async ({ browser }) => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
    });
    await context.addInitScript(() => {
      try {
        localStorage.setItem("nonce-rush.settings.v1", JSON.stringify({ quality: "medium", music: 0.72, sfx: 0.85, screenShake: true, haptics: true, reducedMotion: false }));
      } catch {
        /* ignore */
      }
    });
    const page = await context.newPage();
    const errors = collectErrors(page);
    await page.goto("/?debug=1", { waitUntil: "domcontentloaded" });
    await page.waitForSelector('#app[data-screen="title"]', { timeout: 30000 });
    await expect(page.locator("#app")).toHaveAttribute("data-touch", "true");
    await expect(page.locator("#btn-start")).toBeVisible();
    const overflow = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
    expect(overflow.sw).toBeLessThanOrEqual(overflow.iw);
    // Start button must be reachable (inside viewport or via scroll of the title).
    await page.waitForFunction(() => getComputedStyle(document.getElementById("title-screen")!).opacity === "1", null, { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(1000);
    const startBox = await page.locator("#btn-start").boundingBox();
    expect(startBox).not.toBeNull();
    expect(startBox!.y).toBeGreaterThanOrEqual(0);
    expect(startBox!.y + startBox!.height).toBeLessThanOrEqual(844);
    await page.screenshot({ path: "docs/screenshots/mobile-portrait-title.png" });

    await page.locator("#btn-start").tap();
    await page.waitForSelector('#app[data-screen="countdown"]', { timeout: 5000 });
    await waitForPhase(page, "running", 20000);
    await expect(page.locator("#touch-controls")).toBeVisible();
    // Touch jump responds.
    await page.locator('[data-touch="jump"]').tap();
    await page.waitForTimeout(240);
    expect((await state(page)).sim.y).toBeGreaterThan(0.9);
    await page.waitForTimeout(600);
    await page.screenshot({ path: "docs/screenshots/mobile-portrait-gameplay.png" });

    await page.evaluate(() => (window as any).__NONCE_RUSH__.finishWithBot());
    await waitForPhase(page, "result", 20000);
    await expect(page.locator("#result-screen")).toBeVisible();
    const panel = await page.locator(".result-panel").boundingBox();
    expect(panel).not.toBeNull();
    expect(panel!.width).toBeLessThanOrEqual(390);
    await expect(page.locator("#btn-run-again")).toBeVisible();
    await page.waitForTimeout(800);
    await page.screenshot({ path: "docs/screenshots/mobile-portrait-result.png" });
    expect(errors).toEqual([]);
    await context.close();
  });
});
