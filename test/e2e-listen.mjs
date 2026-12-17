// 마이크로 원곡 듣기 in the browser: the fake mic plays a room recording made by test/mic-sim.mjs (another song before
// and after the target). Checks the steps, the suggested part, editing it, registering, and scoring a take on it.
// Usage: node test/e2e-listen.mjs <room.wav> <targetStart> <targetEnd> <take.wav> <outDir>
import { chromium, devices } from 'playwright';
import { execFileSync } from 'node:child_process';
const [room, tS, tE, take, outDir] = process.argv.slice(2);
const secs = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', room]).toString());
const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${room}%noloop`] });
const ctx = await browser.newContext({ ...devices['Pixel 7'], userAgent: undefined, isMobile: false, hasTouch: false });
await ctx.grantPermissions(['microphone']);
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.gstatic|ERR_FAILED/.test(m.text())) console.log('[console]', m.text().slice(0, 200)); });
const URL0 = process.env.APP_URL || 'http://127.0.0.1:8765/';
await page.goto(URL0);
await page.waitForFunction(() => navigator.serviceWorker?.controller && self.crossOriginIsolated, null, { timeout: 30000 });
await page.waitForLoadState('load');
await page.evaluate(() => document.getElementById('installClose')?.click());
const vis = (s) => page.isVisible(s);
console.log('buttons: file', await vis('#drop'), '| mic', await vis('#micReg'), '| free tab still there:', await vis('#tab-free'));

// cancel from the first step leaves things as they were
await page.click('#micReg');
console.log('setup shown:', await vis('#lsSetup'), '| add buttons hidden:', !(await vis('#addRow')));
await page.screenshot({ path: `${outDir}/ls-setup.png` });
await page.click('#lsCancel');
console.log('after 취소: box', await vis('#listenBox'), '| add buttons', await vis('#addRow'));

// listen to the whole recording (desktop Chrome starts on 다른 탭 소리 받기: pick 마이크로 듣기)
await page.click('#micReg');
if (await vis('#lsSrc')) await page.click('#lsSrc [data-src=mic]');
console.log('source:', (await page.textContent('#lsSrc .chip.on')).trim(), '| start button:', await page.textContent('#lsStart'));
await page.fill('#lsTitle', '테스트 곡');
await page.fill('#lsArtist', '테스트 가수');
await page.click('#lsStart');
await page.waitForSelector('#lsLive:not([hidden])');
await page.waitForTimeout(12000);
console.log('live after 12s:', await page.textContent('#lsTime'), '|', await page.textContent('#lsHint'));
await page.screenshot({ path: `${outDir}/ls-live.png` });
await page.waitForTimeout((secs - 12 + 1) * 1000);
await page.click('#lsStop');
await page.waitForSelector('#lsTrim:not([hidden])');
const val = async (id) => Number(await page.inputValue(id));
const a0 = await val('#lsA'), b0 = await val('#lsB');
console.log(`suggested ${a0.toFixed(1)}–${b0.toFixed(1)}s (song is at ${tS}–${tE}s of ${secs.toFixed(1)}s) | parts:`, await page.$$eval('#lsSegs .chip', (c) => c.map((x) => x.innerText.replace(/\s+/g, ' '))));
console.log('info:', await page.textContent('#lsInfo'));
await page.screenshot({ path: `${outDir}/ls-trim.png` });

// editing: slider, dragging on the waveform, picking a part, listening
await page.$eval('#lsB', (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }, String(b0 - 10));
console.log('end slider -10s:', (await val('#lsB')).toFixed(1), '|', await page.textContent('#lsBT'));
const box = await page.locator('#lsTrimWave').boundingBox();
const xOf = (t) => box.x + 9 + (box.width - 18) * t / secs;   // 9 px margin for the handles, as in js/listen.js
await page.mouse.move(xOf(a0), box.y + box.height / 2);
await page.mouse.down();
await page.mouse.move(xOf(a0 + 6), box.y + box.height / 2, { steps: 5 });
await page.mouse.up();
console.log('dragged start +6s:', (await val('#lsA')).toFixed(1));
await page.click('#lsSegs .chip >> nth=1');
console.log('picked part 2:', (await val('#lsA')).toFixed(1), '–', (await val('#lsB')).toFixed(1));
await page.click('#lsPlayA'); await page.waitForTimeout(300); await page.click('#lsPlayB');

// register
await page.click('#lsUse');
await page.waitForSelector('#prep:not([hidden])');
await page.waitForSelector('#songView:not([hidden])', { timeout: 240000 });
console.log('registered:', await page.inputValue('#title'), '/', await page.inputValue('#artist'), '|', await page.textContent('#songMeta'), '| chip:', (await page.textContent('#songList')).replace(/\s+/g, ' '));
const ref = await page.evaluate(async () => new Promise((res) => {
  const r = indexedDB.open('hansojeol-coach', 1);
  r.onsuccess = () => { const q = r.result.transaction('songs').objectStore('songs').getAll(); q.onsuccess = () => { const s = q.result[0]; res({ src: s.src, refSrc: s.ref.src, phrases: s.ref.phrases.map((p) => [+(p.s * 0.02).toFixed(1), +(p.e * 0.02).toFixed(1)]) }); }; };
}));
console.log('stored:', JSON.stringify(ref));
await page.screenshot({ path: `${outDir}/ls-song.png` });

// score a take on it
await page.setInputFiles('#takeFile', take);
await page.waitForSelector('#result:not([hidden])', { timeout: 120000 });
await page.waitForTimeout(800);
console.log('TOTAL', await page.textContent('#sumTotal'), '|', (await page.textContent('#sumLines')).replace(/\s+/g, ' '));
for (const c of await page.$$eval('#cards .card', (cs) => cs.map((c) => c.innerText.replace(/\s+/g, ' ').slice(0, 160)))) console.log(' *', c);

// it stays after a reload
await page.reload();
await page.waitForSelector('#songView:not([hidden])');
console.log('after reload:', await page.textContent('#songMeta'));
await browser.close();
