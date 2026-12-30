import { expect, test } from "@playwright/test";
import { collectErrors, currentSimExtra, openGame, pinQuality, startDailyByClick, state, waitForPhase } from "./helpers";

test.describe("Nonce Rush — desktop", () => {
  let errors: string[];

  test.beforeEach(async ({ page }) => {
    errors = collectErrors(page);
    await openGame(page);
  });

  test.afterEach(async () => {
    expect(errors, `unexpected browser errors:\n${errors.join("\n")}`).toEqual([]);
  });

  test("title screen: brand, daily briefing and clean layout", async ({ page }) => {
    await expect(page.locator("h1.hero-logo")).toContainText("NONCE");
    await expect(page.locator("h1.hero-logo")).toContainText("RUSH");
    await expect(page.locator("#btn-start")).toBeVisible();
    await expect(page.locator("#btn-free")).toBeVisible();
    await expect(page.locator("#daily-target")).toHaveText(/^00:43\.\d{3}$/);
    await expect(page.locator("#daily-leader-time")).toHaveText(/^00:4[0-9]\.\d{3}$/);
    await expect(page.locator("#daily-spec")).toContainText("3 NONCES");
    await expect(page.locator("#quality-chip")).toContainText("HIGH");
    expect(await page.locator("#app").getAttribute("data-touch")).toBe("false");
    // No horizontal overflow / visible screen.
    const metrics = await page.evaluate(() => ({
      sw: document.documentElement.scrollWidth,
      iw: window.innerWidth,
      sh: document.documentElement.scrollHeight,
      ih: window.innerHeight,
      titleOpacity: getComputedStyle(document.getElementById("title-screen")!).opacity,
    }));
    expect(metrics.sw).toBeLessThanOrEqual(metrics.iw);
    expect(metrics.titleOpacity).toBe("1");
    await expect(page.locator("#title-control-hints")).toContainText("SPACE");
    // Title scene is live: the attract run advances.
    const before = await state(page);
    await page.waitForTimeout(900);
    const after = await state(page);
    expect(after.phase).toBe("title");
    expect(after.sim.s).toBeGreaterThan(before.sim.s + 8);
    await page.screenshot({ path: "docs/screenshots/desktop-title.png" });
  });

  test("how to play modal opens, explains controls, and closes with Escape", async ({ page }) => {
    await page.locator('[data-open="how"]').first().click();
    await expect(page.locator("#modal-how")).toBeVisible();
    await expect(page.locator("#modal-how h2")).toContainText("HOW TO");
    await expect(page.locator("#modal-how .desktop-only")).toBeVisible();
    await expect(page.locator("#modal-how .touch-only")).toBeHidden();
    await expect(page.locator("#modal-how")).toContainText("double-jump");
    await page.keyboard.press("Escape");
    await expect(page.locator("#modal-how")).toBeHidden();
    await expect(page.locator("#app")).toHaveAttribute("data-screen", "title");
  });

  test("settings apply, persist, and rebuild quality without errors", async ({ page }) => {
    await page.locator('[data-open="settings"]').first().click();
    await expect(page.locator("#modal-settings")).toBeVisible();
    await page.locator('#quality-seg [data-quality="low"]').click();
    await page.waitForFunction(() => (window as any).__NONCE_RUSH__.state().quality === "low");
    const s1 = await state(page);
    expect(s1.settings.quality).toBe("low");
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("nonce-rush.settings.v1")!).quality)).toBe("low");
    await expect(page.locator("#quality-note")).toContainText("LOW");
    await expect(page.locator("#quality-chip")).toContainText("LOW");

    // Reduced motion toggle updates the app flag and persists.
    await page.locator('label.toggle-row:has(#set-motion)').click();
    expect(await page.locator("#app").getAttribute("data-reduced-motion")).toBe("true");
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("nonce-rush.settings.v1")!).reducedMotion)).toBe(true);

    // Volume slider writes through.
    await page.locator("#set-music").fill("35");
    await expect(page.locator("#music-value")).toHaveText("35%");
    await page.locator("#set-sfx").fill("60");
    await expect(page.locator("#sfx-value")).toHaveText("60%");

    // Back to high quality: world rebuilds again.
    await page.locator('#quality-seg [data-quality="high"]').click();
    await page.waitForFunction(() => (window as any).__NONCE_RUSH__.state().quality === "high");
    await page.locator("#modal-settings [data-close-modal]").click();
    await expect(page.locator("#modal-settings")).toBeHidden();
    // The title is still rendering.
    await expect(page.locator("#title-screen")).toBeVisible();
    const s2 = await state(page);
    expect(s2.phase).toBe("title");
    expect(s2.sim.s).toBeGreaterThan(0);
  });

  test("leaderboard modal lists daily house benchmarks and empty all-time state", async ({ page }) => {
    await page.locator('[data-open="leaderboard"]').first().click();
    await expect(page.locator("#modal-leaderboard")).toBeVisible();
    const rows = page.locator("#board-list .board-row");
    await expect(rows).toHaveCount(5);
    await expect(page.locator("#board-list .bench-tag")).toHaveCount(5);
    await expect(rows.first()).toContainText(/00:4[0-9]\.\d{3}/);
    await page.locator('[data-board-tab="all"]').click();
    await expect(page.locator("#board-list .board-empty")).toContainText("No runs saved yet");
    await expect(page.locator("#board-note")).toContainText("Every finished block");
    await page.locator('[data-board-tab="daily"]').click();
    await expect(page.locator("#board-list .board-row")).toHaveCount(5);
    await page.locator("#modal-leaderboard [data-close-modal]").click();
    await expect(page.locator("#modal-leaderboard")).toBeHidden();
  });

  test("full run lifecycle: countdown, controls, pause, settings-in-pause, finish, share, retry, title", async ({ page }) => {
    // 1. Start the daily run.
    await page.locator("#btn-start").click();
    await page.waitForSelector('#app[data-screen="countdown"]');
    await expect(page.locator("#countdown")).toContainText(/[321]|GO/);
    await waitForPhase(page, "running", 15000);
    await expect(page.locator("body")).toBeVisible();

    // 2. Audio unlocked + playing + sim advancing.
    await page.waitForTimeout(700);
    const a = await state(page);
    expect(a.audio.unlocked).toBe(true);
    expect(a.audio.state).toBe("running");
    expect(a.audio.mode).toBe("run");
    expect(a.audio.level).toBeGreaterThan(0.004);
    expect(a.phase).toBe("running");
    expect(a.sim.time).toBeGreaterThan(0.2);
    expect(a.sim.s).toBeGreaterThan(6);

    // 3. Keyboard controls: lane, jump, dash.
    await page.keyboard.press("KeyD");
    await page.waitForTimeout(160);
    let s = await state(page);
    expect(s.sim.lane).toBe(1);
    await page.keyboard.press("KeyA");
    await page.waitForTimeout(120);
    await page.keyboard.press("Space");
    await page.waitForTimeout(140);
    s = await state(page);
    expect(s.sim.y).toBeGreaterThan(0.25);
    await page.keyboard.press("ShiftLeft");
    await page.waitForTimeout(60);
    const extra = await currentSimExtra(page);
    expect(extra.dashCooldown).toBeGreaterThan(0.5);

    // 4. Pause with Escape freezes the simulation and timer.
    await page.keyboard.press("Escape");
    await expect(page.locator("#modal-pause")).toBeVisible();
    await expect(page.locator("#app")).toHaveAttribute("data-screen", "paused");
    const pausedA = await state(page);
    await page.waitForTimeout(350);
    const pausedB = await state(page);
    expect(pausedB.phase).toBe("paused");
    expect(pausedB.sim.time).toBeCloseTo(pausedA.sim.time, 5);
    await expect(page.locator("#pause-time")).toHaveText(/^00:\d\d\.\d{3}$/);

    // 5. Settings can be opened from pause and return to pause.
    await page.locator('#modal-pause [data-open="settings"]').click();
    await expect(page.locator("#modal-settings")).toBeVisible();
    await expect(page.locator("#modal-pause")).toBeHidden();
    await page.locator("#modal-settings [data-close-modal]").click();
    await expect(page.locator("#modal-pause")).toBeVisible();
    expect((await state(page)).phase).toBe("paused");

    // 6. Resume with button.
    await page.locator("#btn-resume").click();
    await expect(page.locator("#modal-pause")).toBeHidden();
    await waitForPhase(page, "running", 5000);
    await page.waitForTimeout(300);
    const resumed = await state(page);
    expect(resumed.sim.time).toBeGreaterThan(pausedB.sim.time);

    // 7. Pause button + restart from pause works (returns to countdown).
    await page.locator("#btn-pause").click();
    await expect(page.locator("#modal-pause")).toBeVisible();
    await page.locator("#btn-restart-pause").click();
    await page.waitForSelector('#app[data-screen="countdown"]');
    await expect(page.locator("#modal-pause")).toBeHidden();
    await waitForPhase(page, "running", 15000);
    s = await state(page);
    expect(s.sim.time).toBeLessThan(3);

    // 8. Finish the block with the benchmark autopilot.
    await page.screenshot({ path: "docs/screenshots/desktop-run-go.png" });
    await page.evaluate(() => (window as any).__NONCE_RUSH__.finishWithBot());
    await page.waitForFunction(() => (window as any).__NONCE_RUSH__.state().phase === "finish", null, { timeout: 10000 });
    await page.waitForTimeout(1350);
    await page.screenshot({ path: "docs/screenshots/desktop-finish.png" });
    await waitForPhase(page, "result", 15000);
    await expect(page.locator("#app")).toHaveAttribute("data-screen", "result");
    await expect(page.locator("#result-screen")).toBeVisible();
    await expect(page.locator("#result-time")).toHaveText(/^00:4[0-2]\.\d{3}$/);
    await expect(page.locator("#result-nonces")).toHaveText("3/3");
    await expect(page.locator("#result-pb")).toBeVisible();
    await expect(page.locator("#result-rank")).toHaveText(/#[1-6]/);
    await expect(page.locator("#result-board .is-you")).toContainText("YOU");
    await expect(page.locator("#result-splits .split")).toHaveCount(2);
    expect((await state(page)).runs).toBe(1);
    await page.waitForTimeout(850);
    await page.screenshot({ path: "docs/screenshots/desktop-result.png" });

    // 9. Share copies a challenge link to the clipboard.
    await page.locator("#btn-share").click();
    await expect(page.locator("#global-toast")).toContainText("COPIED");
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    expect(clip).toContain("NONCE RUSH");
    expect(clip).toContain("seed=");
    expect(clip).toContain("autostart=1");

    // 10. Result ladder modal opens and closes back to the result.
    await page.locator("#btn-result-board").click();
    await expect(page.locator("#modal-leaderboard")).toBeVisible();
    await expect(page.locator("#board-list .is-you")).toContainText("YOU");
    await page.keyboard.press("Escape");
    await expect(page.locator("#modal-leaderboard")).toBeHidden();
    await expect(page.locator("#result-screen")).toBeVisible();

    // 11. R restarts the same block, then pause -> quit to title shows the new PB.
    await page.keyboard.press("KeyR");
    await page.waitForSelector('#app[data-screen="countdown"]');
    await waitForPhase(page, "running", 15000);
    expect((await state(page)).sim.time).toBeLessThan(3);
    await page.keyboard.press("Escape");
    await expect(page.locator("#modal-pause")).toBeVisible();
    await page.locator("#btn-quit-pause").click();
    await page.waitForSelector('#app[data-screen="title"]');
    await expect(page.locator("#daily-pb")).toHaveText(/^00:4[0-2]\.\d{3}$/);
    await expect(page.locator("#daily-rank-hint")).toContainText(/#\d/);
    expect(errors).toEqual([]);
  });

  test("benchmark autopilot completes a full live run in real time", async ({ page }) => {
    test.setTimeout(150000);
    await page.locator("#btn-start").click();
    await waitForPhase(page, "running", 15000);
    await page.evaluate(() => (window as any).__NONCE_RUSH__.autoplay(true));
    await page.waitForTimeout(1500);
    const mid = await state(page);
    expect(mid.sim.s).toBeGreaterThan(20);
    await waitForPhase(page, "result", 95000);
    const s = await state(page);
    expect(s.sim.finished).toBe(true);
    expect(s.sim.finishTime).toBeGreaterThan(40);
    expect(s.sim.finishTime).toBeLessThan(43);
    expect(s.sim.nonces).toBe(3);
    expect(s.phase).toBe("result");
    await expect(page.locator("#result-screen")).toBeVisible();
    await expect(page.locator("#result-time")).toHaveText(/^00:4[0-2]\.\d{3}$/);
    await expect(page.locator("#result-nonces")).toHaveText("3/3");
    expect(s.runs).toBe(1);
  });

  test("challenge link auto-starts the exact shared seed", async ({ page }) => {
    await page.goto("/?debug=1&seed=NR-FRIEND-77&autostart=1", { waitUntil: "domcontentloaded" });
    await page.waitForSelector('#app[data-screen="countdown"], #app[data-screen="running"]', { timeout: 25000 });
    await waitForPhase(page, "running", 15000);
    const s = await state(page);
    expect(s.mode).toBe("custom");
    expect(s.seedString).toBe("NR-FRIEND-77");
    // Same seed generates the same block meta; label appears in HUD.
    await expect(page.locator("#hud-seed-label")).toContainText("NR-FRIEND-77");
    await page.locator("#btn-pause").click();
    await expect(page.locator("#modal-pause")).toBeVisible();
  });

  test("free run generates a random block that differs from daily", async ({ page }) => {
    await page.locator("#btn-free").click();
    await waitForPhase(page, "running", 15000);
    const s = await state(page);
    expect(s.mode).toBe("free");
    expect(s.seedString).not.toBe("nonce-rush-daily-v1:" + new Date().toISOString().slice(0, 10));
    await expect(page.locator("#hud-seed-label")).toContainText("BLOCK NR-");
  });
});

test.describe("Nonce Rush — desktop (pinned high quality visuals)", () => {
  test("title renders high-quality live scene without errors", async ({ page }) => {
    const errors = collectErrors(page);
    await pinQuality(page, "high");
    await openGame(page);
    await page.waitForTimeout(900);
    expect((await state(page)).quality).toBe("high");
    await page.screenshot({ path: "docs/screenshots/desktop-title.png" });
    expect(errors).toEqual([]);
  });
});
