// Signal processing core: FFT, resampling, pitch (YIN), frame features.
// Plain ES module so it runs in the browser, in a worker and in Node tests.

export const SR = 16000;      // analysis sample rate
export const HOP = 320;       // 20 ms per analysis frame
export const FRAME_SEC = HOP / SR;

// ---------- FFT for n = m * 2^k, m in {1,3,5} ----------
const fftCache = new Map();
export function getFFT(n) {
  let f = fftCache.get(n);
  if (!f) { f = makeFFT(n); fftCache.set(n, f); }
  return f;
}

function makeFFT(n) {
  let m = n;
  while (m % 2 === 0) m /= 2;
  if (m !== 1 && m !== 3 && m !== 5) throw new Error('FFT size not supported: ' + n);
  const p = n / m;
  const rev = new Uint32Array(p);
  for (let i = 1, j = 0; i < p; i++) {
    let bit = p >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    rev[i] = j;
  }
  const cosP = new Float64Array(p / 2 || 1), sinP = new Float64Array(p / 2 || 1);
  for (let t = 0; t < p / 2; t++) { cosP[t] = Math.cos(2 * Math.PI * t / p); sinP[t] = -Math.sin(2 * Math.PI * t / p); }
  const cosN = new Float64Array(n), sinN = new Float64Array(n);
  for (let t = 0; t < n; t++) { cosN[t] = Math.cos(2 * Math.PI * t / n); sinN[t] = -Math.sin(2 * Math.PI * t / n); }
  const subR = [], subI = [];
  for (let r = 0; r < m; r++) { subR.push(new Float64Array(p)); subI.push(new Float64Array(p)); }

  function fft2(re, im) {
    for (let i = 1; i < p; i++) {
      const j = rev[i];
      if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let size = 2; size <= p; size <<= 1) {
      const half = size >> 1, step = p / size;
      for (let i = 0; i < p; i += size) {
        for (let j = 0, t = 0; j < half; j++, t += step) {
          const a = i + j, b = a + half;
          const wr = cosP[t], wi = sinP[t];
          const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
          re[b] = re[a] - xr; im[b] = im[a] - xi;
          re[a] += xr; im[a] += xi;
        }
      }
    }
  }

  // In-place forward transform (e^{-i...}).
  function forward(re, im) {
    if (m === 1) { fft2(re, im); return; }
    for (let r = 0; r < m; r++) {
      const sr = subR[r], si = subI[r];
      for (let s = 0; s < p; s++) { sr[s] = re[s * m + r]; si[s] = im[s * m + r]; }
      fft2(sr, si);
    }
    for (let q = 0; q < m; q++) {
      for (let k = 0; k < p; k++) {
        const K = k + q * p;
        let ar = subR[0][k], ai = subI[0][k];
        for (let r = 1; r < m; r++) {
          const t = (r * K) % n, c = cosN[t], s = sinN[t];
          const yr = subR[r][k], yi = subI[r][k];
          ar += yr * c - yi * s; ai += yr * s + yi * c;
        }
        re[K] = ar; im[K] = ai;
      }
    }
  }

  // In-place inverse transform, scaled by 1/n.
  function inverse(re, im) {
    for (let i = 0; i < n; i++) im[i] = -im[i];
    forward(re, im);
    const s = 1 / n;
    for (let i = 0; i < n; i++) { re[i] *= s; im[i] = -im[i] * s; }
  }
  return { n, forward, inverse };
}

// ---------- resampling (windowed sinc) ----------
export function resample(x, srIn, srOut) {
  if (srIn === srOut) return Float32Array.from(x);
  const ratio = srOut / srIn;
  const outLen = Math.floor(x.length * ratio);
  const y = new Float32Array(outLen);
  const cutoff = Math.min(1, ratio) * 0.94;      // normalised to input Nyquist
  const half = 16;                                // taps each side (in input samples, scaled below)
  const scale = ratio < 1 ? 1 / ratio : 1;
  const taps = Math.ceil(half * scale);
  for (let i = 0; i < outLen; i++) {
    const t = i / ratio;
    const c = Math.floor(t);
    let acc = 0, wsum = 0;
    for (let k = c - taps + 1; k <= c + taps; k++) {
      if (k < 0 || k >= x.length) continue;
      const d = t - k;
      const z = d * cutoff;
      const sinc = Math.abs(z) < 1e-9 ? 1 : Math.sin(Math.PI * z) / (Math.PI * z);
      const w = 0.5 + 0.5 * Math.cos(Math.PI * d / (taps + 1));
      const h = sinc * w;
      acc += x[k] * h; wsum += h;
    }
    y[i] = wsum ? acc / wsum : 0;
  }
  return y;
}

export function midiToHz(m) { return 440 * Math.pow(2, (m - 69) / 12); }
export function hzToMidi(f) { return 69 + 12 * Math.log2(f / 440); }
const NOTE_NAMES = ['도', '도#', '레', '레#', '미', '파', '파#', '솔', '솔#', '라', '라#', '시'];
export function noteName(m) {
  const r = Math.round(m);
  return NOTE_NAMES[((r % 12) + 12) % 12] + (Math.floor(r / 12) - 1);
}

// ---------- frame analysis: pitch (YIN), loudness, resonance features ----------
// Returns per-frame arrays at HOP spacing. midi is NaN when unvoiced.
export function analyzeVoice(x, opts = {}) {
  const fmin = opts.fmin ?? 65, fmax = opts.fmax ?? 1100;
  const W = 640;                                  // 40 ms integration window
  const tauMin = Math.floor(SR / fmax), tauMax = Math.ceil(SR / fmin);
  const N = 1024;                                 // >= W + tauMax
  const fft = getFFT(N);
  const nFrames = Math.max(1, Math.floor(x.length / HOP));
  const f0 = new Float32Array(nFrames), ap = new Float32Array(nFrames);
  const rmsDb = new Float32Array(nFrames), spr = new Float32Array(nFrames), hf = new Float32Array(nFrames);
  const ar = new Float64Array(N), ai = new Float64Array(N), br = new Float64Array(N), bi = new Float64Array(N);
  const d = new Float64Array(tauMax + 2), cm = new Float64Array(tauMax + 2);
  const sq = new Float64Array(W + tauMax + 1);
  const win = new Float64Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
  const sr2 = new Float64Array(N), si2 = new Float64Array(N);
  const binHz = SR / N;
  const b2k = Math.round(2000 / binHz), b4k = Math.round(4000 / binHz), b80 = Math.round(80 / binHz);

  for (let fi = 0; fi < nFrames; fi++) {
    const c = fi * HOP + HOP / 2;
    const start = c - W / 2;
    // a: W samples, b: W + tauMax samples
    let ea = 0;
    for (let j = 0; j < N; j++) {
      const idx = start + j;
      const v = idx >= 0 && idx < x.length ? x[idx] : 0;
      br[j] = j < W + tauMax ? v : 0; bi[j] = 0;
      ar[j] = j < W ? v : 0; ai[j] = 0;
      if (j < W) ea += v * v;
    }
    sq[0] = 0;
    for (let j = 0; j < W + tauMax; j++) sq[j + 1] = sq[j] + br[j] * br[j];
    rmsDb[fi] = 10 * Math.log10(ea / W + 1e-12);
    // cross-correlation via FFT
    fft.forward(ar, ai); fft.forward(br, bi);
    for (let k = 0; k < N; k++) {
      const re = ar[k] * br[k] + ai[k] * bi[k];
      const im = ar[k] * bi[k] - ai[k] * br[k];
      ar[k] = re; ai[k] = im;
    }
    fft.inverse(ar, ai);
    d[0] = 0; cm[0] = 1;
    let run = 0;
    for (let t = 1; t <= tauMax; t++) {
      const eb = sq[t + W] - sq[t];
      d[t] = Math.max(0, ea + eb - 2 * ar[t]);
      run += d[t];
      cm[t] = run > 0 ? d[t] * t / run : 1;
    }
    let best = -1;
    const thr = 0.15;
    for (let t = tauMin; t < tauMax; t++) {
      if (cm[t] < thr) {
        while (t + 1 < tauMax && cm[t + 1] < cm[t]) t++;
        best = t; break;
      }
    }
    if (best < 0) {
      let mv = Infinity;
      for (let t = tauMin; t < tauMax; t++) if (cm[t] < mv) { mv = cm[t]; best = t; }
    }
    let tau = best;
    if (best > tauMin && best < tauMax - 1) {
      const a = cm[best - 1], b = cm[best], cc = cm[best + 1];
      const den = a - 2 * b + cc;
      if (den > 1e-12) tau = best + 0.5 * (a - cc) / den;
    }
    f0[fi] = SR / tau;
    ap[fi] = Math.min(1, Math.max(0, cm[best]));

    // resonance: singing power ratio (peak 2-4 kHz vs peak 0-2 kHz) and high-band share
    for (let j = 0; j < N; j++) {
      const idx = c - N / 2 + j;
      sr2[j] = (idx >= 0 && idx < x.length ? x[idx] : 0) * win[j]; si2[j] = 0;
    }
    fft.forward(sr2, si2);
    let pLo = 1e-12, pHi = 1e-12, eLo = 1e-12, eHi = 1e-12;
    for (let k = b80; k < b4k; k++) {
      const pw = sr2[k] * sr2[k] + si2[k] * si2[k];
      if (k < b2k) { if (pw > pLo) pLo = pw; eLo += pw; } else { if (pw > pHi) pHi = pw; eHi += pw; }
    }
    spr[fi] = 10 * Math.log10(pHi / pLo);
    hf[fi] = 10 * Math.log10(eHi / eLo);
  }

  // voicing decision relative to the track's own loudness
  const sorted = Float32Array.from(rmsDb).sort();
  const p95 = sorted[Math.floor(sorted.length * 0.95)];
  const p10 = sorted[Math.floor(sorted.length * 0.10)];
  // p10 + 8 keeps the noise floor out; when there is hardly any silence (a held note) p10 is the voice itself
  const loud = Math.max(p95 - (opts.dynRange ?? 30), Math.min(p10 + 8, p95 - 10));
  const midi = new Float32Array(nFrames);
  for (let i = 0; i < nFrames; i++) {
    const voiced = ap[i] < (opts.apThr ?? 0.25) && rmsDb[i] > loud && f0[i] >= fmin && f0[i] <= fmax;
    midi[i] = voiced ? hzToMidi(f0[i]) : NaN;
  }
  cleanPitch(midi, opts.globalOctave !== false);
  const hnr = new Float32Array(nFrames);
  for (let i = 0; i < nFrames; i++) {
    const a = Math.min(0.999, Math.max(0.001, ap[i]));
    hnr[i] = Math.max(0, Math.min(30, 10 * Math.log10((1 - a) / a)));
  }
  return { midi, rmsDb, spr, hf, hnr, ap, loud, n: nFrames };
}

// remove tiny voiced islands, fix isolated octave jumps, light median smoothing
function cleanPitch(m, globalOctave = true) {
  const n = m.length;
  // octave fix 1: frames far from the take's overall median (sub-harmonic / bleed errors).
  // Off for wide glides (sirens), where real notes sit far from the median.
  const all = [];
  for (let i = 0; i < n; i++) if (!Number.isNaN(m[i])) all.push(m[i]);
  all.sort((a, b) => a - b);
  const G = all.length ? all[all.length >> 1] : 60;
  for (let i = 0; i < n; i++) {
    if (Number.isNaN(m[i])) continue;
    const dg = m[i] - G;
    if (globalOctave && Math.abs(dg) > 14) m[i] -= 12 * Math.round(dg / 12);
  }
  // octave fix 2: against the local median of voiced neighbours (+-0.5 s)
  const tmp = [];
  for (let i = 0; i < n; i++) {
    if (Number.isNaN(m[i])) continue;
    tmp.length = 0;
    for (let k = Math.max(0, i - 25); k <= Math.min(n - 1, i + 25); k++) if (!Number.isNaN(m[k])) tmp.push(m[k]);
    tmp.sort((a, b) => a - b);
    const med = tmp[tmp.length >> 1];
    const diff = m[i] - med;
    if (Math.abs(diff) > 9) m[i] -= 12 * Math.round(diff / 12);
  }
  // median of 3 inside voiced runs
  const src = Float32Array.from(m);
  for (let i = 1; i < n - 1; i++) {
    const a = src[i - 1], b = src[i], c = src[i + 1];
    if (Number.isNaN(a) || Number.isNaN(b) || Number.isNaN(c)) continue;
    m[i] = Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));
  }
  // drop voiced runs shorter than 60 ms
  let i = 0;
  while (i < n) {
    if (Number.isNaN(m[i])) { i++; continue; }
    let j = i;
    while (j < n && !Number.isNaN(m[j])) j++;
    if (j - i < 3) for (let k = i; k < j; k++) m[k] = NaN;
    i = j;
  }
}

export function median(arr) {
  if (!arr.length) return NaN;
  const s = Array.from(arr).sort((a, b) => a - b);
  const h = s.length >> 1;
  return s.length % 2 ? s[h] : 0.5 * (s[h - 1] + s[h]);
}

export function mean(arr) {
  let s = 0, c = 0;
  for (const v of arr) if (Number.isFinite(v)) { s += v; c++; }
  return c ? s / c : NaN;
}
