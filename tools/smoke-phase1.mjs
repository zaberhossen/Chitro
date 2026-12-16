// Phase 1 browser check: layers, stamps, visibility, reorder, undo, opacity,
// eyedropper, autosave + reload, PNG export, gallery.
// Usage: node tools/smoke-phase1.mjs [url] [outDir]
import fs from 'node:fs';
import {
  launch, ready, outDir, ok, finish, step, pen, wait, chooseBrush, setColor, getColor, menu,
  layerNames, layerRows, newLayer, setLayerOpacity, historySteps, activeTool,
} from './lib/ui.mjs';

const out = outDir('/tmp/sketch-smoke1');
const { browser, page, cdp, errors } = await launch({ width: 1500, height: 950, dpr: 2, downloads: true });
await ready(page, '?new&bench');
const p = pen(cdp, { tiltX: 10, tiltY: 5 });
const wave = (x0, y0, len, amp, n = 90) => Array.from({ length: n }, (_, i) => {
  const t = i / (n - 1);
  return [x0 + t * len, y0 + Math.sin(t * Math.PI * 2) * amp, 0.15 + Math.sin(t * Math.PI) * 0.8];
});
const shot = (n) => page.screenshot({ path: `${out}/${n}.png` });
const engineLayers = () => page.evaluate(() => window.__bench.engine.layers.map((l) => ({ name: l.name, visible: l.visible, opacity: l.opacity })));

// Layer 1: big filled blob with the soft brush (red)
await setColor(page, '#d64545');
ok((await getColor(page)) === '#d64545', 'hex field sets the colour');
await chooseBrush(page, 'Soft Brush');
const h0 = await historySteps(page);
for (let k = 0; k < 6; k++) await p.stroke(wave(450, 300 + k * 30, 500, 20));
ok((await historySteps(page)) === h0 + 6, 'six soft-brush strokes → six undo steps');

// Layer 2: stamp brushes (blue) on top
await newLayer(page);
ok((await layerRows(page).count()) === 2, 'New layer adds a second layer');
await setColor(page, '#2e7dd7');
const stamps = ['Calligraphy', 'Dry Ink', 'Chalk', 'Charcoal', 'Spray'];
let y = 220;
for (const name of stamps) {
  await step(`stamp ${name}`, async () => {
    await chooseBrush(page, name);
    const h = await historySteps(page);
    await p.stroke(wave(380, y, 700, 30));
    ok((await historySteps(page)) === h + 1, `${name} stroke commits`);
  });
  y += 95;
}
await wait(page, 600); // thumbnails
await shot('1-two-layers');
const names0 = await layerNames(page);
console.log('layers:', names0);
ok(names0.length === 2 && names0[0] !== names0[1], `two distinctly named layers (${names0.join(', ')})`);
ok(await layerRows(page).first().locator('.thumb img').count() === 1, 'top layer row has a thumbnail');

// Hide layer 2, then show it again
const eye = layerRows(page).first().locator('.eye');
await eye.click();
await wait(page, 200);
ok((await engineLayers()).at(-1).visible === false && (await eye.getAttribute('class')).includes('off'), 'eye hides the top layer');
await shot('2-top-hidden');
await eye.click();
ok((await engineLayers()).at(-1).visible === true, 'eye shows it again');

// Move the lower layer above the top one by dragging its row up
const b1 = await layerRows(page).nth(1).boundingBox();
const b0 = await layerRows(page).nth(0).boundingBox();
await page.mouse.move(b1.x + 120, b1.y + b1.height / 2);
await page.mouse.down();
await page.mouse.move(b0.x + 120, b0.y + 4, { steps: 8 });
await page.mouse.up();
await wait(page, 200);
const names1 = await layerNames(page);
console.log('after reorder:', names1);
ok(names1[0] === names0[1] && names1[1] === names0[0], 'dragging a row reorders the layers');
await shot('3-reordered');

// Undo reorder, lower the top layer's opacity
await page.keyboard.press('Meta+z');
await wait(page, 150);
const names2 = await layerNames(page);
ok(JSON.stringify(names2) === JSON.stringify(names0), `⌘Z undoes the reorder (${names2.join(', ')})`);
await layerRows(page).first().click();
await setLayerOpacity(page, 40);
await wait(page, 200);
ok(Math.abs((await engineLayers()).at(-1).opacity - 0.4) < 0.01, 'opacity slider sets the active layer to 40%');
ok(await layerRows(page).first().locator('.sub', { hasText: '40%' }).count() === 1, 'layer row shows 40%');
await shot('4-opacity');

// Eyedropper on the red area (through the top layer); one-shot → back to the brush
await page.keyboard.press('i');
ok((await activeTool(page)) === 'Eyedropper', 'I selects the eyedropper');
await page.mouse.click(700, 360);
await wait(page, 150);
const picked = await getColor(page);
console.log('picked:', picked);
ok(picked !== '#2e7dd7' && /^#[0-9a-f]{6}$/.test(picked), `eyedropper picks a canvas colour (${picked})`);
ok((await activeTool(page)) === 'Brush', 'eyedropper returns to the brush');

// Autosave, then reload and check everything came back
await page.waitForFunction(() => document.querySelector('.savestatus')?.classList.contains('saved'), null, { timeout: 15000 });
ok(true, 'autosave reaches "Saved"');
const before = await engineLayers();
await ready(page, '?bench'); // without ?new: should reopen the last document
await wait(page, 600);
const after = await engineLayers();
ok(JSON.stringify(before) === JSON.stringify(after), `layers persisted across reload (${after.map((l) => `${l.name}@${l.opacity}`).join(', ')})`);
await shot('5-after-reload');

// Quick export PNG from the menu
await step('PNG export', async () => {
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), menu(page, 'Quick export PNG')]);
  const png = `${out}/export.png`;
  await dl.saveAs(png);
  const buf = fs.readFileSync(png);
  ok(buf.length > 1000 && buf.subarray(1, 4).toString() === 'PNG', `Quick export PNG → ${buf.length} bytes`);
});

// Gallery
await page.keyboard.press('Meta+o');
await step('gallery', async () => {
  await page.waitForSelector('.gallery .card', { timeout: 10000 });
  await wait(page, 300);
  await shot('6-docs');
  const n = await page.locator('.gallery .card').count();
  console.log('docs listed:', n);
  ok(n >= 1 && (await page.locator('.gallery .card.current').count()) === 1, `⌘O gallery lists the current sketch (${n} cards)`);
});
await page.keyboard.press('Escape');

ok(!errors.length, `no page / console errors ${errors.join(' | ')}`);
await finish(browser);
