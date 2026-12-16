// PWA check on a production build: service worker precaches, manifest serves, offline reload works.
// The service worker only registers in production builds, so this needs a preview server:
//   pnpm build && npx vite preview --port 5288 &   then   node tools/pwa-check.mjs [url]
import { chromium } from 'playwright-core';
import { CHROME, ok, finish } from './lib/ui.mjs';

const url = process.argv[2] ?? 'http://localhost:5288/';
const up = await fetch(url).then((r) => r.ok, () => false);
if (!up) {
  console.error(`No production preview at ${url}. Run: pnpm build && npx vite preview --port 5288`);
  process.exit(2);
}
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const ctx = await browser.newContext();
const page = await ctx.newPage();
await page.goto(url + '?new&w=800&h=600');
await page.waitForSelector('.statusbar');
await page.waitForFunction(() => navigator.serviceWorker.controller || navigator.serviceWorker.ready.then(() => true), null, { timeout: 15000 });
await page.waitForTimeout(1500);
const cached = await page.evaluate(async () => { const n = (await caches.keys()).find((k) => k.startsWith('chitro-')); return n ? (await (await caches.open(n)).keys()).length : 0; });
ok(cached > 3, `service worker precached ${cached} files`);
ok(await page.evaluate(async () => (await fetch('./manifest.webmanifest')).ok), 'manifest.webmanifest serves');
await ctx.setOffline(true);
await page.reload();
ok(await page.waitForSelector('.statusbar', { timeout: 10000 }).then(() => true, () => false), 'app reloads offline');
await finish(browser);
