// Usage: node test/sep-node.mjs <audio> <model.onnx|identity> <outPrefix>
import * as ort from 'onnxruntime-node';
import { separateVocals, MDX } from '../js/separate.js';
import { resample } from '../js/dsp.js';
import { decode, writeWav } from './util.mjs';

const [file, model, outPrefix] = process.argv.slice(2);
const [L, R] = decode(file, MDX.sr, 2);
let run;
if (model === 'identity') {
  run = async (x) => x;
} else {
  const sess = await ort.InferenceSession.create(model, { intraOpNumThreads: 4 });
  run = async (x) => {
    const r = await sess.run({ input: new ort.Tensor('float32', x, [1, 4, MDX.dimF, MDX.dimT]) });
    return r.output.data;
  };
}
const t0 = Date.now();
const v = await separateVocals(L, R, run, (d, t) => process.stdout.write(`\r${d}/${t}`));
console.log(`\nseparated ${(L.length / MDX.sr).toFixed(1)}s in ${((Date.now() - t0) / 1000).toFixed(1)}s`);

if (model === 'identity') {
  // compare with input: expect near-perfect reconstruction except <22 Hz and >14.7 kHz
  const lp = (x) => resample(resample(x, 44100, 22050), 22050, 44100);
  const a = lp(L), b = lp(v.L);
  let num = 0, den = 0;
  for (let i = 44100; i < a.length - 44100; i++) { num += (a[i] - b[i]) ** 2; den += a[i] ** 2; }
  console.log('identity reconstruction SNR (band-limited) dB:', (10 * Math.log10(den / num)).toFixed(1));
} else {
  writeWav(outPrefix + '_vocals.wav', [v.L, v.R], MDX.sr);
  const inst = [L.map((x, i) => x - v.L[i]), R.map((x, i) => x - v.R[i])];
  writeWav(outPrefix + '_inst.wav', inst, MDX.sr);
  const mono = v.L.map((x, i) => 0.5 * (x + v.R[i]));
  writeWav(outPrefix + '_vocals16k.wav', [resample(mono, 44100, 16000)], 16000);
  const e = (x) => x.reduce((s, y) => s + y * y, 0);
  console.log('energy ratio vocals/mix dB:', (10 * Math.log10((e(v.L) + e(v.R)) / (e(L) + e(R)))).toFixed(1));
}
