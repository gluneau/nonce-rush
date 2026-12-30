// Quick state capture using the debug API (finish cinematic + result + countdown).
import { chromium } from "@playwright/test";
const prefix = process.argv[2] || "/tmp/opencode/state";
const w = Number(process.argv[3] || 1440), h = Number(process.argv[4] || 900);
const mobile = process.argv[5] === "mobile";
const browser = await chromium.launch({ channel: "chromium", headless: true, args: ["--use-angle=gl", "--ignore-gpu-blocklist", "--autoplay-policy=no-user-gesture-required"] });
const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: mobile ? 2 : 1, isMobile: mobile, hasTouch: mobile, permissions: ["clipboard-read", "clipboard-write"] });
await ctx.addInitScript(() => localStorage.setItem("nonce-rush.settings.v1", JSON.stringify({ quality: "high", music: 0.72, sfx: 0.85, screenShake: true, haptics: true, reducedMotion: false })));
const page = await ctx.newPage();
const errs = [];
page.on("pageerror", (e) => errs.push(e.message));
page.on("console", (m) => { if (m.type() === "error") errs.push(m.text()); });
const shot = (n) => page.screenshot({ path: `${prefix}-${n}.png` });
await page.goto("http://localhost:5173/?debug=1", { waitUntil: "domcontentloaded" });
await page.waitForSelector('#app[data-screen="title"]', { timeout: 25000 });
await page.waitForTimeout(400);
await page.evaluate(() => { window.__NONCE_RUSH__.startDaily(); });
await page.waitForSelector('#app[data-screen="countdown"]');
await page.evaluate(() => { window.__NONCE_RUSH__.skipCountdown(); window.__NONCE_RUSH__.finishWithBot(); });
await page.waitForFunction(() => window.__NONCE_RUSH__.state().phase === "finish");
// Capture at three points while the finish cinematic plays; use short waits because PNG encoding is slow.
for (const [name, wait] of [["finish-a", 350], ["finish-b", 700], ["finish-c", 700]]) {
  await page.waitForTimeout(wait);
  await shot(name);
}
await page.waitForSelector('#app[data-screen="result"]', { timeout: 8000 });
await page.waitForTimeout(500);
await shot("result");
console.log("errors:", errs.join("\n") || "none");
await browser.close();
