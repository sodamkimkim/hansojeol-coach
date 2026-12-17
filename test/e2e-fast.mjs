// Fast UI test: injects a stored song fixture, records via fake mic, screenshots on a phone-sized viewport.
// Usage: node test/e2e-fast.mjs <take.wav> <outDir> <from> <to> <recordSeconds> [lyricsFile]
import { chromium, devices } from 'playwright';
import fs from 'node:fs';
const [take, outDir, from, to, recSec, lyricsFile] = process.argv.slice(2);
const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${take}`] });
const ctx = await browser.newContext({ ...devices['iPhone 13'], userAgent: undefined, isMobile: false, hasTouch: false });
await ctx.grantPermissions(['microphone']);
const page = await ctx.newPage();
page.on('console', (m) => { if (m.type() === 'error') console.log('[console]', m.text().slice(0, 300)); });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto(process.env.APP_URL || 'http://127.0.0.1:8765/'); await page.waitForTimeout(2500); console.log('isolated:', await page.evaluate(() => self.crossOriginIsolated));
const fixture = fs.readFileSync(new URL('./fixture/song.json', import.meta.url), 'utf8');
await page.evaluate(async (txt) => {
  const j = JSON.parse(txt);
  const dec = (b64, T) => { const bin = atob(b64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return new T(u.buffer); };
  for (const k of ['midi', 'rmsDb', 'spr', 'hnr']) j.ref[k] = dec(j.ref[k], Float32Array);
  j.vocal = dec(j.vocal, Int16Array);
  await new Promise((res, rej) => { const r = indexedDB.open('hansojeol-coach', 1); r.onupgradeneeded = () => r.result.createObjectStore('songs', { keyPath: 'id' }); r.onsuccess = () => { const t = r.result.transaction('songs', 'readwrite'); t.objectStore('songs').put(j); t.oncomplete = res; t.onerror = rej; }; r.onerror = rej; });
}, fixture);
await page.reload();
await page.waitForSelector('#songView:not([hidden])');
if (lyricsFile) {
  await page.click('#lyricsBox summary');
  await page.fill('#lyrics', fs.readFileSync(lyricsFile, 'utf8'));
  await page.click('#fitLyrics');
  await page.waitForTimeout(300);
}
await page.screenshot({ path: `${outDir}/m-song.png` });
console.log('lyrics box:', await page.$eval('#sPrompt', (el) => (el.hidden ? 'hidden' : el.innerText.replace(/\s+/g, ' '))));
await page.selectOption('#from', from);
await page.selectOption('#to', to);
await page.dispatchEvent('#to', 'change');
await page.click('#recBtn');
await page.waitForTimeout(Number(recSec) * 1000);
await page.click('#recBtn');
await page.waitForSelector('#result:not([hidden])', { timeout: 120000 });
await page.waitForTimeout(1000);
console.log('TOTAL', await page.textContent('#sumTotal'), '|', (await page.textContent('#sumLines')).replace(/\s+/g, ' '));
for (const c of await page.$$eval('#cards .card', (cs) => cs.map((c) => c.innerText.replace(/\s+/g, ' ').slice(0, 400)))) console.log(' *', c);
await page.screenshot({ path: `${outDir}/m-result.png` });
const card = await page.$('#cards .card:nth-of-type(3)');
if (card) await card.screenshot({ path: `${outDir}/m-card.png` });
await browser.close();
