// Installable app checks: manifest and installability as Chromium sees them, the install bar (Chrome and iPhone),
// and offline use after one online visit (page, tabs and an analysis in the worker).
// Usage: node test/e2e-pwa.mjs <outDir> <some.wav>
import { chromium, devices } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const [outDir, wav] = process.argv.slice(2);
const URL0 = process.env.APP_URL || 'http://127.0.0.1:8765/';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-pwa-'));
const ctx = await chromium.launchPersistentContext(dir, { ...devices['Pixel 7'], args: ['--autoplay-policy=no-user-gesture-required'] });
const page = ctx.pages()[0] || await ctx.newPage();
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
page.on('console', (m) => { if (m.type() === 'error') console.log('[console]', m.text().slice(0, 200)); });
page.on('requestfailed', (r) => console.log('[failed]', r.url().slice(0, 120), r.failure()?.errorText));
await page.goto(URL0);
await page.waitForFunction(() => navigator.serviceWorker?.controller && self.crossOriginIsolated, null, { timeout: 20000 });
const cdp = await ctx.newCDPSession(page);
const man = await cdp.send('Page.getAppManifest');
console.log('manifest url:', man.url.replace(URL0, ''), '| parse errors:', man.errors.length ? JSON.stringify(man.errors) : 'none');
const inst = await cdp.send('Page.getInstallabilityErrors');
console.log('installability errors:', inst.installabilityErrors.length ? JSON.stringify(inst.installabilityErrors) : 'none');

// a phone gets the steps right away (Chrome may hold back its own offer until the page has been used a while)
await page.waitForLoadState('load');
await page.waitForSelector('#installOpen', { state: 'visible', timeout: 15000 });
console.log('android at load: bar', await page.isVisible('#installBar'), '| button:', await page.isVisible('#installBtn'), '|', await page.textContent('#installMsg'));
// the install bar, as Chrome would trigger it
await page.evaluate(() => {
  const e = new Event('beforeinstallprompt', { cancelable: true });
  e.prompt = async () => { window.__prompted = true; };
  e.userChoice = Promise.resolve({ outcome: 'accepted' });
  window.dispatchEvent(e);
});
// the offer may come before the app's modules have run: the bar must still show once they do
await page.waitForSelector('#installBtn', { state: 'visible', timeout: 15000 }).catch(() => {});
console.log('chrome bar:', await page.isVisible('#installBar'), '| button:', await page.isVisible('#installBtn'), '|', await page.textContent('#installMsg'));
await page.screenshot({ path: `${outDir}/pwa-bar.png` });
await page.click('#installBtn');
console.log('prompt called:', await page.evaluate(() => !!window.__prompted), '| bar after:', await page.isVisible('#installBar'));

// everything the app needs offline is cached once the shell and the worker have run
await page.click('#tab-drill');
await page.waitForTimeout(2500);
const cached = await page.evaluate(async () => {
  const out = {};
  for (const k of await caches.keys()) out[k] = (await (await caches.open(k)).keys()).length;
  return out;
});
console.log('caches:', JSON.stringify(cached));

// the separation model and runtime: cached on first use, then served from the cache
const big = ['models/UVR_MDXNET_KARA.onnx', 'vendor/ort-wasm-simd-threaded.jsep.wasm'];
const sizes = async () => page.evaluate(async (urls) => Promise.all(urls.map(async (u) => { try { return (await (await fetch(u)).arrayBuffer()).byteLength; } catch (e) { return 'failed'; } })), big);
console.log('model/runtime online:', JSON.stringify(await sizes()));
await ctx.setOffline(true);
console.log('model/runtime offline:', JSON.stringify(await sizes()));
await page.reload();
await page.waitForSelector('#tabs');
console.log('offline reload ok | isolated:', await page.evaluate(() => self.crossOriginIsolated), '| title:', await page.title());
await page.click('#tab-free');
await page.setInputFiles('#fFile', wav);
await page.waitForSelector('#fRes:not([hidden])', { timeout: 60000 });
console.log('offline analysis:', (await page.textContent('#fRes .big')).replace(/\s+/g, ''));
await page.screenshot({ path: `${outDir}/pwa-offline.png` });
await ctx.setOffline(false);
await ctx.close();

// iPhone: no install event, so the bar explains 홈 화면에 추가
const b = await chromium.launch();
const ictx = await b.newContext({ ...devices['iPhone 13'] });
const ip = await ictx.newPage();
await ip.goto(URL0);
await ip.waitForFunction(() => navigator.serviceWorker?.controller && self.crossOriginIsolated, null, { timeout: 30000 });
await ip.waitForLoadState('load');
await ip.waitForTimeout(500);
console.log('iphone bar:', await ip.isVisible('#installBar'), '| button:', await ip.isVisible('#installBtn'), '|', await ip.textContent('#installMsg'));
await ip.screenshot({ path: `${outDir}/pwa-iphone.png` });
await ip.click('#installClose');
await ip.reload(); await ip.waitForTimeout(800);
console.log('iphone bar after 닫기 + reload:', await ip.isVisible('#installBar'));
await ip.click('#installOpen');
console.log('iphone 앱 설치 button brings it back:', await ip.isVisible('#installBar'));
await ictx.close();

// the steps and the way out of in-app browsers, per browser
const kinds = {
  'kakao android': [devices['Pixel 7'], 'Mozilla/5.0 (Linux; Android 14; SM-S918N Build/UP1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36;KAKAOTALK 2410430'],
  'kakao iphone': [devices['iPhone 13'], 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 KAKAOTALK 10.9.5'],
  'samsung internet': [devices['Galaxy S9+'], 'Mozilla/5.0 (Linux; Android 14; SM-S918N) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36'],
  'desktop chrome': [devices['Desktop Chrome'], null],
};
for (const [name, [dev, userAgent]] of Object.entries(kinds)) {
  const c = await b.newContext({ ...dev, ...(userAgent ? { userAgent } : {}) });
  const pg = await c.newPage();
  await pg.goto(URL0);
  // the first visit reloads once to turn on cross-origin isolation: look at the page after that
  await pg.waitForFunction(() => navigator.serviceWorker?.controller && self.crossOriginIsolated, null, { timeout: 30000 });
  await pg.waitForLoadState('load');
  await pg.waitForSelector('#installOpen', { state: 'visible', timeout: 15000 });
  await pg.waitForTimeout(500);
  const link = await pg.isVisible('#installLink') ? `${await pg.textContent('#installLink')} → ${(await pg.getAttribute('#installLink', 'href')).slice(0, 90)}` : '-';
  console.log(`${name}: bar ${await pg.isVisible('#installBar')} | link ${link} | ${(await pg.textContent('#installMsg')).replace(/^.*?있어요\. /, '')}`);
  if (name === 'desktop chrome') { await pg.click('#installOpen'); console.log('desktop 앱 설치 button:', await pg.isVisible('#installBar'), '|', (await pg.textContent('#installMsg')).replace(/^.*?있어요\. /, '')); }
  await pg.screenshot({ path: `${outDir}/pwa-${name.replace(/ /g, '-')}.png` });
  await c.close();
}
await b.close();
fs.rmSync(dir, { recursive: true, force: true });
