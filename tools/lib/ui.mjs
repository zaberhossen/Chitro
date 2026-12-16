// Shared helpers for the browser smoke / measurement scripts in tools/.
// They drive the Concepts-style UI (status bar, tool rail, tool wheel, pop-ups).
// Selectors come from src/ui/*.tsx; keep them in sync when the UI changes.
import { chromium } from 'playwright-core';
import fs from 'node:fs';

export const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
/** App URL: first CLI argument or the default dev server. */
export const URL = process.argv[2] ?? 'http://localhost:5199/';
/** Output dir: second CLI argument or `fallback`; created on demand. */
export function outDir(fallback) {
  const out = process.argv[3] ?? fallback;
  fs.mkdirSync(out, { recursive: true });
  return out;
}

// ── assertions ──────────────────────────────────────────────
const results = { pass: 0, fail: [] };
export function ok(cond, msg) {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${msg}`);
  if (cond) results.pass++;
  else results.fail.push(msg);
  return !!cond;
}
/** Print the summary, close the browser and exit (1 if any assertion failed). */
export async function finish(browser) {
  await browser?.close().catch(() => {});
  const n = results.pass + results.fail.length;
  console.log(results.fail.length ? `\n${results.fail.length}/${n} FAILED:\n  - ${results.fail.join('\n  - ')}` : `\nall ${n} passed`);
  process.exit(results.fail.length ? 1 : 0);
}
/** Run `body`; an exception counts as a failed assertion instead of killing the script. */
export async function step(name, body) {
  try { return await body(); } catch (e) { ok(false, `${name}: threw ${e.message.split('\n')[0]}`); }
}

// ── browser ────────────────────────────────────────────────
/**
 * Launch headless Chrome and open one page.
 * Returns { browser, ctx, page, cdp, errors } — errors collects page errors
 * (and console errors / warnings when `consoleErrors` is set).
 */
export async function launch({ width = 1400, height = 900, dpr = 1, downloads = false, touch = false, args = [], consoleErrors = ['error'] } = {}) {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--use-angle=metal', '--ignore-gpu-blocklist', ...args] });
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: dpr, acceptDownloads: downloads, hasTouch: touch, isMobile: touch && width < 600 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (consoleErrors.includes(m.type())) errors.push(`[${m.type()}] ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
  const cdp = await ctx.newCDPSession(page);
  return { browser, ctx, page, cdp, errors };
}

/** Load the app (`query` like '?new&w=1200&h=800') and wait until the document is open. */
export async function ready(page, query = '?new', { bench = query.includes('bench') } = {}) {
  await page.goto(URL + query);
  await page.waitForSelector('.statusbar');
  await page.waitForFunction(() => !document.querySelector('.loading'), null, { timeout: 15000 });
  if (bench) await page.waitForFunction(() => window.__bench);
  await page.waitForTimeout(250);
}

export const wait = (page, ms) => page.waitForTimeout(ms);
export const shot = (page, path) => page.screenshot({ path });
/** Undo steps currently applied (needs the ?bench hook). Each committed stroke adds one. */
export const historySteps = (page) => page.evaluate(() => window.__bench.engine.history.index);
/** Painted tiles across all layers (needs the ?bench hook). */
export const tileCount = (page) => page.evaluate(() => window.__bench.engine.layers.reduce((n, l) => n + l.tiles.size, 0));

// ── pen input (CDP, so pressure + tilt + pointerType 'pen') ─
/**
 * pen(cdp) → { stroke(points, opts), tap(x, y, opts), raw(type, x, y, force, opts) }.
 * points: [x, y, pressure?]; opts: { tiltX, tiltY, modifiers, delay(page,ms) }.
 */
export function pen(cdp, defaults = {}) {
  const raw = (type, x, y, force = 1, o = {}) => cdp.send('Input.dispatchMouseEvent', {
    type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'pen',
    force, tiltX: o.tiltX ?? defaults.tiltX ?? 0, tiltY: o.tiltY ?? defaults.tiltY ?? 0, modifiers: o.modifiers ?? defaults.modifiers ?? 0,
  });
  return {
    raw,
    async stroke(pts, o = {}) {
      await raw('mousePressed', pts[0][0], pts[0][1], pts[0][2] ?? 1, o);
      for (const p of pts.slice(1)) { await raw('mouseMoved', p[0], p[1], p[2] ?? 1, o); if (o.delay) await o.delay(); }
      await raw('mouseReleased', pts.at(-1)[0], pts.at(-1)[1], 0, o);
    },
    async tap(x, y, o = {}) { await raw('mousePressed', x, y, 1, o); await raw('mouseReleased', x, y, 0, o); },
  };
}
/** Straight segment of n points with pressure p(t). */
export const seg = (x0, y0, x1, y1, n = 30, p = () => 1) =>
  Array.from({ length: n }, (_, i) => { const t = i / (n - 1); return [x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, p(t)]; });

// ── status bar / pop-ups ────────────────────────────────────
const sb = (page) => page.locator('.statusbar');
export const undoEnabled = (page) => sb(page).getByRole('button', { name: /^Undo/ }).isEnabled();
export const redoEnabled = (page) => sb(page).getByRole('button', { name: /^Redo/ }).isEnabled();
/**
 * Close the open pop-up with its ✕ button. (Escape also closes pop-ups, but the
 * same keypress reaches the global shortcut handler, which switches non-brush
 * tools back to Brush and deselects — so the helpers avoid it.)
 */
export async function dismiss(page) {
  const x = page.locator('.popup-root .pp-head button.x');
  if (await x.count()) await x.first().click();
  else if (await page.locator('.popup-root').count()) await page.keyboard.press('Escape');
}
export const closePopups = dismiss;
/** Open the status-bar Menu and click an item by its label. */
export async function menu(page, label) {
  await closePopups(page);
  await sb(page).getByRole('button', { name: 'Menu', exact: true }).click();
  await page.locator('.pp-menu .menuitem', { hasText: label }).first().click();
}
/** Open the Menu (and leave it open) — e.g. for its theme radios or its file input. */
export async function openMenu(page) {
  await closePopups(page);
  await sb(page).getByRole('button', { name: 'Menu', exact: true }).click();
  await page.locator('.pp-menu').waitFor();
}
async function openPrecision(page) {
  if (await page.locator('.pp-precision').count()) return;
  await closePopups(page);
  await sb(page).getByRole('button', { name: /^Precision/ }).click();
  await page.locator('.pp-precision').waitFor();
}
/**
 * Precision pop-up helpers. Each one opens it, sets something, and closes it.
 *  guide: 'Ruler' | 'Ellipse' | 'French curve' | 'Perspective' | 'none'
 *  symmetry: 'Off' | 'Mirror' | 'Vertical' | 'Four-way' | 'Radial'
 *  pattern: 'Plain' | 'Dots' | 'Grid' | 'Lines'
 */
export const precision = {
  async guide(page, label) {
    await openPrecision(page);
    const on = page.locator('.pp-precision .choice.on');
    if (label === 'none') { if (await on.count()) await on.click(); }
    else {
      const c = page.locator('.pp-precision .choice', { hasText: new RegExp(`^${label}$`) });
      if (!(await c.getAttribute('class')).includes(' on')) await c.click();
    }
    await dismiss(page);
  },
  async symmetry(page, title) {
    await openPrecision(page);
    const g = page.getByRole('radiogroup', { name: 'Symmetry' });
    await (title === 'Off' ? g.getByRole('radio', { name: 'Off' }) : g.locator(`[title="${title}"]`)).click();
    await dismiss(page);
  },
  async pattern(page, label) {
    await openPrecision(page);
    await page.getByRole('radiogroup', { name: 'Background pattern' }).getByRole('radio', { name: label, exact: true }).click();
    await dismiss(page);
  },
  async predictive(page, on) {
    await openPrecision(page);
    const t = page.locator('.pp-precision .toggle', { hasText: 'Predictive stroke' }).locator('input');
    if ((await t.isChecked()) !== on) await t.click({ force: true });
    await dismiss(page);
  },
  async infinite(page, on) {
    await openPrecision(page);
    const t = page.locator('.pp-precision .toggle', { hasText: 'Infinite canvas' }).locator('input');
    if ((await t.isChecked()) !== on) await t.click({ force: true });
    await dismiss(page);
  },
};
/** Click an icon button in the contextual options row (`.optionsbar`) by its aria-label. */
export const option = (page, label) => page.locator('.optionsbar').getByRole('button', { name: label, exact: true }).click();

// ── brushes ────────────────────────────────────────────────
/** Open the Brushes pop-up via the tool rail (tap the active brush tool). */
export async function openBrushes(page) {
  for (let i = 0; i < 3 && !(await page.locator('.pp-brushes').count()); i++) {
    if (i === 0) await dismiss(page);
    await page.locator('.rail-btn').first().click();
  }
  await page.locator('.pp-brushes').waitFor();
}
/** Pick a preset by its display name (searches every set), then close the pop-up. */
export async function chooseBrush(page, name, { keepOpen = false } = {}) {
  await openBrushes(page);
  const tile = () => page.locator('.pp-brushes .tile').filter({ has: page.locator('span', { hasText: new RegExp(`^${name}$`) }) }).first();
  if (!(await tile().count())) {
    for (const chip of await page.locator('.pp-brushes .chips button').all()) {
      await chip.click();
      if (await tile().count()) break;
    }
  }
  if (!(await tile().count())) throw new Error(`brush "${name}" not found`);
  await tile().click();
  if (!keepOpen) await dismiss(page);
}
/** Name of the highlighted preset in the Brushes pop-up (opens and closes it). */
export async function activeBrush(page) {
  await openBrushes(page);
  const n = await page.locator('.pp-brushes .tile.on span').first().innerText().catch(() => null);
  await dismiss(page);
  return n;
}
/** Set brush size in px via the log-scale size slider in the Brushes pop-up. */
export async function setSize(page, px) {
  await openBrushes(page);
  const s = page.locator('.pp-brushes .size-slider');
  const b = await s.boundingBox();
  const pos = Math.log(Math.max(1, px)) / Math.log(1000);
  await page.mouse.click(b.x + 7 + pos * (b.width - 14), b.y + b.height / 2);
  // The click lands to the nearest pixel; nudge with Shift+arrows (≈1.4 % per step) to get close.
  let now = Number(await s.getAttribute('aria-valuenow'));
  for (let i = 0; i < 40 && Math.abs(now - px) / px > 0.015; i++) {
    const up = now < px;
    await s.press(up ? 'Shift+ArrowRight' : 'Shift+ArrowLeft');
    now = Number(await s.getAttribute('aria-valuenow'));
    if (up !== now < px) break; // crossed the target
  }
  await dismiss(page);
  return now;
}

// ── colour ─────────────────────────────────────────────────
async function openColor(page) {
  if (await page.locator('.pp-color').count()) return;
  await closePopups(page);
  await page.locator('.tw-color').click();
  await page.locator('.pp-color').waitFor();
}
/** Set the brush colour through the wheel centre's colour card hex field. */
export async function setColor(page, hex) {
  await openColor(page);
  const i = page.locator('.pp-color .hexrow input');
  await i.fill(hex);
  await i.press('Enter');
  await dismiss(page);
}
/** Current colour as shown in the colour card hex field (lower-case '#rrggbb'). */
export async function getColor(page) {
  await openColor(page);
  const v = await page.locator('.pp-color .hexrow input').inputValue();
  await dismiss(page);
  return v.toLowerCase();
}

// ── layers (desktop panel; open by default at ≥ 1000 px wide) ─
const lp = (page) => page.locator('.layerpanel');
export const layerRows = (page) => lp(page).locator('.layer:not(.background)');
export const layerNames = (page) => lp(page).locator('.layer:not(.background) .name').allInnerTexts();
export const layerCount = (page) => layerRows(page).count();
export const newLayer = (page) => lp(page).getByRole('button', { name: 'New layer (Shift+N)' }).click();
/** Item from the layers panel's "More layer actions" menu (Merge down / Merge visible / Flatten image / Clear layer). */
export async function layerAction(page, label) {
  await lp(page).getByRole('button', { name: 'More layer actions' }).click();
  await lp(page).locator('.popover .menuitem', { hasText: label }).click();
}
export const setBlend = (page, mode) => lp(page).locator('.layerprops select').selectOption(mode);
/** Set a range input's value the way React sees it (Playwright can't fill ranges). */
export async function setRange(locator, value) {
  await locator.evaluate((el, v) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(v));
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
}
export const setLayerOpacity = (page, pct) => setRange(lp(page).locator('.layerprops input[type=range]'), pct);
/** Active tool id from the rail (aria-pressed button's title, e.g. 'Brush'). */
export async function activeTool(page) {
  const t = await page.locator('.rail-btn.on').first().getAttribute('title');
  return t?.split(' (')[0];
}
