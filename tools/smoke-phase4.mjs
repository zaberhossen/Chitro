// Phase 4 check: export (PNG/JPG/WebP/TIFF/PSD/project) and re-open, canvas/image
// size, crop, marking menu, shortcut rebinding, time-lapse.
// Usage: node tools/smoke-phase4.mjs [url] [outDir]
import { chromium } from 'playwright-core';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://localhost:5199/';
const out = process.argv[3] ?? '/tmp/sketch-smoke4';
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--use-angle=metal'] });
const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1, acceptDownloads: true });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => { if (['error'].includes(m.type())) errors.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
await page.addInitScript(() => localStorage.removeItem('graphite:settings'));
await page.goto(url + '?new&w=1200&h=800&bench');
await page.waitForSelector('.statusbar');
await page.waitForFunction(() => window.__bench);
await page.keyboard.press('1');
const cdp = await ctx.newCDPSession(page);
const pen = (type, x, y, force = 1) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'pen', force });
async function stroke(pts) {
  await pen('mousePressed', pts[0][0], pts[0][1]);
  for (const p of pts.slice(1)) await pen('mouseMoved', p[0], p[1]);
  await pen('mouseReleased', pts.at(-1)[0], pts.at(-1)[1], 0);
}
const seg = (x0, y0, x1, y1, n = 30) => Array.from({ length: n }, (_, i) => { const t = i / (n - 1); return [x0 + (x1 - x0) * t, y0 + (y1 - y0) * t]; });
const shot = (n) => page.screenshot({ path: `${out}/${n}.png` });
const wait = (ms) => page.waitForTimeout(ms);
const hex = async (h) => { if (!(await page.locator('.pp-color').count())) { await page.keyboard.press('Escape'); await page.locator('.tw-color').click(); } const i = page.locator('.hexrow input').first(); await i.fill(h); await i.press('Enter'); await page.keyboard.press('Escape'); };
const menu = async (label) => { await page.getByRole('button', { name: 'Menu', exact: true }).click(); await page.locator('.menuitem', { hasText: label }).first().click(); };
const doc = () => page.evaluate(() => { const e = window.__bench.engine; return { w: e.doc.width, h: e.doc.height, layers: e.layers.map((l) => `${l.name}:${l.blend}:${l.visible ? 'v' : 'h'}`) }; });
const ok = (cond, msg) => { if (!cond) errors.push(`[check] ${msg}`); console.log(cond ? '✓' : '✗', msg); };
const box = await page.locator('canvas').boundingBox();
const X = (x) => box.x + 200 + x, Y = (y) => box.y + 120 + y;

// Content: two layers, the top one multiply + renamed via props.
await (async () => { for (let i = 0; i < 3 && !(await page.locator('.pp-brushes').count()); i++) await page.locator('.rail-btn').first().click(); })(); await page.locator('.pp-brushes .chips button').filter({ hasText: new RegExp(`^${'Paint'}$`) }).first().click();
await hex('#2e7dd7');
await stroke(seg(X(0), Y(100), X(700), Y(300)));
await page.keyboard.press('Shift+N');
await hex('#e8452c');
await stroke(seg(X(100), Y(400), X(650), Y(60)));
await page.locator('.layerprops select').selectOption('multiply');
await wait(200);
await shot('0-doc');
const before = await doc();

async function exportAs(label) {
  await menu('Export…');
  await page.locator('.formats button', { hasText: label }).first().click();
  const dl = page.waitForEvent('download', { timeout: 30000 });
  await page.locator('.dialog-foot .primary').click();
  const d = await dl;
  const path = `${out}/${d.suggestedFilename()}`;
  await d.saveAs(path);
  const size = fs.statSync(path).size;
  ok(size > 500, `export ${label} → ${d.suggestedFilename()} (${(size / 1024).toFixed(0)} KB)`);
  return path;
}
for (const k of ['PNG', 'JPG', 'WebP', 'TIFF']) await exportAs(k);
const psd = await exportAs('PSD');
const proj = await exportAs('Project');
const magic = fs.readFileSync(psd).subarray(0, 4).toString();
ok(magic === '8BPS', `PSD signature ${magic}`);

async function openFile(path) {
  await page.locator('input[type=file][accept*=".psd"]').setInputFiles(path);
  await page.waitForFunction((n) => window.__bench.engine.layers.length >= 1 && document.title !== '' && window.__bench.engine.doc, null);
  await wait(1200);
}
await openFile(psd);
const fromPsd = await doc();
ok(JSON.stringify(fromPsd.layers) === JSON.stringify(before.layers), `PSD re-open layers ${fromPsd.layers.join(', ')}`);
await shot('1-psd-reopened');
await openFile(proj);
const fromProj = await doc();
ok(JSON.stringify(fromProj.layers) === JSON.stringify(before.layers) && fromProj.w === 1200, `project re-open ${fromProj.w}×${fromProj.h} ${fromProj.layers.join(', ')}`);

// Canvas size: 1600×1000 anchored centre.
await menu('Canvas size…');
await page.locator('.size-row .chain').click(); // unlock proportions
await page.locator('.size-row input').nth(0).fill('1600');
await page.locator('.size-row input').nth(1).fill('1000');
await page.locator('.dialog-foot .primary').click();
await wait(1500);
const resized = await doc();
ok(resized.w === 1600 && resized.h === 1000 && resized.layers.length === 2, `canvas size → ${resized.w}×${resized.h}`);
await page.keyboard.press('f');
await wait(200);
await shot('2-canvas-size');

// Image size 50%.
await menu('Image size…');
await page.locator('.chips').getByRole('button', { name: '50%', exact: true }).click();
await page.locator('.dialog-foot .primary').click();
await wait(1500);
const half = await doc();
ok(half.w === 800 && half.h === 500, `image size → ${half.w}×${half.h}`);
await page.keyboard.press('f');
await wait(200);
await shot('3-image-size');

// Crop to a selection.
await page.evaluate(() => {
  const e = window.__bench.engine;
  e.selection.apply({ rect: { x: 100, y: 50, w: 400, h: 300 }, data: new Uint8Array(400 * 300).fill(255) }, 'replace');
  e.selectionChanged();
});
await menu('Crop to selection');
await wait(1500);
const cropped = await doc();
ok(cropped.w === 400 && cropped.h === 300, `crop → ${cropped.w}×${cropped.h}`);
await page.keyboard.press('f');
await wait(200);
await shot('4-crop');

// Marking menu: hold Q, flick right (eyedropper is at 90°), release.
await page.mouse.move(800, 500);
await page.keyboard.down('q');
await wait(100);
await shot('5-marking-menu');
await page.mouse.move(890, 500, { steps: 4 });
await page.keyboard.up('q');
await wait(100);
const toolAfterMarking = await page.evaluate(() => window.__bench.engine.tool);
ok(toolAfterMarking === 'eyedropper', `marking menu flick → ${toolAfterMarking}`);
await page.keyboard.press('b');

// Rebind "Eraser" to K.
await menu('Keyboard shortcuts…');
await page.locator('.keyrow', { hasText: /^Eraser/ }).locator('.keychip').click();
await page.keyboard.press('k');
await shot('6-shortcuts');
await page.locator('.dialog-foot .primary').click();
await page.keyboard.press('k');
const toolAfterK = await page.evaluate(() => window.__bench.engine.tool);
ok(toolAfterK === 'eraser', `rebound K → ${toolAfterK}`);
await page.keyboard.press('b');

// Time-lapse: record a few strokes, export WebM, check it decodes.
await menu('Time-lapse…');
await page.locator('.toggle-row input').check();
await page.keyboard.press('Escape');
for (let i = 0; i < 6; i++) { await stroke(seg(X(20 + i * 30), Y(20), X(60 + i * 30), Y(260))); await wait(600); }
await wait(800);
await menu('Time-lapse…');
const frames = await page.locator('.modal .stat').textContent();
const dl = page.waitForEvent('download', { timeout: 30000 });
await page.locator('.dialog-foot .primary').click();
const webm = await dl;
const webmPath = `${out}/timelapse.webm`;
await webm.saveAs(webmPath);
ok(fs.statSync(webmPath).size > 1000, `time-lapse ${frames} → ${(fs.statSync(webmPath).size / 1024).toFixed(0)} KB`);
const playable = await page.evaluate(async (b64) => {
  const v = document.createElement('video');
  v.muted = true;
  v.src = URL.createObjectURL(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: 'video/webm' }));
  await new Promise((r, j) => { v.onloadeddata = r; v.onerror = () => j(new Error('video error ' + v.error?.code)); });
  return { w: v.videoWidth, h: v.videoHeight };
}, fs.readFileSync(webmPath).toString('base64')).catch((e) => ({ error: e.message }));
ok(!playable.error && playable.w > 0, `time-lapse decodes in Chrome: ${JSON.stringify(playable)}`);
await page.keyboard.press('Escape');
await shot('7-end');

console.log('errors:', errors.length ? errors : 'none');
await browser.close();
