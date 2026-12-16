// Phase 3 check: blend modes, selection, fill, gradient, transform, merge,
// then drawing aids (symmetry, ruler, perspective, ellipse, French curve), shapes and text.
// Usage: node tools/smoke-phase3.mjs [url] [outDir]
import {
  launch, ready, outDir, ok, finish, step, pen, seg, wait, chooseBrush, setColor, setSize, precision, option,
  newLayer, setBlend, layerAction, layerCount, historySteps, activeTool,
} from './lib/ui.mjs';

const out = outDir('/tmp/sketch-smoke3');
const { browser, page, cdp, errors } = await launch({ width: 1600, height: 1000 });
await page.addInitScript(() => localStorage.removeItem('graphite:settings'));
await ready(page, '?new&w=1200&h=800&bench');
await page.keyboard.press('1');
const p = pen(cdp);
const stroke = (pts, modifiers = 0) => p.stroke(pts, { modifiers });
const shot = (n) => page.screenshot({ path: `${out}/${n}.png` });
const commits = async (label, draw) => step(label, async () => {
  const h = await historySteps(page);
  await draw();
  await wait(page, 100);
  const d = (await historySteps(page)) - h;
  ok(d === 1, `${label} commits one undo step (${d})`);
});
const selActive = () => page.evaluate(() => !!window.__bench.engine.selection.bounds);
const blends = () => page.evaluate(() => window.__bench.engine.layers.map((l) => l.blend));
const box = await page.locator('canvas').boundingBox();
const X = (x) => box.x + 200 + x, Y = (y) => box.y + 120 + y;

await shot('0-ui');

// Bands to blend over
await chooseBrush(page, 'Round Brush');
await setSize(page, 30);
await setColor(page, '#2e7dd7');
await stroke(seg(X(0), Y(40), X(700), Y(40)));
await setColor(page, '#f2d13d');
await stroke(seg(X(0), Y(90), X(700), Y(90)));

// New layer in Multiply with a red stroke crossing both bands
await newLayer(page);
await setBlend(page, 'multiply');
await setColor(page, '#d64545');
await stroke(seg(X(100), Y(0), X(100), Y(140)));
await setBlend(page, 'screen');
await newLayer(page);
await setBlend(page, 'difference');
await setColor(page, '#ffffff');
await stroke(seg(X(300), Y(0), X(300), Y(140)));
await wait(page, 100);
ok(JSON.stringify(await blends()) === JSON.stringify(['normal', 'screen', 'difference']), `blend-mode select sets each layer (${await blends()})`);
await shot('1-blend');

// Selection: rect select, then paint across (clipped)
await newLayer(page);
await page.keyboard.press('s');
ok(await page.locator('.optrow', { hasText: 'Select' }).isVisible(), 'S shows the selection options row');
await stroke(seg(X(0), Y(200), X(300), Y(320), 8));
ok(await selActive(), 'rectangle drag makes a selection');
await page.keyboard.press('b');
// Escape should only close the pop-up (app bug: it also reaches the global Escape shortcut → deselect).
await page.locator('.tw-color').click();
await page.keyboard.press('Escape');
ok(!(await page.locator('.pp-color').count()) && (await selActive()), 'Escape that closes the colour card keeps the selection');
if (!(await selActive())) { await page.keyboard.press('s'); await stroke(seg(X(0), Y(200), X(300), Y(320), 8)); await page.keyboard.press('b'); }
await setColor(page, '#3fa66b');
await commits('stroke inside a selection', () => stroke(seg(X(-40), Y(260), X(400), Y(260))));
await wait(page, 300);
await shot('2-select-clip');
// Ellipse, then a lasso added with Shift
await page.keyboard.press('s');
await option(page, 'Ellipse');
await stroke(seg(X(500), Y(200), X(700), Y(320), 8));
await option(page, 'Lasso');
const lasso = Array.from({ length: 40 }, (_, i) => { const a = (i / 40) * Math.PI * 2; return [X(820 + Math.cos(a) * 60), Y(260 + Math.sin(a) * 50 + Math.sin(a * 5) * 10), 1]; });
await stroke(lasso, 8 /* Shift = add */);
await wait(page, 200);
const sb = await page.evaluate(() => window.__bench.engine.selection.bounds);
ok(sb && sb.x + sb.w > 800, `Shift+lasso adds to the ellipse selection (bounds ${JSON.stringify(sb)})`);
await shot('3-selections');
await page.keyboard.press('Meta+d');
ok(!(await selActive()), '⌘D deselects');

// Flood fill: outline + fill
await chooseBrush(page, 'Ink Pen');
await setColor(page, '#16161a');
const ring = Array.from({ length: 60 }, (_, i) => { const a = (i / 59) * Math.PI * 2; return [X(100 + Math.cos(a) * 70), Y(460 + Math.sin(a) * 60), 1]; });
await stroke(ring);
await page.keyboard.press('g');
ok((await activeTool(page)) === 'Fill', 'G selects Fill');
// Same Escape bug: closing a pop-up with Escape switches Fill (or any non-brush tool) back to Brush.
await page.locator('.tw-color').click();
await page.keyboard.press('Escape');
ok((await activeTool(page)) === 'Fill', 'Escape that closes the colour card keeps the Fill tool');
await page.keyboard.press('g');
await setColor(page, '#e98b2a');
await commits('flood fill', async () => { await p.tap(X(100), Y(460)); await wait(page, 800); });
// Gradient
await option(page, 'Radial gradient (drag)');
await setColor(page, '#6b4fd8');
await commits('radial gradient', () => stroke(seg(X(400), Y(460), X(520), Y(520), 12)));
await wait(page, 200);
await shot('4-fill-gradient');

// Transform: select the orange disc's layer content, move + rotate, commit
await page.keyboard.press('s');
await option(page, 'Rectangle');
await stroke(seg(X(20), Y(390), X(180), Y(530), 8));
await page.keyboard.press('v');
await wait(page, 400);
ok(await page.locator('.optrow', { hasText: 'Transform' }).isVisible(), 'V shows the transform options row');
await shot('5a-transform-start');
await stroke(seg(X(100), Y(460), X(160), Y(600), 10)); // move (drag inside)
await stroke(seg(X(260), Y(560), X(200), Y(720), 10)); // rotate (drag outside)
await wait(page, 150);
await shot('5b-transform-live');
await commits('transform (Enter)', async () => { await page.keyboard.press('Enter'); await wait(page, 300); });
await shot('5c-transform-done');

// Merge visible + undo
const nBefore = await layerCount(page);
await layerAction(page, 'Merge visible');
await wait(page, 300);
const nAfterMerge = await layerCount(page);
await shot('6-merged');
await page.keyboard.press('Meta+z');
await wait(page, 300);
const nAfterUndo = await layerCount(page);
console.log('layers before merge:', nBefore, 'after merge:', nAfterMerge, 'after undo:', nAfterUndo);
ok(nBefore === 4 && nAfterMerge === 1, `Merge visible: ${nBefore} → ${nAfterMerge} layers`);
ok(nAfterUndo === nBefore, `undo restores the merged layers (${nAfterUndo})`);

// ── Drawing aids, shapes, text (fresh doc) ──
await ready(page, '?new&w=1200&h=800&bench');
await page.keyboard.press('1');
await chooseBrush(page, 'Ink Pen');
await setColor(page, '#16161a');
const symRow = page.locator('.optrow', { hasText: 'Symmetry' });
const guideRow = (label) => page.locator('.optrow').filter({ has: page.locator('.optlabel', { hasText: new RegExp(`^${label}$`) }) });
// Radial symmetry: one stroke → six
await precision.symmetry(page, 'Radial');
ok(await symRow.isVisible(), 'Precision → Radial symmetry shows its options row');
const C = [box.x + box.width / 2, box.y + box.height / 2];
await commits('radial-symmetry stroke', () => stroke(Array.from({ length: 30 }, (_, i) => [C[0] + 40 + i * 4, C[1] - 20 + Math.sin(i / 4) * 25, 1])));
await shot('7-symmetry');
await option(page, 'Symmetry off');
ok(!(await symRow.count()), 'Symmetry off removes the row');
// Ruler: wobbly stroke near the ruler snaps straight
await precision.guide(page, 'Ruler');
ok(await guideRow('Ruler').isVisible(), 'Precision → Ruler shows its options row');
await wait(page, 100);
const rulerY = box.y + (box.height - 800) / 2 + 400; // doc y = 400 at 100%
await commits('ruler stroke', () => stroke(Array.from({ length: 30 }, (_, i) => [box.x + 400 + i * 10, rulerY + 20 + Math.sin(i) * 8, 1])));
await shot('8-ruler');
await option(page, 'Guide off');
ok(!(await guideRow('Ruler').count()), 'Guide off removes the ruler row');
// Perspective 2-point
await precision.guide(page, 'Perspective');
await page.locator('.optrow button.txt', { hasText: '2-point' }).click();
ok((await page.locator('.optrow button.txt.on').innerText()) === '2-point', 'perspective row switches to 2-point');
await wait(page, 100);
await stroke(seg(C[0] - 250, C[1] + 200, C[0] - 130, C[1] + 215, 20));
await stroke(seg(C[0] + 150, C[1] + 200, C[0] + 260, C[1] + 210, 20));
await commits('perspective stroke', () => stroke(seg(C[0], C[1] + 120, C[0] + 8, C[1] + 330, 20)));
await shot('9-perspective');
await option(page, 'Guide off');
// Shapes
await page.keyboard.press('u');
await option(page, 'Rectangle');
await commits('rectangle shape', () => stroke(seg(box.x + 120, box.y + 520, box.x + 320, box.y + 640, 8)));
await option(page, 'Ellipse');
await page.locator('.optrow .optcheck', { hasText: 'Filled' }).locator('input').check();
await setColor(page, '#e98b2a');
await commits('filled ellipse shape', () => stroke(seg(box.x + 360, box.y + 520, box.x + 520, box.y + 640, 8)));
// Text
await page.keyboard.press('t');
await setColor(page, '#2e7dd7');
await commits('text', async () => {
  await p.tap(box.x + 600, box.y + 540);
  await wait(page, 200);
  await page.keyboard.type('Hello Chitro');
  await page.keyboard.press('Meta+Enter');
  await wait(page, 300);
});
await page.keyboard.press('b');
await shot('10-shapes-text');
// Ellipse guide + French curve: rough strokes near them follow the guide
await newLayer(page);
await precision.guide(page, 'Ellipse');
ok(await guideRow('Ellipse').isVisible(), 'Precision → Ellipse guide shows its row');
await setColor(page, '#c54fa4');
// default ellipse: centre (600,400), rx = 240, ry = 144 (doc px)
const D = (x, y) => [box.x + (box.width - 1200) / 2 + x, box.y + (box.height - 800) / 2 + y];
await commits('ellipse-guide stroke', () => stroke(Array.from({ length: 40 }, (_, i) => { const a = -0.3 + i * 0.05; const [x, y] = D(600 + Math.cos(a) * 255, 400 + Math.sin(a) * 130); return [x, y + Math.sin(i) * 6, 1]; })));
await precision.guide(page, 'French curve');
ok(await guideRow('French curve').isVisible(), 'Precision → French curve shows its row');
await setColor(page, '#3fa66b');
const cpts = Array.from({ length: 30 }, (_, i) => { const t = i / 29, r = 0.25 + 0.75 * t, a = -0.4 + t * 1.55 * Math.PI; return D(600 + r * Math.cos(a) * 240 + 10, 400 + 0.62 * r * Math.sin(a) * 240 + 8); }).map(([x, y]) => [x, y, 1]);
await commits('French-curve stroke', () => stroke(cpts));
await wait(page, 100);
await shot('11-ellipse-curve');
await option(page, 'Guide off');

ok(!errors.length, `no page / console errors ${errors.join(' | ')}`);
await finish(browser);
