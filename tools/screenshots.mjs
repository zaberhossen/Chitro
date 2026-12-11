// README screenshots: draws a small landscape on an infinite canvas, then captures
// dark + dots and light + grid. Usage: node tools/screenshots.mjs [url]
import { chromium } from 'playwright-core';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://localhost:5199/';
const out = new URL('../docs/', import.meta.url).pathname;
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--use-angle=metal'] });
const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1, colorScheme: 'dark' });
const page = await ctx.newPage();
await page.addInitScript(() => { if (!sessionStorage.getItem('shots')) { localStorage.clear(); sessionStorage.setItem('shots', '1'); } });
await page.goto(url + '?new&infinite&bench');
await page.waitForSelector('.layerpanel');
await page.waitForFunction(() => window.__bench);
const cdp = await ctx.newCDPSession(page);
const pen = (type, x, y, force) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'pen', force });
async function stroke(pts, p0 = 0.35, p1 = 0.9) {
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const f = p0 + (p1 - p0) * Math.sin(Math.PI * t); // light – heavy – light
    await pen(i === 0 ? 'mousePressed' : 'mouseMoved', pts[i][0], pts[i][1], f);
  }
  await pen('mouseReleased', pts.at(-1)[0], pts.at(-1)[1], 0);
}
const path = (f, n = 80) => Array.from({ length: n }, (_, i) => f(i / (n - 1)));
const hex = async (h) => { const i = page.locator('.hexrow input').first(); await i.fill(h); await i.press('Enter'); };
const set = async (cat, idx = 0, size) => {
  await page.locator('.pal-set').selectOption(cat);
  await page.locator('.pal-grid .tile').nth(idx).click();
  if (size) await page.evaluate((s) => { const r = document.querySelector('.palette input[type=range]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(r, s); r.dispatchEvent(new Event('input', { bubbles: true })); }, size);
};
const cx = 800, cy = 560;

// sun
await set('Markers', 0);
await hex('#ff8a65');
for (let r = 70; r > 6; r -= 12) await stroke(path((t) => [cx + 230 + Math.cos(t * 6.4) * r, cy - 250 + Math.sin(t * 6.4) * r]), 0.6, 1);
// hills (paint, layered blues/greens)
await set('Paint', 0);
const hills = [['#7c6cf6', 40, 0], ['#4f8fd8', 90, 1.3], ['#3fa66b', 140, 2.1]];
for (const [c, dy, ph] of hills) {
  await hex(c);
  for (let k = 0; k < 3; k++) await stroke(path((t) => [cx - 520 + t * 1040, cy + dy + k * 14 + Math.sin(t * 7 + ph) * 34]), 0.5, 1);
}
// mountains + birds + hatching (pencil)
await set('Pencils', 0);
await hex('#1f1f24');
await stroke(path((t) => { const x = cx - 470 + t * 900; const y = cy - 20 - Math.abs(((t * 4) % 1) - 0.5) * 340 + (t * 4 % 2 < 1 ? 0 : 60); return [x, y]; }, 120), 0.4, 0.8);
for (const [bx, by, s] of [[cx - 160, cy - 330, 1], [cx - 90, cy - 370, 0.8], [cx - 30, cy - 320, 0.65]]) {
  await stroke(path((t) => [bx - 30 * s + t * 30 * s, by - Math.sin(t * Math.PI) * 14 * s + t * 12 * s], 20), 0.3, 0.7);
  await stroke(path((t) => [bx + t * 30 * s, by + 12 * s - t * 12 * s - Math.sin(t * Math.PI) * 14 * s], 20), 0.3, 0.7);
}
for (let i = 0; i < 18; i++) await stroke(path((t) => [cx - 420 + i * 14 + t * 60, cy + 190 + t * 40], 12), 0.2, 0.6);
// ink signature
await set('Inks', 0);
await hex('#1f1f24');
await stroke(path((t) => [cx + 300 + t * 160, cy + 240 + Math.sin(t * 14) * 10 - t * 10], 60), 0.3, 1);

await page.keyboard.press('f');
await page.waitForTimeout(300);
await page.mouse.move(1500, 960);
const pick = async (name) => {
  await page.getByRole('button', { name: 'Background & infinite canvas' }).click();
  await page.getByRole('radio', { name }).click();
  await page.keyboard.press('Escape');
};
const theme = async (t) => {
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.locator('.seg button', { hasText: t }).click();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
};
await theme('Dark');
await pick('Dots');
await page.waitForTimeout(200);
await page.screenshot({ path: `${out}/screenshot-dark.png` });
await theme('Light');
await pick('Grid');
await page.waitForTimeout(200);
await page.screenshot({ path: `${out}/screenshot-light.png` });
// paper popover open
await page.getByRole('button', { name: 'Background & infinite canvas' }).click();
await page.getByRole('radio', { name: 'Dots' }).click();
await page.waitForTimeout(150);
await page.screenshot({ path: `${out}/screenshot-paper.png`, clip: { x: 900, y: 0, width: 700, height: 420 } });
await browser.close();
console.log('screenshots in docs/');
