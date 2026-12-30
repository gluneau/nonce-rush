// Generate the 1200x630 social preview card from the live title scene.
import { chromium } from "@playwright/test";
const browser = await chromium.launch({ channel: "chromium", headless: true, args: ["--use-angle=gl", "--ignore-gpu-blocklist"] });
const ctx = await browser.newContext({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
await ctx.addInitScript(() => localStorage.setItem("nonce-rush.settings.v1", JSON.stringify({ quality: "high", music: 0.72, sfx: 0.85, screenShake: true, haptics: true, reducedMotion: false })));
const page = await ctx.newPage();
await page.goto("http://localhost:5173/?debug=1", { waitUntil: "domcontentloaded" });
await page.waitForSelector('#app[data-screen="title"]', { timeout: 25000 });
await page.waitForFunction(() => getComputedStyle(document.getElementById("title-screen")).opacity === "1", null, { timeout: 5000 }).catch(() => {});
await page.waitForTimeout(1200);
await page.evaluate(() => window.__NONCE_RUSH__.titleShot(0));
await page.waitForTimeout(500);
await page.screenshot({ path: "public/og.png" });
console.log("og written");
await browser.close();
