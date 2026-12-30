import { chromium } from '@playwright/test';
const browser = await chromium.launch({ channel: 'chromium', headless: true, args: ['--use-angle=gl','--ignore-gpu-blocklist','--autoplay-policy=no-user-gesture-required'] });
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
await page.goto('http://localhost:5173/?debug=1', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#app[data-screen="title"]', { timeout: 20000 });
const t0 = Date.now();
for (const wait of [800, 5600, 5600, 5600]) {
  await page.waitForTimeout(wait);
  const info = await page.evaluate(() => { const g = window.__game; const c = g.cameraRig.camera.position; const p = g.player.root.position; return { dt: (performance.now())/1000, shot: g?.cameraRig?.titleShot, shotTime: g?.cameraRig?.titleShotTime, phase: g?.phase, s: g?.sim?.s, cam: [c.x.toFixed(1), c.y.toFixed(1), c.z.toFixed(1)], player: [p.x.toFixed(1), p.y.toFixed(1), p.z.toFixed(1)] }; });
  console.log(Date.now()-t0, JSON.stringify(info));
}
await browser.close();
