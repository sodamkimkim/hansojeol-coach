// End-to-end run in headless Chromium with a fake microphone.
// Usage: node test/e2e.mjs <song.mp3> <take.wav> <outDir> [fromPhrase] [toPhrase] [recordSeconds]
import { chromium } from 'playwright';
const [song, take, outDir, from = '2', to = '9', recSec = '50'] = process.argv.slice(2);
const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${take}`, '--autoplay-policy=no-user-gesture-required'] });
const ctx = await browser.newContext({ viewport: { width: 760, height: 1100 }, deviceScaleFactor: 1 });
await ctx.grantPermissions(['microphone']);
const page = await ctx.newPage();
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log('[console]', m.type(), m.text().slice(0, 300)); });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto(process.env.APP_URL || 'http://127.0.0.1:8765/'); await page.waitForTimeout(2500); console.log('isolated:', await page.evaluate(() => self.crossOriginIsolated));
await page.setInputFiles('#mp3', song);
const t0 = Date.now();
let last = '';
while (true) {
  if (await page.isVisible('#songView')) break;
  const txt = (await page.textContent('#prepTitle')) + ' | ' + (await page.textContent('#prepDetail'));
  if (txt !== last) { console.log(`${((Date.now() - t0) / 1000).toFixed(0)}s`, txt); last = txt; }
  if (txt.startsWith('분석하지 못했어요')) { await page.screenshot({ path: `${outDir}/fail.png` }); process.exit(1); }
  await page.waitForTimeout(3000);
}
console.log('prepared in', ((Date.now() - t0) / 1000).toFixed(0), 's;', await page.textContent('#songMeta'));
await page.screenshot({ path: `${outDir}/song.png`, fullPage: false });
await page.selectOption('#from', from);
await page.selectOption('#to', to);
await page.dispatchEvent('#to', 'change');
await page.click('#recBtn');
await page.waitForTimeout(Number(recSec) * 1000);
await page.click('#recBtn');
await page.waitForSelector('#result:not([hidden])', { timeout: 120000 });
await page.waitForTimeout(800);
console.log('TOTAL', await page.textContent('#sumTotal'));
console.log((await page.textContent('#sumCats')).replace(/\s+/g, ' '));
console.log((await page.textContent('#sumLines')).replace(/\s+/g, ' '));
const cards = await page.$$eval('#cards .card header', (hs) => hs.map((h) => h.textContent.replace(/\s+/g, ' ').trim()));
console.log(cards.join('\n'));
await page.screenshot({ path: `${outDir}/result.png`, fullPage: true });
await browser.close();
