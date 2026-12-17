// Checks lyric-line distribution: lines whose syllable counts roughly follow phrase note counts.
import { distributeLyrics } from '../js/analysis.js';
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const syl = () => String.fromCharCode(0xac00 + Math.floor(rnd() * 11172));
const phrases = Array.from({ length: 22 }, () => ({ notes: new Array(3 + Math.floor(rnd() * 20)).fill(0) }));
let okTotal = 0, runs = 0;
for (let trial = 0; trial < 30; trial++) {
  // ground truth: each phrase gets a line; some phrases merged into one line, some lines split; syllables = notes +-25%
  const truth = [], lines = [];
  for (let p = 0; p < phrases.length; p++) {
    const n = Math.max(1, Math.round(phrases[p].notes.length * (0.75 + rnd() * 0.5)));
    let words = []; let left = n;
    while (left > 0) { const w = Math.min(left, 1 + Math.floor(rnd() * 4)); words.push(Array.from({ length: w }, syl).join('')); left -= w; }
    const line = words.join(' ');
    truth.push(line);
    if (rnd() < 0.15 && lines.length && p > 0) lines[lines.length - 1] += ' ' + line; else lines.push(line);
  }
  if (rnd() < 0.5) lines.splice(3, 0, '[후렴]');
  const out = distributeLyrics(lines.join('\n'), phrases);
  let ok = 0;
  out.forEach((o, i) => { if (o.replace(/ \/ /g, ' ').includes(truth[i].split(' ')[0])) ok++; });
  okTotal += ok / phrases.length; runs++;
}
console.log('phrases whose lyric starts correctly:', (100 * okTotal / runs).toFixed(1) + '%');
