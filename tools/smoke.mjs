// Browser smoke test: drives the app with synthetic *pen* input via CDP
// (pressure + tilt) and saves screenshots. Usage: node tools/smoke.mjs [url] [outDir]
import { chromium } from 'playwright-core';

const url = process.argv[2] ?? 'http://localhost:5199/';
const out = process.argv[3] ?? '/tmp/sketch-smoke';
const fs = await import('node:fs');
fs.mkdirSync(out, { recursive: true });

const browser = await chromium.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
  args: ['--enable-gpu', '--use-angle=metal', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 2 });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
await page.goto(url);
await page.waitForSelector('.topbar');
const cdp = await page.context().newCDPSession(page);

async function pen(type, x, y, force, extra = {}) {
  await cdp.send('Input.dispatchMouseEvent', {
    type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1,
    pointerType: 'pen', force, tiltX: 20, tiltY: -10, ...extra,
  });
}
async function penStroke(points) {
  const [x0, y0, p0] = points[0];
  await pen('mousePressed', x0, y0, p0);
  for (const [x, y, p] of points.slice(1)) await pen('mouseMoved', x, y, p);
  const [xe, ye] = points.at(-1);
  await pen('mouseReleased', xe, ye, 0);
}
const wave = (x0, y0, len, amp, n = 120) =>
  Array.from({ length: n }, (_, i) => {
    const t = i / (n - 1);
    return [x0 + t * len, y0 + Math.sin(t * Math.PI * 3) * amp, Math.sin(t * Math.PI) * 0.95 + 0.02];
  });

// Brushes live in per-set palettes now: switch sets until the tile shows up.
async function chooseBrush(name) {
  for (let i = 0; i < 3 && !(await page.locator('.pp-brushes').count()); i++) await page.locator('.rail-btn').first().click();
  const sets = await page.locator('.pp-brushes .chips button').allTextContents();
  for (const set of sets) {
    await page.locator('.pp-brushes .chips button').filter({ hasText: new RegExp(`^${set}$`) }).first().click();
    const t = page.locator('.tile').filter({ has: page.locator('span', { hasText: new RegExp(`^${name}$`) }) }).first();
    if (await t.count()) { await t.click(); return page.keyboard.press('Escape'); }
  }
  throw new Error(`brush ${name} not found`);
}
const presets = ['Pencil', 'Ink Pen', 'Technical Pen', 'Felt Marker', 'Soft Brush', 'Airbrush', 'Chalk'];
let y = 150;
for (const name of presets) {
  await chooseBrush(name);
  await penStroke(wave(330, y, 700, 25));
  y += 95;
}
// marker overlap check: crossing strokes with a translucent marker
await chooseBrush('Felt Marker');
await penStroke(wave(1100, 160, 200, 0, 40).map(([x, yy]) => [x, yy + 40, 1]));
await penStroke(wave(1200, 100, 0.01, 0, 40).map(([, yy], i) => [1200, 100 + i * 4, 1]));
await page.waitForTimeout(200);
await page.screenshot({ path: `${out}/1-strokes.png` });

// eraser tool (CDP can't emulate the pen's eraser-tip bit, buttons & 32; check that on a real tablet)
await page.keyboard.press('e');
await penStroke(Array.from({ length: 40 }, (_, i) => [500 + i * 2, 100 + i * 18, 0.8]));
await page.keyboard.press('b');
await page.waitForTimeout(150);
await page.screenshot({ path: `${out}/2-eraser.png` });

await page.keyboard.press('Meta+z');
await page.waitForTimeout(150);
await page.screenshot({ path: `${out}/3-undo-eraser.png` });

// zoom in with wheel and rotate with Shift+Space drag
await page.mouse.move(700, 450);
for (let i = 0; i < 5; i++) await page.mouse.wheel(0, -100);
await page.keyboard.down('Space');
await page.keyboard.down('Shift');
await page.mouse.move(1000, 450);
await page.mouse.down();
await page.mouse.move(1000, 700, { steps: 10 });
await page.mouse.up();
await page.keyboard.up('Shift');
await page.keyboard.up('Space');
await page.waitForTimeout(150);
// draw while rotated + zoomed to check screen→doc mapping
await chooseBrush('Ink Pen');
await penStroke(wave(600, 300, 300, 40, 60));
await page.waitForTimeout(300);
await page.screenshot({ path: `${out}/4-zoom-rotate.png` });

const hud = await page.locator('.hud').innerText().catch(() => '(no hud)');
const toolbar = await page.locator('.topbar').innerText();
console.log('HUD:\n' + hud);
console.log('toolbar:', toolbar.replace(/\s+/g, ' '));
console.log('errors:', errors.length ? errors.join('\n') : 'none');
await browser.close();
