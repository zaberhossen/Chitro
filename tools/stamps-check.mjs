// Draws every textured brush at 100% zoom as a zigzag + loop, for visual review.
import { chromium } from 'playwright-core';
const url = process.argv[2] ?? 'http://localhost:5199/';
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--use-angle=metal'] });
const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
await page.goto(url + '?new&w=1400&h=900');
await page.waitForSelector('.layerpanel');
await page.keyboard.press('1');
const cdp = await ctx.newCDPSession(page);
const pen = (type, x, y, force) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'pen', force });
async function stroke(pts) {
  await pen('mousePressed', ...pts[0]);
  for (const p of pts.slice(1)) await pen('mouseMoved', ...p);
  await pen('mouseReleased', pts.at(-1)[0], pts.at(-1)[1], 0);
}
const names = ['Pencil', 'Ink Pen', 'Calligraphy', 'Paintbrush', 'Chalk', 'Charcoal', 'Spray', 'Watercolor'];
for (let i = 0; i < names.length; i++) {
  await page.getByRole('button', { name: names[i], exact: true }).first().click();
  const x0 = 330 + (i % 4) * 230, y0 = 130 + Math.floor(i / 4) * 330;
  const pts = [];
  for (let k = 0; k <= 120; k++) {
    const t = k / 120;
    // zigzag down, then a loop
    const x = t < 0.5 ? x0 + (Math.abs(((t * 8) % 2) - 1)) * 160 : x0 + 80 + Math.cos((t - 0.5) * 4 * Math.PI) * 70;
    const y = t < 0.5 ? y0 + t * 300 : y0 + 220 + Math.sin((t - 0.5) * 4 * Math.PI) * 50;
    pts.push([x, y, 0.2 + 0.8 * Math.sin(t * Math.PI)]);
  }
  await stroke(pts);
}
await page.keyboard.press('Tab');
await page.waitForTimeout(200);
await page.screenshot({ path: '/tmp/sketch-smoke1/stamps.png' });
await browser.close();
