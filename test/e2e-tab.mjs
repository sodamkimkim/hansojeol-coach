// 원곡 틀어서 등록 → 탭 소리로 in the browser: another tab ("Music Tab") plays a song between two other songs, the app
// shares that tab's sound (picked automatically by a Chrome switch, as if chosen in Chrome's picker), the music tab is
// in front while it plays, and closing that tab ends the sharing (like 공유 중지). Checks the steps, the suggested part,
// registering, and scoring a take on it.
// Screen sharing needs a real (not headless) browser: run it under a virtual screen.
// Usage: xvfb-run -a node test/e2e-tab.mjs <mix.wav> <targetStart> <targetEnd> <take.wav> <outDir>
//   (mix.wav: test/mic-sim.mjs … clean)
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
const [mix, tS, tE, take, outDir] = process.argv.slice(2);
const secs = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', mix]).toString());
const browser = await chromium.launch({
  headless: false,
  ignoreDefaultArgs: ['--mute-audio'],
  args: ['--auto-select-tab-capture-source-by-title=Music Tab', '--autoplay-policy=no-user-gesture-required'],
});
const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 } });
// the music site: another origin, so the app's service worker has nothing to do with it
await ctx.route('http://music.test/**', (r) => r.request().url().endsWith('.wav')
  ? r.fulfill({ body: fs.readFileSync(mix), contentType: 'audio/wav' })
  : r.fulfill({ body: '<!doctype html><title>Music Tab</title><audio id=a src="song.wav" preload=auto controls></audio>', contentType: 'text/html' }));
const music = await ctx.newPage();
await music.goto('http://music.test/');
await music.waitForFunction(() => document.getElementById('a').readyState >= 3);

const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.gstatic|ERR_FAILED/.test(m.text())) console.log('[console]', m.text().slice(0, 200)); });
const URL0 = process.env.APP_URL || 'http://127.0.0.1:8765/';
await page.goto(URL0);
await page.waitForFunction(() => navigator.serviceWorker?.controller && self.crossOriginIsolated, null, { timeout: 30000 });
await page.waitForLoadState('load');
await page.evaluate(() => document.getElementById('installClose')?.click());
const vis = (s) => page.isVisible(s);
const txt = async (s) => (await page.textContent(s)).replace(/\s+/g, ' ').trim();
console.log('button:', await txt('#micReg'));

// the first step: 탭 소리로 is picked; 마이크로 switches the steps
await page.click('#micReg');
console.log('sources shown:', await vis('#lsSrc'), '| picked:', await txt('#lsSrc .chip.on'), '| tab steps', await vis('#lsStepsTab'), '| mic steps', await vis('#lsStepsMic'), '| start:', await txt('#lsStart'));
await page.screenshot({ path: `${outDir}/tab-setup.png` });
await page.click('#lsSrc [data-src=mic]');
console.log('after 마이크로:', await txt('#lsSrc .chip.on'), '| tab steps', await vis('#lsStepsTab'), '| mic steps', await vis('#lsStepsMic'), '| start:', await txt('#lsStart'), '| tip:', await txt('#lsTip'));
await page.emulateMedia({ colorScheme: 'dark' });
await page.click('#lsSrc [data-src=tab]');
await page.locator('#listenBox').screenshot({ path: `${outDir}/tab-setup-dark.png` });
await page.emulateMedia({ colorScheme: 'light' });

// share the music tab, play the song there, keep that tab in front while it plays
await page.fill('#lsTitle', '탭 테스트 곡');
await page.fill('#lsArtist', '탭 테스트 가수');
await page.click('#lsStart');
await page.waitForSelector('#lsLive:not([hidden])');
const tLive = Date.now();
await page.waitForTimeout(1000);
await music.bringToFront();
const tPlay = Date.now();
await music.evaluate(() => document.getElementById('a').play());
await page.waitForTimeout(1500);
console.log('app tab while the music tab is in front:', await page.evaluate(() => document.visibilityState));
await page.waitForTimeout(8000);
console.log('live after ~10s:', await txt('#lsTime'), '|', await txt('#lsHint'));
await page.waitForFunction(() => true);
await music.waitForFunction(() => document.getElementById('a').ended, null, { timeout: (secs + 30) * 1000, polling: 500 });
await page.bringToFront();
console.log('back in the app:', await txt('#lsTime'), '|', await txt('#lsHint'));
await page.screenshot({ path: `${outDir}/tab-live.png` });

// closing the shared tab ends the sharing: the app stops by itself and goes to the trim step
await music.close();
await page.waitForSelector('#lsTrim:not([hidden])', { timeout: 10000 });
const lead = (tPlay - tLive) / 1000;
const val = async (id) => Number(await page.inputValue(id));
const a0 = await val('#lsA'), b0 = await val('#lsB');
console.log(`stopped by itself | suggested ${a0.toFixed(1)}–${b0.toFixed(1)}s (song is at about ${(+tS + lead).toFixed(1)}–${(+tE + lead).toFixed(1)}s) | parts:`, await page.$$eval('#lsSegs .chip', (c) => c.map((x) => x.innerText.replace(/\s+/g, ' '))));
console.log('info:', await txt('#lsInfo'));
await page.screenshot({ path: `${outDir}/tab-trim.png` });

// register
await page.click('#lsUse');
await page.waitForSelector('#prep:not([hidden])');
await page.waitForSelector('#songView:not([hidden])', { timeout: 240000 });
console.log('registered:', await page.inputValue('#title'), '/', await page.inputValue('#artist'), '|', await txt('#songMeta'));
const ref = await page.evaluate(async () => new Promise((res) => {
  const r = indexedDB.open('hansojeol-coach', 1);
  r.onsuccess = () => { const q = r.result.transaction('songs').objectStore('songs').getAll(); q.onsuccess = () => { const s = q.result[0]; res({ src: s.src, refSrc: s.ref.src ?? null, phrases: s.ref.phrases.map((p) => [+(p.s * 0.02).toFixed(1), +(p.e * 0.02).toFixed(1)]) }); }; };
}));
console.log('stored:', JSON.stringify(ref));

// score a take on it
await page.setInputFiles('#takeFile', take);
await page.waitForSelector('#result:not([hidden])', { timeout: 120000 });
await page.waitForTimeout(800);
console.log('TOTAL', await page.textContent('#sumTotal'), '|', await txt('#sumLines'));
for (const c of await page.$$eval('#cards .card', (cs) => cs.map((c) => c.innerText.replace(/\s+/g, ' ').slice(0, 160)))) console.log(' *', c);
await browser.close();
