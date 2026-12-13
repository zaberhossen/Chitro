// Draws every "Ink Studio" brush as a zigzag with a pressure taper (like a
// brush sample sheet) and saves docs/ink-studio.png. Usage: node tools/ink-sheet.mjs [url] [out.png]
import { chromium } from 'playwright-core';
const url = process.argv[2] ?? 'http://localhost:5199/';
const outPath = process.argv[3] ?? new URL('../docs/ink-studio.png', import.meta.url).pathname;
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--use-angle=metal'] });
const ctx = await browser.newContext({ viewport: { width: 1200, height: 1500 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
await page.addInitScript(() => localStorage.clear());
await page.goto(url + '?new&w=1200&h=1500&bench');
await page.waitForFunction(() => window.__bench);
await page.keyboard.press('1');
const brushes = await page.evaluate(async () => {
  const m = await import('/src/engine/brush/presets.ts');
  const e = window.__bench.engine;
  e.setPaper([0.925, 0.91, 0.875]);
  window.__ink = m.BRUSH_PRESETS.filter((p) => p.category === 'Ink Studio');
  return window.__ink.map((p) => p.name);
});
await page.keyboard.press('Tab'); // hide UI
await page.waitForTimeout(200);
const cdp = await ctx.newCDPSession(page);
const pen = (type, x, y, force) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'pen', force });
// Zigzag like a sample sheet: three Zs, then a long tail up and to the right.
const poly = [[0, 46], [62, 6], [34, 70], [118, 14], [90, 78], [176, 22], [150, 86], [330, -20]];
function samples() {
  const pts = [];
  for (let i = 0; i < poly.length - 1; i++) {
    const [ax, ay] = poly[i], [bx, by] = poly[i + 1];
    const n = Math.max(6, Math.round(Math.hypot(bx - ax, by - ay) / 3));
    for (let k = 0; k < n; k++) pts.push([ax + (bx - ax) * k / n, ay + (by - ay) * k / n, i]);
  }
  return pts;
}
for (let i = 0; i < brushes.length; i++) {
  const col = i % 2, row = Math.floor(i / 2);
  const ox = 90 + col * 560, oy = 90 + row * 190;
  await page.evaluate((k) => { const e = window.__bench.engine; e.setBrush(window.__ink[k].settings); e.setColor([0.07, 0.07, 0.08]); }, i);
  const pts = samples();
  const n = pts.length;
  const spray = /Splatter|Spray/.test(brushes[i]);
  const path = spray ? pts.slice(0, Math.round(n * 0.55)).map(([x, y]) => [x * 1.4, 30 + (y - 30) * 0.3]) : pts;
  for (let k = 0; k < path.length; k++) {
    const t = k / (path.length - 1);
    const lastSeg = spray ? 0 : pts[k][2] === poly.length - 2;
    const tailT = lastSeg ? (k - pts.findIndex((p) => p[2] === poly.length - 2)) / (n - pts.findIndex((p) => p[2] === poly.length - 2)) : 0;
    const ramp = /Wash/.test(brushes[i]) ? 0.12 + 0.88 * Math.min(1, t * 1.6) : Math.min(1, t * 14);
    const f = ramp * (lastSeg ? Math.pow(1 - tailT, 1.4) : 1) * (spray ? 0.9 : 1);
    await pen(k === 0 ? 'mousePressed' : 'mouseMoved', ox + path[k][0], oy + path[k][1], Math.max(0.01, f));
  }
  await pen('mouseReleased', ox + path.at(-1)[0], oy + path.at(-1)[1], 0);
  await page.evaluate(([name, x, y]) => {
    const d = document.createElement('div');
    d.textContent = name;
    Object.assign(d.style, { position: 'fixed', left: x + 'px', top: y + 'px', font: '600 13px ui-sans-serif, system-ui', color: '#6b6457', zIndex: 50, letterSpacing: '0.02em' });
    document.body.appendChild(d);
  }, [brushes[i], ox, oy + 112]);
}
await page.mouse.move(5, 5);
await page.evaluate(() => document.querySelectorAll('.app > div').forEach((d) => { if (d.style.borderRadius === '50%') d.style.display = 'none'; }));
await page.waitForTimeout(300);
await page.screenshot({ path: outPath });
await browser.close();
console.log('wrote', outPath, brushes.length, 'brushes');
