// Usage: node test/eval-file.mjs <ref_vocals16k.wav> <take.wav> [free|original]
import { buildReference, analyzeTake, align, evaluate, CATS } from '../js/analysis.js';
import { FRAME_SEC } from '../js/dsp.js';
import { decode } from './util.mjs';
const [refFile, takeFile, mode = 'free'] = process.argv.slice(2);
const ref = buildReference(decode(refFile, 16000, 1)[0]);
const take = analyzeTake(decode(takeFile, 16000, 1)[0]);
const al = align(ref, take, 0, ref.n, mode);
const ev = evaluate(ref, take, al, ref.phrases.map((p, i) => i));
console.log(`keyPC=${al.keyPC.toFixed(2)} octave=${al.octave} tempoRatio=${ev.gRatio.toFixed(3)} path ref ${(al.pr[0]*FRAME_SEC).toFixed(1)}-${(al.pr[al.pr.length-1]*FRAME_SEC).toFixed(1)}s`);
console.log('summary', ev.summary.total, CATS.map(([k, l]) => `${l}${ev.summary[k]}`).join(' '));
ev.summary.lines.forEach((l) => console.log('  - ' + l));
for (const r of ev.phrases) {
  const p = ref.phrases[r.pid];
  if (!r.sung) { console.log(`#${r.pid} ${(p.s*FRAME_SEC).toFixed(1)}s (not sung)`); continue; }
  console.log(`#${r.pid} ${(p.s*FRAME_SEC).toFixed(1)}s total ${r.total} | ${CATS.map(([k, l]) => `${l}${r.scores[k]}`).join(' ')} | user ${(r.us*FRAME_SEC).toFixed(1)}-${(r.ue*FRAME_SEC).toFixed(1)}s`);
  for (const [k, l] of CATS) console.log(`     ${l}: ${r.fb[k].join(' ')}`);
}
