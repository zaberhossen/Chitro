// Performance suite against the budgets in PLAN.md §3.9.
// Usage: node tools/bench.mjs [url]   (run against `pnpm build && pnpm preview` for real numbers)
import { chromium } from 'playwright-core';
const url = process.argv[2] ?? 'http://localhost:5199/';
const browser = await chromium.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true,
  args: ['--use-angle=metal', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'],
});
const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(url + '?new&w=4000&h=3000&bench');
await page.waitForFunction(() => window.__bench);
const cdp = await ctx.newCDPSession(page);
const pen = (type, x, y, force) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'pen', force });

// Instrument: rAF intervals, long tasks, and timing of commit / undo.
await page.evaluate(() => {
  const b = window.__bench, e = b.engine;
  b.frames = []; b.long = [];
  let last = performance.now();
  const loop = (t) => { b.frames.push(t - last); last = t; requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
  new PerformanceObserver((l) => l.getEntries().forEach((x) => b.long.push(x.duration))).observe({ type: 'longtask', buffered: false });
  const end = e.endStroke.bind(e);
  b.commit = [];
  e.endStroke = (...a) => { const t = performance.now(); const r = end(...a); b.commit.push(performance.now() - t); return r; };
  b.stats = [];
  e.on('stats', (s) => { if (s.frameMs) b.stats.push(s); });
});

const pick = async (name) => page.getByRole('button', { name, exact: true }).first().click();
const results = [];
const row = (metric, value, budget, unit = 'ms') => results.push({ metric, value: +value.toFixed(2), budget, unit, ok: value <= budget });

for (const brush of ['Pencil', 'Airbrush', 'Watercolor', 'Smudge']) {
  await pick(brush).catch(() => {});
  await page.evaluate(() => { const b = window.__bench; b.frames.length = 0; b.long.length = 0; b.stats.length = 0; });
  // 600 samples in a loop, like a fast scribble.
  await pen('mousePressed', 400, 500, 0.5);
  for (let i = 1; i <= 600; i++) {
    const a = i / 30;
    await pen('mouseMoved', 800 + Math.cos(a) * (250 + i / 3), 500 + Math.sin(a * 1.3) * 300, 0.3 + 0.6 * Math.abs(Math.sin(i / 40)));
  }
  await pen('mouseReleased', 800, 500, 0);
  await page.waitForTimeout(100);
  const r = await page.evaluate(() => {
    const b = window.__bench;
    const fr = b.stats.map((s) => s.frameMs), mx = b.stats.map((s) => s.frameMaxMs);
    return { avg: fr.reduce((a, x) => a + x, 0) / Math.max(1, fr.length), max: Math.max(0, ...mx), long: b.long.length, commit: b.commit.at(-1) ?? 0 };
  });
  row(`${brush}: frame avg (JS)`, r.avg, 8);
  row(`${brush}: frame worst (JS)`, r.max, 8);
  row(`${brush}: stroke commit`, r.commit, 4);
  row(`${brush}: long tasks while drawing`, r.long, 0, '');
}

const undo = await page.evaluate(async () => {
  const e = window.__bench.engine, out = [];
  // Time the undo call plus the render work it schedules (caches rebuilt on the next frame).
  for (let i = 0; i < 4; i++) {
    await new Promise(requestAnimationFrame);
    const t = performance.now(); e.undo(); const sync = performance.now() - t;
    let frame = 0;
    await new Promise((r) => requestAnimationFrame(() => { const t1 = performance.now(); e.requestRender(); r(); frame = performance.now() - t1; }));
    out.push(sync + frame);
  }
  return Math.max(...out);
});
row('Undo (worst of 4)', undo, 16);

// Big document I/O: 20 layers of 2000×1500 painted pixels on a 4000×3000 canvas.
const io = await page.evaluate(async () => {
  const b = window.__bench, e = b.engine;
  const W = 4000, H = 3000, layers = [];
  for (let i = 0; i < 20; i++) {
    const w = 2000, h = 1500, px = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4, v = (x * 7 + y * 3 + i * 40) & 255;
      px[o] = v; px[o + 1] = 255 - v; px[o + 2] = (i * 12) & 255; px[o + 3] = ((x ^ y) & 31) < 2 ? 0 : 255;
    }
    layers.push({ name: `L${i}`, visible: true, opacity: 1, blend: 'normal', locked: false, alphaLock: false, rect: { x: (i * 97) % 2000, y: (i * 61) % 1500, w, h }, rgba: px });
  }
  const snap = { width: W, height: H, paper: [1, 1, 1], paperVisible: true, layers };
  let t = performance.now();
  b.applySnapshot(e, snap);
  await new Promise(requestAnimationFrame);
  const apply = performance.now() - t;
  t = performance.now();
  const native = await b.codecs.writeNative(await b.captureSnapshot(e, { composite: false }));
  const saveNative = performance.now() - t;
  t = performance.now();
  const reread = await b.codecs.readNative(await native.arrayBuffer());
  b.applySnapshot(e, reread);
  await new Promise(requestAnimationFrame);
  const openNative = performance.now() - t;
  t = performance.now();
  const psd = await b.codecs.writePsd(await b.captureSnapshot(e));
  const psdMs = performance.now() - t;
  return { apply, saveNative, openNative, psdMs, nativeMB: native.size / 1048576, psdMB: psd.size / 1048576 };
});
row('Open 4K / 20 layers (upload only)', io.apply, 1500);
row(`Open 4K / 20 layers from .graphite (${io.nativeMB.toFixed(0)} MB)`, io.openNative, 1500);
row('Save .graphite 4K / 20 layers', io.saveNative, 3000);
row(`PSD export 4K / 20 layers (${io.psdMB.toFixed(0)} MB)`, io.psdMs, 3000);

console.table(results.map((r) => ({ metric: r.metric, value: `${r.value}${r.unit}`, budget: `≤ ${r.budget}${r.unit}`, ok: r.ok ? '✓' : '✗' })));
console.log('errors:', errors.length ? errors : 'none');
await browser.close();
