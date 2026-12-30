// Performance probe: node tools/perf.mjs <quality> <width> <height> <mobile> [seconds]
import { chromium } from "@playwright/test";
const q = process.argv[2] || "high";
const w = Number(process.argv[3] || 1440), h = Number(process.argv[4] || 900);
const mobile = process.argv[5] === "mobile";
const seconds = Number(process.argv[6] || 6);
const browser = await chromium.launch({ channel: "chromium", headless: true, args: ["--use-angle=gl", "--ignore-gpu-blocklist", "--autoplay-policy=no-user-gesture-required"] });
const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: mobile ? 2 : 1, isMobile: mobile, hasTouch: mobile });
await ctx.addInitScript((quality) => {
  localStorage.setItem("nonce-rush.settings.v1", JSON.stringify({ quality, music: 0.72, sfx: 0.85, screenShake: true, haptics: true, reducedMotion: false }));
}, q);
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const extra = process.env.PERF_QS ? `&${process.env.PERF_QS}` : "";
await page.goto(`http://localhost:5173/?debug=1${extra}`, { waitUntil: "domcontentloaded" });
await page.waitForSelector('#app[data-screen="title"]', { timeout: 25000 });
await page.waitForTimeout(500);
if (mobile) await page.locator("#btn-start").tap(); else await page.locator("#btn-start").click();
await page.waitForSelector('#app[data-screen="countdown"]');
await page.waitForFunction(() => window.__NONCE_RUSH__.state().phase === "countdown");
await page.evaluate(() => { window.__NONCE_RUSH__.skipCountdown(); window.__NONCE_RUSH__.autoplay(true); });
// Let shaders compile and the first waves settle, then measure real rAF cadence (no screenshots during measurement).
await page.waitForTimeout(2600);
const res = await page.evaluate((secs) => new Promise((resolve) => {
  const samples = [];
  let frames = 0;
  const t0 = performance.now();
  let last = t0;
  function tick(t) {
    frames++;
    samples.push(t - last);
    last = t;
    if (t - t0 >= secs * 1000) {
      const sorted = [...samples].sort((a, b) => a - b);
      const total = (t - t0) / 1000;
      const s = window.__NONCE_RUSH__.state();
      resolve({
        fps: +(frames / total).toFixed(1),
        p50ms: +sorted[Math.floor(sorted.length * 0.5)].toFixed(1),
        p95ms: +sorted[Math.floor(sorted.length * 0.95)].toFixed(1),
        maxMs: +sorted[sorted.length - 1].toFixed(1),
        quality: s.quality,
        reportedFps: +s.fps.toFixed(1),
        pixelRatio: s.pixelRatio,
        sim: { t: +s.sim.time.toFixed(2), s: +s.sim.s.toFixed(1) },
        audio: s.audio.state,
      });
    } else requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}), seconds);
const info = await page.evaluate(() => { const c = document.createElement("canvas"); const gl = c.getContext("webgl2"); const e = gl.getExtension("WEBGL_debug_renderer_info"); return e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : "unknown"; });
console.log(JSON.stringify({ quality: q, viewport: `${w}x${h}${mobile ? " @2x mobile" : ""}`, ...res, renderer: info, errors: errors.join(" | ") || "none" }));
await browser.close();
