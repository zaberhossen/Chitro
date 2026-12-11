// Measures how dark each pencil gets at fixed pen pressures (peak darkness across the stroke).
// Usage: node tools/pencil-density.mjs [url]
import { chromium } from 'playwright-core';
const url = process.argv[2] ?? 'http://localhost:5199/';
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--use-angle=metal'] });
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
// SIZE / OPACITY env override every tested pencil (e.g. SIZE=2.2 OPACITY=0.88).
const over = {};
if (process.env.SIZE) over.size = +process.env.SIZE;
if (process.env.OPACITY) over.opacity = +process.env.OPACITY;
await page.addInitScript((over) => {
  localStorage.removeItem('graphite:settings');
  if (!Object.keys(over).length) return;
  const ids = ['pencil', 'pencil-hard', 'pencil-soft', 'colored-pencil'];
  localStorage.setItem('graphite:settings', JSON.stringify({ version: 2, state: { brushes: Object.fromEntries(ids.map((i) => [i, over])) } }));
}, over);
await page.goto(url + '?new&w=1200&h=800');
await page.waitForSelector('.layerpanel');
await page.keyboard.press('1');
const cdp = await ctx.newCDPSession(page);
const pen = (type, x, y, force) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'pen', force, tiltX: +(process.env.TILT ?? 0), tiltY: 0 });
const brushes = (process.env.BRUSHES ?? 'Pencil,Hard Pencil,Soft Pencil,Colored Pencil').split(',');
const pressures = [0.2, 0.4, 0.6, 0.8, 1.0];
const rows = [];
for (let b = 0; b < brushes.length; b++) {
  await page.getByRole('button', { name: brushes[b], exact: true }).first().click();
  for (let i = 0; i < pressures.length; i++) {
    const x0 = 420 + i * 150, y = 150 + b * 120;
    await pen('mousePressed', x0, y, pressures[i]);
    for (let k = 1; k <= 30; k++) await pen('mouseMoved', x0 + k * 4, y, pressures[i]);
    await pen('mouseReleased', x0 + 120, y, 0);
  }
}
await page.mouse.move(5, 895);
await page.waitForTimeout(150);
const png = await page.screenshot();
const res = await page.evaluate(async ({ b64, n, m }) => {
  const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
  const c = new OffscreenCanvas(img.width, img.height); const g = c.getContext('2d'); g.drawImage(img, 0, 0);
  const out = [];
  for (let b = 0; b < n; b++) { const row = [];
    for (let i = 0; i < m; i++) {
      const x0 = 420 + i * 150 + 30, y = 150 + b * 120;
      const d = g.getImageData(x0, y - 12, 60, 24).data;
      // per column: darkest pixel; then average over columns → "line density"
      let sum = 0;
      for (let x = 0; x < 60; x++) { let mn = 255; for (let yy = 0; yy < 24; yy++) mn = Math.min(mn, d[(yy * 60 + x) * 4]); sum += 1 - mn / 255; }
      row.push(Math.round((sum / 60) * 100));
    }
    out.push(row); }
  return out;
}, { b64: png.toString('base64'), n: brushes.length, m: pressures.length });
console.log('pressure      ' + pressures.map((p) => String(p).padStart(5)).join(''));
brushes.forEach((b, i) => console.log(b.padEnd(14) + res[i].map((v) => (v + '%').padStart(5)).join('')));
await page.screenshot({ path: '/tmp/pencil-density.png' });
await browser.close();
