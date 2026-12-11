// Infinite canvas, background patterns, themes. Also writes README screenshots with SHOTS=1.
// Usage: node tools/smoke-infinite.mjs [url] [outDir]
import { chromium } from 'playwright-core';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://localhost:5199/';
const out = process.argv[3] ?? '/tmp/sketch-infinite';
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--use-angle=metal'] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, acceptDownloads: true });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(`[console] ${m.text()}`); });
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
await page.addInitScript(() => localStorage.removeItem('graphite:settings'));
await page.goto(url + '?new&infinite&bench');
await page.waitForSelector('.layerpanel');
await page.waitForFunction(() => window.__bench);
const cdp = await ctx.newCDPSession(page);
const pen = (type, x, y, force = 0.8) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'pen', force });
async function stroke(pts) {
  await pen('mousePressed', pts[0][0], pts[0][1]);
  for (const p of pts.slice(1)) await pen('mouseMoved', p[0], p[1]);
  await pen('mouseReleased', pts.at(-1)[0], pts.at(-1)[1], 0);
}
const curve = (cx, cy, rx, ry, a0, a1, n = 60) => Array.from({ length: n }, (_, i) => { const t = a0 + (a1 - a0) * i / (n - 1); return [cx + Math.cos(t) * rx, cy + Math.sin(t) * ry]; });
const wait = (ms) => page.waitForTimeout(ms);
const ok = (cond, msg) => { if (!cond) errors.push(`[check] ${msg}`); console.log(cond ? '✓' : '✗', msg); };
const doc = () => page.evaluate(() => {
  const e = window.__bench.engine;
  return { w: e.doc.width, h: e.doc.height, ox: e.doc.originX, oy: e.doc.originY, tiles: e.layers.reduce((n, l) => n + l.tiles.size, 0), bounds: e.tileBounds(), zoom: e.viewport.zoom };
});
const setStore = (patch) => page.evaluate((p) => window.__bench.engine && document.dispatchEvent(new CustomEvent('x')) && p, patch);

const d0 = await doc();
console.log('start', d0);
ok(Math.abs(d0.zoom - 1) < 0.01, 'infinite canvas opens at 100%');
const canvasPx = await page.evaluate(() => { const c = document.querySelector('canvas'); const r = c.getBoundingClientRect(); return { w: r.width, h: r.height }; });

// 1. draw in the middle
await stroke(curve(720, 470, 160, 90, Math.PI, Math.PI * 2.6));
await wait(150);
const d1 = await doc();
ok(d1.tiles > 0, 'stroke landed');

await page.mouse.move(720, 520);
// 2. pan far right & down: canvas must grow right/bottom
for (let i = 0; i < 20; i++) await page.mouse.wheel(120, 0);
await wait(500);
const d2 = await doc();
console.log('after pan right', d2);
ok(d2.w > d1.w && d2.ox === d1.ox, 'grew to the right without moving content keys');

// 3. pan far left & up: grows left/top, content stays put on screen
for (let i = 0; i < 45; i++) await page.mouse.wheel(-120, 0);
for (let i = 0; i < 40; i++) await page.mouse.wheel(1, -30);
await wait(500);
const d3 = await doc();
console.log('after pan left/up', d3);
ok(d3.ox < d1.ox && d3.oy < d1.oy, 'grew to the left and top (origin moved)');
ok(d3.bounds.x === d1.bounds.x + (d1.ox - d3.ox) * 256 && d3.bounds.y === d1.bounds.y + (d1.oy - d3.oy) * 256, 'existing drawing shifted with the canvas');
await stroke(curve(720, 470, 120, 120, 0, Math.PI * 1.8));
await wait(150);
const d4 = await doc();

// 4. undo both strokes (the first one predates the growth)
await page.keyboard.press('Meta+z');
await page.keyboard.press('Meta+z');
await wait(150);
const d5 = await doc();
ok(d5.tiles === 0, `undo across growth clears both strokes (tiles ${d4.tiles} → ${d5.tiles})`);
await page.keyboard.press('Meta+Shift+z');
await page.keyboard.press('Meta+Shift+z');
await wait(150);
ok((await doc()).tiles === d4.tiles, 'redo restores both');

// 5. pattern + theme via the paper popover
await page.getByRole('button', { name: 'Background & infinite canvas' }).click();
await page.getByRole('radio', { name: 'Dots' }).click();
await page.keyboard.press('Escape');
const pat = await page.evaluate(() => window.__bench.engine.renderer.pattern.kind);
ok(pat === 'dots', 'dots pattern on');
await page.getByRole('button', { name: /Switch to (light|dark) mode/ }).click();
await wait(100);
const theme1 = await page.evaluate(() => document.documentElement.dataset.theme);
ok(!!theme1, `theme toggles (${theme1})`);

// 6. fit frames the drawing; export PNG is the drawing, not the canvas
await page.keyboard.press('f');
await wait(200);
const dl = page.waitForEvent('download');
await page.evaluate(() => import('/src/ui/export.ts').then((m) => m.exportDoc(window.__bench.engine, 'png')));
const file = await (await dl).path();
const png = fs.readFileSync(file);
const pw = png.readUInt32BE(16), ph = png.readUInt32BE(20);
const d6 = await doc();
console.log('png', pw, ph, 'canvas', d6.w, d6.h);
ok(pw < d6.w && ph < d6.h && pw > 200, 'PNG export is cropped to the drawing');

// Cost of one growth step (4 tiles each side) with 12 layers.
const growMs = await page.evaluate(async () => {
  const e = window.__bench.engine;
  for (let i = 0; i < 11; i++) e.duplicateLayer?.(e.doc.activeId);
  await new Promise((r) => requestAnimationFrame(r));
  const t0 = performance.now();
  e.growCanvas(4, 4, 4, 4);
  e.ensureCachesForBench?.();
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return { ms: performance.now() - t0, layers: e.layers.length, w: e.doc.width, h: e.doc.height };
});
console.log('one growth step incl. next frame:', growMs);
for (let i = 0; i < 11; i++) await page.keyboard.press('Meta+z');

// 7. save + reload keeps it infinite and the content
await page.keyboard.press('Meta+s');
await wait(1200);
await page.goto(url + '?bench');
await page.waitForFunction(() => window.__bench);
await wait(800);
const d7 = await doc();
ok(await page.evaluate(() => window.__bench.engine.infinite), 'reloaded as infinite');
ok(d7.tiles === d6.tiles && d7.w >= d6.w, `reload keeps content (${d7.tiles} tiles, ${d7.w}×${d7.h})`);
await page.screenshot({ path: `${out}/infinite.png` });

console.log(errors.length ? `\n${errors.length} problem(s):\n${errors.join('\n')}` : '\nno errors');
await browser.close();
process.exit(errors.length ? 1 : 0);
