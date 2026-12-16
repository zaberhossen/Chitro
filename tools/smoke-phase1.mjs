// Phase 1 browser check: layers, stamps, visibility, reorder, undo, autosave + reload, export.
// Usage: node tools/smoke-phase1.mjs [url] [outDir]
import { chromium } from 'playwright-core';
import fs from 'node:fs';

const url = process.argv[2] ?? 'http://localhost:5199/';
const out = process.argv[3] ?? '/tmp/sketch-smoke1';
fs.mkdirSync(out, { recursive: true });

const browser = await chromium.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
  args: ['--enable-gpu', '--use-angle=metal', '--ignore-gpu-blocklist'],
});
const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 }, deviceScaleFactor: 2, acceptDownloads: true });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errors.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
await page.goto(url + '?new');
await page.waitForSelector('.statusbar');
const cdp = await ctx.newCDPSession(page);
const pen = (type, x, y, force) => cdp.send('Input.dispatchMouseEvent', {
  type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'pen', force, tiltX: 10, tiltY: 5,
});
async function stroke(pts) {
  await pen('mousePressed', pts[0][0], pts[0][1], pts[0][2]);
  for (const p of pts.slice(1)) await pen('mouseMoved', p[0], p[1], p[2]);
  await pen('mouseReleased', pts.at(-1)[0], pts.at(-1)[1], 0);
}
const wave = (x0, y0, len, amp, n = 90) => Array.from({ length: n }, (_, i) => {
  const t = i / (n - 1);
  return [x0 + t * len, y0 + Math.sin(t * Math.PI * 2) * amp, 0.15 + Math.sin(t * Math.PI) * 0.8];
});
const shot = (n) => page.screenshot({ path: `${out}/${n}.png` });
const layerNames = () => page.locator('.layer .name').allInnerTexts();
const setColor = async (hex) => { if (!(await page.locator('.pp-color').count())) { await page.keyboard.press('Escape'); await page.locator('.tw-color').click(); } const i = page.locator('.hexrow input'); await i.fill(hex); await i.press('Enter'); await page.keyboard.press('Escape'); };

// Layer 1: big filled blob with the soft brush (red)
await setColor('#d64545');
await page.getByRole('button', { name: 'Soft Brush' }).click();
for (let k = 0; k < 6; k++) await stroke(wave(450, 300 + k * 30, 500, 20));

// Layer 2: stamp brushes (blue) on top
await page.locator('.layer-actions button[title^="New layer"]').click();
await setColor('#2e7dd7');
const stamps = ['Calligraphy', 'Dry Brush', 'Chalk', 'Charcoal', 'Spray'];
let y = 220;
for (const name of stamps) {
  await page.getByRole('button', { name, exact: true }).click();
  await stroke(wave(380, y, 700, 30));
  y += 95;
}
await page.waitForTimeout(600); // thumbnails
await shot('1-two-layers');
console.log('layers:', await layerNames());

// Hide layer 2, then show it again
const eye = page.locator('.layer .eye').first();
await eye.click();
await page.waitForTimeout(200);
await shot('2-top-hidden');
await eye.click();

// Move "Layer 1" (red) above "Layer 2" by dragging its row up
const rows = page.locator('.layers .layer:not(.background)');
const b1 = await rows.nth(1).boundingBox();
const b0 = await rows.nth(0).boundingBox();
await page.mouse.move(b1.x + 120, b1.y + b1.height / 2);
await page.mouse.down();
await page.mouse.move(b0.x + 120, b0.y + 4, { steps: 8 });
await page.mouse.up();
await page.waitForTimeout(200);
console.log('after reorder:', await layerNames());
await shot('3-reordered');

// Undo reorder, lower layer-2 opacity
await page.keyboard.press('Meta+z');
await page.locator('.layer').first().click();
const op = page.locator('.layer-opacity input');
await op.fill('40');
await page.waitForTimeout(200);
await shot('4-opacity');
console.log('after undo:', await layerNames());

// Eyedropper on the red area (through the top layer)
await page.keyboard.press('i');
await page.mouse.click(700, 360);
await page.locator('.tw-color').click();
const hex = await page.locator('.hexrow input').inputValue();
await page.keyboard.press('Escape');
console.log('picked:', hex, '→ tool back to', await page.locator('.toolbar button.on').first().getAttribute('title'));

// Autosave, then reload and check everything came back
await page.waitForFunction(() => document.querySelector('.savestatus')?.textContent === 'Saved', null, { timeout: 15000 });
const before = await layerNames();
await page.goto(url); // without ?new: should reopen the last document
await page.waitForSelector('.statusbar');
await page.waitForFunction(() => !document.querySelector('.loading'), null, { timeout: 15000 });
await page.waitForTimeout(800);
const after = await layerNames();
console.log('persisted layers:', JSON.stringify(before) === JSON.stringify(after) ? 'OK' : `MISMATCH ${before} vs ${after}`);
await shot('5-after-reload');

// Export PNG
const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'PNG' }).click()]);
const png = `${out}/export.png`;
await dl.saveAs(png);
console.log('export bytes:', fs.statSync(png).size);

// Docs dialog
await page.keyboard.press('Meta+o');
await page.waitForSelector('.gallery .card');
await page.waitForTimeout(300);
await shot('6-docs');
console.log('docs listed:', await page.locator('.gallery .card').count());

console.log('HUD:', (await page.locator('.hud').innerText()).replace(/\n/g, ' | '));
console.log('errors:', errors.length ? errors.join('\n') : 'none');
await browser.close();
