// Synthesises a "user take" from the reference contour with known mistakes, then checks the feedback.
// Usage: node test/eval-synth.mjs <ref_vocals16k.wav> [outTake.wav]
import { buildReference, analyzeTake, align, evaluate, CATS } from '../js/analysis.js';
import { FRAME_SEC, SR, HOP } from '../js/dsp.js';
import { decode, writeWav } from './util.mjs';

const [refFile, outTake] = process.argv.slice(2);
const [vocal] = decode(refFile, 16000, 1);
let t0 = Date.now();
const ref = buildReference(vocal);
console.log(`reference: ${ref.notes.length} notes, ${ref.phrases.length} phrases (${Date.now() - t0} ms)`);
ref.phrases.forEach((p, i) => console.log(`  #${i} ${(p.s * FRAME_SEC).toFixed(1)}-${(p.e * FRAME_SEC).toFixed(1)}s notes=${p.notes.length}`));

const KEY = -2, TEMPO = 1.1, DRIFT = -0.4;
const mods = { 2: 'sharp70', 4: 'break', 5: 'late', 6: 'shortEnd' };
const frames = [];          // user frame midi (NaN = silence)
const pushSil = (sec) => { for (let i = 0; i < Math.round(sec / FRAME_SEC); i++) frames.push(NaN); };
pushSil(1.0);
ref.phrases.forEach((p, pi) => {
  let seg = Array.from(ref.midi.slice(p.s, p.e));
  const mod = mods[pi];
  if (mod === 'sharp70') seg = seg.map((m) => m + 0.7);
  if (mod === 'late' && p.notes.length >= 3) {
    const nt = ref.notes[p.notes[Math.floor(p.notes.length / 2)]];
    const at = nt.s - p.s;
    let h = at - 1; while (h > 0 && Number.isNaN(seg[h])) h--;
    const ins = new Array(10).fill(seg[h]);
    seg.splice(at, 0, ...ins);
    seg.splice(nt.e - p.s + 10 - 10, 10);
  }
  if (mod === 'shortEnd') {
    let k0 = p.notes.length - 1;
    for (let k = p.notes.length - 1; k >= Math.max(0, p.notes.length - 3); k--) { const q = ref.notes[p.notes[k]]; if (q.e - q.s >= 13) { k0 = k; break; } }
    const nt = ref.notes[p.notes[k0]];
    const L = p.e - nt.s, cut = Math.floor(L * 0.6);
    for (let k = p.e - cut - p.s; k < p.e - p.s; k++) seg[k] = NaN;
  }
  if (mod === 'break') {
    let mid = Math.floor(seg.length / 2);
    while (mid < seg.length && Number.isNaN(seg[mid])) mid++;
    seg.splice(mid, 0, ...new Array(Math.round(0.45 / FRAME_SEC)).fill(NaN));
  }
  // tempo: resample frame index
  const L2 = Math.round(seg.length * TEMPO);
  for (let i = 0; i < L2; i++) frames.push(seg[Math.min(seg.length - 1, Math.floor(i / TEMPO))]);
  pushSil(0.6);
});
pushSil(1.0);
const nF = frames.length;
// key shift + drift
for (let i = 0; i < nF; i++) if (!Number.isNaN(frames[i])) frames[i] += KEY + DRIFT * (i / nF);

// synthesis
const n = nF * HOP;
const x = new Float32Array(n);
let phase = 0, amp = 0;
for (let s = 0; s < n; s++) {
  const fi = Math.min(nF - 1, Math.floor(s / HOP));
  const m = frames[fi];
  const target = Number.isNaN(m) ? 0 : 0.25;
  amp += (target - amp) * 0.004;
  const f0 = Number.isNaN(m) ? 200 : 440 * Math.pow(2, (m - 69) / 12) * (1 + 0.004 * Math.sin(2 * Math.PI * 5.5 * s / SR));
  phase += 2 * Math.PI * f0 / SR;
  let v = 0;
  for (let h = 1; h <= 12; h++) {
    const fh = h * f0; if (fh > 7500) break;
    const formant = 1 + 2.5 * Math.exp(-(((fh - 700) / 300) ** 2)) + 1.5 * Math.exp(-(((fh - 2900) / 500) ** 2));
    v += Math.sin(h * phase) * formant / h;
  }
  x[s] = amp * v * 0.3 + (Math.random() - 0.5) * 0.002;
}
if (outTake) writeWav(outTake, [x], 16000);

t0 = Date.now();
const take = analyzeTake(x);
const al = align(ref, take, 0, ref.n, 'free');
const ev = evaluate(ref, take, al, ref.phrases.map((p, i) => i));
console.log(`\nanalysis+align+eval ${Date.now() - t0} ms; keyPC=${al.keyPC.toFixed(2)} octave=${al.octave} tempoRatio=${ev.gRatio.toFixed(3)}`);
console.log('summary', ev.summary.total, CATS.map(([k, l]) => `${l}${ev.summary[k]}`).join(' '));
ev.summary.lines.forEach((l) => console.log('  - ' + l));
for (const r of ev.phrases) {
  const tag = mods[r.pid] ? ` <== ${mods[r.pid]}` : '';
  if (!r.sung) { console.log(`#${r.pid} (not sung)${tag}`); continue; }
  console.log(`#${r.pid} total ${r.total} | ${CATS.map(([k, l]) => `${l}${r.scores[k]}`).join(' ')}${tag}`);
  for (const [k, l] of CATS) console.log(`     ${l}: ${r.fb[k].join(' ')}`);
}
