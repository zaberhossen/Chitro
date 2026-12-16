// Phase 2 check: blend brushes, tilt, markers, watercolor, Predictive Stroke,
// direct-stroke undo, hide-UI, brush editor.
// Usage: node tools/smoke-phase2.mjs [url] [outDir]
import {
  launch, ready, outDir, ok, finish, step, pen, seg, wait, chooseBrush, setColor, setSize, openBrushes,
  historySteps, setRange,
} from './lib/ui.mjs';

const out = outDir('/tmp/sketch-smoke2');
const { browser, page, cdp, errors } = await launch({ width: 1600, height: 1000 });
await page.addInitScript(() => localStorage.removeItem('graphite:settings'));
await ready(page, '?new&w=1300&h=940&bench');
await page.keyboard.press('1');
const p = pen(cdp);
const press = (t) => 0.3 + 0.7 * Math.sin(t * Math.PI);
const stroke = (pts, [tiltX, tiltY] = [0, 0], o = {}) => p.stroke(pts, { tiltX, tiltY, ...o });
const shot = (n) => page.screenshot({ path: `${out}/${n}.png` });
const canvasBox = await page.locator('canvas').boundingBox();
const X = (x) => canvasBox.x + 300 + x * 0.95, Y = (y) => canvasBox.y + 60 + y;
/** Run `draw` and assert it added exactly one undo step. */
const commits = async (label, draw) => step(label, async () => {
  const h = await historySteps(page);
  await draw();
  await wait(page, 30);
  ok((await historySteps(page)) === h + 1, `${label} commits one undo step`);
});

// Paint three colour bands to blend into.
await chooseBrush(page, 'Round Brush');
const size = await setSize(page, 48);
ok(Math.abs(size - 48) <= 2, `size slider sets ~48 px (${size})`);
for (const [c, y] of [['#d64545', 40], ['#f2d13d', 80], ['#2e7dd7', 120]]) {
  await setColor(page, c);
  for (let k = 0; k < 2; k++) await stroke(seg(X(0), Y(y + k * 14), X(1000), Y(y + k * 14), 50));
}
// Blend tools across the bands, each in its own column.
const blend = ['Smudge', 'Blur', 'Paintbrush', 'Oil', 'Dodge', 'Burn', 'Sharpen', 'Wet Wash'];
for (let i = 0; i < blend.length; i++) {
  await chooseBrush(page, blend[i]);
  if (blend[i] === 'Paintbrush' || blend[i] === 'Oil' || blend[i] === 'Wet Wash') await setColor(page, '#3fa66b');
  const x = X(40 + i * 120);
  await commits(blend[i], () => stroke(seg(x, Y(10), x + 40, Y(190), 50, press)));
}
await shot('1-blend');

// Undo the last direct stroke (Wet Wash).
const hBefore = await historySteps(page);
await page.keyboard.press('Meta+z');
await wait(page, 100);
ok((await historySteps(page)) === hBefore - 1, '⌘Z undoes the direct (Wet Wash) stroke');
await shot('2-undo-direct');

// Tilt: same pencil stroke upright vs tilted 55°.
await setColor(page, '#222226');
await chooseBrush(page, 'Soft Pencil');
await commits('Soft Pencil upright', () => stroke(seg(X(0), Y(260), X(300), Y(260), 40, press), [0, 0]));
await commits('Soft Pencil tilted', () => stroke(seg(X(0), Y(300), X(300), Y(300), 40, press), [55, 0]));
// Chisel marker: azimuth changes the nib angle.
await chooseBrush(page, 'Chisel Marker');
await setColor(page, '#c54fa4');
await commits('Chisel Marker', () => stroke(seg(X(360), Y(250), X(640), Y(250), 40, press), [40, 0]));
await stroke(seg(X(360), Y(310), X(640), Y(310), 40, press), [0, 40]);
// Watercolor glazes: overlapping strokes darken only across strokes.
await chooseBrush(page, 'Watercolor');
await setColor(page, '#2e7dd7');
await commits('Watercolor', () => stroke(seg(X(700), Y(240), X(1000), Y(300), 40, press)));
await stroke(seg(X(700), Y(320), X(1000), Y(250), 40, press));
// Texture brushes
for (const [name, y, c] of [['Pastel', 380, '#e98b2a'], ['Splatter', 440, '#6b4fd8'], ['Highlighter', 500, '#f2d13d'], ['Brush Pen', 560, '#16161a']]) {
  await chooseBrush(page, name); await setColor(page, c);
  await commits(name, () => stroke(seg(X(0), Y(y), X(500), Y(y + 20), 40, press), [30, 10]));
}

// Predictive Stroke: wobbly line, rough circle, rough ellipse
const precisionOn = () => page.locator('.statusbar').getByRole('button', { name: /^Precision/ }).getAttribute('aria-pressed');
await page.keyboard.press('p');
ok((await precisionOn()) === 'true', 'P turns Predictive Stroke on (Precision button lights up)');
await chooseBrush(page, 'Ink Pen'); await setColor(page, '#16161a');
let s = 3;
const r = () => ((s = (s * 16807) % 2147483647) / 2147483647 - 0.5);
const notice = async () => (await page.locator('.notice').innerText().catch(() => '')).trim();
await stroke(Array.from({ length: 50 }, (_, i) => [X(600) + i * 8, Y(420) + r() * 6, 0.8]));
ok(/line/.test(await notice()), `wobbly line snaps to a line (${await notice()})`);
await stroke(Array.from({ length: 70 }, (_, i) => { const a = (i / 69) * Math.PI * 2 * 0.96; const rr = 70 + r() * 10; return [X(700) + Math.cos(a) * rr, Y(560) + Math.sin(a) * rr, 0.8]; }));
ok(/circle/.test(await notice()), `rough circle snaps to a circle (${await notice()})`);
await stroke(Array.from({ length: 80 }, (_, i) => { const a = (i / 79) * Math.PI * 2; return [X(950) + Math.cos(a) * 110 + r() * 6, Y(560) + Math.sin(a) * 50 + r() * 6, 0.8]; }));
ok(/ellipse/.test(await notice()), `rough ellipse snaps to an ellipse (${await notice()})`);
await page.keyboard.press('p');
ok((await precisionOn()) === 'false', 'P turns Predictive Stroke off again');

await page.keyboard.press('Tab');
await wait(page, 200);
ok(!(await page.locator('.statusbar').count()), 'Tab hides the interface');
await shot('3-all');
await page.keyboard.press('Tab');
ok(await page.locator('.statusbar').isVisible(), 'Tab brings it back');

// Brush editor: Brushes → Edit, change the angle, reset.
await step('brush editor', async () => {
  await openBrushes(page);
  await page.locator('.pp-brushes .pp-head').getByRole('button', { name: 'Edit', exact: true }).click();
  const ed = page.locator('.brusheditor');
  await ed.waitFor();
  ok((await ed.locator('.edhead b').innerText()) === 'Ink Pen', 'Edit opens the brush editor for the active brush');
  const angle = ed.locator('label.slider').filter({ has: page.locator('.row > span:first-child', { hasText: /^Angle$/ }) }).first();
  await setRange(angle.locator('input'), 30);
  ok((await angle.locator('.val').innerText()) === '30°', 'editor Angle slider changes the brush');
  await wait(page, 150);
  await shot('4-editor');
  await ed.getByRole('button', { name: 'Reset', exact: true }).click();
  ok((await angle.locator('.val').innerText()) === '0°', 'Reset restores the preset');
  await ed.getByRole('button', { name: 'Close' }).click();
  ok(!(await ed.count()), 'editor closes');
});

ok(!errors.length, `no page / console errors ${errors.join(' | ')}`);
await finish(browser);
