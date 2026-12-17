// Feeds a recording's levels (as the browser sees them: 4096-sample blocks at 48 kHz) to the lyrics prompter and
// checks that each line change falls in the pause before the matching phrase.
// Usage: node test/prompter-test.mjs <take.wav> <syllables per line, comma-separated> [expect seconds per line]
import { Prompter } from '../js/lyrics.js';
import { analyzeFree } from '../js/solo.js';
import { FRAME_SEC } from '../js/dsp.js';
import { decode } from './util.mjs';

const [file, sylArg, expArg] = process.argv.slice(2);
const syl = sylArg.split(',').map(Number);
const expect = expArg ? expArg.split(',').map(Number) : null;
const fakeEl = () => ({ hidden: true, innerHTML: '', scrollTop: 0, clientHeight: 300, classList: { toggle() {}, add() {}, remove() {} }, addEventListener() {}, querySelectorAll: () => [], scrollTo() {} });
const pr = new Prompter(fakeEl());
pr.set(syl.map((n) => ({ text: Array.from({ length: n }, () => '가').join('') })), { expect });
const x = decode(file, 48000, 1)[0];
pr.start();
for (let i = 0, n = 0; i + 4096 <= x.length; i += 4096) {
  let s = 0; for (let j = i; j < i + 4096; j += 4) s += x[j] * x[j];
  n += 4096;
  pr.feed(10 * Math.log10(s / 1024 + 1e-10), n / 48000);
}
const { log } = pr.stop();
// ground truth: the sung phrases (from the analyser), one per line
const ph = analyzeFree(decode(file, 16000, 1)[0], {}).cards.map((c) => [c.play[0] * FRAME_SEC, c.play[1] * FRAME_SEC]);
let ok = 0;
const want = ph.slice(1).map((p, k) => ({ k: k + 1, a: ph[k][1], b: p[0] + 0.35 }));
for (const w of want) {
  const g = log.find((e) => e.i === w.k);
  const good = g && g.t >= w.a && g.t <= w.b;
  if (good) ok++;
  console.log(`line ${w.k}: pause ${w.a.toFixed(1)}–${(w.b - 0.35).toFixed(1)}s, shown at ${g ? g.t.toFixed(1) + 's' : '—'} ${good ? 'ok' : 'MISS'}`);
}
const extra = log.filter((e, k) => k > 0 && !want.some((w) => w.k === e.i));
console.log(`on time: ${ok}/${want.length}${extra.length ? ` · unexpected: ${extra.map((e) => `${e.i}@${e.t.toFixed(1)}`).join(' ')}` : ''}`);
