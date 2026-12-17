// Usage: node test/pitch-check.mjs <vocals16k.wav>  -- prints a pitch/voicing overview
import { analyzeVoice, noteName, FRAME_SEC } from '../js/dsp.js';
import { decode } from './util.mjs';
const [x] = decode(process.argv[2], 16000, 1);
const t0 = Date.now();
const a = analyzeVoice(x);
console.log(`frames ${a.n}, ${((Date.now() - t0) / 1000).toFixed(2)}s, loud thr ${a.loud.toFixed(1)} dB`);
let voiced = 0; for (const m of a.midi) if (!Number.isNaN(m)) voiced++;
console.log('voiced %', (100 * voiced / a.n).toFixed(1));
// one line per second: dominant note + voiced share
let line = '';
for (let s = 0; s < a.n * FRAME_SEC; s += 1) {
  const i0 = Math.round(s / FRAME_SEC), i1 = Math.min(a.n, Math.round((s + 1) / FRAME_SEC));
  const v = []; for (let i = i0; i < i1; i++) if (!Number.isNaN(a.midi[i])) v.push(a.midi[i]);
  v.sort((p, q) => p - q);
  line += `${String(s).padStart(3)}s ${v.length ? noteName(v[v.length >> 1]).padEnd(4) : ' -  '} ${String(Math.round(100 * v.length / (i1 - i0))).padStart(3)}% | `;
  if (s % 6 === 5) { console.log(line); line = ''; }
}
if (line) console.log(line);
