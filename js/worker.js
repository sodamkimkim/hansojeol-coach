// Heavy lifting off the main thread: vocal separation (ONNX Runtime Web), song scoring and no-original analyses.
import { separateVocals, MDX } from './separate.js';
import { resample } from './dsp.js';
import { buildReference, analyzeTake, scoreTake } from './analysis.js';
import { analyzeFree, analyzePattern, analyzeLongTone, analyzeSiren } from './solo.js';

const SOLO = { free: analyzeFree, pattern: analyzePattern, long: analyzeLongTone, siren: analyzeSiren };

let ort = null, session = null, ep = '';
const post = (m, t) => self.postMessage(m, t || []);

async function fetchWithProgress(url, onProgress) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`모델 파일을 못 불러왔어요 (${res.status})`);
  const total = Number(res.headers.get('content-length')) || 0;
  if (!res.body || !res.body.getReader) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const parts = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); loaded += value.length;
    onProgress(loaded, total);
  }
  const out = new Uint8Array(loaded);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

async function loadModel(modelUrl) {
  if (session) return;
  ort = await import('../vendor/ort.esm.js');
  ort.env.wasm.wasmPaths = {
    mjs: new URL('../vendor/ort-wasm.jsep.js', import.meta.url).href,
    wasm: new URL('../vendor/ort-wasm-simd-threaded.jsep.wasm', import.meta.url).href,
  };
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
  ort.env.logLevel = 'error';
  const bytes = await fetchWithProgress(modelUrl, (loaded, total) => post({ type: 'progress', stage: 'model', loaded, total }));
  post({ type: 'progress', stage: 'init' });
  const tries = [];
  if (self.navigator && navigator.gpu) {
    try { if (await navigator.gpu.requestAdapter()) tries.push('webgpu'); } catch (e) { /* no adapter */ }
  }
  tries.push('wasm');
  let lastErr = null;
  for (const name of tries) {
    try {
      session = await ort.InferenceSession.create(bytes, { executionProviders: [name], graphOptimizationLevel: 'all' });
      ep = name;
      return;
    } catch (e) { lastErr = e; session = null; }
  }
  throw lastErr || new Error('모델을 실행할 수 없어요');
}

async function runModel(x) {
  const feeds = { [session.inputNames[0]]: new ort.Tensor('float32', x, [1, 4, MDX.dimF, MDX.dimT]) };
  const r = await session.run(feeds);
  const out = r[session.outputNames[0]];
  const data = out.location && out.location !== 'cpu' ? await out.getData() : out.data;
  return data;
}

self.onmessage = async (ev) => {
  const m = ev.data;
  try {
    if (m.type === 'separate') {
      await loadModel(m.modelUrl);
      const t0 = performance.now();
      const v = await separateVocals(m.L, m.R, runModel, (done, total) =>
        post({ type: 'progress', stage: 'sep', done, total, ep, threads: ort.env.wasm.numThreads, elapsed: (performance.now() - t0) / 1000 }));
      post({ type: 'progress', stage: 'analyze' });
      const mono = new Float32Array(v.L.length);
      for (let i = 0; i < mono.length; i++) mono[i] = 0.5 * (v.L[i] + v.R[i]);
      const vocal = resample(mono, MDX.sr, 16000);
      const ref = buildReference(vocal);
      post({ type: 'separated', id: m.id, vocal, ref, ep, seconds: (performance.now() - t0) / 1000 }, [vocal.buffer]);
    } else if (m.type === 'score') {
      const x = m.sr === 16000 ? m.x : resample(m.x, m.sr, 16000);
      const take = analyzeTake(x);
      const r = scoreTake(m.ref, take, m.from, m.to, m.keyMode);
      if (!r) { post({ type: 'scored', id: m.id, error: '목소리가 거의 들리지 않았어요. 마이크 가까이에서 다시 불러 보세요.' }); return; }
      const { al, ev: ev2 } = r;
      post({ type: 'scored', id: m.id, take, al, ev: ev2, x }, [x.buffer]);
    } else if (m.type === 'solo') {
      const x = m.sr === 16000 ? m.x : resample(m.x, m.sr, 16000);
      const rep = SOLO[m.kind](x, m.opts || {});
      post({ type: 'solo', id: m.id, rep, x }, [x.buffer]);
    }
  } catch (e) {
    post({ type: 'error', id: m.id, message: String(e && e.message || e) });
  }
};
