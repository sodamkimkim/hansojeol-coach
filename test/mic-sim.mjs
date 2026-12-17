// Simulates registering a song with 마이크로 원곡 듣기: the original played through a speaker in a room and picked
// up by a phone mic, with another song before and after it (the next track on a music app) and room noise.
// Usage: node test/mic-sim.mjs <target audio> <other audio> <out.wav> [outRate=48000] [rt60=0.5 | clean]
// clean: the same sequence in stereo with no speaker, room or noise (what sharing a tab's sound gives).
// Prints where the target starts and ends in the output.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decode, writeWav } from './util.mjs';

const [target, other, out, outRate = '48000', rt = '0.5'] = process.argv.slice(2);
const SR = 44100, clean = rt === 'clean', rt60 = clean ? 0 : Number(rt);
let seed = 7;
const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed / 4294967296; };
const noise = (sec, amp) => Float32Array.from({ length: Math.round(sec * SR) }, () => (rnd() * 2 - 1) * amp);
const mono = (f) => { const [L, R] = decode(f, SR, 2); return L.map((x, i) => 0.5 * (x + R[i])); };

if (clean) {
  const st = (f) => decode(f, SR, 2);
  const [TL, TR] = st(target), [OL, OR] = st(other);
  const cut = (x, a, b) => x.subarray(Math.round(a * SR), Math.min(x.length, Math.round(b * SR)));
  const z = (sec) => new Float32Array(Math.round(sec * SR));
  const seqL = [z(1.5), cut(OL, 0, 9), z(2), TL, z(1.5), cut(OL, 1, 9), z(2)];
  const seqR = [z(1.5), cut(OR, 0, 9), z(2), TR, z(1.5), cut(OR, 1, 9), z(2)];
  const cat = (parts) => { const y = new Float32Array(parts.reduce((s, p) => s + p.length, 0)); let o = 0; for (const p of parts) { y.set(p, o); o += p.length; } return y; };
  const L = cat(seqL), R = cat(seqR);
  const t0 = (1.5 + 9 + 2), t1 = t0 + TL.length / SR;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'micsim-'));
  writeWav(path.join(tmp, 'c.wav'), [L, R], SR);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', path.join(tmp, 'c.wav'), '-ar', outRate, '-c:a', 'pcm_s16le', out]);
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(JSON.stringify({ out, seconds: +(L.length / SR).toFixed(2), targetStart: +t0.toFixed(2), targetEnd: +t1.toFixed(2), clean: true }));
  process.exit(0);
}
const T = mono(target), O = mono(other);
const piece = (x, a, b) => x.subarray(Math.round(a * SR), Math.min(x.length, Math.round(b * SR)));
const parts = [noise(1.5, 0), piece(O, 0, 9), noise(2, 0), T, noise(1.5, 0), piece(O, 1, 9), noise(2, 0)];
const n = parts.reduce((s, p) => s + p.length, 0);
const dry = new Float32Array(n);
let o = 0, t0 = 0, t1 = 0;
for (const p of parts) { if (p === T) t0 = o / SR; dry.set(p, o); o += p.length; if (p === T) t1 = o / SR; }

// room: direct sound, a few early reflections, then a decaying diffuse tail
const irLen = Math.round(Math.max(0.2, rt60 * 1.2) * SR), ir = new Float32Array(irLen);
ir[0] = 1;
for (const [ms, g] of [[4.3, 0.45], [7.9, 0.35], [12.6, 0.3], [17.1, 0.22], [23.4, 0.18]]) ir[Math.round(ms * SR / 1000)] += g;
for (let i = Math.round(0.005 * SR); i < irLen; i++) ir[i] += (rnd() * 2 - 1) * 0.06 * Math.exp(-6.9 * i / SR / rt60);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'micsim-'));
writeWav(path.join(tmp, 'dry.wav'), [dry], SR);
writeWav(path.join(tmp, 'ir.wav'), [ir], SR);
// small speaker (no deep bass, rolled-off top), the room, then the phone mic
execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', path.join(tmp, 'dry.wav'), '-i', path.join(tmp, 'ir.wav'), '-filter_complex',
  '[0]highpass=f=160,lowpass=f=9000[s];[s][1]afir=gtype=none[r];[r]highpass=f=70', '-ac', '1', '-ar', String(SR), path.join(tmp, 'wet.wav')]);
const [wet] = decode(path.join(tmp, 'wet.wav'), SR, 1);
let peak = 0;
for (const v of wet) peak = Math.max(peak, Math.abs(v));
const g = 0.35 / (peak || 1);                    // a mic some way from the speaker: well below full scale
const floor = noise(wet.length / SR, 0.0025);    // room hiss
const y = Float32Array.from(wet, (v, i) => v * g + floor[i]);
writeWav(path.join(tmp, 'y.wav'), [y], SR);
execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', path.join(tmp, 'y.wav'), '-ar', outRate, '-ac', '1', '-c:a', 'pcm_s16le', out]);
fs.rmSync(tmp, { recursive: true, force: true });
console.log(JSON.stringify({ out, seconds: +(y.length / SR).toFixed(2), targetStart: +t0.toFixed(2), targetEnd: +t1.toFixed(2), rt60 }));
