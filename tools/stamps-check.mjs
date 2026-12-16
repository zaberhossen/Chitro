// Draws every textured brush at 100% zoom as a zigzag + loop, for visual review.
// Usage: node tools/stamps-check.mjs [url] [outDir]
import { launch, ready, outDir, chooseBrush, historySteps, ok, finish } from './lib/ui.mjs';
const out = outDir('/tmp/sketch-smoke1');
const { browser, page, cdp, errors } = await launch({ width: 1500, height: 950 });
await ready(page, '?new&w=1400&h=900&bench');
await page.keyboard.press('1');
const pen = (type, x, y, force) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'pen', force });
async function stroke(pts) {
  await pen('mousePressed', ...pts[0]);
  for (const p of pts.slice(1)) await pen('mouseMoved', ...p);
  await pen('mouseReleased', pts.at(-1)[0], pts.at(-1)[1], 0);
}
const names = ['Pencil', 'Ink Pen', 'Calligraphy', 'Paintbrush', 'Chalk', 'Charcoal', 'Spray', 'Watercolor'];
for (let i = 0; i < names.length; i++) {
  await chooseBrush(page, names[i]);
  await page.keyboard.press('Tab'); // hide the UI so it doesn't cover the strokes
  const x0 = 330 + (i % 4) * 230, y0 = 130 + Math.floor(i / 4) * 330;
  const pts = [];
  for (let k = 0; k <= 120; k++) {
    const t = k / 120;
    // zigzag down, then a loop
    const x = t < 0.5 ? x0 + (Math.abs(((t * 8) % 2) - 1)) * 160 : x0 + 80 + Math.cos((t - 0.5) * 4 * Math.PI) * 70;
    const y = t < 0.5 ? y0 + t * 300 : y0 + 220 + Math.sin((t - 0.5) * 4 * Math.PI) * 50;
    pts.push([x, y, 0.2 + 0.8 * Math.sin(t * Math.PI)]);
  }
  const h = await historySteps(page);
  await stroke(pts);
  ok((await historySteps(page)) === h + 1, `${names[i]} stroke commits`);
  if (i < names.length - 1) await page.keyboard.press('Tab');
}
await page.waitForTimeout(200);
await page.screenshot({ path: `${out}/stamps.png` });
console.log('wrote', `${out}/stamps.png`);
ok(!errors.length, `no page errors ${errors.join(' | ')}`);
await finish(browser);
