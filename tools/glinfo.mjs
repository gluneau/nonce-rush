import { chromium } from '@playwright/test';
const browser = await chromium.launch({ channel: 'chromium', headless: true, args: ['--use-angle=gl','--ignore-gpu-blocklist'] });
const page = await browser.newPage();
await page.goto('http://localhost:5173/?debug=1', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#app[data-screen="title"]', { timeout: 25000 });
const info = await page.evaluate(() => {
  const c = document.createElement('canvas'); const gl = c.getContext('webgl2'); const ext = gl.getExtension('WEBGL_debug_renderer_info');
  return { renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER), vendor: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR), cores: navigator.hardwareConcurrency, mem: navigator.deviceMemory, dpr: devicePixelRatio, coarse: matchMedia('(pointer: coarse)').matches };
});
console.log(JSON.stringify(info));
await browser.close();
