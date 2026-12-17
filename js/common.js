// Shared UI helpers: DOM, toast, worker RPC, audio playback, microphone capture, metronome, pitch charts.
import { midiToHz, noteName } from './dsp.js';

export const $ = (id) => document.getElementById(id);
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const mmss = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
export const ICON = {
  play: '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>',
  mic: '<svg viewBox="0 0 24 24"><path d="M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.9V22h2v-3.1A7 7 0 0 0 19 12z"/></svg>',
  stop: '<svg viewBox="0 0 24 24"><path d="M6 6h12v12H6z"/></svg>',
  ear: '<svg viewBox="0 0 24 24"><path d="M12 3v10.6A4 4 0 1 0 14 17V7h4V3z"/></svg>',
};

// ---------------------------------------------------------------- toast
let toastTimer = 0;
export function toast(msg, ms = 4500) {
  const t = $('toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}
export function hideToast() { $('toast').hidden = true; }

// ---------------------------------------------------------------- worker
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
let reqId = 0, onProgress = null;
const pending = new Map();
worker.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'progress') { if (onProgress) onProgress(m); return; }
  const p = pending.get(m.id);
  if (!p) return;
  pending.delete(m.id);
  if (m.type === 'error') p.rej(new Error(m.message)); else p.res(m);
};
worker.onerror = (e) => { for (const p of pending.values()) p.rej(new Error(e.message || '작업 중 오류가 났어요')); pending.clear(); };
export function call(msg, transfer) {
  const id = ++reqId;
  return new Promise((res, rej) => { pending.set(id, { res, rej }); worker.postMessage({ ...msg, id }, transfer || []); });
}
export function setProgress(fn) { onProgress = fn; }

// ---------------------------------------------------------------- audio playback
let ctx = null, playing = [];
export function audioCtx() {
  if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}
export function stopPlay() {
  for (const n of playing) { try { n.stop(); } catch (e) { /* already stopped */ } }
  playing = [];
}
export function playPCM(f32, sr, t0, t1) {
  stopPlay();
  const c = audioCtx();
  const a = Math.max(0, Math.floor(t0 * sr)), b = Math.min(f32.length, Math.ceil(t1 * sr));
  if (b - a < 10) return;
  const buf = c.createBuffer(1, b - a, sr);
  buf.getChannelData(0).set(f32.subarray(a, b));
  const src = c.createBufferSource();
  src.buffer = buf; src.connect(c.destination); src.start();
  playing.push(src);
}
// soft piano-like tone; returns nothing, adds to the stoppable set
function tone(c, midi, at, dur, vol = 0.32) {
  const f = midiToHz(midi);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(vol, at + 0.02);
  g.gain.exponentialRampToValueAtTime(vol * 0.45, at + Math.min(0.35, dur * 0.6));
  g.gain.setValueAtTime(vol * 0.45, at + Math.max(0.03, dur - 0.08));
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  g.connect(c.destination);
  for (const [type, mul, v] of [['triangle', 1, 1], ['sine', 2, 0.25]]) {
    const o = c.createOscillator();
    o.type = type; o.frequency.value = f * mul;
    const og = c.createGain(); og.gain.value = v;
    o.connect(og).connect(g); o.start(at); o.stop(at + dur + 0.02);
    playing.push(o);
  }
}
export function playTone(midi, dur = 1.4) {
  stopPlay();
  const c = audioCtx();
  tone(c, midi, c.currentTime + 0.02, dur);
}
// notes: [{ midi, t (sec from start), d (sec) }]; returns total seconds
export function playNotes(notes) {
  stopPlay();
  const c = audioCtx(), t0 = c.currentTime + 0.08;
  let end = 0;
  for (const n of notes) { tone(c, n.midi, t0 + n.t, n.d); end = Math.max(end, n.t + n.d); }
  return end + 0.08;
}
export function playGlide(lo, hi, sec) {
  stopPlay();
  const c = audioCtx(), t0 = c.currentTime + 0.05;
  const o = c.createOscillator(), g = c.createGain();
  o.type = 'triangle';
  o.frequency.setValueAtTime(midiToHz(lo), t0);
  o.frequency.exponentialRampToValueAtTime(midiToHz(hi), t0 + sec / 2);
  o.frequency.exponentialRampToValueAtTime(midiToHz(lo), t0 + sec);
  g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(0.3, t0 + 0.1);
  g.gain.setValueAtTime(0.3, t0 + sec - 0.15); g.gain.exponentialRampToValueAtTime(0.0001, t0 + sec);
  o.connect(g).connect(c.destination); o.start(t0); o.stop(t0 + sec + 0.05);
  playing.push(o);
  return sec;
}
export async function decodeFile(file) {
  const buf = await file.arrayBuffer();
  const C = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const c = new C(2, 44100, 44100);
  return await new Promise((res, rej) => {
    const p = c.decodeAudioData(buf, res, rej);
    if (p && p.then) p.then(res, rej);
  });
}
export async function fileToMono(file) {
  const ab = await decodeFile(file);
  const x = new Float32Array(ab.length);
  for (let ch = 0; ch < ab.numberOfChannels; ch++) { const d = ab.getChannelData(ch); for (let i = 0; i < x.length; i++) x[i] += d[i] / ab.numberOfChannels; }
  return { x, sr: ab.sampleRate };
}

// ---------------------------------------------------------------- microphone
export async function openMic() {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('no mic api');
  return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
}
export function closeMic(stream) { try { stream?.getTracks().forEach((t) => t.stop()); } catch (e) { /* ignore */ } }
// Records from an open stream. onLevel(dB, seconds recorded) per buffer; autoStop: stop after the voice has come and gone.
// stereo: also keep left and right (tab sound), returned as L and R next to the mono x.
export function capture(stream, { onLevel, autoStop, onAutoStop, maxSec = 600, stereo = false } = {}) {
  const c = audioCtx();
  const src = c.createMediaStreamSource(stream);
  const ch = stereo ? 2 : 1;
  const proc = c.createScriptProcessor(4096, ch, 1);
  if (stereo) { proc.channelCount = 2; proc.channelCountMode = 'explicit'; proc.channelInterpretation = 'speakers'; }
  const mute = c.createGain(); mute.gain.value = 0;
  const chunks = [], chunksR = [];
  let n = 0, noise = null, peak = -120, quietSince = 0, done = false;
  proc.onaudioprocess = (ev) => {
    if (done) return;
    const d = ev.inputBuffer.getChannelData(0);
    chunks.push(new Float32Array(d)); n += d.length;
    if (stereo) chunksR.push(new Float32Array(ev.inputBuffer.numberOfChannels > 1 ? ev.inputBuffer.getChannelData(1) : d));
    let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i] * d[i];
    const db = 10 * Math.log10(s / (d.length / 4) + 1e-10);
    const sec = n / c.sampleRate;
    onLevel?.(db, sec);
    if (autoStop) {
      // running floor and peak: works even when the singing starts with the recording
      noise = noise == null ? db : Math.min(noise, db);
      peak = Math.max(peak, db);
      const active = peak > noise + 15;
      if (active && db < Math.max(noise + 8, peak - 28)) {
        if (!quietSince) quietSince = sec;
        else if (sec - quietSince >= (autoStop.quiet || 1.2)) fire();
      } else quietSince = 0;
    }
    if (sec >= maxSec) fire();
  };
  function fire() { if (!done && onAutoStop) setTimeout(onAutoStop, 0); }
  src.connect(proc); proc.connect(mute).connect(c.destination);
  return {
    sr: c.sampleRate,
    seconds: () => n / c.sampleRate,
    stop() {
      done = true;
      try { proc.disconnect(); src.disconnect(); mute.disconnect(); } catch (e) { /* ignore */ }
      const join = (parts) => { const y = new Float32Array(n); let o = 0; for (const p of parts) { y.set(p, o); o += p.length; } return y; };
      if (!stereo) return { x: join(chunks), sr: c.sampleRate };
      const L = join(chunks); chunks.length = 0;
      const R = join(chunksR); chunksR.length = 0;
      const x = new Float32Array(n);
      for (let i = 0; i < n; i++) x[i] = 0.5 * (L[i] + R[i]);
      return { x, L, R, sr: c.sampleRate };
    },
  };
}
export const meterWidth = (db) => `${Math.max(0, Math.min(100, (db + 60) * 1.8))}%`;

// ---------------------------------------------------------------- metronome (look-ahead scheduler)
export function metronome(bpm, { sound = true, onBeat } = {}) {
  const c = audioCtx(), period = 60 / bpm;
  let next = c.currentTime + 0.1, beat = 0, timer = 0, stopped = false;
  const timeouts = [];
  const click = (at, accent) => {
    const o = c.createOscillator(), g = c.createGain();
    o.frequency.value = accent ? 1760 : 1320;
    g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(accent ? 0.5 : 0.3, at + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, at + 0.04);
    o.connect(g).connect(c.destination); o.start(at); o.stop(at + 0.05);
  };
  const tick = () => {
    while (next < c.currentTime + 0.15) {
      const accent = beat % 4 === 0;
      if (sound) click(next, accent);
      const lat = (c.outputLatency || 0) + (c.baseLatency || 0);
      const delay = Math.max(0, (next + lat - c.currentTime) * 1000);
      timeouts.push(setTimeout(() => { if (!stopped) onBeat?.(accent); }, delay));
      next += period; beat++;
    }
    if (timeouts.length > 64) timeouts.splice(0, 32);
  };
  tick();
  timer = setInterval(tick, 30);
  return { stop() { stopped = true; clearInterval(timer); timeouts.forEach(clearTimeout); } };
}

// ---------------------------------------------------------------- charts
export function themeColors() {
  const probe = document.createElement('span');
  document.body.appendChild(probe);
  const col = (v, fb) => { probe.style.color = fb; probe.style.color = `var(${v})`; return getComputedStyle(probe).color || fb; };
  const c = { ink: col('--ref', '#333'), line: col('--line', '#ddd'), user: col('--coral2', '#e5432a'), mute: col('--mute', '#888'), sun: col('--sun', '#ffc93c') };
  probe.remove();
  return c;
}
// spec: { s, e (take frames), lineOff, bars: [{s,e,midi,cls}], band (semitones), bandMidi, marks: [{i, midi}], lo, hi }
export function drawPitch(cv, spec, midi, colors) {
  const W = cv.clientWidth || 600, H = cv.clientHeight || 150, dpr = window.devicePixelRatio || 1;
  cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  const off = spec.lineOff || 0;
  let lo = spec.lo, hi = spec.hi;
  if (lo == null || hi == null) {
    lo = Infinity; hi = -Infinity;
    for (const b of spec.bars || []) { lo = Math.min(lo, b.midi); hi = Math.max(hi, b.midi); }
    if (!Number.isFinite(lo)) for (let i = spec.s; i < spec.e; i++) if (!Number.isNaN(midi[i])) { lo = Math.min(lo, midi[i] - off); hi = Math.max(hi, midi[i] - off); }
    if (!Number.isFinite(lo)) { lo = 57; hi = 69; }
    const center = (lo + hi) / 2;
    lo = Math.min(lo - 2, center - 5); hi = Math.max(hi + 2, center + 5);
  }
  const span = hi - lo, L0 = 40;
  const x = (j) => L0 + ((j - spec.s) / Math.max(1, spec.e - spec.s)) * (W - L0 - 8);
  const y = (m) => 6 + ((hi - m) / span) * (H - 14);
  g.font = '11px system-ui, sans-serif'; g.textBaseline = 'middle';
  const every = span <= 8, step = span > 30 ? 12 : 1;
  for (let m = Math.ceil(lo); m <= Math.floor(hi); m += 1) {
    const pc = ((m % 12) + 12) % 12;
    if (step === 12 && pc !== 0) continue;
    g.strokeStyle = colors.line; g.lineWidth = pc === 0 ? 1.2 : 0.6;
    g.beginPath(); g.moveTo(L0, y(m)); g.lineTo(W - 4, y(m)); g.stroke();
    if (every || pc === 0 || (span <= 20 && (pc === 4 || pc === 7))) { g.fillStyle = colors.mute; g.fillText(noteName(m), 2, y(m)); }
  }
  if (spec.band) {
    g.fillStyle = colors.sun; g.globalAlpha = 0.22;
    g.fillRect(L0, y(spec.bandMidi + spec.band), W - L0 - 4, y(spec.bandMidi - spec.band) - y(spec.bandMidi + spec.band));
    g.globalAlpha = 1;
  }
  for (const b of spec.bars || []) {
    g.fillStyle = b.cls === 'bad' ? colors.sun : colors.ink;
    g.globalAlpha = b.cls === 'dim' ? 0.22 : b.cls === 'bad' ? 0.85 : 0.45;
    const x0 = x(b.s), x1 = Math.max(x0 + 3, x(b.e)), yy = y(b.midi);
    g.beginPath(); g.roundRect ? g.roundRect(x0, yy - 5, x1 - x0, 10, 5) : g.rect(x0, yy - 5, x1 - x0, 10); g.fill();
  }
  g.globalAlpha = 1;
  g.strokeStyle = colors.user; g.lineWidth = 2.2; g.lineJoin = 'round';
  g.beginPath();
  let pen = false;
  for (let j = spec.s; j < spec.e; j++) {
    const v = midi[j] - off;
    if (Number.isNaN(v) || v < lo - 0.2 || v > hi + 0.2) { pen = false; continue; }
    const yy = y(Math.max(lo, Math.min(hi, v)));
    if (pen) g.lineTo(x(j), yy); else { g.moveTo(x(j), yy); pen = true; }
  }
  g.stroke();
  for (const mk of spec.marks || []) {
    g.fillStyle = colors.user;
    g.beginPath(); g.arc(x(mk.i), y(Math.max(lo, Math.min(hi, mk.midi))), 5, 0, 2 * Math.PI); g.fill();
    g.strokeStyle = colors.sun; g.lineWidth = 2; g.stroke();
  }
}
export function bar(v) { return `<div class="bar"><i style="width:${Math.max(0, Math.min(100, v ?? 0))}%"></i></div>`; }
export const fmtScore = (v) => (v == null ? '–' : String(v));
