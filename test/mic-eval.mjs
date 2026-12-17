// How close is a reference made from a mic recording of the original (test/mic-sim.mjs) to one made from the file?
// Usage: node test/mic-eval.mjs <recording.wav> <model.onnx> <file vocals16k.wav> <take.wav> [prep|raw]
// Runs the app's steps: suggested range -> level -> separation -> reference, then scores the same take on both.
import * as ort from 'onnxruntime-node';
import { separateVocals, MDX } from '../js/separate.js';
import { resample, FRAME_SEC } from '../js/dsp.js';
import { buildReference, analyzeTake, scoreTake, CATS } from '../js/analysis.js';
import { suggestRange, prepareForSeparation } from '../js/micreg.js';
import { decode } from './util.mjs';

const [recFile, model, cleanFile, takeFile, mode = 'prep'] = process.argv.slice(2);
const REC_SR = 48000;
const [x] = decode(recFile, REC_SR, 1);
const rg = suggestRange(x, REC_SR);
const [a, b] = rg.pick;
console.log(`range ${a.toFixed(2)}–${b.toFixed(2)}s of ${(x.length / REC_SR).toFixed(1)}s`);
const y = mode === 'raw' ? resample(x.subarray(Math.floor(a * REC_SR), Math.ceil(b * REC_SR)), REC_SR, MDX.sr) : prepareForSeparation(x, REC_SR, a, b);
const sess = await ort.InferenceSession.create(model, { intraOpNumThreads: 4 });
const run = async (inp) => (await sess.run({ input: new ort.Tensor('float32', inp, [1, 4, MDX.dimF, MDX.dimT]) })).output.data;
const t0 = Date.now();
const v = await separateVocals(Float32Array.from(y), Float32Array.from(y), run, () => {});
console.log(`separated in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
const vocal = resample(v.L.map((s, i) => 0.5 * (s + v.R[i])), MDX.sr, 16000);
const mic = { ...buildReference(vocal), src: 'mic' };
const file = buildReference(decode(cleanFile, 16000, 1)[0]);

// time offset between the two (the range starts before the song)
const isV = (m) => Number.isFinite(m) && m > 0;
let best = { off: 0, hit: -1 };
for (let off = -400; off <= 400; off++) {
  let hit = 0;
  for (let i = 0; i < file.n; i += 2) { const j = i + off; if (j >= 0 && j < mic.n && isV(file.midi[i]) && isV(mic.midi[j]) && Math.abs(file.midi[i] - mic.midi[j]) < 0.5) hit++; }
  if (hit > best.hit) best = { off, hit };
}
const off = best.off;
let fv = 0, mv = 0, both = 0, near = 0, oct = 0;
for (let i = 0; i < file.n; i++) {
  const j = i + off, f = file.midi[i], m = j >= 0 && j < mic.n ? mic.midi[j] : NaN;
  if (isV(f)) fv++;
  if (isV(m)) mv++;
  if (isV(f) && isV(m)) { both++; const d = Math.abs(f - m); if (d < 0.5) near++; else if (Math.abs(d - 12) < 0.5) oct++; }
}
if (process.env.DUMP) (await import('node:fs')).writeFileSync(process.env.DUMP, JSON.stringify({ off, mic: Array.from(mic.midi), file: Array.from(file.midi), fileNotes: file.notes, micNotes: mic.notes }));
const fmt = (p) => `${(100 * p).toFixed(1)}%`;
console.log(`offset ${(off * FRAME_SEC).toFixed(2)}s | voiced: file ${fv} mic ${mv} both ${both} (recall ${fmt(both / fv)}, extra ${fmt((mv - both) / mv)}) | pitch within 50c ${fmt(near / both)}, octave ${fmt(oct / both)}`);
const starts = (r, o) => r.phrases.map((p) => (p.s - o) * FRAME_SEC);
const fs0 = starts(file, 0), ms0 = starts(mic, off);
const matched = fs0.filter((s) => ms0.some((t) => Math.abs(t - s) < 0.35)).length;
console.log(`notes file ${file.notes.length} mic ${mic.notes.length} | phrases file ${file.phrases.length} mic ${mic.phrases.length}, file phrase starts matched ${matched}/${fs0.length}`);

// the same take scored on both references, over the span of the file's phrases 0..8
const take = analyzeTake(decode(takeFile, 16000, 1)[0]);
const F = file.phrases, lastF = Math.min(8, F.length - 1);
const spanS = F[0].s * FRAME_SEC, spanE = F[lastF].e * FRAME_SEC;
const ids = mic.phrases.map((p, i) => [i, (p.s - off) * FRAME_SEC, (p.e - off) * FRAME_SEC]).filter(([, s, e]) => e > spanS + 0.3 && s < spanE - 0.3);
for (const [name, ref, from, to] of [['file', file, 0, lastF], ['mic ', mic, ids[0][0], ids[ids.length - 1][0]]]) {
  const r = scoreTake(ref, take, from, to, 'free');
  if (!r) { console.log(name, 'no score'); continue; }
  const s = r.ev.summary;
  console.log(`${name} phrases ${from}-${to}: TOTAL ${s.total} | ${CATS.map(([k, l]) => `${l}${s[k]}`).join(' ')} | per phrase ${r.ev.phrases.filter((p) => p.sung).map((p) => p.total).join(' ')} | rhythm ${r.ev.phrases.filter((p) => p.sung).map((p) => p.scores.rhythm).join(' ')}`);
}
