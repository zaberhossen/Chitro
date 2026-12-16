// Browser smoke test: drives the app with synthetic *pen* input via CDP
// (pressure + tilt), checks each step and saves screenshots.
// Usage: node tools/smoke.mjs [url] [outDir]
import { launch, ready, outDir, ok, finish, step, pen, chooseBrush, activeBrush, activeTool, wait, historySteps, tileCount } from './lib/ui.mjs';

const out = outDir('/tmp/sketch-smoke');
const { browser, page, cdp, errors } = await launch({ width: 1400, height: 900, dpr: 2, consoleErrors: ['error'] });
await ready(page, '?new&bench');
const p = pen(cdp, { tiltX: 20, tiltY: -10 });
const wave = (x0, y0, len, amp, n = 120) =>
  Array.from({ length: n }, (_, i) => {
    const t = i / (n - 1);
    return [x0 + t * len, y0 + Math.sin(t * Math.PI * 3) * amp, Math.sin(t * Math.PI) * 0.95 + 0.02];
  });

const presets = ['Pencil', 'Ink Pen', 'Technical Pen', 'Felt Marker', 'Soft Brush', 'Airbrush', 'Chalk'];
let y = 150;
for (const name of presets) {
  await step(`brush ${name}`, async () => {
    await chooseBrush(page, name);
    const h0 = await historySteps(page);
    await p.stroke(wave(330, y, 700, 25));
    await wait(page, 50);
    ok((await historySteps(page)) === h0 + 1 && (await tileCount(page)) > 0, `${name}: pen stroke commits one undo step`);
  });
  y += 95;
}
ok((await activeBrush(page)) === 'Chalk', 'last picked preset (Chalk) is marked active');

// marker overlap check: crossing strokes with a translucent marker
await chooseBrush(page, 'Felt Marker');
await p.stroke(wave(1100, 160, 200, 0, 40).map(([x, yy]) => [x, yy + 40, 1]));
await p.stroke(Array.from({ length: 40 }, (_, i) => [1200, 100 + i * 4, 1]));
await wait(page, 200);
await page.screenshot({ path: `${out}/1-strokes.png` });

// eraser tool (CDP can't emulate the pen's eraser-tip bit, buttons & 32; check that on a real tablet)
await page.keyboard.press('e');
ok((await activeTool(page)) === 'Eraser', 'E switches to the eraser');
await p.stroke(Array.from({ length: 40 }, (_, i) => [500 + i * 2, 100 + i * 18, 0.8]));
await page.keyboard.press('b');
ok((await activeTool(page)) === 'Brush', 'B switches back to the brush');
await wait(page, 150);
await page.screenshot({ path: `${out}/2-eraser.png` });

await page.keyboard.press('Meta+z');
await wait(page, 150);
ok(await page.locator('.statusbar').getByRole('button', { name: /^Redo/ }).isEnabled(), '⌘Z undoes the eraser stroke (redo enabled)');
await page.screenshot({ path: `${out}/3-undo-eraser.png` });

// zoom in with wheel and rotate with Shift+Space drag
const view0 = await page.evaluate(() => { const v = window.__bench.engine.viewport; return { zoom: v.zoom, rotation: v.rotation }; });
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
await wait(page, 150);
const view1 = await page.evaluate(() => { const v = window.__bench.engine.viewport; return { zoom: v.zoom, rotation: v.rotation }; });
ok(view1.zoom > view0.zoom * 1.05, `wheel zooms in (${view0.zoom.toFixed(2)} → ${view1.zoom.toFixed(2)})`);
ok(Math.abs(view1.rotation - view0.rotation) > 0.05, `Shift+Space drag rotates (${view1.rotation.toFixed(2)} rad)`);
ok(await page.locator('.statusbar .sb-pill', { hasText: '°' }).count() === 1, 'status bar shows the rotation pill');
// draw while rotated + zoomed to check screen→doc mapping
await chooseBrush(page, 'Ink Pen');
const h1 = await historySteps(page);
await p.stroke(wave(600, 300, 300, 40, 60));
await wait(page, 300);
ok((await historySteps(page)) === h1 + 1, 'stroke while zoomed + rotated draws');
await page.screenshot({ path: `${out}/4-zoom-rotate.png` });

ok(!errors.length, `no page / console errors ${errors.join(' | ')}`);
await finish(browser);
