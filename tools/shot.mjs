// Screenshot helper: node tools/shot.mjs <url> <out.png> [width] [height] [waitAfterTitleMs] [mobile]
import { chromium } from "@playwright/test";

const url = process.argv[2] || "http://localhost:5173/?debug=1";
const out = process.argv[3] || "/tmp/opencode/title.png";
const w = Number(process.argv[4] || 1440);
const h = Number(process.argv[5] || 900);
const wait = Number(process.argv[6] || 2500);
const mobile = process.argv[7] === "mobile";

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
});
const page = await ctx.newPage();
const logs = [];
page.on("console", (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on("pageerror", (e) => logs.push(`[pageerror] ${e.message}\n${e.stack || ""}`));
await page.goto(url, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => {
  const s = document.getElementById("app")?.dataset.screen;
  return s && s !== "loading";
}, null, { timeout: 20000 }).catch(() => {});
await page.waitForTimeout(wait);
await page.screenshot({ path: out });
const state = await page.evaluate(() => window.__NONCE_RUSH__?.state?.() ?? null);
console.log("STATE", JSON.stringify(state));
const bad = logs.filter((l) => /pageerror|\[error\]/.test(l));
if (bad.length) console.log("ERRORS\n" + bad.join("\n"));
await browser.close();
