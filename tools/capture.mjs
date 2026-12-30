// Visual capture tool: pins quality, drives real gameplay with the autopilot, captures key states.
// Usage: node tools/capture.mjs [prefix] [width] [height] [mobile]
import { chromium } from "@playwright/test";

const prefix = process.argv[2] || "/tmp/opencode/cap";
const w = Number(process.argv[3] || 1440);
const h = Number(process.argv[4] || 900);
const mobile = process.argv[5] === "mobile";
const quality = process.argv[6] || "high";

const browser = await chromium.launch({
  channel: "chromium",
  headless: true,
  args: ["--use-angle=gl", "--ignore-gpu-blocklist", "--autoplay-policy=no-user-gesture-required"],
});
const ctx = await browser.newContext({
  viewport: { width: w, height: h },
  deviceScaleFactor: mobile ? 2 : 1,
  isMobile: mobile,
  hasTouch: mobile,
  permissions: ["clipboard-read", "clipboard-write"],
});
await ctx.addInitScript((q) => {
  localStorage.setItem("nonce-rush.settings.v1", JSON.stringify({ quality: q, music: 0.72, sfx: 0.85, screenShake: true, haptics: true, reducedMotion: false }));
}, quality);
const page = await ctx.newPage();
const logs = [];
page.on("console", (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on("pageerror", (e) => logs.push(`[pageerror] ${e.message}\n${e.stack || ""}`));
const shot = async (name) => {
  await page.screenshot({ path: `${prefix}-${name}.png` });
  console.log("shot", name, JSON.stringify(await page.evaluate(() => {
    const s = window.__NONCE_RUSH__.state();
    return { phase: s.phase, sim: { t: +s.sim.time.toFixed(2), s: +s.sim.s.toFixed(1), y: +s.sim.y.toFixed(2), nonces: s.sim.nonces, sats: s.sim.sats, combo: s.sim.combo }, fps: +s.fps.toFixed(1), q: s.quality, audio: s.audio.level.toFixed(3) };
  })));
};
await page.goto("http://localhost:5173/?debug=1", { waitUntil: "domcontentloaded" });
await page.waitForSelector('#app[data-screen="title"]', { timeout: 25000 });
await page.waitForTimeout(700);
await shot("title");
for (const i of [1, 2]) {
  await page.evaluate((k) => window.__NONCE_RUSH__.titleShot(k), i);
  await page.waitForTimeout(900);
  await shot(`title-shot${i}`);
}
await page.evaluate(() => window.__NONCE_RUSH__.titleShot(0));
await page.waitForTimeout(400);
if (mobile) await page.tap("#btn-start");
else await page.click("#btn-start");
await page.waitForSelector('#app[data-screen="countdown"]', { timeout: 5000 });
await page.waitForTimeout(500);
await shot("countdown");
await page.waitForFunction(() => document.getElementById("app")?.dataset.screen === "running", null, { timeout: 8000 });
await page.evaluate(() => window.__NONCE_RUSH__.autoplay(true));
await page.waitForTimeout(1800);
await shot("run-early");
await page.waitForTimeout(3800);
await shot("run-mid1");
await page.waitForTimeout(4500);
await shot("run-mid2");
await page.waitForTimeout(6000);
await shot("run-late");
await page.waitForFunction(() => window.__NONCE_RUSH__.state().phase === "finish", null, { timeout: 90000 });
await page.waitForTimeout(700);
await shot("finish");
await page.waitForFunction(() => window.__NONCE_RUSH__.state().phase === "result", null, { timeout: 12000 });
await page.waitForTimeout(900);
await shot("result");
console.log("ERRORS:", logs.filter((l) => /pageerror|\[error\]/.test(l)).join("\n") || "none");
await browser.close();
