// Smoke test for the Concepts-style UI on desktop, tablet and phone.
// Usage: node tools/smoke-ui.mjs [url]   (needs the dev server: pnpm dev --port 5199)
import { chromium } from 'playwright-core';
const url = process.argv[2] ?? 'http://localhost:5199/';
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--use-angle=metal'] });
let fails = 0;
const ok = (c, msg) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${msg}`); if (!c) fails++; };

async function open(w, h, touch) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: touch, isMobile: touch && w < 600 });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(url + '?new&infinite');
  await page.waitForSelector('.statusbar');
  await page.waitForTimeout(400);
  return { ctx, page, errs };
}
const undoOn = (page) => page.locator('.statusbar').getByRole('button', { name: /^Undo/ }).isEnabled();
async function mouseStroke(page, x, y) {
  await page.mouse.move(x, y); await page.mouse.down();
  for (let i = 1; i <= 20; i++) await page.mouse.move(x + i * 8, y + Math.sin(i / 3) * 20);
  await page.mouse.up();
}

// ── tablet / desktop ──
{
  const { ctx, page, errs } = await open(1280, 860, false);
  ok(await page.locator('.toolrail').isVisible(), 'desktop: tool rail visible');
  ok(await page.locator('.toolwheel').isVisible(), 'desktop: tool wheel visible');
  ok(await page.locator('.tw-slot:not(.empty)').count() >= 6, 'desktop: wheel starts with brushes in its slots');

  await page.locator('.rail-btn').first().click(); // brush is active → opens presets
  ok(await page.locator('.pp-brushes').isVisible(), 'tap active brush opens Brushes');
  await page.locator('.pp-brushes .chips button', { hasText: /^Inks$/ }).click();
  await page.locator('.pp-brushes .tile', { hasText: 'Ink Pen' }).click();
  ok(await page.locator('.pp-brushes .tile.on', { hasText: 'Ink Pen' }).count() === 1, 'picking a preset marks it active');

  // tap on canvas closes the pop-up without drawing
  await page.mouse.click(640, 500);
  ok(!(await page.locator('.pp-brushes').count()), 'tap outside closes Brushes');
  ok(!(await undoOn(page)), 'the dismissing tap did not draw');

  await page.locator('.tw-color').click();
  ok(await page.locator('.tw-pop .pp-color').isVisible(), 'wheel centre opens the colour card');
  const hex = page.locator('.hexrow input');
  await hex.fill('#e8452c'); await hex.press('Enter');
  await page.keyboard.press('Escape');
  ok(!(await page.locator('.pp-color').count()), 'Escape closes the colour card');

  await mouseStroke(page, 400, 400);
  ok(await undoOn(page), 'mouse stroke draws');

  await page.getByRole('button', { name: /^Precision/ }).click();
  await page.locator('.pp-precision .choice', { hasText: 'Ruler' }).click();
  ok(await page.locator('.optrow', { hasText: 'Ruler' }).isVisible(), 'Precision → Ruler shows its options row');
  await page.keyboard.press('Escape');

  const before = await page.locator('.layerpanel .layer:not(.background)').count();
  await page.getByRole('button', { name: 'New layer (Shift+N)' }).click();
  ok(await page.locator('.layerpanel .layer:not(.background)').count() === before + 1, 'layers panel adds a layer');

  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  ok(await page.locator('.pp-menu .menuitem', { hasText: 'Export…' }).isVisible(), 'menu opens');
  await page.locator('.pp-menu .menuitem', { hasText: 'Hide interface' }).click();
  ok(!(await page.locator('.statusbar').count()) && await page.locator('.show-ui').isVisible(), 'hide interface leaves one restore button');
  await page.locator('.show-ui').click();
  ok(await page.locator('.statusbar').isVisible(), 'interface comes back');
  ok(!errs.length, `desktop: no page errors ${errs.join(' | ')}`);
  await ctx.close();
}

// ── phone ──
{
  const { ctx, page, errs } = await open(390, 844, true);
  ok(await page.locator('.phonebar').isVisible(), 'phone: bottom bar visible');
  ok(!(await page.locator('.toolwheel').count()) && !(await page.locator('.toolrail').count()), 'phone: no wheel / rail');
  const cdp = await ctx.newCDPSession(page);
  const t = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], i) => ({ x, y, id: i })) });

  await t('touchStart', [[80, 300]]);
  for (let i = 1; i <= 20; i++) await t('touchMove', [[80 + i * 10, 300 + Math.sin(i / 3) * 30]]);
  await t('touchEnd', []);
  await page.waitForTimeout(150);
  ok(await undoOn(page), 'phone: one finger draws (Finger = Auto, no stylus yet)');

  await t('touchStart', [[150, 500]]); await t('touchStart', [[150, 500], [250, 520]]);
  for (let i = 1; i <= 8; i++) await t('touchMove', [[150 - i * 5, 500 - i * 3], [250 + i * 5, 520 + i * 3]]);
  await t('touchEnd', []);
  await t('touchStart', [[200, 400]]); await t('touchStart', [[200, 400], [260, 400]]); await t('touchEnd', []);
  await page.waitForTimeout(200);
  ok(!(await undoOn(page)), 'phone: pinch leaves no mark and a two-finger tap undoes');

  for (const [btn, cls] of [['Brushes', '.pp-brushes'], ['Colour', '.pp-color'], ['Size and opacity', '.pp-adjust'], ['Layers', '.pp-layers'], ['Menu', '.pp-menu']]) {
    await page.getByRole('button', { name: btn, exact: true }).click();
    ok(await page.locator(`.sheet${cls}`).isVisible(), `phone: ${btn} opens as a bottom sheet`);
    await page.locator('.sheet-backdrop').click({ position: { x: 195, y: 80 } });
    ok(!(await page.locator('.sheet').count()), `phone: ${btn} sheet closes on backdrop tap`);
  }
  await page.getByRole('button', { name: /^Tools/ }).click();
  await page.locator('.pp-tools .choice', { hasText: 'Fill' }).click();
  ok(await page.locator('.optrow', { hasText: 'Fill' }).isVisible(), 'phone: Tools → Fill shows fill options above the bar');
  ok(!errs.length, `phone: no page errors ${errs.join(' | ')}`);
  await ctx.close();
}

await browser.close();
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
