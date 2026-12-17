// Lyrics on screen while singing: a real vocal take through a fake mic; logs when the highlighted line moves
// and which lyric each result card gets.
// Usage: node test/e2e-lyrics.mjs <take48.wav> <outDir> <free|song|upload> <firstPid> <lastPid> <recordSeconds>
//   The take must sing the fixture song's phrases firstPid..lastPid in order.
import { chromium, devices } from 'playwright';
import fs from 'node:fs';
const [take, outDir, mode, firstPid, lastPid, recSec] = process.argv.slice(2);
const a = Number(firstPid), b = Number(lastPid);
const fixtureTxt = fs.readFileSync(new URL('./fixture/song.json', import.meta.url), 'utf8');
const fixture = JSON.parse(fixtureTxt);

// one made-up line per reference phrase, with as many syllables as the phrase has notes
const SYL = '가나다라마바사아자차카타파하고노도로모보소오조초코토포호';
let seed = 3;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const lineFor = (n) => {
  const w = [];
  for (let left = n; left > 0;) { const k = Math.min(left, 2 + Math.floor(rnd() * 3)); w.push(Array.from({ length: k }, () => SYL[Math.floor(rnd() * SYL.length)]).join('')); left -= k; }
  return w.join(' ');
};
const lines = fixture.ref.phrases.map((p) => lineFor(p.notes.length));
const sung = lines.slice(a, b + 1);
console.log('lines sung:'); sung.forEach((l, i) => console.log(`  ${i}: ${l}`));

const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${take}%noloop`, '--autoplay-policy=no-user-gesture-required'] });
const ctx = await browser.newContext({ ...devices['iPhone 13'], userAgent: undefined, isMobile: false, hasTouch: false });
await ctx.grantPermissions(['microphone']);
await ctx.addInitScript((txt) => { if (!localStorage.getItem('hc-lyrics')) localStorage.setItem('hc-lyrics', txt); },
  JSON.stringify({ cur: 't1', list: [{ id: 't1', title: '테스트 곡', text: `[1절]\n${sung.join('\n')}\n` }] }));
const page = await ctx.newPage();
page.on('console', (m) => { if (m.type() === 'error') console.log('[console]', m.text().slice(0, 300)); });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto(process.env.APP_URL || 'http://127.0.0.1:8765/');
await page.waitForTimeout(1500);

const boxId = mode === 'song' ? 'sPrompt' : 'fPrompt';
if (mode === 'song') {
  await page.evaluate(async ({ txt, lines }) => {
    const j = JSON.parse(txt);
    const dec = (b64, T) => { const bin = atob(b64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return new T(u.buffer); };
    for (const k of ['midi', 'rmsDb', 'spr', 'hnr']) j.ref[k] = dec(j.ref[k], Float32Array);
    j.vocal = dec(j.vocal, Int16Array);
    j.ref.phrases.forEach((p, i) => { p.lyric = lines[i]; });
    j.lyrics = lines.join('\n');
    await new Promise((res, rej) => { const r = indexedDB.open('hansojeol-coach', 1); r.onupgradeneeded = () => r.result.createObjectStore('songs', { keyPath: 'id' }); r.onsuccess = () => { const t = r.result.transaction('songs', 'readwrite'); t.objectStore('songs').put(j); t.oncomplete = res; t.onerror = rej; }; r.onerror = rej; });
  }, { txt: fixtureTxt, lines });
  await page.reload();
  await page.waitForSelector('#songView:not([hidden])');
  await page.selectOption('#from', String(a));
  await page.selectOption('#to', String(b));
  await page.dispatchEvent('#to', 'change');
} else {
  await page.click('#tab-free');
  await page.waitForTimeout(300);
}
await page.waitForTimeout(300);
console.log('prompter lines before:', await page.$$eval(`#${boxId} [data-l]`, (bs) => bs.length), '| current:', await page.$eval(`#${boxId}`, (el) => el.querySelector('[aria-current]')?.dataset.l));
await page.screenshot({ path: `${outDir}/lyr-${mode}-before.png` });

if (mode === 'upload') {
  await page.setInputFiles('#fFile', take);
} else {
  // watch the highlighted line from the moment recording starts
  await page.evaluate((id) => {
    const el = document.getElementById(id);
    window.__lyr = [];
    const t0 = performance.now();
    let last = null;
    window.__lyrTimer = setInterval(() => {
      const c = el.querySelector('[aria-current]')?.dataset.l;
      if (c !== last) { window.__lyr.push({ t: (performance.now() - t0) / 1000, l: c }); last = c; }
    }, 50);
  }, boxId);
  await page.click(mode === 'song' ? '#recBtn' : '#fRec');
  await page.waitForTimeout(Number(recSec) * 500);
  await page.screenshot({ path: `${outDir}/lyr-${mode}-live.png` });
  await page.waitForTimeout(Number(recSec) * 500);
  await page.click(mode === 'song' ? '#recBtn' : '#fRec');
  const tl = await page.evaluate(() => { clearInterval(window.__lyrTimer); return window.__lyr; });
  console.log('line changes (s → line):', tl.map((x) => `${x.t.toFixed(1)}→${x.l}`).join('  '));
}
const res = mode === 'song' ? '#result:not([hidden])' : '#fRes:not([hidden])';
await page.waitForSelector(res, { timeout: 120000 });
await page.waitForTimeout(800);
const heads = await page.$$eval(`${mode === 'song' ? '#cards' : '#fRes'} .card header`, (hs) => hs.map((h) => h.innerText.replace(/\s+/g, ' ')));
let ok = 0;
for (const h of heads) {
  const hit = sung.map((l, i) => (h.includes(l) ? i : -1)).filter((i) => i >= 0);
  if (hit.length) ok++;
  console.log(' *', h.slice(0, 120), '| lines', hit.join(','));
}
console.log(`cards with a sung line: ${ok}/${heads.length}`);
await page.screenshot({ path: `${outDir}/lyr-${mode}-result.png`, fullPage: false });
await browser.close();
