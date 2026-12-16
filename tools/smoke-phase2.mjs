// Phase 2 visual check: blend brushes, tilt, markers, watercolor, Predictive Stroke, direct-stroke undo.
// Usage: node tools/smoke-phase2.mjs [url] [outDir]
import { chromium } from 'playwright-core';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://localhost:5199/';
const out = process.argv[3] ?? '/tmp/sketch-smoke2';
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--use-angle=metal'] });
const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errors.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
await page.addInitScript(() => localStorage.removeItem('graphite:settings'));
await page.goto(url + '?new&w=1300&h=940');
await page.waitForSelector('.statusbar');
await page.keyboard.press('1');
const cdp = await ctx.newCDPSession(page);
const pen = (type, x, y, force, tiltX = 0, tiltY = 0) => cdp.send('Input.dispatchMouseEvent', {
  type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'pen', force, tiltX, tiltY,
});
async function stroke(pts, tilt = [0, 0], step = 0) {
  await pen('mousePressed', pts[0][0], pts[0][1], pts[0][2] ?? 1, ...tilt);
  for (const p of pts.slice(1)) { await pen('mouseMoved', p[0], p[1], p[2] ?? 1, ...tilt); if (step) await page.waitForTimeout(step); }
  await pen('mouseReleased', pts.at(-1)[0], pts.at(-1)[1], 0, ...tilt);
}
const seg = (x0, y0, x1, y1, n = 40, p = (t) => 0.3 + 0.7 * Math.sin(t * Math.PI)) =>
  Array.from({ length: n }, (_, i) => { const t = i / (n - 1); return [x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, p(t)]; });
const pick = (name) => page.getByRole('button', { name, exact: true }).first().click();
const hex = async (h) => { if (!(await page.locator('.pp-color').count())) { await page.keyboard.press('Escape'); await page.locator('.tw-color').click(); } const i = page.locator('.hexrow input').first(); await i.fill(h); await i.press('Enter'); await page.keyboard.press('Escape'); };
const shot = (n) => page.screenshot({ path: `${out}/${n}.png` });
const canvasBox = await page.locator('canvas').boundingBox();
const X = (x) => canvasBox.x + 300 + x * 0.95, Y = (y) => canvasBox.y + 60 + y;

// Paint three colour bands to blend into.
await pick('Round Brush');
await page.locator('.quick input[type=range]').first().fill('560'); // ~48px
for (const [c, y] of [['#d64545', 40], ['#f2d13d', 80], ['#2e7dd7', 120]]) {
  await hex(c);
  for (let k = 0; k < 2; k++) await stroke(seg(X(0), Y(y + k * 14), X(1000), Y(y + k * 14), 50, () => 1));
}
// Blend tools across the bands, each in its own column.
const blend = ['Smudge', 'Blur', 'Paintbrush', 'Oil', 'Dodge', 'Burn', 'Sharpen', 'Wet Wash'];
for (let i = 0; i < blend.length; i++) {
  await pick(blend[i]);
  if (blend[i] === 'Paintbrush' || blend[i] === 'Oil' || blend[i] === 'Wet Wash') await hex('#3fa66b');
  const x = X(40 + i * 120);
  await stroke(seg(x, Y(10), x + 40, Y(190), 50));
}
await shot('1-blend');

// Undo the last direct stroke (Wet Wash) and check it's gone.
await page.keyboard.press('Meta+z');
await page.waitForTimeout(100);
await shot('2-undo-direct');

// Tilt: same pencil stroke upright vs tilted 55°.
await hex('#222226');
await pick('Soft Pencil');
await stroke(seg(X(0), Y(260), X(300), Y(260)), [0, 0]);
await stroke(seg(X(0), Y(300), X(300), Y(300)), [55, 0]);
// Chisel marker: azimuth changes the nib angle.
await pick('Chisel Marker');
await hex('#c54fa4');
await stroke(seg(X(360), Y(250), X(640), Y(250)), [40, 0]);
await stroke(seg(X(360), Y(310), X(640), Y(310)), [0, 40]);
// Watercolor glazes: overlapping strokes darken only across strokes.
await pick('Watercolor');
await hex('#2e7dd7');
await stroke(seg(X(700), Y(240), X(1000), Y(300)));
await stroke(seg(X(700), Y(320), X(1000), Y(250)));
// Texture brushes
for (const [name, y, c] of [['Pastel', 380, '#e98b2a'], ['Splatter', 440, '#6b4fd8'], ['Highlighter', 500, '#f2d13d'], ['Brush Pen', 560, '#16161a']]) {
  await pick(name); await hex(c);
  await stroke(seg(X(0), Y(y), X(500), Y(y + 20)), [30, 10], 0);
}

// Predictive Stroke: wobbly line, rough circle, rough ellipse
await page.keyboard.press('p');
await pick('Ink Pen'); await hex('#16161a');
let s = 3;
const r = () => ((s = (s * 16807) % 2147483647) / 2147483647 - 0.5);
await stroke(Array.from({ length: 50 }, (_, i) => [X(600) + i * 8, Y(420) + r() * 6, 0.8]));
await stroke(Array.from({ length: 70 }, (_, i) => { const a = (i / 69) * Math.PI * 2 * 0.96; const rr = 70 + r() * 10; return [X(700) + Math.cos(a) * rr, Y(560) + Math.sin(a) * rr, 0.8]; }));
await stroke(Array.from({ length: 80 }, (_, i) => { const a = (i / 79) * Math.PI * 2; return [X(950) + Math.cos(a) * 110 + r() * 6, Y(560) + Math.sin(a) * 50 + r() * 6, 0.8]; }));
const notice = await page.locator('.notice').innerText().catch(() => '(none)');
await page.keyboard.press('p');
await page.keyboard.press('Tab');
await page.waitForTimeout(200);
await shot('3-all');
await page.keyboard.press('Tab');

// Editor + pucks
await page.getByRole('button', { name: 'Edit brush…' }).click();
await page.waitForTimeout(150);
await shot('4-editor');
const puck = await page.locator('.brushpuck').boundingBox();
await page.mouse.move(puck.x + 26, puck.y + 26);
await page.mouse.down();
await page.mouse.move(puck.x + 106, puck.y - 30, { steps: 6 });
const readout = await page.locator('.puckreadout').innerText();
await page.mouse.up();

console.log('predictive notice (last):', notice);
console.log('puck readout:', readout);
console.log('HUD:', (await page.locator('.hud').innerText()).replace(/\n/g, ' | '));
console.log('errors:', errors.length ? errors.join('\n') : 'none');
await browser.close();
