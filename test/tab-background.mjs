// 탭 소리로 등록 while the app's tab really is in the background: the music tab is in front for the whole song, as when
// someone presses play there and waits. Playwright keeps every page "visible", so this drives a plain Chromium over the
// DevTools protocol instead, then registers the part it suggests and scores a take on it.
// Screen sharing needs a real (not headless) browser: run it under a virtual screen.
// Usage: xvfb-run -a node test/tab-background.mjs <mix.wav> <targetStart> <targetEnd> [take.wav]
//   (mix.wav: test/mic-sim.mjs … clean)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const [mix, tS, tE, take] = process.argv.slice(2).map((a, i) => (i === 0 || i === 3 ? path.resolve(a) : a));   // no take: stop after the suggested part
const APP = process.env.APP_URL || 'http://127.0.0.1:8765/';
const CHROME = process.env.CHROME || chromium.executablePath();   // Playwright's Chromium, started plainly
const PORT = 9300 + Math.floor(Math.random() * 500);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'tabbg-'));
const chrome = spawn(CHROME, [
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`, '--no-sandbox', '--no-first-run', '--no-default-browser-check',
  '--disable-background-networking', '--disable-component-update', '--disable-sync',
  '--auto-select-tab-capture-source-by-title=Music Tab', '--autoplay-policy=no-user-gesture-required', 'about:blank',
], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const done = (code) => { try { chrome.kill(); } catch (e) { /* gone */ } setTimeout(() => { fs.rmSync(prof, { recursive: true, force: true, maxRetries: 5 }); process.exit(code); }, 500); };

let ver;
for (let i = 0; i < 60 && !ver; i++) { try { ver = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json(); } catch (e) { await sleep(250); } }
const ws = new WebSocket(ver.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
let seq = 0;
const pend = new Map(), handlers = [];
ws.addEventListener('message', (m) => {
  const d = JSON.parse(m.data);
  if (d.id && pend.has(d.id)) { const [ok, bad] = pend.get(d.id); pend.delete(d.id); d.error ? bad(new Error(d.error.message)) : ok(d.result); }
  else if (d.method) for (const h of handlers) h(d);
});
const send = (method, params = {}, sessionId) => new Promise((ok, bad) => { const id = ++seq; pend.set(id, [ok, bad]); ws.send(JSON.stringify({ id, method, params, sessionId })); });
const ev = async (s, expression, gesture = false) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: gesture }, s);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
};
const until = async (s, expr, ms = 30000) => { const t = Date.now(); while (Date.now() - t < ms) { try { if (await ev(s, expr)) return; } catch (e) { /* navigating */ } await sleep(300); } throw new Error('timed out: ' + expr); };
const attach = async (targetId) => (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId;

// the music site: served from here, on another origin than the app
const tMusic = (await send('Target.getTargets')).targetInfos.find((t) => t.type === 'page').targetId;
const sMusic = await attach(tMusic);
await send('Fetch.enable', { patterns: [{ urlPattern: 'http://music.test/*' }] }, sMusic);
handlers.push(async (d) => {
  if (d.method !== 'Fetch.requestPaused' || d.sessionId !== sMusic) return;
  const wav = d.params.request.url.endsWith('.wav');
  const body = wav ? fs.readFileSync(mix) : Buffer.from('<!doctype html><title>Music Tab</title><audio id=a src="song.wav" preload=auto controls></audio>');
  await send('Fetch.fulfillRequest', { requestId: d.params.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: wav ? 'audio/wav' : 'text/html' }], body: body.toString('base64') }, sMusic);
});
await send('Page.navigate', { url: 'http://music.test/' }, sMusic);
await until(sMusic, "document.getElementById('a')?.readyState >= 3");

// the app, in a second tab
const tApp = (await send('Target.createTarget', { url: APP })).targetId;
const sApp = await attach(tApp);
await until(sApp, "!!navigator.serviceWorker?.controller && self.crossOriginIsolated && document.readyState === 'complete' && !!document.getElementById('micReg')");
await sleep(1500);
const click = (sel) => ev(sApp, `document.querySelector(${JSON.stringify(sel)}).click()`, true);
await ev(sApp, "document.getElementById('installClose')?.click()");
await click('#micReg');
await ev(sApp, "document.getElementById('lsTitle').value = '배경 테스트 곡'");
await click('#lsStart');
await until(sApp, "!document.getElementById('lsLive').hidden", 15000);
const t0 = Date.now();

// go to the music tab and press play there; the app's tab is hidden until the song ends
await send('Target.activateTarget', { targetId: tMusic });
await sleep(800);
await ev(sMusic, "document.getElementById('a').play().then(() => true)", true);
const tPlay = Date.now();
await sleep(2000);
console.log('app tab while the music plays:', await ev(sApp, 'document.visibilityState'), '| timer ticks in 3s there:', await ev(sApp, 'new Promise((r) => { let n = 0; const t = setInterval(() => n++, 100); setTimeout(() => { clearInterval(t); r(n); }, 3000); })'));
await until(sMusic, "document.getElementById('a').ended", 600000);
await sleep(1000);
await send('Target.activateTarget', { targetId: tApp });
await sleep(800);
const wall = (Date.now() - t0) / 1000;
console.log(`back in the app: ${await ev(sApp, 'document.visibilityState')} | shows ${await ev(sApp, "document.getElementById('lsTime').textContent")} after ${wall.toFixed(1)}s | hint: ${await ev(sApp, "document.getElementById('lsHint').textContent")}`);
await click('#lsStop');
await until(sApp, "!document.getElementById('lsTrim').hidden", 10000);
const lead = (tPlay - t0) / 1000;
const trim = await ev(sApp, `({ a: +document.getElementById('lsA').value, b: +document.getElementById('lsB').value, total: +document.getElementById('lsB').max,
  parts: [...document.querySelectorAll('#lsSegs .chip')].map((c) => c.innerText.replace(/\\s+/g, ' ')) })`);
console.log(`recorded ${trim.total.toFixed(1)}s of ${(wall + 0.3).toFixed(1)}s | suggested ${trim.a.toFixed(1)}–${trim.b.toFixed(1)}s (song at about ${(+tS + lead).toFixed(1)}–${(+tE + lead).toFixed(1)}s) | parts: ${trim.parts.join(' / ')}`);

if (!take) done(0);
else {
  await click('#lsUse');
  await until(sApp, "!document.getElementById('songView').hidden", 240000);
  console.log('registered:', await ev(sApp, "document.getElementById('songMeta').textContent"));
  const doc = await send('DOM.getDocument', {}, sApp);
  const { nodeId } = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#takeFile' }, sApp);
  await send('DOM.setFileInputFiles', { nodeId, files: [take] }, sApp);
  await until(sApp, "!document.getElementById('result').hidden", 120000);
  await sleep(800);
  console.log('TOTAL', await ev(sApp, "document.getElementById('sumTotal').textContent"), '|', await ev(sApp, "document.getElementById('sumLines').innerText.replace(/\\s+/g, ' ')"));
  done(0);
}
