// MDX-Net vocal separation: STFT -> model -> iSTFT, chunked like UVR's classic MDX path.
// `runModel(Float32Array[4*dimF*dimT]) => Promise<Float32Array>` is supplied by the caller
// (onnxruntime-web in the browser, onnxruntime-node in tests).
import { getFFT } from './dsp.js';

export const MDX = { nFft: 6144, hop: 1024, dimF: 2048, dimT: 256, sr: 44100 };

export async function separateVocals(L, R, runModel, onProgress) {
  const { nFft, hop, dimF, dimT } = MDX;
  const trim = nFft / 2;
  const chunk = hop * (dimT - 1);
  const gen = chunk - 2 * trim;
  const n = L.length;

  // normalise peak like UVR (max 0.9)
  let peak = 0;
  for (let i = 0; i < n; i++) { const a = Math.abs(L[i]), b = Math.abs(R[i]); if (a > peak) peak = a; if (b > peak) peak = b; }
  const g = peak > 0.9 ? 0.9 / peak : 1;

  const pad = gen - (n % gen);
  const total = n + pad;
  const chunks = total / gen;
  const outL = new Float32Array(n), outR = new Float32Array(n);
  const cL = new Float32Array(chunk), cR = new Float32Array(chunk);
  const fft = getFFT(nFft);
  const win = new Float64Array(nFft);
  for (let i = 0; i < nFft; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / nFft);   // periodic Hann
  const re = new Float64Array(nFft), im = new Float64Array(nFft);
  const input = new Float32Array(4 * dimF * dimT);
  const accL = new Float64Array(chunk + nFft), accR = new Float64Array(chunk + nFft), env = new Float64Array(chunk + nFft);
  const plane = dimF * dimT;

  for (let ci = 0; ci < chunks; ci++) {
    // chunk ci covers padded-mixture samples [ci*gen, ci*gen + chunk); padded mixture = trim zeros + mix + zeros
    const base = ci * gen - trim;
    for (let j = 0; j < chunk; j++) {
      const s = base + j;
      if (s >= 0 && s < n) { cL[j] = L[s] * g; cR[j] = R[s] * g; } else { cL[j] = 0; cR[j] = 0; }
    }
    // STFT, center=True with reflect padding, packed stereo: z = L + iR
    for (let t = 0; t < dimT; t++) {
      const off = t * hop - nFft / 2;
      for (let k = 0; k < nFft; k++) {
        let s = off + k;
        if (s < 0) s = -s; else if (s >= chunk) s = 2 * (chunk - 1) - s;
        re[k] = cL[s] * win[k]; im[k] = cR[s] * win[k];
      }
      fft.forward(re, im);
      for (let f = 0; f < dimF; f++) {
        if (f < 3) {
          input[f * dimT + t] = 0; input[plane + f * dimT + t] = 0;
          input[2 * plane + f * dimT + t] = 0; input[3 * plane + f * dimT + t] = 0;
          continue;
        }
        const nf = nFft - f;
        const zr = re[f], zi = im[f], wr = re[nf], wi = -im[nf];   // w = conj(Z[N-f])
        input[f * dimT + t] = 0.5 * (zr + wr);                // L real
        input[plane + f * dimT + t] = 0.5 * (zi + wi);        // L imag
        input[2 * plane + f * dimT + t] = 0.5 * (zi - wi);    // R real
        input[3 * plane + f * dimT + t] = -0.5 * (zr - wr);   // R imag
      }
    }

    const out = await runModel(input);

    // iSTFT with window-envelope normalisation (torch.istft, center=True)
    accL.fill(0); accR.fill(0); env.fill(0);
    for (let t = 0; t < dimT; t++) {
      re.fill(0); im.fill(0);
      for (let f = 0; f < dimF; f++) {
        let a = out[f * dimT + t], b = out[plane + f * dimT + t];
        const c = out[2 * plane + f * dimT + t];
        let dd = out[3 * plane + f * dimT + t];
        if (f === 0) { b = 0; dd = 0; }
        re[f] = a - dd; im[f] = b + c;               // Z[f] = XL + i XR
        if (f > 0) { re[nFft - f] = a + dd; im[nFft - f] = c - b; }  // Z[N-f] = conj(XL) + i conj(XR)
      }
      fft.inverse(re, im);
      const off = t * hop;                            // position in center-padded coordinates
      for (let k = 0; k < nFft; k++) {
        const w = win[k];
        accL[off + k] += re[k] * w; accR[off + k] += im[k] * w; env[off + k] += w * w;
      }
    }
    // remove center padding (nFft/2), then keep [trim, trim+gen) of the chunk
    for (let j = 0; j < gen; j++) {
      const pos = nFft / 2 + trim + j;
      const e = env[pos] > 1e-11 ? env[pos] : 1;
      const dst = ci * gen + j;
      if (dst < n) { outL[dst] = accL[pos] / e / g; outR[dst] = accR[pos] / e / g; }
    }
    if (onProgress) onProgress(ci + 1, chunks);
  }
  return { L: outL, R: outR };
}
