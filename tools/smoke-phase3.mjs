// Phase 3 visual check: new UI, blend modes, selection, fill, gradient, merge.
// Usage: node tools/smoke-phase3.mjs [url] [outDir]
import { chromium } from 'playwright-core';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://localhost:5199/';
const out = process.argv[3] ?? '/tmp/sketch-smoke3';
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--use-angle=metal'] });
const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errors.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
await page.addInitScript(() => localStorage.removeItem('graphite:settings'));
await page.goto(url + '?new&w=1200&h=800');
await page.waitForSelector('.statusbar');
await page.keyboard.press('1');
const cdp = await ctx.newCDPSession(page);
const pen = (type, x, y, force = 1, mods = 0) => cdp.send('Input.dispatchMouseEvent', {
  type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'pen', force, modifiers: mods,
});
async function stroke(pts, mods = 0) {
  await pen('mousePressed', pts[0][0], pts[0][1], pts[0][2] ?? 1, mods);
  for (const p of pts.slice(1)) await pen('mouseMoved', p[0], p[1], p[2] ?? 1, mods);
  await pen('mouseReleased', pts.at(-1)[0], pts.at(-1)[1], 0, mods);
}
const seg = (x0, y0, x1, y1, n = 30) => Array.from({ length: n }, (_, i) => { const t = i / (n - 1); return [x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, 1]; });
const click = async (x, y, mods = 0) => { await pen('mousePressed', x, y, 1, mods); await pen('mouseReleased', x, y, 0, mods); };
const tile = async (name) => { await page.locator('.tile').filter({ has: page.locator('span', { hasText: new RegExp(`^${name}$`) }) }).first().click(); };
const btn = (label) => page.getByRole('button', { name: label, exact: true }).first().click();
const hex = async (h) => { if (!(await page.locator('.pp-color').count())) { await page.keyboard.press('Escape'); await page.locator('.tw-color').click(); } const i = page.locator('.hexrow input').first(); await i.fill(h); await i.press('Enter'); await page.keyboard.press('Escape'); };
const shot = (n) => page.screenshot({ path: `${out}/${n}.png` });
const wait = (ms) => page.waitForTimeout(ms);
const box = await page.locator('canvas').boundingBox();
const X = (x) => box.x + 200 + x, Y = (y) => box.y + 120 + y;

await shot('0-ui');

// Bands to blend over
await (async () => { for (let i = 0; i < 3 && !(await page.locator('.pp-brushes').count()); i++) await page.locator('.rail-btn').first().click(); })(); await page.locator('.pp-brushes .chips button').filter({ hasText: new RegExp(`^${'Paint'}$`) }).first().click();
await tile('Round Brush');
await page.locator('.pp-brushes input[type=range]').first().fill('100');
await page.keyboard.press('Escape');
await hex('#2e7dd7');
await stroke(seg(X(0), Y(40), X(700), Y(40)));
await hex('#f2d13d');
await stroke(seg(X(0), Y(90), X(700), Y(90)));

// New layer in Multiply with a red stroke crossing both bands
await page.getByRole('button', { name: 'New layer (Shift+N)' }).click();
await page.locator('.layerprops select').selectOption('multiply');
await hex('#d64545');
await stroke(seg(X(100), Y(0), X(100), Y(140)));
await page.locator('.layerprops select').selectOption('screen');
await page.getByRole('button', { name: 'New layer (Shift+N)' }).click();
await page.locator('.layerprops select').selectOption('difference');
await hex('#ffffff');
await stroke(seg(X(300), Y(0), X(300), Y(140)));
await wait(100);
await shot('1-blend');

// Selection: rect select, then paint across (clipped)
await page.getByRole('button', { name: 'New layer (Shift+N)' }).click();
await page.keyboard.press('s');
await stroke(seg(X(0), Y(200), X(300), Y(320), 8));
await page.keyboard.press('b');
await hex('#3fa66b');
await stroke(seg(X(-40), Y(260), X(400), Y(260)));
await wait(300);
await shot('2-select-clip');
// Ellipse subtract with Alt
await page.keyboard.press('s');
await page.getByRole('button', { name: 'Ellipse', exact: true }).click();
await stroke(seg(X(500), Y(200), X(700), Y(320), 8));
await page.getByRole('button', { name: 'Lasso', exact: true }).click();
const lasso = Array.from({ length: 40 }, (_, i) => { const a = (i / 40) * Math.PI * 2; return [X(820 + Math.cos(a) * 60), Y(260 + Math.sin(a) * 50 + Math.sin(a * 5) * 10), 1]; });
await stroke(lasso, 2 /* ctrl? */);
await wait(200);
await shot('3-selections');
await page.keyboard.press('Meta+d');

// Flood fill: outline + fill
await page.keyboard.press('b');
await (async () => { for (let i = 0; i < 3 && !(await page.locator('.pp-brushes').count()); i++) await page.locator('.rail-btn').first().click(); })(); await page.locator('.pp-brushes .chips button').filter({ hasText: new RegExp(`^${'Inks'}$`) }).first().click();
await tile('Ink Pen');
await page.keyboard.press('Escape');
await hex('#16161a');
const ring = Array.from({ length: 60 }, (_, i) => { const a = (i / 59) * Math.PI * 2; return [X(100 + Math.cos(a) * 70), Y(460 + Math.sin(a) * 60), 1]; });
await stroke(ring);
await page.keyboard.press('g');
await hex('#e98b2a');
await click(X(100), Y(460));
await wait(800);
// Gradient
await page.getByRole('button', { name: 'Radial gradient (drag)' }).click();
await hex('#6b4fd8');
await stroke(seg(X(400), Y(460), X(520), Y(520), 12));
await wait(200);
await shot('4-fill-gradient');

// Transform: select the orange disc's layer content, move + rotate + scale, commit
await page.keyboard.press('s');
await page.getByRole('button', { name: 'Rectangle', exact: true }).click();
await stroke(seg(X(20), Y(390), X(180), Y(530), 8));
await page.keyboard.press('v');
await wait(400);
await shot('5a-transform-start');
await stroke(seg(X(100), Y(460), X(160), Y(600), 10));           // move (drag inside)
await stroke(seg(X(260), Y(560), X(200), Y(720), 10));           // rotate (drag outside)
await wait(150);
await shot('5b-transform-live');
await page.keyboard.press('Enter');
await wait(300);
await shot('5c-transform-done');

// Merge visible + undo
await page.getByRole('button', { name: 'More layer actions' }).click();
await page.getByRole('button', { name: 'Merge visible' }).click();
await wait(300);
const nAfterMerge = await page.locator('.layer:not(.background)').count();
await shot('6-merged');
await page.keyboard.press('Meta+z');
await wait(300);
const nAfterUndo = await page.locator('.layer:not(.background)').count();

// ── Drawing aids, shapes, text (fresh doc) ──
await page.goto(url + '?new&w=1200&h=800');
await page.waitForSelector('.statusbar');
await page.keyboard.press('1');
await (async () => { for (let i = 0; i < 3 && !(await page.locator('.pp-brushes').count()); i++) await page.locator('.rail-btn').first().click(); })(); await page.locator('.pp-brushes .chips button').filter({ hasText: new RegExp(`^${'Inks'}$`) }).first().click();
await tile('Ink Pen');
await page.keyboard.press('Escape');
await hex('#16161a');
// Radial symmetry (6): one stroke → six
await page.getByRole('button', { name: 'Symmetry', exact: true }).click();
await page.getByRole('button', { name: 'Radial', exact: true }).click();
const C = [box.x + box.width / 2, box.y + box.height / 2];
await stroke(Array.from({ length: 30 }, (_, i) => [C[0] + 40 + i * 4, C[1] - 20 + Math.sin(i / 4) * 25, 1]));
await shot('7-symmetry');
await page.getByRole('button', { name: 'Symmetry off' }).click();
// Ruler: wobbly stroke near the ruler snaps straight
await page.getByRole('button', { name: 'Ruler', exact: true }).click();
await wait(100);
const rulerY = box.y + (box.height - 800) / 2 + 400; // doc y = 400 at 100%
await stroke(Array.from({ length: 30 }, (_, i) => [box.x + 400 + i * 10, rulerY + 20 + Math.sin(i) * 8, 1]));
await shot('8-ruler');
await page.getByRole('button', { name: 'Guide off' }).click();
// Perspective 2-point
await page.getByRole('button', { name: 'Perspective guide', exact: true }).click();
await wait(100);
await stroke(seg(C[0] - 250, C[1] + 200, C[0] - 130, C[1] + 215, 20));
await stroke(seg(C[0] + 150, C[1] + 200, C[0] + 260, C[1] + 210, 20));
await stroke(seg(C[0], C[1] + 120, C[0] + 8, C[1] + 330, 20));
await shot('9-perspective');
await page.getByRole('button', { name: 'Guide off' }).click();
// Shapes
await page.keyboard.press('u');
await page.getByRole('button', { name: 'Rectangle', exact: true }).click();
await stroke(seg(box.x + 120, box.y + 520, box.x + 320, box.y + 640, 8));
await page.getByRole('button', { name: 'Ellipse', exact: true }).click();
await page.locator('.optcheck input').check();
await hex('#e98b2a');
await stroke(seg(box.x + 360, box.y + 520, box.x + 520, box.y + 640, 8));
// Text
await page.keyboard.press('t');
await hex('#2e7dd7');
await click(box.x + 600, box.y + 540);
await wait(200);
await page.keyboard.type('Hello Graphite');
await page.keyboard.press('Meta+Enter');
await wait(300);
await page.keyboard.press('b');
await shot('10-shapes-text');
// Ellipse guide + French curve: rough strokes near them follow the guide
await page.getByRole('button', { name: 'New layer (Shift+N)' }).click();
await page.getByRole('button', { name: 'Layer 1' }).count();
await page.getByRole('button', { name: 'Ellipse guide', exact: true }).click();
await hex('#c54fa4');
// default ellipse: centre (600,400), rx = 240, ry = 144 (doc px)
const D = (x, y) => [box.x + (box.width - 1200) / 2 + x, box.y + (box.height - 800) / 2 + y];
await stroke(Array.from({ length: 40 }, (_, i) => { const a = -0.3 + i * 0.05; const [x, y] = D(600 + Math.cos(a) * 255, 400 + Math.sin(a) * 130); return [x, y + Math.sin(i) * 6, 1]; }));
await page.getByRole('button', { name: 'French curve', exact: true }).click();
await hex('#3fa66b');
const cpts = Array.from({ length: 30 }, (_, i) => { const t = i / 29, r = 0.25 + 0.75 * t, a = -0.4 + t * 1.55 * Math.PI; return D(600 + r * Math.cos(a) * 240 + 10, 400 + 0.62 * r * Math.sin(a) * 240 + 8); }).map(([x, y]) => [x, y, 1]);
await stroke(cpts);
await wait(100);
await shot('11-ellipse-curve');
await page.getByRole('button', { name: 'Guide off' }).click();

console.log('layers after merge:', nAfterMerge, 'after undo:', nAfterUndo);
console.log('errors:', errors.length ? errors.join('\n') : 'none');
await browser.close();
