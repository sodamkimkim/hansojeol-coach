// 마이크로 원곡 듣기: finds the song in a recording that may have silence, talk or other songs around it,
// and prepares the chosen part for vocal separation. Plain module (no DOM) so Node tests can use it.
import { resample } from './dsp.js';

export const ENV_SEC = 0.05;   // envelope step

// loudness per 50 ms, in dB
export function envelope(x, sr, hop = ENV_SEC) {
  const h = Math.max(1, Math.round(hop * sr)), n = Math.floor(x.length / h);
  const db = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    let s = 0;
    for (let i = f * h, e = i + h; i < e; i += 2) s += x[i] * x[i];
    db[f] = 10 * Math.log10(s / (h / 2) + 1e-10);
  }
  return db;
}

function pct(a, p) {
  const s = Float32Array.from(a).sort();
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(p * (s.length - 1))))];
}

// Splits at stretches of near-silence (between tracks a music app plays nothing, so the level falls to the room's
// own noise; inside a song it rarely does for a whole second) and suggests the longest part.
// Returns seconds: { env, hop, segments: [[a, b]], pick: [a, b], floor, top }.
export function suggestRange(x, sr, { gapSec = 1.0, minSec = 4, pad = 0.3 } = {}) {
  const env = envelope(x, sr), n = env.length, dur = x.length / sr;
  if (n < 10) return { env, hop: ENV_SEC, segments: [[0, dur]], pick: [0, dur], floor: -100, top: -100 };
  // floor: the quietest half second; top: the loud part of the music
  const w = Math.max(1, Math.round(0.5 / ENV_SEC));
  let floor = Infinity, acc = 0;
  for (let i = 0; i < n; i++) {
    acc += env[i];
    if (i >= w) acc -= env[i - w];
    if (i >= w - 1) floor = Math.min(floor, acc / w);
  }
  const top = pct(env, 0.9);
  const range = top - floor;
  let segments;
  if (range < 18) segments = [[0, n]];                       // no real silence anywhere: keep it all
  else {
    const quiet = floor + Math.max(6, 0.2 * range);
    const loud = (i) => env[i] > quiet;
    const gap = Math.round(gapSec / ENV_SEC);
    segments = [];
    let s = -1, lastLoud = -1;
    for (let i = 0; i <= n; i++) {
      if (i < n && loud(i)) {
        if (s < 0) s = i;
        else if (i - lastLoud - 1 >= gap) { segments.push([s, lastLoud + 1]); s = i; }
        lastLoud = i;
      }
    }
    if (s >= 0) segments.push([s, lastLoud + 1]);
    const keep = segments.filter(([a, b]) => (b - a) * ENV_SEC >= minSec);
    segments = keep.length ? keep : segments.length ? [segments.reduce((p, q) => (q[1] - q[0] > p[1] - p[0] ? q : p))] : [[0, n]];
  }
  const sec = segments.map(([a, b]) => [Math.max(0, a * ENV_SEC - pad), Math.min(dur, b * ENV_SEC + pad)]);
  const pick = sec.reduce((p, q) => (q[1] - q[0] > p[1] - p[0] ? q : p));
  return { env, hop: ENV_SEC, segments: sec, pick: [...pick], floor, top };
}

// the chosen part at the separation model's rate, at a level like a mastered track (mic recordings come in quiet).
// x: one channel, or [L, R] (tab sound) which get the same gain and come back as [L, R].
export function prepareForSeparation(x, sr, a, b, outSr = 44100) {
  const chans = Array.isArray(x) ? x : [x];
  const ys = chans.map((c) => resample(c.subarray(Math.max(0, Math.floor(a * sr)), Math.min(c.length, Math.ceil(b * sr))), sr, outSr));
  const n = ys[0].length;
  let e = 0;
  for (const y of ys) for (let i = 0; i < n; i++) e += y[i] * y[i];
  const rms = Math.sqrt(e / ((n * ys.length) || 1));
  const abs = new Float32Array(Math.ceil(n / 7) * ys.length);
  let j = 0;
  for (const y of ys) for (let i = 0; i < n; i += 7) abs[j++] = Math.abs(y[i]);
  const peak = pct(abs.subarray(0, j), 0.999) || 1e-4;
  const g = Math.min(0.9 / peak, 0.2 / (rms || 1e-4), 60);
  for (const y of ys) for (let i = 0; i < n; i++) { const v = y[i] * g; y[i] = v > 0.99 ? 0.99 : v < -0.99 ? -0.99 : v; }
  return Array.isArray(x) ? ys : ys[0];
}
