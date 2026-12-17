// Synthetic singing voice for tests: per-frame pitch (MIDI, NaN = silence), loudness, vibrato and breath noise.
import { SR, HOP, FRAME_SEC } from '../js/dsp.js';

export function rng(seed = 1) {
  let s = seed >>> 0 || 1;
  const u = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const g = () => Math.sqrt(-2 * Math.log(u() + 1e-12)) * Math.cos(2 * Math.PI * u());
  return { u, g };
}

// frames: array of { m, a = 1, vib = 0 (cents), br = 0 (breath noise share) } or plain numbers
export function synth(frames, { vibRate = 5.5, noise = 0.002, seed = 7 } = {}) {
  const nF = frames.length, n = nF * HOP, x = new Float32Array(n);
  const R = rng(seed);
  let phase = 0, amp = 0, vph = 0;
  for (let s = 0; s < n; s++) {
    const fi = Math.min(nF - 1, Math.floor(s / HOP));
    const f = typeof frames[fi] === 'number' ? { m: frames[fi] } : frames[fi];
    const on = !Number.isNaN(f.m);
    amp += ((on ? 0.25 * (f.a ?? 1) : 0) - amp) * 0.004;
    vph += (2 * Math.PI * vibRate) / SR;
    const cents = on ? (f.vib || 0) * Math.sin(vph) : 0;
    const f0 = on ? 440 * Math.pow(2, (f.m - 69 + cents / 100) / 12) : 200;
    phase += (2 * Math.PI * f0) / SR;
    let v = 0;
    for (let h = 1; h <= 14; h++) {
      const fh = h * f0; if (fh > 7500) break;
      const formant = 1 + 2.5 * Math.exp(-(((fh - 700) / 300) ** 2)) + 1.8 * Math.exp(-(((fh - 2900) / 500) ** 2));
      v += (Math.sin(h * phase) * formant) / h;
    }
    x[s] = amp * v * 0.3 + (R.u() - 0.5) * (noise + (f.br || 0) * amp * 2);
  }
  return x;
}

// notes: [{ m, d (sec), gap (sec of silence after), a, vib, scoop (semitones below at start), sag (cents over the 2nd half), fade (dB over the 2nd half), wob (cents of slow wander), br }]
export function framesOf(notes, { lead = 0.8, tail = 0.8, seed = 3 } = {}) {
  const R = rng(seed);
  const out = [];
  const sil = (sec) => { for (let i = 0; i < Math.round(sec / FRAME_SEC); i++) out.push({ m: NaN }); };
  sil(lead);
  for (const nt of notes) {
    const L = Math.max(1, Math.round(nt.d / FRAME_SEC));
    let w = 0, wv = 0;
    for (let i = 0; i < L; i++) {
      let m = nt.m;
      if (nt.scoop && i < 6) m -= nt.scoop * (1 - i / 6);
      if (nt.sag && i > L / 2) m += (nt.sag / 100) * ((i - L / 2) / (L / 2));
      if (nt.wob) { wv += R.g() * 0.25; wv *= 0.97; w = wv; m += (nt.wob / 100) * w; }
      let a = nt.a ?? 1;
      if (nt.fade && i > L / 2) a *= Math.pow(10, (-nt.fade * ((i - L / 2) / (L / 2))) / 20);
      out.push({ m, a, vib: nt.vib && i > 12 ? nt.vib : 0, br: nt.br || 0 });
    }
    if (nt.gap) sil(nt.gap);
  }
  sil(tail);
  return out;
}
