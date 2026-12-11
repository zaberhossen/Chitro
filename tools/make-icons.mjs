// Renders public/icon.svg to the PNG sizes the web manifest needs.
import { chromium } from 'playwright-core';
import { readFileSync } from 'node:fs';
const svg = readFileSync(new URL('../public/icon.svg', import.meta.url), 'utf8');
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
const page = await browser.newPage();
for (const [name, size, pad] of [['icon-192.png', 192, 0], ['icon-512.png', 512, 0], ['icon-maskable-512.png', 512, 0.12]]) {
  await page.setViewportSize({ width: size, height: size });
  // Maskable: full-bleed background, artwork inside the safe zone.
  const inner = Math.round(size * (1 - 2 * pad));
  await page.setContent(`<style>html,body{margin:0;overflow:hidden}svg{display:block}</style><body style="background:${pad ? '#5b41e4' : 'transparent'}"><div style="width:${size}px;height:${size}px;display:flex;align-items:center;justify-content:center">${svg.replace('<svg ', `<svg width="${inner}" height="${inner}" `)}</div></body>`);
  await page.waitForTimeout(50);
  await page.screenshot({ path: new URL(`../public/${name}`, import.meta.url).pathname, omitBackground: !pad });
}
await browser.close();
console.log('icons written');
