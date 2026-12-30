// Gameplay probe: start a daily run, capture frames at intervals, log console errors.
import { chromium } from "@playwright/test";

const w = Number(process.argv[2] || 1440);
const h = Number(process.argv[3] || 900);
const mobile = process.argv[4] === "mobile";
const prefix = process.argv[5] || "/tmp/opencode/play";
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
const page = await ctx.newPage();
const logs = [];
page.on("console", (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on("pageerror", (e) => logs.push(`[pageerror] ${e.message}\n${e.stack || ""}`));
await page.goto("http://localhost:5173/?debug=1", { waitUntil: "domcontentloaded" });
await page.waitForSelector('#app[data-screen="title"]', { timeout: 20000 });
await page.waitForTimeout(800);
await page.screenshot({ path: `${prefix}-title.png` });
const startSel = mobile ? '[data-touch="jump"]' : "#btn-start";
if (mobile) {
  await page.tap("#btn-start");
} else {
  await page.click("#btn-start");
}
await page.waitForTimeout(450);
await page.screenshot({ path: `${prefix}-countdown.png` });
await page.waitForFunction(() => document.getElementById("app")?.dataset.screen === "running", null, { timeout: 8000 });
console.log("RUNNING", JSON.stringify(await page.evaluate(() => window.__NONCE_RUSH__.state())));
await page.waitForTimeout(1200);
await page.screenshot({ path: `${prefix}-run1.png` });
if (!mobile) {
  // Play a little: switch lanes, jump, dash
  await page.keyboard.press("KeyD");
  await page.waitForTimeout(140);
  await page.keyboard.press("Space");
  await page.waitForTimeout(350);
  await page.screenshot({ path: `${prefix}-run2.png` });
  await page.keyboard.press("ShiftLeft");
  await page.waitForTimeout(180);
  await page.screenshot({ path: `${prefix}-run3.png` });
}
await page.waitForTimeout(1800);
await page.screenshot({ path: `${prefix}-run4.png` });
console.log("LATER", JSON.stringify(await page.evaluate(() => window.__NONCE_RUSH__.state())));
console.log(logs.filter((l) => /pageerror|\[error\]/.test(l)).join("\n"));
await browser.close();
