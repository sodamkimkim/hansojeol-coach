// Browser test of the no-original tabs with a fake microphone fed from a generated WAV.
// Usage: node test/e2e-solo.mjs <scenario> <outDir> [takeWav]
//   scenarios: free (needs takeWav), free-metro, scale, ladder, stacc, long, siren, upload
import { chromium, devices } from 'playwright';
import { execFileSync } from 'node:child_process';
import { synth, framesOf } from './synth.mjs';
import { writeWav } from './util.mjs';
import { FRAME_SEC } from '../js/dsp.js';

const [scenario, outDir, takeWav] = process.argv.slice(2);
const wav16 = `${outDir}/${scenario}-16k.wav`, wav48 = `${outDir}/${scenario}.wav`;
const sil = (s) => ({ m: NaN, d: s });
const toFrames = (list) => { const out = []; for (const n of list) for (let i = 0; i < Math.round(n.d / FRAME_SEC); i++) out.push(Number.isNaN(n.m) ? { m: NaN } : { m: n.m + (n.c || 0) / 100, vib: n.vib || 0 }); return out; };
const pattern = (start, steps, bpm, lead, c = () => 0) => {
  const beat = 60 / bpm;
  return [sil(lead), ...steps.map((s, k) => ({ m: start + s, c: c(k), d: (k === steps.length - 1 ? 2 : 1) * beat })), sil(4)];
};
let fileForMic = takeWav;
if (!takeWav) {
  let frames;
  if (scenario === 'scale' || scenario === 'upload') frames = toFrames(pattern(55, [0, 2, 4, 5, 7, 5, 4, 2, 0], 80, 7.6, (k) => (k === 4 ? -45 : 0)));
  if (scenario === 'ladder') frames = toFrames([...pattern(55, [0, 2, 4, 2, 0], 80, 5.0), ...pattern(56, [0, 2, 4, 2, 0], 80, 6.5).slice(0, -1), sil(3)]);
  if (scenario === 'stacc') {
    const beat = 60 / 100, steps = [0, 4, 7, 4, 0];
    frames = toFrames([sil(3.4), ...steps.flatMap((s) => [{ m: 57 + s, d: 0.18 }, sil(beat - 0.18)]), sil(4)]);
  }
  if (scenario === 'long') frames = framesOf([{ m: 57.2, d: 9, vib: 30 }], { lead: 1.0, tail: 4 });
  if (scenario === 'siren') {
    frames = [];
    for (let i = 0; i < 50; i++) frames.push({ m: NaN });
    for (let i = 0; i < 200; i++) frames.push({ m: 48 + 22 * (i / 200) });
    for (let i = 0; i < 200; i++) frames.push({ m: 70 - 22 * (i / 200) });
    for (let i = 0; i < 200; i++) frames.push({ m: NaN });
  }
  if (scenario === 'free-metro') {
    // melody on the 16th grid at 90 bpm
    const s16 = 60 / 90 / 4, list = [sil(1.0)];
    const mel = [[60, 4], [62, 2], [64, 2], [65, 4], [67, 8], [0, 4], [67, 2], [65, 2], [64, 4], [62, 4], [60, 8], [0, 4], [64, 3], [65, 3], [67, 2], [69, 4], [67, 4], [64, 8]];
    for (const [m, d] of mel) list.push(m ? { m, d: d * s16, vib: d >= 8 ? 35 : 0 } : sil(d * s16));
    list.push(sil(2));
    frames = toFrames(list);
  }
  writeWav(wav16, [synth(frames)], 16000);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', wav16, '-ar', '48000', wav48]);
  fileForMic = wav48;
}

const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${fileForMic}%noloop`, '--autoplay-policy=no-user-gesture-required'] });
const ctx = await browser.newContext({ ...devices['iPhone 13'], userAgent: undefined, isMobile: false, hasTouch: false });
await ctx.grantPermissions(['microphone']);
const page = await ctx.newPage();
page.on('console', (m) => { if (m.type() === 'error') console.log('[console]', m.text().slice(0, 300)); });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto(process.env.APP_URL || 'http://127.0.0.1:8765/');
await page.waitForTimeout(2000);
const mode = scenario.startsWith('free') ? 'free' : 'drill';
await page.click(`#tab-${mode}`);
await page.waitForTimeout(300);
if (scenario === 'free-metro') { await page.check('#metroOn'); await page.fill('#bpm', '90'); await page.dispatchEvent('#bpm', 'change'); }
if (mode === 'drill') {
  const d = { scale: 'scale', ladder: 'scale', upload: 'scale', stacc: 'stacc', long: 'long', siren: 'siren' }[scenario];
  await page.click(`#drills [data-d=${d}]`);
  if (d === 'scale' || d === 'stacc') {
    await page.selectOption('#patSel', scenario === 'stacc' ? 'arp3' : scenario === 'ladder' ? 'p3' : 'p5');
    await page.selectOption('#startNote', scenario === 'stacc' ? '57' : '55');
    await page.selectOption('#patBpm', scenario === 'stacc' ? '100' : '80');
    if (scenario === 'ladder') await page.check('#ladder'); else await page.uncheck('#ladder');
  }
}
await page.screenshot({ path: `${outDir}/${scenario}-before.png` });
const res = mode === 'free' ? '#fRes' : '#dRes';
if (scenario === 'upload') {
  await page.setInputFiles('#dFile', wav48);
} else {
  await page.click(mode === 'free' ? '#fRec' : '#dRec');
  if (mode === 'free') {
    const secs = scenario === 'free-metro' ? 14 : 30;
    await page.waitForTimeout(1500);
    console.log('status:', await page.textContent('#fStatus'));
    await page.waitForTimeout(secs * 1000);
    await page.click('#fRec');
  } else {
    for (let t = 0; t < 12; t++) { await page.waitForTimeout(1000); const s = await page.textContent('#dStatus'); if (s) console.log(`  t+${t + 1}s status:`, s, '| btn:', await page.textContent('#dRecLabel')); if (await page.isVisible(res)) break; }
  }
}
await page.waitForSelector(`${res}:not([hidden])`, { timeout: 60000 });
await page.waitForTimeout(800);
console.log('RESULT', (await page.innerText(`${res} .sum`)).replace(/\s+/g, ' '));
console.log((await page.innerText(`${res} .lines`)).split('\n').map((l) => '  - ' + l).join('\n'));
const cards = await page.$$eval(`${res} .card`, (cs) => cs.map((c) => c.innerText.replace(/\s+/g, ' ').slice(0, 260)));
console.log(`${cards.length} cards`); cards.slice(0, 3).forEach((c) => console.log('  *', c));
if (scenario === 'ladder') {
  for (let t = 0; t < 14; t++) { await page.waitForTimeout(1000); console.log(`  ladder t+${t + 1}s:`, await page.textContent('#dStatus'), '| start:', await page.$eval('#startNote', (s) => s.options[s.selectedIndex].text), '| rounds:', (await page.textContent('#rounds')).replace(/\s+/g, ' ')); }
  await page.click('#dRec').catch(() => {});
}
await page.screenshot({ path: `${outDir}/${scenario}-result.png`, fullPage: true });
const card = await page.$(`${res} .card`);
if (card) await card.screenshot({ path: `${outDir}/${scenario}-card.png` });
await browser.close();
