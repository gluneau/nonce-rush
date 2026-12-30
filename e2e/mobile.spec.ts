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

    // So Close panel fits in landscape and shows goal/target/PB markers.
    await expect(page.locator("#so-close")).toBeVisible();
    await expect(page.locator("#so-close-gap")).toContainText("target");
    const scBox = await page.locator("#so-close").boundingBox();
    expect(scBox).not.toBeNull();
    expect(scBox!.y + scBox!.height).toBeLessThanOrEqual(390);
    expect(scBox!.x + scBox!.width).toBeLessThanOrEqual(844);

    // Run Again is an Instant Retry: straight back to running, no countdown.
    const t0 = Date.now();
    await page.locator("#btn-run-again").tap();
    await page.waitForSelector('#app[data-screen="running"]', { timeout: 1000 });
    expect(Date.now() - t0).toBeLessThan(1000);
    await expect(page.locator("#countdown")).toHaveText("");
    await page.waitForTimeout(100);
    const s = await state(page);
    expect(s.sim.time).toBeLessThan(1.2);
    expect(s.sim.score).toBe(0);
    await expect(page.locator("#touch-controls")).toBeVisible();
    await expect(page.locator("#touch-actions")).toBeVisible();
  });

  test("Protocol touch deck: BANK, SHIELD, Sync meter, draft overlay and result fit on a phone", async ({ page }) => {
    test.setTimeout(120000);
    await pinQuality(page, "low");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('#app[data-screen="title"]', { timeout: 25000 });
    await tapStart(page);

    // Action deck and Sync meter are on-screen and inside the viewport.
    await expect(page.locator("#touch-actions")).toBeVisible();
    for (const id of ["#touch-bank", "#touch-pulse", "#touch-shield", "#touch-sync-box"]) {
      const box = await page.locator(id).boundingBox();
      expect(box, id).not.toBeNull();
      expect(box!.x, id).toBeGreaterThanOrEqual(0);
      expect(box!.y, id).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width, id).toBeLessThanOrEqual(844);
      expect(box!.y + box!.height, id).toBeLessThanOrEqual(390);
    }
    await expect(page.locator("#hud-protocol")).toBeHidden();

    // BANK button taps through: seed an unconfirmed pot, tap BANK, pot moves to banked.
    await page.evaluate(() => {
      (window as any).__game.sim.unconfirmed = 360;
    });
    await page.waitForTimeout(80);
    await expect(page.locator("#touch-pot")).toHaveText("360");
    await expect(page.locator("#touch-bank")).toHaveClass(/is-ready/);
    await page.locator("#touch-bank").tap();
    await page.waitForTimeout(90);
    let st = await state(page);
    expect(st.sim.banked).toBeGreaterThanOrEqual(360);
    expect(st.sim.unconfirmed).toBe(0);

    // SHIELD button taps through: 85 Ion -> shield active, 35 Ion left; PULSE then denied for Ion.
    await page.evaluate(() => (window as any).__NONCE_RUSH__.giveIon(60));
    await page.locator("#touch-shield").tap();
    await page.waitForTimeout(90);
    st = await state(page);
    expect(st.sim.shield).toBe(1);
    expect(st.sim.ion).toBe(35);
    await expect(page.locator("#touch-shield")).toHaveClass(/is-active/);
    await page.locator("#touch-pulse").tap();
    await page.waitForTimeout(90);
    // Ion Latch is still offline before the Genesis gate, so Pulse reports locked first.
    await expect(page.locator("#hud-toasts")).toContainText("ION LATCH LOCKED");
    await expect(page.locator("#touch-pulse-state")).toHaveText("LOCK");

    // Draft overlay on a phone: autopilot drives without auto-picking; tap the first card.
    await page.evaluate(() => (window as any).__NONCE_RUSH__.autoplay(true, false));
    await waitForPhase(page, "draft", 45000);
    await expect(page.locator("#draft-overlay")).toBeVisible();
    await expect(page.locator("#draft-cards .draft-card")).toHaveCount(3);
    for (let i = 0; i < 3; i++) {
      const box = await page.locator("#draft-cards .draft-card").nth(i).boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(844);
      expect(box!.y + box!.height).toBeLessThanOrEqual(390);
    }
    await page.waitForTimeout(350);
    await page.screenshot({ path: "docs/screenshots/mobile-draft.png" });
    const offers = (await state(page)).draft!.offers;
    await page.locator("#draft-cards .draft-card").first().tap();
    await waitForPhase(page, "running", 5000);
    await expect(page.locator("#draft-overlay")).toBeHidden();
    expect((await state(page)).sim.perks).toEqual([offers[0]]);
    await page.evaluate(() => (window as any).__NONCE_RUSH__.autoplay(true, true));
    await page.evaluate(() => (window as any).__NONCE_RUSH__.finishWithBot());
    await waitForPhase(page, "result", 20000);
    await expect(page.locator("#result-screen")).toBeVisible();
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
