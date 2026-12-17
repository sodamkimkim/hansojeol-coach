// 원곡 틀어서 등록: register a song by playing it and listening, either through the mic (a music app, a speaker…)
// or, in desktop Chrome/Edge, straight from another tab's sound (screen sharing with tab audio: no speaker, no room).
// Steps: set up → listen (time, level, waveform so far) → keep the song part (suggested automatically, editable,
// with listening) → hand the part to the song tab, which separates the voice like an uploaded file.
// The recording itself stays in memory only and is dropped once the part is handed over.
import { $, toast, mmss, audioCtx, stopPlay, playPCM, openMic, closeMic, capture, meterWidth, themeColors } from './common.js';
import { suggestRange } from './micreg.js';

const MAX_SEC = 600, MIN_SEC = 5, PREVIEW = 5, PAD = 9;   // PAD: room for the handles at both ends of the waveform
let ls = null;                         // the session: { step, stream, cap, levels, t0, gapped, lock, rec, rg, a, b, drag }
let opts = { onUse: null, isBusy: () => false };
const ua = navigator.userAgent;
// sharing a tab with its sound: desktop Chrome and Edge (phones have no screen sharing in the browser)
export const tabSupported = !!navigator.mediaDevices?.getDisplayMedia && /Chrome\/|Edg\//.test(ua) && !/Android|Mobile|iPhone|iPad/.test(ua);
const TIP = {
  mic: 'PC나 블루투스 스피커로 틀고 휴대폰을 스피커 가까이, 울림이 적은 방에 두면 가장 정확해요.',
  tab: '스피커 볼륨이나 이어폰과 상관없이 탭 소리를 그대로 받아서 파일로 올린 것만큼 정확해요. 음악 사이트 화면 안의 볼륨은 올려 두세요.',
};

export const listening = () => !!ls;

function show(step) {
  $('listenBox').hidden = !step;
  $('addRow').hidden = !!step;
  for (const [id, k] of [['lsSetup', 'setup'], ['lsLive', 'live'], ['lsTrim', 'trim']]) $(id).hidden = step !== k;
  if (ls) ls.step = step;
}

function setSrc(src) {
  ls.src = src;
  for (const b of $('lsSrc').querySelectorAll('[data-src]')) { const on = b.dataset.src === src; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }
  $('lsStepsMic').hidden = src !== 'mic';
  $('lsStepsTab').hidden = src !== 'tab';
  $('lsTip').textContent = TIP[src];
  $('lsStart').textContent = src === 'tab' ? '탭 고르고 시작' : '듣기 시작';
}

function open() {
  if (opts.isBusy()) { toast('지금 하던 일을 먼저 끝내 주세요.'); return; }
  ls = { step: 'setup' };
  setSrc(tabSupported ? 'tab' : 'mic');
  show('setup');
  $('listenBox').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

export function closeListen() {
  if (!ls) return;
  stopPlay();
  if (ls.cap) { clearInterval(ls.timer); try { ls.cap.stop(); } catch (e) { /* ignore */ } closeMic(ls.stream); }
  try { ls.lock?.release(); } catch (e) { /* ignore */ }
  ls = null;
  show(null);
}

async function openTab() {
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { displaySurface: 'browser' },
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, suppressLocalAudioPlayback: false },
      preferCurrentTab: false, selfBrowserSurface: 'exclude', systemAudio: 'exclude', monitorTypeSurfaces: 'exclude',
    });
  } catch (e) {
    toast(e?.name === 'NotAllowedError' ? '탭 고르기를 취소했어요.' : '이 브라우저에서는 탭 소리를 받을 수 없어요. 마이크로 듣기를 써 주세요.');
    return null;
  }
  stream.getVideoTracks().forEach((t) => t.stop());   // only the sound is needed
  const at = stream.getAudioTracks();
  if (!at.length) {
    closeMic(stream);
    toast('소리가 같이 공유되지 않았어요. ‘Chrome 탭’에서 노래가 나오는 탭을 고르고 탭 오디오 공유를 켠 채로 공유해 주세요.', 9000);
    return null;
  }
  // 크롬 위쪽의 ‘공유 중지’ works like 멈추기
  at[0].addEventListener('ended', () => { if (ls?.cap) stop(); });
  return stream;
}

async function start() {
  stopPlay();
  audioCtx();
  let stream;
  if (ls.src === 'tab') {
    stream = await openTab();
    if (!stream || !ls) { closeMic(stream); return; }
  } else {
    try { stream = await openMic(); } catch (e) {
      toast('마이크를 쓸 수 없어요. 브라우저 설정에서 이 사이트의 마이크를 허용해 주세요.');
      return;
    }
  }
  const t0 = performance.now(), levels = [];
  ls.stream = stream; ls.levels = levels; ls.t0 = t0; ls.gapped = false;
  ls.cap = capture(stream, {
    maxSec: MAX_SEC,
    stereo: ls.src === 'tab',
    onAutoStop: () => { toast('10분이 지나서 멈췄어요.'); stop(); },
    onLevel: (db, sec) => {
      levels.push(db);
      $('lsMeter').style.width = meterWidth(db);
      // the page stopped getting sound for a while (left for another app on some phones)
      if ((performance.now() - t0) / 1000 - sec > 2.5) ls.gapped = true;
    },
  });
  try { ls.lock = await navigator.wakeLock?.request('screen'); } catch (e) { ls.lock = null; }
  show('live');
  ls.timer = setInterval(live, 250);
  live();
}

function live() {
  if (!ls?.cap) return;
  const sec = ls.cap.seconds();
  $('lsTime').textContent = mmss(sec);
  const L = ls.levels;
  const tab = ls.src === 'tab';
  let hint = tab ? '고른 탭의 소리를 받고 있어요. 노래가 끝나면 이 탭으로 돌아와 멈추기를 누르세요. 크롬 위쪽의 ‘공유 중지’를 눌러도 멈춰요. 최대 10분까지 들어요.'
    : '노래가 끝나면 멈추기를 누르세요. 최대 10분까지 들어요.';
  if (ls.gapped) hint = tab ? '받는 소리가 잠깐 끊겼어요. 다 듣고 나서 앞뒤 구간을 확인해 보세요.'
    : '다른 앱으로 가 있는 동안 듣기가 멈췄어요. 알림창의 재생 버튼으로 틀거나 다른 기기로 틀어 주세요. 멈추고 다시 들어도 돼요.';
  else if (sec > 8) {
    const s = Float32Array.from(L).sort();
    const lo = s[Math.floor(s.length * 0.05)], hi = s[Math.floor(s.length * 0.95)];
    if (hi < -50 || hi - lo < 8) hint = tab ? '고른 탭에서 소리가 안 들어와요. 그 탭에서 노래를 재생했는지, 그 사이트 화면 안의 볼륨이 올라가 있는지 확인하세요.'
      : '노래 소리가 거의 안 들려요. 볼륨을 올리거나 휴대폰을 스피커 가까이 두세요.';
  }
  if ($('lsHint').textContent !== hint) $('lsHint').textContent = hint;
  drawWave($('lsWave'), L, null);
}

function stop() {
  if (!ls?.cap) return;
  clearInterval(ls.timer);
  const rec = ls.cap.stop();
  closeMic(ls.stream);
  ls.cap = null; ls.stream = null;
  try { ls.lock?.release(); } catch (e) { /* ignore */ }
  ls.lock = null;
  $('lsMeter').style.width = '0';
  if (rec.x.length < rec.sr * MIN_SEC) { toast(`${MIN_SEC}초 넘게 들려 주세요.`); show('setup'); return; }
  ls.rec = rec;
  ls.rg = suggestRange(rec.x, rec.sr);
  [ls.a, ls.b] = ls.rg.pick;
  const dur = rec.x.length / rec.sr;
  for (const id of ['lsA', 'lsB']) { $(id).max = dur.toFixed(1); }
  show('trim');
  trim();
  $('listenBox').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// ---- keeping the song part
const fmt = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
function setRange(a, b, moved) {
  const dur = ls.rec.x.length / ls.rec.sr;
  a = Math.max(0, Math.min(a, dur)); b = Math.max(0, Math.min(b, dur));
  if (b - a < MIN_SEC) { if (moved === 'b') a = Math.max(0, b - MIN_SEC); else b = Math.min(dur, a + MIN_SEC); }
  ls.a = a; ls.b = b;
  trim();
}
function trim() {
  const { rg, a, b } = ls;
  const dur = ls.rec.x.length / ls.rec.sr;
  $('lsA').value = a.toFixed(1); $('lsB').value = b.toFixed(1);
  $('lsAT').textContent = fmt(a); $('lsBT').textContent = fmt(b);
  $('lsA').setAttribute('aria-valuetext', fmt(a)); $('lsB').setAttribute('aria-valuetext', fmt(b));
  const segs = rg.segments;
  $('lsInfo').textContent = segs.length > 1
    ? `소리가 끊긴 곳을 기준으로 ${segs.length}부분으로 나눴고, 가장 긴 부분을 골랐어요. 아래에서 다른 부분을 누르거나 손잡이로 앞뒤를 옮길 수 있어요. 고른 길이 ${mmss(b - a)} / 전체 ${mmss(dur)}.`
    : `앞뒤의 조용한 부분은 뺐어요. 다른 소리가 섞였다면 손잡이로 앞뒤를 옮기세요. 고른 길이 ${mmss(b - a)} / 전체 ${mmss(dur)}.`;
  $('lsSegs').innerHTML = segs.length > 1 ? segs.map(([s, e], i) => {
    const on = Math.abs(s - a) < 0.05 && Math.abs(e - b) < 0.05;
    return `<button class="chip${on ? ' on' : ''}" data-i="${i}" aria-pressed="${on}">${i + 1}번 부분<small>${mmss(s)}–${mmss(e)} · ${Math.round(e - s)}초</small></button>`;
  }).join('') : '';
  drawWave($('lsTrimWave'), rg.env, { a, b, dur, segs });
}

function drawWave(cv, env, sel) {
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth, h = cv.clientHeight;
  if (!w || !h) return;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const c = themeColors();
  const n = env.length;
  if (!n) return;
  // columns: the loudest level in each slice of time, from the floor up
  const cols = Math.max(1, Math.floor(w / 3));
  const s = Float32Array.from(env).sort();
  const lo = s[Math.floor(n * 0.02)], hi = Math.max(lo + 12, s[Math.floor(n * 0.995)]);
  const span = sel ? sel.dur : n;   // live: the whole recording so far fills the width
  const x0 = sel ? PAD : 0, cw = (w - 2 * x0) / cols;
  for (let k = 0; k < cols; k++) {
    const i0 = Math.floor(k * n / cols), i1 = Math.max(i0 + 1, Math.floor((k + 1) * n / cols));
    let m = -200; for (let i = i0; i < i1 && i < n; i++) m = Math.max(m, env[i]);
    const v = Math.max(0.04, Math.min(1, (m - lo) / (hi - lo)));
    const t = (k + 0.5) / cols * span;
    const inside = !sel || (t >= sel.a && t <= sel.b);
    g.fillStyle = inside ? c.user : c.mute;
    g.globalAlpha = inside ? 0.9 : 0.35;
    const bh = v * (h - 10);
    g.fillRect(x0 + k * cw, (h - bh) / 2, Math.max(1, cw - 1), bh);
  }
  g.globalAlpha = 1;
  if (!sel) return;
  // handles
  for (const t of [sel.a, sel.b]) {
    const x = Math.round(PAD + t / sel.dur * (w - 2 * PAD));
    g.fillStyle = c.ink;
    g.fillRect(x - 1, 0, 2, h);
    g.beginPath(); g.arc(x, h / 2, 7, 0, Math.PI * 2); g.fill();
  }
}

function bindTrimCanvas() {
  const cv = $('lsTrimWave');
  const tAt = (e) => { const r = cv.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left - PAD) / (r.width - 2 * PAD))) * (ls.rec.x.length / ls.rec.sr); };
  cv.addEventListener('pointerdown', (e) => {
    if (!ls?.rec) return;
    const t = tAt(e);
    ls.drag = Math.abs(t - ls.a) <= Math.abs(t - ls.b) ? 'a' : 'b';
    cv.setPointerCapture(e.pointerId);
    move(t);
  });
  cv.addEventListener('pointermove', (e) => { if (ls?.drag) move(tAt(e)); });
  const end = () => { if (ls) ls.drag = null; };
  cv.addEventListener('pointerup', end);
  cv.addEventListener('pointercancel', end);
  function move(t) { if (ls.drag === 'a') setRange(t, ls.b, 'a'); else setRange(ls.a, t, 'b'); }
}

function use() {
  const { rec, a, b, src } = ls;
  const title = $('lsTitle').value.trim(), artist = $('lsArtist').value.trim();
  closeListen();
  $('lsTitle').value = ''; $('lsArtist').value = '';
  opts.onUse?.({ x: rec.x, L: rec.L, R: rec.R, sr: rec.sr, a, b, title, artist, src });
}

export function initListen(o) {
  opts = { ...opts, ...o };
  if (tabSupported) {
    $('lsSrc').hidden = false;
    $('micRegTitle').textContent = $('lsHead').textContent = '원곡 틀어서 등록';
    $('listenBox').setAttribute('aria-label', '원곡 틀어서 등록');
    $('micRegText').textContent = '파일이 없을 때: 유튜브뮤직 같은 다른 탭의 소리를 바로 받거나, 스피커로 튼 노래를 마이크로 듣고 등록해요.';
  }
  $('lsSrc').addEventListener('click', (e) => { const b = e.target.closest('[data-src]'); if (b && ls) setSrc(b.dataset.src); });
  $('micReg').addEventListener('click', open);
  $('lsCancel').addEventListener('click', closeListen);
  $('lsCancel2').addEventListener('click', closeListen);
  $('lsStart').addEventListener('click', start);
  $('lsStop').addEventListener('click', stop);
  $('lsDrop').addEventListener('click', () => { closeListen(); });
  $('lsAgain').addEventListener('click', () => { stopPlay(); ls.rec = null; ls.rg = null; show('setup'); });
  $('lsUse').addEventListener('click', use);
  $('lsA').addEventListener('input', (e) => setRange(Number(e.target.value), ls.b, 'a'));
  $('lsB').addEventListener('input', (e) => setRange(ls.a, Number(e.target.value), 'b'));
  $('lsPlayA').addEventListener('click', () => playPCM(ls.rec.x, ls.rec.sr, ls.a, Math.min(ls.b, ls.a + PREVIEW)));
  $('lsPlayB').addEventListener('click', () => playPCM(ls.rec.x, ls.rec.sr, Math.max(ls.a, ls.b - PREVIEW), ls.b));
  $('lsSegs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-i]');
    if (!b) return;
    const [s, t] = ls.rg.segments[Number(b.dataset.i)];
    setRange(s, t);
  });
  bindTrimCanvas();
  let rz = 0;
  window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => { if (ls?.step === 'trim') trim(); }, 150); });
}
