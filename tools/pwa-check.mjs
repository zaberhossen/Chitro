// PWA check on a production build: service worker precaches, manifest serves, offline reload works.
// Usage: pnpm build && npx vite preview --port 5288 & node tools/pwa-check.mjs
import { chromium } from 'playwright-core';
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
const ctx = await browser.newContext();
const page = await ctx.newPage();
await page.goto('http://localhost:5288/?new&w=800&h=600');
await page.waitForSelector('.layerpanel');
await page.waitForFunction(() => navigator.serviceWorker.controller || navigator.serviceWorker.ready.then(() => true), null, { timeout: 15000 });
await page.waitForTimeout(1500);
const cached = await page.evaluate(async () => { const n = (await caches.keys()).find((k) => k.startsWith('graphite-')); return n ? (await (await caches.open(n)).keys()).length : 0; });
const manifest = await page.evaluate(async () => (await fetch('./manifest.webmanifest')).ok);
await ctx.setOffline(true);
await page.reload();
const offline = await page.waitForSelector('.layerpanel', { timeout: 10000 }).then(() => true).catch(() => false);
console.log({ cached, manifest, offlineReload: offline });
await browser.close();
