import { CATS, distributeLyrics } from './analysis.js';
import { FRAME_SEC, midiToHz, noteName, resample } from './dsp.js';

{
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const mmss = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
const MODEL_URL = new URL('../models/UVR_MDXNET_KARA.onnx', import.meta.url).href;
const ICON = {
  play: '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>',
  mic: '<svg viewBox="0 0 24 24"><path d="M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.9V22h2v-3.1A7 7 0 0 0 19 12z"/></svg>',
  stop: '<svg viewBox="0 0 24 24"><path d="M6 6h12v12H6z"/></svg>',
};

const st = { songs: [], song: null, vocal: null, result: null, rec: null, ctx: null, playing: null, busy: false, memOnly: false };

// ---------------------------------------------------------------- toast
let toastTimer = 0;
function toast(msg, ms = 4500) {
  const t = $('toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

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
function call(msg, transfer) {
  const id = ++reqId;
  return new Promise((res, rej) => { pending.set(id, { res, rej }); worker.postMessage({ ...msg, id }, transfer || []); });
}

// ---------------------------------------------------------------- storage (IndexedDB, falls back to memory)
let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    try {
      const r = indexedDB.open('hansojeol-coach', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('songs', { keyPath: 'id' });
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    } catch (e) { rej(e); }
  });
  return dbp;
}
async function tx(mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction('songs', mode);
    const req = fn(t.objectStore('songs'));
    t.oncomplete = () => res(req && req.result);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error);
  });
}
async function loadSongs() {
  try { st.songs = (await tx('readonly', (s) => s.getAll())) || []; }
  catch (e) { st.memOnly = true; st.songs = []; }
  st.songs.sort((a, b) => b.createdAt - a.createdAt);
}
let saveTimer = 0;
function saveSong(song, now) {
  clearTimeout(saveTimer);
  const go = async () => {
    if (st.memOnly) return;
    try { await tx('readwrite', (s) => s.put(song)); }
    catch (e) { st.memOnly = true; toast('이 브라우저에서는 저장이 안 돼요. 새로고침하면 곡을 다시 분석해야 해요.'); }
  };
  if (now) return go();
  saveTimer = setTimeout(go, 700);
}

// ---------------------------------------------------------------- audio helpers
function audioCtx() {
  if (!st.ctx) st.ctx = new (window.AudioContext || window.webkitAudioContext)();
  if (st.ctx.state === 'suspended') st.ctx.resume();
  return st.ctx;
}
function stopPlay() { if (st.playing) { try { st.playing.stop(); } catch (e) { /* already stopped */ } st.playing = null; } }
function playPCM(f32, sr, t0, t1) {
  stopPlay();
  const ctx = audioCtx();
  const a = Math.max(0, Math.floor(t0 * sr)), b = Math.min(f32.length, Math.ceil(t1 * sr));
  if (b - a < 10) return;
  const buf = ctx.createBuffer(1, b - a, sr);
  buf.getChannelData(0).set(f32.subarray(a, b));
  const src = ctx.createBufferSource();
  src.buffer = buf; src.connect(ctx.destination); src.start();
  st.playing = src;
}
function playTone(midi) {
  stopPlay();
  const ctx = audioCtx();
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.type = 'triangle'; o.frequency.value = midiToHz(midi);
  const t = ctx.currentTime;
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.35, t + 0.03); g.gain.exponentialRampToValueAtTime(0.0001, t + 1.4);
  o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + 1.45);
  st.playing = o;
}
async function decodeFile(file) {
  const buf = await file.arrayBuffer();
  const C = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const ctx = new C(2, 44100, 44100);
  return await new Promise((res, rej) => {
    const p = ctx.decodeAudioData(buf, res, rej);
    if (p && p.then) p.then(res, rej);
  });
}

// ---------------------------------------------------------------- song list + preparation
function renderSongs() {
  $('drop').classList.toggle('compact', st.songs.length > 0);
  $('songList').innerHTML = st.songs.map((s) =>
    `<button class="chip${st.song && st.song.id === s.id ? ' on' : ''}" data-id="${esc(s.id)}">${esc(s.title)}<small>${mmss(s.duration)} · 소절 ${s.ref.phrases.length}개</small></button>`).join('');
}
$('songList').addEventListener('click', (e) => {
  const b = e.target.closest('.chip');
  if (!b) return;
  const s = st.songs.find((x) => x.id === b.dataset.id);
  if (s) openSong(s);
});

function setPrep(title, pct, detail) {
  $('prep').hidden = false;
  $('prepTitle').textContent = title;
  $('prepBar').style.width = `${Math.max(0, Math.min(100, pct))}%`;
  $('prepDetail').textContent = detail || '';
}

async function prepareSong(file) {
  if (st.busy) { toast('지금 다른 곡을 분석하고 있어요.'); return; }
  st.busy = true;
  $('drop').hidden = true;
  let lock = null;
  try {
    setPrep('파일 여는 중', 1, file.name);
    let ab;
    try { ab = await decodeFile(file); } catch (e) { throw new Error('이 파일은 열 수 없어요. MP3나 M4A 파일로 올려 주세요.'); }
    if (ab.duration > 12 * 60) throw new Error('12분이 넘는 파일은 아직 못 다뤄요.');
    const L = ab.getChannelData(0).slice();
    const R = (ab.numberOfChannels > 1 ? ab.getChannelData(1) : ab.getChannelData(0)).slice();
    try { lock = await navigator.wakeLock?.request('screen'); } catch (e) { lock = null; }
    onProgress = (m) => {
      if (m.stage === 'model') {
        const mb = (m.loaded / 1048576).toFixed(1), tot = m.total ? (m.total / 1048576).toFixed(1) : '?';
        setPrep('분리 모델 받는 중', 2 + 12 * (m.total ? m.loaded / m.total : 0), `${mb} / ${tot} MB`);
      } else if (m.stage === 'init') setPrep('분리 모델 준비 중', 14, '');
      else if (m.stage === 'sep') {
        const left = m.done ? (m.elapsed / m.done) * (m.total - m.done) : 0;
        setPrep('가수 목소리 분리 중', 15 + 80 * (m.done / m.total),
          `${m.done} / ${m.total} 구간 · ${m.ep === 'webgpu' ? 'GPU 가속' : `CPU ${m.threads || 1}코어`} · 남은 시간 약 ${Math.max(1, Math.round(left / 60))}분 · 화면을 켜 두세요`);
      } else if (m.stage === 'analyze') setPrep('음정과 소절 나누는 중', 96, '');
    };
    const r = await call({ type: 'separate', L, R, modelUrl: MODEL_URL }, [L.buffer, R.buffer]);
    const vocal = new Int16Array(r.vocal.length);
    for (let i = 0; i < vocal.length; i++) vocal[i] = Math.max(-32768, Math.min(32767, Math.round(r.vocal[i] * 32767)));
    const song = {
      id: 's' + Date.now(), title: file.name.replace(/\.[^.]+$/, ''), createdAt: Date.now(), duration: ab.duration,
      ref: r.ref, vocal, lyrics: '', last: {}, history: [], range: [0, r.ref.phrases.length - 1],
    };
    if (!song.ref.phrases.length) throw new Error('노래 목소리를 찾지 못했어요. 보컬이 있는 원곡인지 확인해 주세요.');
    st.songs.unshift(song);
    await saveSong(song, true);
    setPrep('완료', 100, `${Math.round(r.seconds)}초 걸렸어요 (${r.ep === 'webgpu' ? 'GPU' : 'CPU'})`);
    setTimeout(() => { $('prep').hidden = true; }, 2500);
    openSong(song);
  } catch (e) {
    setPrep('분석하지 못했어요', 0, e.message);
  } finally {
    onProgress = null; st.busy = false; $('drop').hidden = false;
    try { lock?.release(); } catch (e) { /* ignore */ }
  }
}
$('mp3').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) prepareSong(f); });
const drop = $('drop');
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f) prepareSong(f); });

// ---------------------------------------------------------------- song view
function phraseLabel(p, i) {
  const t = mmss(p.s * FRAME_SEC);
  const l = p.lyric ? ' ' + (p.lyric.length > 18 ? p.lyric.slice(0, 18) + '…' : p.lyric) : '';
  return `${i + 1}. ${t}${l}`;
}
function openSong(song) {
  stopPlay();
  st.song = song;
  st.vocal = new Float32Array(song.vocal.length);
  for (let i = 0; i < song.vocal.length; i++) st.vocal[i] = song.vocal[i] / 32768;
  if (!st.result || st.result.songId !== song.id) { st.result = null; $('result').hidden = true; }
  $('songView').hidden = false;
  $('title').value = song.title;
  $('lyrics').value = song.lyrics || '';
  const P = song.ref.phrases;
  $('songMeta').textContent = `${mmss(song.duration)} · 소절 ${P.length}개 · 음 ${song.ref.notes.length}개${song.history.length ? ` · 연습 ${song.history.length}번, 최근 ${song.history[song.history.length - 1].total}점` : ''}`;
  $('phCount').textContent = `${P.length}개`;
  renderSelects();
  renderPhrases();
  renderSongs();
}
function renderSelects() {
  const P = st.song.ref.phrases;
  const opts = P.map((p, i) => `<option value="${i}">${esc(phraseLabel(p, i))}</option>`).join('');
  $('from').innerHTML = opts; $('to').innerHTML = opts;
  const [a, b] = st.song.range || [0, P.length - 1];
  $('from').value = String(Math.min(a, P.length - 1)); $('to').value = String(Math.min(b, P.length - 1));
}
function getRange() {
  let a = Number($('from').value), b = Number($('to').value);
  if (b < a) [a, b] = [b, a];
  return [a, b];
}
function setRange(a, b) {
  st.song.range = [a, b];
  $('from').value = String(a); $('to').value = String(b);
  markSelected();
  saveSong(st.song);
}
for (const id of ['from', 'to']) $(id).addEventListener('change', () => { const [a, b] = getRange(); setRange(a, b); });
function markSelected() {
  const [a, b] = getRange();
  document.querySelectorAll('#phraseList .ph').forEach((li) => { const i = Number(li.dataset.i); li.classList.toggle('sel', i >= a && i <= b); });
}
function renderPhrases() {
  const P = st.song.ref.phrases;
  $('phraseList').innerHTML = P.map((p, i) => {
    const last = st.song.last?.[i];
    return `<li class="ph" data-i="${i}"><span class="n">${i + 1}</span>
      <div><div class="meta">${mmss(p.s * FRAME_SEC)} – ${mmss(p.e * FRAME_SEC)} · 음 ${p.notes.length}개${last != null ? `<span class="badge">최근 ${last}</span>` : ''}</div>
      <input type="text" class="lyr" value="${esc(p.lyric)}" placeholder="가사 (선택)" aria-label="${i + 1}번 소절 가사"></div>
      <div class="acts"><button data-act="play" aria-label="원곡 목소리 듣기">${ICON.play}원곡</button><button data-act="sing" class="primary" aria-label="이 소절만 부르기">${ICON.mic}부르기</button></div></li>`;
  }).join('');
  markSelected();
}
$('phraseList').addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  if (!btn) return;
  const i = Number(btn.closest('.ph').dataset.i);
  const p = st.song.ref.phrases[i];
  if (btn.dataset.act === 'play') playPCM(st.vocal, 16000, p.s * FRAME_SEC - 0.1, p.e * FRAME_SEC + 0.25);
  if (btn.dataset.act === 'sing') {
    if (st.rec) { stopRec(); return; }
    setRange(i, i);
    startRec(btn);
  }
});
$('phraseList').addEventListener('input', (e) => {
  if (!e.target.classList.contains('lyr')) return;
  const i = Number(e.target.closest('.ph').dataset.i);
  st.song.ref.phrases[i].lyric = e.target.value;
  saveSong(st.song);
});
$('phraseList').addEventListener('change', (e) => { if (e.target.classList.contains('lyr')) renderSelects(); });
$('title').addEventListener('input', () => { if (!st.song) return; st.song.title = $('title').value || '제목 없음'; saveSong(st.song); renderSongs(); });
$('lyrics').addEventListener('input', () => { if (!st.song) return; st.song.lyrics = $('lyrics').value; saveSong(st.song); });
$('fitLyrics').addEventListener('click', () => {
  if (!st.song) return;
  const text = $('lyrics').value.trim();
  if (!text) { toast('먼저 가사를 붙여넣어 주세요.'); return; }
  const out = distributeLyrics(text, st.song.ref.phrases);
  st.song.ref.phrases.forEach((p, i) => { p.lyric = out[i]; });
  st.song.lyrics = text;
  saveSong(st.song, true);
  renderSelects(); renderPhrases();
  if (st.result) renderResult();
  toast('가사를 소절에 맞췄어요. 어긋난 줄은 소절 목록에서 고쳐 주세요.');
});
let delArmed = 0;
$('delSong').addEventListener('click', async () => {
  if (!st.song) return;
  if (Date.now() - delArmed > 3000) { delArmed = Date.now(); $('delSong').textContent = '한 번 더 누르면 삭제'; setTimeout(() => { $('delSong').textContent = '곡 삭제'; }, 3000); return; }
  const id = st.song.id;
  try { if (!st.memOnly) await tx('readwrite', (s) => s.delete(id)); } catch (e) { /* ignore */ }
  st.songs = st.songs.filter((s) => s.id !== id);
  st.song = null; st.result = null;
  $('songView').hidden = true; $('delSong').textContent = '곡 삭제';
  renderSongs();
});
$('toneBtn').addEventListener('click', () => {
  if (!st.song) return;
  const [a] = getRange();
  const p = st.song.ref.phrases[a];
  const nt = st.song.ref.notes[p.notes[0]];
  if (nt) playTone(nt.midi);
});
$('refBtn').addEventListener('click', () => {
  if (!st.song) return;
  const [a, b] = getRange();
  const P = st.song.ref.phrases;
  playPCM(st.vocal, 16000, P[a].s * FRAME_SEC - 0.1, P[b].e * FRAME_SEC + 0.3);
});

// ---------------------------------------------------------------- recording
async function startRec(rowBtn) {
  if (!st.song || st.rec) return;
  stopPlay();
  const ctx = audioCtx();
  let stream;
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('no mic api');
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  } catch (e) {
    $('micNote').hidden = false;
    $('micNote').scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  const src = ctx.createMediaStreamSource(stream);
  const proc = ctx.createScriptProcessor(4096, 1, 1);
  const chunks = [];
  const mute = ctx.createGain(); mute.gain.value = 0;
  proc.onaudioprocess = (ev) => {
    const d = ev.inputBuffer.getChannelData(0);
    chunks.push(new Float32Array(d));
    let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i] * d[i];
    const db = 10 * Math.log10(s / (d.length / 4) + 1e-10);
    $('meter').style.width = `${Math.max(0, Math.min(100, (db + 60) * 1.8))}%`;
  };
  src.connect(proc); proc.connect(mute).connect(ctx.destination);
  const range = getRange();
  st.rec = { stream, src, proc, mute, chunks, t0: performance.now(), range, sr: ctx.sampleRate, rowBtn };
  $('recBtn').classList.add('on'); $('recLabel').textContent = '멈추기';
  $('recBtn').setAttribute('aria-label', '녹음 멈추기');
  if (rowBtn) rowBtn.innerHTML = `${ICON.stop}멈추기`;
  st.rec.timer = setInterval(() => {
    const sec = (performance.now() - st.rec.t0) / 1000;
    $('recTime').textContent = mmss(sec);
    if (sec > 600) stopRec();
  }, 250);
}
function stopRec() {
  const r = st.rec;
  if (!r) return;
  st.rec = null;
  clearInterval(r.timer);
  try { r.proc.disconnect(); r.src.disconnect(); r.mute.disconnect(); } catch (e) { /* ignore */ }
  r.stream.getTracks().forEach((t) => t.stop());
  $('recBtn').classList.remove('on'); $('recLabel').textContent = '녹음';
  $('recBtn').setAttribute('aria-label', '녹음 시작');
  $('meter').style.width = '0';
  if (r.rowBtn) r.rowBtn.innerHTML = `${ICON.mic}부르기`;
  const n = r.chunks.reduce((s, c) => s + c.length, 0);
  if (n < r.sr * 0.8) { toast('녹음이 너무 짧아요.'); return; }
  const x = new Float32Array(n);
  let o = 0; for (const c of r.chunks) { x.set(c, o); o += c.length; }
  scoreTake(x, r.sr, r.range);
}
$('recBtn').addEventListener('click', () => { if (st.rec) stopRec(); else startRec(null); });
$('takeFile').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f || !st.song) return;
  try {
    const ab = await decodeFile(f);
    const x = new Float32Array(ab.length);
    for (let c = 0; c < ab.numberOfChannels; c++) { const d = ab.getChannelData(c); for (let i = 0; i < x.length; i++) x[i] += d[i] / ab.numberOfChannels; }
    scoreTake(x, ab.sampleRate, getRange());
  } catch (err) { toast('이 녹음 파일은 열 수 없어요. M4A, MP3, WAV로 올려 주세요.'); }
});

async function scoreTake(x, sr, range) {
  const song = st.song;
  const [a, b] = range;
  toast('분석 중이에요…', 20000);
  try {
    const x16 = sr === 16000 ? x : resample(x, sr, 16000);
    const r = await call({
      type: 'score', ref: song.ref, x: x16, sr: 16000, from: a, to: b,
      keyMode: $('keyFree').checked ? 'free' : 'original',
    }, [x16.buffer]);
    if (r.error) { toast(r.error); return; }
    $('toast').hidden = true;
    st.result = { ...r, songId: song.id, range };
    const sung = r.ev.phrases.filter((p) => p.sung);
    if (!sung.length) { toast('고른 구간과 맞는 부분을 못 찾았어요. 구간을 확인하고 다시 불러 보세요.'); }
    for (const p of sung) song.last[p.pid] = p.total;
    song.history.push({ at: Date.now(), total: r.ev.summary.total, range });
    if (song.history.length > 50) song.history.shift();
    saveSong(song);
    renderResult();
    renderPhrases();
    $('result').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (e) { toast('분석하지 못했어요: ' + e.message); }
}

// ---------------------------------------------------------------- results
function bar(v) { return `<div class="bar"><i style="width:${Math.max(0, Math.min(100, v))}%"></i></div>`; }
function renderResult() {
  const r = st.result;
  if (!r || !st.song || r.songId !== st.song.id) return;
  const S = r.ev.summary;
  $('result').hidden = false;
  $('sumTotal').textContent = S.sungCount ? S.total : '–';
  $('sumCats').innerHTML = CATS.map(([k, l]) => `<div class="cat"><span>${l}</span>${bar(S.sungCount ? S[k] : 0)}<b>${S.sungCount ? S[k] : '–'}</b></div>`).join('');
  $('sumLines').innerHTML = S.lines.map((l) => `<li>${esc(l)}</li>`).join('') + (S.sungCount ? `<li>${S.sungCount}개 소절을 채점했어요.${S.worst != null && r.ev.phrases.find((x) => x.pid === S.worst).total < 90 ? ` 가장 아쉬운 곳은 ${S.worst + 1}번 소절이에요.` : ''}</li>` : '');
  const P = st.song.ref.phrases;
  $('cards').innerHTML = r.ev.phrases.map((res) => {
    const p = P[res.pid];
    if (!res.sung) return `<div class="skipped">${res.pid + 1}번 소절 · ${res.mismatch ? '원곡 멜로디와 많이 달라서 채점하지 않았어요 (다른 부분을 불렀거나 음이 크게 벗어났어요)' : '부르지 않았거나 원곡과 맞춰지지 않았어요'}</div>`;
    const fb = CATS.map(([k, l]) => `<li><b>${l}</b><span>${res.fb[k].map(esc).join(' ')}</span></li>`).join('');
    return `<article class="card" data-pid="${res.pid}">
      <header><span class="t">${res.pid + 1}번 소절</span><span class="lyric">${esc(p.lyric || mmss(p.s * FRAME_SEC))}</span><span class="score">${res.total}</span></header>
      <canvas aria-label="${res.pid + 1}번 소절 음정 그래프"></canvas>
      <div class="mini">${CATS.map(([k, l]) => `<div>${l}<b class="${res.scores[k] < 60 ? 'low' : ''}">${res.scores[k]}</b>${bar(res.scores[k])}</div>`).join('')}</div>
      <ul class="fb">${fb}</ul>
      <div class="row"><button data-act="ref">${ICON.play}원곡</button><button data-act="mine">${ICON.play}내 노래</button><button data-act="again" class="primary">${ICON.mic}이 소절 다시</button></div>
    </article>`;
  }).join('');
  drawCharts();
}
$('cards').addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  if (!btn) return;
  const pid = Number(btn.closest('.card').dataset.pid);
  const res = st.result.ev.phrases.find((x) => x.pid === pid);
  const p = st.song.ref.phrases[pid];
  if (btn.dataset.act === 'ref') playPCM(st.vocal, 16000, p.s * FRAME_SEC - 0.1, p.e * FRAME_SEC + 0.25);
  if (btn.dataset.act === 'mine') playPCM(st.result.x, 16000, res.us * FRAME_SEC - 0.1, res.ue * FRAME_SEC + 0.25);
  if (btn.dataset.act === 'again') { if (st.rec) { stopRec(); return; } setRange(pid, pid); startRec(btn); }
});

function drawCharts() {
  // resolve theme variables (light-dark()) to concrete colours for the canvas
  const probe = document.createElement('span');
  document.body.appendChild(probe);
  const col = (v, fb) => { probe.style.color = fb; probe.style.color = `var(${v})`; return getComputedStyle(probe).color || fb; };
  const colInk = col('--ref', '#333'), colLine = col('--line', '#ddd'), colUser = col('--coral2', '#e5432a'), colMute = col('--mute', '#888');
  probe.remove();
  const r = st.result, ref = st.song.ref, um = r.take.midi, off = r.al.off;
  // map ref frame -> user frames along the path
  const pairs = new Map();
  for (let k = 0; k < r.al.pu.length; k++) {
    const j = r.al.pr[k];
    if (!pairs.has(j)) pairs.set(j, []);
    pairs.get(j).push(r.al.pu[k]);
  }
  document.querySelectorAll('#cards .card').forEach((card) => {
    const pid = Number(card.dataset.pid);
    const p = ref.phrases[pid];
    const cv = card.querySelector('canvas');
    const W = cv.clientWidth || 600, H = 150, dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const notes = p.notes.map((i) => ref.notes[i]);
    let lo = Infinity, hi = -Infinity;
    for (const n of notes) { lo = Math.min(lo, n.midi); hi = Math.max(hi, n.midi); }
    if (!Number.isFinite(lo)) { lo = 57; hi = 69; }
    const center = (lo + hi) / 2;
    lo = Math.floor(Math.min(lo - 2, center - 5)); hi = Math.ceil(Math.max(hi + 2, center + 5));
    const L0 = 40, x = (j) => L0 + ((j - p.s) / Math.max(1, p.e - p.s)) * (W - L0 - 8);
    const y = (m) => 6 + ((hi - m) / (hi - lo)) * (H - 14);
    g.font = '11px system-ui, sans-serif'; g.textBaseline = 'middle';
    for (let m = lo; m <= hi; m++) {
      const pc = ((m % 12) + 12) % 12;
      g.strokeStyle = colLine; g.lineWidth = pc === 0 ? 1.2 : 0.6;
      g.beginPath(); g.moveTo(L0, y(m)); g.lineTo(W - 4, y(m)); g.stroke();
      if (pc === 0 || pc === 4 || pc === 7) { g.fillStyle = colMute; g.fillText(noteName(m), 2, y(m)); }
    }
    g.fillStyle = colInk; g.globalAlpha = 0.5;
    for (const n of notes) {
      const x0 = x(n.s), x1 = Math.max(x0 + 3, x(n.e)), yy = y(n.midi);
      g.beginPath(); g.roundRect ? g.roundRect(x0, yy - 5, x1 - x0, 10, 5) : g.rect(x0, yy - 5, x1 - x0, 10); g.fill();
    }
    g.globalAlpha = 1;
    g.strokeStyle = colUser; g.lineWidth = 2.2; g.lineJoin = 'round';
    g.beginPath();
    let pen = false;
    for (let j = p.s; j < p.e; j++) {
      const us = pairs.get(j);
      let v = NaN;
      if (us) {
        const vals = us.map((i) => um[i]).filter((m) => !Number.isNaN(m));
        if (vals.length) {
          v = vals.reduce((a, b) => a + b, 0) / vals.length - off;
          v -= 12 * Math.round((v - center) / 12);
        }
      }
      if (Number.isNaN(v)) { pen = false; continue; }
      const yy = y(Math.max(lo, Math.min(hi, v)));
      if (pen) g.lineTo(x(j), yy); else { g.moveTo(x(j), yy); pen = true; }
    }
    g.stroke();
  });
}
let rz = 0;
window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => { if (st.result && !$('result').hidden) drawCharts(); }, 150); });

// ---------------------------------------------------------------- boot
(async () => {
  await loadSongs();
  renderSongs();
  if (st.songs.length) openSong(st.songs[0]);
  if (st.memOnly) toast('이 브라우저에서는 곡 저장이 안 돼요. 새로고침하면 다시 분석해야 해요.');
})();
}
