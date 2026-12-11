// How dark a committed pencil scribble looks at different zoom levels, and
// mid-stroke vs after pen-up. Usage: node tools/zoom-density.mjs [url]   (DPR=2 for retina)
import { chromium } from 'playwright-core';
const url = process.argv[2] ?? 'http://localhost:5199/';
const dpr = +(process.env.DPR ?? 2);
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--use-angle=metal'] });
const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 }, deviceScaleFactor: dpr });
const page = await ctx.newPage();
await page.addInitScript(() => {
  localStorage.setItem('graphite:settings', JSON.stringify({ version: 2, state: { brushId: 'pencil', brushes: { pencil: { size: 2.2, opacity: 0.88 } } } }));
});
await page.goto(url + '?new&w=1600&h=1200');
await page.waitForSelector('.layerpanel');
await page.keyboard.press('1');
const cdp = await ctx.newCDPSession(page);
const pen = (type, x, y, force) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'pen', force });

// Ink in the screen region around the canvas centre: mean of the darkest 2% of pixels.
async function ink(label) {
  await page.mouse.move(5, 795);
  await page.waitForTimeout(120);
  const png = await page.screenshot({ clip: { x: 350, y: 250, width: 500, height: 300 } });
  const v = await page.evaluate(async (b64) => {
    const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
    const c = new OffscreenCanvas(img.width, img.height); const g = c.getContext('2d'); g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, img.width, img.height).data;
    const vals = []; for (let i = 0; i < d.length; i += 4) vals.push(1 - d[i] / 255);
    vals.sort((a, b) => b - a);
    const n = Math.max(1, Math.floor(vals.length * 0.003));
    let s = 0; for (let i = 0; i < n; i++) s += vals[i];
    return Math.round((s / n) * 100);
  }, png.toString('base64'));
  console.log(label.padEnd(26), v + '%');
}

// Scribble: 6 horizontal lines around the centre (600, 400).
async function scribble(release) {
  for (let l = 0; l < 6; l++) {
    const y = 360 + l * 16;
    await pen('mousePressed', 500, y, 0.6);
    for (let k = 1; k <= 50; k++) await pen('mouseMoved', 500 + k * 4, y + Math.sin(k / 5) * 6, 0.6);
    if (release || l < 5) await pen('mouseReleased', 700, y, 0);
  }
}
for (const z of [['100%', 0], ['64%', 2], ['41%', 4], ['26%', 6]]) {
  await page.keyboard.press('1');
  for (let i = 0; i < z[1]; i++) await page.keyboard.press('-');
  if (z[1] === 0) { await scribble(false); await ink('100% while drawing'); await pen('mouseReleased', 700, 440, 0); }
  await ink(`${z[0]} committed`);
}
await page.keyboard.press('1');
for (let i = 0; i < 4; i++) await page.keyboard.press('-');
await scribble(false);
await ink('41% while drawing');
await pen('mouseReleased', 700, 440, 0);
await ink('41% after pen-up');
await browser.close();
