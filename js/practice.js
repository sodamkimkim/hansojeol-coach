// "무반주 연습" (free a cappella singing) and "발성·샘플 연습" (the app plays the answer) tabs.
import { FRAME_SEC, noteName } from './dsp.js';
import { lyricLines, distributeLyrics, syllables } from './analysis.js';
import { Prompter, linesForSpans, bindLyricsSearch, songQuery } from './lyrics.js';
import {
  $, esc, ICON, toast, hideToast, call, audioCtx, stopPlay, playPCM, playTone, playNotes, playGlide,
  fileToMono, openMic, closeMic, capture, meterWidth, metronome, themeColors, drawPitch, bar, fmtScore, mmss,
} from './common.js';

const PATTERNS = [
  { id: 'p3', name: '도레미레도', steps: [0, 2, 4, 2, 0] },
  { id: 'p5', name: '도레미파솔파미레도', steps: [0, 2, 4, 5, 7, 5, 4, 2, 0] },
  { id: 'arp3', name: '도미솔미도', steps: [0, 4, 7, 4, 0] },
  { id: 'arp', name: '도미솔도솔미도 (아르페지오)', steps: [0, 4, 7, 12, 7, 4, 0] },
  { id: 'oct', name: '도~도 한 옥타브 음계', steps: [0, 2, 4, 5, 7, 9, 11, 12, 11, 9, 7, 5, 4, 2, 0] },
  { id: 'min', name: '단조 도레미♭파솔파미♭레도', steps: [0, 2, 3, 5, 7, 5, 3, 2, 0] },
];
const DRILLS = {
  scale: '정답 음을 먼저 들려줘요. 다 들으면 바로 녹음이 시작되니 같은 음으로 따라 부르세요. ‘아’, ‘오’, 허밍(음-), 립트릴(입술을 떨며 부르르) 어느 소리로 불러도 돼요. 다 부르고 조용해지면 저절로 멈춰요. 시작 음은 남성은 도3~솔3, 여성은 솔3~도4쯤이 편해요.',
  stacc: '짧게 끊어서 “하! 하! 하!” 하고 불러요. 첫 소리부터 정확한 높이를 짚는 연습이에요. 배를 살짝 튕기듯 소리를 내 보세요.',
  long: '편한 음 하나를 “아-” 하고 같은 높이, 같은 크기로 최대한 길게 내요. 숨이 다해 소리를 멈추면 저절로 끝나요. 목표 음을 고르면 먼저 들려줘요.',
  siren: '가장 낮은 음에서 가장 높은 음까지 “우-”나 립트릴로 미끄러지듯 올라갔다가 다시 내려오세요. 소리가 끊기거나 뒤집히는 곳과 음역을 알려 줘요.',
};
const MICBLOCK = '마이크를 쓸 수 없어요. 카카오톡 같은 앱 안에서 열었다면 크롬이나 사파리로 열어 주세요. 휴대폰 녹음 앱으로 녹음한 파일을 올려도 돼요.';

const P = { mode: null, drill: 'scale', run: null, res: { free: null, drill: null }, rounds: [], ready: false, cfg: {}, lyr: { cur: '', list: [] }, fp: null };

// ---------------------------------------------------------------- settings
function loadCfg() {
  try { P.cfg = JSON.parse(localStorage.getItem('hc-practice') || '{}') || {}; } catch (e) { P.cfg = {}; }
}
function saveCfg() {
  P.cfg = {
    ...P.cfg, drill: P.drill, pat: $('patSel').value, start: Number($('startNote').value), pbpm: Number($('patBpm').value),
    ladder: $('ladder').checked, target: $('longTarget').value, metroOn: $('metroOn').checked, bpm: clampBpm($('bpm').value), click: $('clickSound').checked,
  };
  try { localStorage.setItem('hc-practice', JSON.stringify(P.cfg)); } catch (e) { /* private mode */ }
}
const clampBpm = (v) => Math.max(40, Math.min(220, Math.round(Number(v) || 90)));
function noteOptions(lo, hi, sel, extra) {
  let h = extra ? `<option value="">${extra}</option>` : '';
  for (let m = lo; m <= hi; m++) h += `<option value="${m}"${m === sel ? ' selected' : ''}>${noteName(m)}</option>`;
  return h;
}

// ---------------------------------------------------------------- lyrics (무반주 연습)
function loadLyr() {
  try { P.lyr = JSON.parse(localStorage.getItem('hc-lyrics') || 'null'); } catch (e) { P.lyr = null; }
  if (!P.lyr || !Array.isArray(P.lyr.list)) P.lyr = { cur: '', list: [] };
}
let lyrTimer = 0;
function saveLyr() {
  clearTimeout(lyrTimer);
  lyrTimer = setTimeout(() => { try { localStorage.setItem('hc-lyrics', JSON.stringify(P.lyr)); } catch (e) { /* private mode */ } }, 300);
}
const curLyr = () => P.lyr.list.find((l) => l.id === P.lyr.cur) || null;
function renderLyrSel() {
  const c = curLyr();
  $('fSong').innerHTML = `<option value="">가사 없이 부르기</option>${P.lyr.list.map((l) => `<option value="${esc(l.id)}">${esc(lyrLabel(l))}</option>`).join('')}<option value="+">＋ 새 노래 가사 넣기</option>`;
  $('fSong').value = c ? c.id : '';
  $('fLyrEdit').textContent = c ? '가사 고치기' : '가사 넣기';
}
const lyrLabel = (l) => `${l.title.trim() || firstLine(l.text) || '제목 없음'}${(l.artist || '').trim() ? ` · ${l.artist.trim()}` : ''}`;
const firstLine = (t) => { const l = lyricLines(t)[0] || ''; return l.length > 16 ? l.slice(0, 16) + '…' : l; };
function refreshPrompt() {
  const c = curLyr();
  const lines = c ? lyricLines(c.text) : [];
  P.fp.set(lines.map((text) => ({ text })), { title: c && (c.title.trim() || (c.artist || '').trim()) ? lyrLabel(c) : '' });
}
function pickLyr(id) {
  if (P.run) { toast('지금 녹음을 먼저 멈춰 주세요.'); renderLyrSel(); return; }
  if (id === '+') {
    const l = { id: Date.now().toString(36), artist: '', title: '', text: '' };
    P.lyr.list.unshift(l);
    id = l.id;
  }
  P.lyr.cur = id;
  P.fp.home = 0;
  saveLyr(); renderLyrSel(); refreshPrompt();
  const c = curLyr();
  if (c && !c.text.trim()) openLyrEditor(true);
  else if (!c) $('fLyrEditor').hidden = true;
  else if (!$('fLyrEditor').hidden) openLyrEditor(false);
}
function openLyrEditor(focus) {
  const c = curLyr();
  if (!c) return;
  $('fLyrArtist').value = c.artist || ''; $('fLyrTitle').value = c.title; $('fLyrics').value = c.text;
  $('fLyrEditor').hidden = false;
  if (focus) (c.title ? $('fLyrics') : c.artist ? $('fLyrTitle') : $('fLyrArtist')).focus();
}
function closeLyrEditor() {
  const c = curLyr();
  $('fLyrEditor').hidden = true;
  if (c && !c.title.trim() && !(c.artist || '').trim() && !c.text.trim()) { P.lyr.list = P.lyr.list.filter((l) => l !== c); P.lyr.cur = ''; saveLyr(); }
  renderLyrSel(); refreshPrompt();
}
function setupLyrics() {
  loadLyr();
  P.fp = new Prompter($('fPrompt'), { tapHint: '줄을 누르면 거기서부터 불러요. 부르는 동안에는 숨 쉬는 틈마다 다음 줄로 넘어가고, 어긋나면 줄을 눌러 맞추면 돼요.' });
  renderLyrSel(); refreshPrompt();
  $('fSong').addEventListener('change', () => pickLyr($('fSong').value));
  bindLyricsSearch({ naver: $('fFindN'), google: $('fFindG') }, () => songQuery($('fLyrArtist').value, $('fLyrTitle').value), () => { toast('노래 제목을 먼저 적어 주세요.'); $('fLyrTitle').focus(); });
  $('fLyrEdit').addEventListener('click', () => {
    if (!curLyr()) { pickLyr('+'); return; }
    if ($('fLyrEditor').hidden) openLyrEditor(true); else closeLyrEditor();
  });
  $('fLyrDone').addEventListener('click', () => { closeLyrEditor(); if (!$('fPrompt').hidden) $('fPrompt').scrollIntoView({ behavior: 'smooth', block: 'nearest' }); });
  for (const id of ['fLyrArtist', 'fLyrTitle', 'fLyrics']) $(id).addEventListener('input', () => {
    const c = curLyr();
    if (!c) return;
    c.artist = $('fLyrArtist').value; c.title = $('fLyrTitle').value; c.text = $('fLyrics').value;
    saveLyr();
    const o = $('fSong').selectedOptions[0];
    if (o) o.textContent = lyrLabel(c);
    refreshPrompt();
  });
  let delArmed = 0;
  $('fLyrDel').addEventListener('click', () => {
    if (Date.now() - delArmed > 3000) {
      delArmed = Date.now(); $('fLyrDel').textContent = '한 번 더 누르면 삭제';
      setTimeout(() => { $('fLyrDel').textContent = '이 가사 삭제'; }, 3000);
      return;
    }
    delArmed = 0; $('fLyrDel').textContent = '이 가사 삭제';
    P.lyr.list = P.lyr.list.filter((l) => l.id !== P.lyr.cur);
    P.lyr.cur = '';
    saveLyr();
    $('fLyrEditor').hidden = true;
    renderLyrSel(); refreshPrompt();
  });
}
// The lyric for each result card: from which line was on screen at the time, or (no line changes, or an
// uploaded file) by matching syllable counts to the sung note counts from the chosen first line on.
function cardLyrics(res) {
  const L = res.meta?.lyr;
  if (!L || res.kind !== 'free' || !L.lines.length) return null;
  const cards = res.rep.cards;
  const moved = L.log && L.log.some((g) => g.i !== L.log[0].i);
  if (L.log && (moved || cards.length <= 1)) {
    const spans = cards.map((c) => [c.play[0] * FRAME_SEC, c.play[1] * FRAME_SEC]);
    return linesForSpans(L.log, L.end, spans).map((ii) => ii.map((i) => L.lines[i]).join(' / '));
  }
  const notes = cards.reduce((s, c) => s + (c.nNotes || 1), 0);
  const lines = [];
  let syl = 0;
  for (const l of L.lines.slice(L.start)) { if (syl >= 1.3 * notes && lines.length >= cards.length) break; lines.push(l); syl += Math.max(1, syllables(l).length); }
  return distributeLyrics(lines, cards.map((c) => ({ notes: new Array(c.nNotes || 1) })));
}
function lyrMeta(shown) {
  if (!P.fp.size) return null;
  const c = curLyr();
  return { lines: lyricLines(c ? c.text : ''), start: P.fp.home, log: shown ? shown.log : null, end: shown ? shown.end : 0 };
}

// ---------------------------------------------------------------- setup
function setup() {
  loadCfg();
  const c = P.cfg;
  $('patSel').innerHTML = PATTERNS.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
  if (c.pat && PATTERNS.some((p) => p.id === c.pat)) $('patSel').value = c.pat;
  $('startNote').innerHTML = noteOptions(40, 72, c.start || 55);
  $('longTarget').innerHTML = noteOptions(40, 79, c.target ? Number(c.target) : -1, '아무 음이나 (편한 음)');
  if (!c.target) $('longTarget').value = '';
  if (c.pbpm) $('patBpm').value = String(c.pbpm);
  $('ladder').checked = !!c.ladder;
  $('metroOn').checked = !!c.metroOn;
  $('bpm').value = String(c.bpm || 90);
  $('clickSound').checked = c.click !== false;
  $('metroBox').hidden = !$('metroOn').checked;
  document.querySelectorAll('#mode-free .micblock, #mode-drill .micblock').forEach((el) => { el.textContent = MICBLOCK; });

  $('fRec').addEventListener('click', () => onRec('free'));
  $('dRec').addEventListener('click', () => onRec('drill'));
  $('metroOn').addEventListener('change', () => { $('metroBox').hidden = !$('metroOn').checked; saveCfg(); });
  for (const id of ['bpm', 'clickSound', 'patSel', 'startNote', 'patBpm', 'ladder', 'longTarget']) $(id).addEventListener('change', () => { if (id === 'bpm') $('bpm').value = String(clampBpm($('bpm').value)); saveCfg(); });
  let taps = [];
  $('tapBtn').addEventListener('click', () => {
    const t = performance.now() / 1000;
    if (taps.length && t - taps[taps.length - 1] > 2) taps = [];
    taps.push(t); taps = taps.slice(-6);
    if (taps.length >= 3) {
      const iv = taps.slice(1).map((x, i) => x - taps[i]).sort((a, b) => a - b);
      $('bpm').value = String(clampBpm(60 / iv[iv.length >> 1]));
      saveCfg();
    }
    flash('fBeat', taps.length === 1);
  });
  $('drills').addEventListener('click', (e) => { const b = e.target.closest('[data-d]'); if (b) setDrill(b.dataset.d); });
  $('dListen').addEventListener('click', () => {
    if (P.run) return;
    const d = P.drill;
    if (d === 'scale' || d === 'stacc') playNotes(patternNotes(patternCfg()));
    else if (d === 'long') { const t = longTarget(); playTone(t ?? 57, 1.8); if (t == null) toast('목표 음이 없으면 편한 음으로 내면 돼요. 예시로 라3을 들려줬어요.'); }
    else playGlide(48, 67, 4);
  });
  $('fFile').addEventListener('change', (e) => fromFile('free', e));
  $('dFile').addEventListener('change', (e) => fromFile('drill', e));
  for (const id of ['fRes', 'dRes']) $(id).addEventListener('click', onCardClick);
  let rz = 0;
  window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => { if (P.mode) drawAll(P.mode); }, 150); });
  setDrill(c.drill && DRILLS[c.drill] ? c.drill : 'scale', true);
  setupLyrics();
  P.ready = true;
}

export function initPractice(mode) {
  if (!P.ready) setup();
  P.mode = mode;
  render(mode);
}
export function leavePractice() {
  cancelRun();
  P.mode = null;
}

function setDrill(d, quiet) {
  if (P.run) { if (!quiet) toast('지금 연습을 먼저 멈춰 주세요.'); return; }
  P.drill = d;
  document.querySelectorAll('#drills [data-d]').forEach((b) => { const on = b.dataset.d === d; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
  document.querySelectorAll('#mode-drill [data-show]').forEach((el) => { el.hidden = !el.dataset.show.split(' ').includes(d); });
  $('dHow').textContent = DRILLS[d];
  $('dListen').innerHTML = `${ICON.ear}${d === 'siren' ? '예시 듣기' : d === 'long' ? '목표 음 듣기' : '들어 보기'}`;
  if (P.res.drill && P.res.drill.drill !== d) P.res.drill = null;
  P.rounds = [];
  renderRounds();
  renderBest();
  if (!quiet) { saveCfg(); render('drill'); }
}

// ---------------------------------------------------------------- patterns
function patternCfg() {
  const p = PATTERNS.find((x) => x.id === $('patSel').value) || PATTERNS[0];
  const start = Number($('startNote').value) || 55;
  return { pid: p.id, name: p.name, start, notes: p.steps.map((s) => start + s), bpm: Number($('patBpm').value) || 80, staccato: P.drill === 'stacc' };
}
function patternNotes(cfg) {
  const beat = 60 / cfg.bpm;
  return cfg.notes.map((m, k) => ({ midi: m, t: k * beat, d: cfg.staccato ? 0.2 : (k === cfg.notes.length - 1 ? 2 * beat : beat) * 0.95 }));
}
function longTarget() { const v = $('longTarget').value; return v === '' ? null : Number(v); }

// ---------------------------------------------------------------- run lifecycle
const ids = (mode) => (mode === 'free'
  ? { rec: 'fRec', label: 'fRecLabel', status: 'fStatus', meter: 'fMeter', time: 'fTime', beat: 'fBeat' }
  : { rec: 'dRec', label: 'dRecLabel', status: 'dStatus', meter: 'dMeter', time: 'dTime', beat: 'dBeat' });
function setPhase(mode, phase, status) {
  const I = ids(mode), b = $(I.rec);
  if (P.run) P.run.phase = phase;
  b.classList.toggle('on', phase === 'sing');
  b.classList.toggle('listen', phase === 'listen' || phase === 'next');
  b.disabled = phase === 'analyze';
  const label = { idle: mode === 'free' ? '녹음' : '시작', listen: '듣는 중', sing: '멈추기', analyze: '분석 중', next: '그만' }[phase];
  $(I.label).textContent = label;
  b.setAttribute('aria-label', { idle: mode === 'free' ? '녹음 시작' : '연습 시작', listen: '듣는 중, 누르면 취소', sing: '녹음 멈추기', analyze: '분석 중', next: '반복 그만하기' }[phase]);
  $(I.status).textContent = status || '';
  if (phase === 'idle') { $(I.meter).style.width = '0'; }
}
function flash(id, accent) {
  const el = $(id);
  if (!el) return;
  el.classList.add('hit'); el.classList.toggle('acc', !!accent);
  setTimeout(() => el.classList.remove('hit', 'acc'), 110);
}
function wait(run, ms) {
  return new Promise((res) => { const t = setTimeout(res, ms); run.wake = () => { clearTimeout(t); res(); }; });
}
function record(run, opts = {}) {
  const I = ids(run.mode);
  return new Promise((resolve) => {
    const t0 = performance.now();
    let done = false;
    const cap = capture(run.stream, {
      onLevel: (db, sec) => { $(I.meter).style.width = meterWidth(db); opts.onLevel?.(db, sec); },
      autoStop: opts.autoStop, maxSec: opts.maxSec || 600, onAutoStop: () => finish(false),
    });
    const timer = setInterval(() => { $(I.time).textContent = mmss((performance.now() - t0) / 1000); }, 250);
    function finish(cancel) {
      if (done) return;
      done = true;
      clearInterval(timer);
      $(I.meter).style.width = '0';
      const out = cap.stop();
      run.finish = null;
      resolve(cancel ? null : out);
    }
    run.finish = finish;
  });
}
function onRec(mode) {
  const run = P.run;
  if (!run) { startRun(mode); return; }
  if (run.mode !== mode) return;
  if (run.phase === 'sing' && run.finish) { run.stopLoop = true; run.finish(false); }
  else if (run.phase !== 'analyze') cancelRun();
}
function cancelRun() {
  const run = P.run;
  if (!run) return;
  run.cancelled = true;
  stopPlay();
  run.wake?.();
  run.finish?.(true);
}
async function startRun(mode) {
  stopPlay();
  audioCtx();
  let stream;
  try { stream = await openMic(); } catch (e) {
    const el = document.querySelector(`#mode-${mode} .micblock`);
    el.hidden = false; el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  document.querySelectorAll(`#mode-${mode} .micblock`).forEach((el) => { el.hidden = true; });
  const run = P.run = { mode, stream, cancelled: false, phase: 'idle' };
  let lock = null;
  try { lock = await navigator.wakeLock?.request('screen'); } catch (e) { lock = null; }
  try {
    if (mode === 'free') await runFree(run);
    else await runDrill(run);
  } catch (e) {
    toast('문제가 생겼어요: ' + e.message);
  } finally {
    run.finish?.(true);
    run.metro?.stop();
    if (mode === 'free') { P.fp.stop(); refreshPrompt(); }
    closeMic(stream);
    try { lock?.release(); } catch (e) { /* ignore */ }
    if (P.run === run) P.run = null;
    setPhase(mode, 'idle');
  }
}

async function runFree(run) {
  const metroOn = $('metroOn').checked, bpm = clampBpm($('bpm').value);
  if (metroOn) run.metro = metronome(bpm, { sound: $('clickSound').checked, onBeat: (acc) => flash('fBeat', acc) });
  setPhase('free', 'sing', metroOn ? `BPM ${bpm}에 맞춰 부르세요. 다 부르면 멈추기를 누르세요.` : '부르세요. 다 부르면 멈추기를 누르세요.');
  const lp = P.fp.size ? P.fp : null;
  if (lp) { lp.start(); lp.el.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }
  const rec = await record(run, { onLevel: lp ? (db, sec) => lp.feed(db, sec) : null });
  const shown = lp ? lp.stop() : null;
  run.metro?.stop(); run.metro = null;
  if (!rec || run.cancelled) return;
  if (rec.x.length < rec.sr * 2) { toast('2초 넘게 불러 주세요.'); return; }
  await analyze('free', rec, 'free', { bpm: metroOn ? bpm : null }, { bpm: metroOn ? bpm : null, lyr: lyrMeta(shown) });
}

async function runDrill(run) {
  const d = P.drill;
  if (d === 'scale' || d === 'stacc') {
    P.rounds = [];
    renderRounds();
    for (;;) {
      const cfg = patternCfg();
      setPhase('drill', 'listen', `${noteName(cfg.start)}부터 들려줄게요. 잘 들어 보세요.`);
      const dur = playNotes(patternNotes(cfg));
      await wait(run, dur * 1000 + 250);
      if (run.cancelled) return;
      setPhase('drill', 'sing', '지금 따라 부르세요!');
      run.metro = metronome(cfg.bpm, { sound: false, onBeat: (acc) => flash('dBeat', acc) });
      const rec = await record(run, { autoStop: { quiet: 1.2 }, maxSec: dur * 2.5 + 5 });
      run.metro.stop(); run.metro = null;
      if (!rec || run.cancelled) return;
      const res = await analyze('drill', rec, 'pattern', { notes: cfg.notes, bpm: cfg.bpm, staccato: cfg.staccato }, { ...cfg, drill: d });
      if (res) { P.rounds.push({ start: cfg.start, total: res.rep.total }); renderRounds(); }
      if (!$('ladder').checked || run.stopLoop || run.cancelled) return;
      const top = Math.max(...cfg.notes) + 1;
      if (top > 84 || cfg.start + 1 > 72) { toast('가장 높은 시작 음까지 올라왔어요. 수고했어요!'); return; }
      $('startNote').value = String(cfg.start + 1);
      saveCfg();
      setPhase('drill', 'next', `반음 올려서 ${noteName(cfg.start + 1)}부터 다시 해요. 그만하려면 버튼을 누르세요.`);
      await wait(run, 2200);
      if (run.cancelled) return;
    }
  }
  if (d === 'long') {
    const t = longTarget();
    if (t != null) {
      setPhase('drill', 'listen', `목표 음 ${noteName(t)}을 들려줄게요.`);
      playTone(t, 1.6);
      await wait(run, 1800);
      if (run.cancelled) return;
    }
    setPhase('drill', 'sing', '“아-” 하고 최대한 길게 내세요. 숨이 다하면 저절로 멈춰요.');
    const rec = await record(run, { autoStop: { quiet: 1.0 }, maxSec: 90 });
    if (!rec || run.cancelled) return;
    const res = await analyze('drill', rec, 'long', { target: t }, { target: t, drill: d });
    if (res && res.rep.extra && res.rep.extra.dur > (P.cfg.longBest || 0)) {
      if (P.cfg.longBest) toast(`최고 기록이에요! ${res.rep.extra.dur.toFixed(1)}초`);
      P.cfg.longBest = res.rep.extra.dur; saveCfg(); renderBest();
    }
    return;
  }
  if (d === 'siren') {
    setPhase('drill', 'sing', '낮은 음에서 높은 음까지 미끄러지듯 올라갔다 내려오세요.');
    const rec = await record(run, { autoStop: { quiet: 1.5 }, maxSec: 40 });
    if (!rec || run.cancelled) return;
    const res = await analyze('drill', rec, 'siren', {}, { drill: d });
    const ex = res?.rep.extra;
    if (ex && (!P.cfg.sirenBest || ex.range > P.cfg.sirenBest.range)) {
      if (P.cfg.sirenBest) toast(`가장 넓은 음역이에요! ${Math.round(ex.range)}반음`);
      P.cfg.sirenBest = { lo: ex.lo, hi: ex.hi, range: ex.range }; saveCfg(); renderBest();
    }
  }
}

async function analyze(mode, rec, kind, opts, meta) {
  setPhase(mode, 'analyze', '분석 중이에요…');
  try {
    const r = await call({ type: 'solo', kind, x: rec.x, sr: rec.sr, opts }, [rec.x.buffer]);
    if (r.rep.error) { toast(r.rep.error, 6000); return null; }
    hideToast();
    const res = { rep: r.rep, x: r.x, kind, meta, drill: meta.drill };
    P.res[mode] = res;
    if (P.mode === mode) render(mode, true);
    return res;
  } catch (e) {
    toast('분석하지 못했어요: ' + e.message);
    return null;
  }
}

async function fromFile(mode, e) {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f || P.run) return;
  let rec;
  try { rec = await fileToMono(f); } catch (err) { toast('이 녹음 파일은 열 수 없어요. M4A, MP3, WAV로 올려 주세요.'); return; }
  toast('분석 중이에요…', 20000);
  if (mode === 'free') {
    const bpm = $('metroOn').checked ? clampBpm($('bpm').value) : null;
    await analyze('free', rec, 'free', { bpm }, { bpm, lyr: lyrMeta(null) });
  } else {
    const d = P.drill;
    if (d === 'scale' || d === 'stacc') { const cfg = patternCfg(); await analyze('drill', rec, 'pattern', { notes: cfg.notes, bpm: cfg.bpm, staccato: cfg.staccato }, { ...cfg, drill: d }); }
    else if (d === 'long') { const t = longTarget(); await analyze('drill', rec, 'long', { target: t }, { target: t, drill: d }); }
    else await analyze('drill', rec, 'siren', {}, { drill: d });
  }
  setPhase(mode, 'idle');
}

// ---------------------------------------------------------------- rendering
function renderRounds() {
  const el = $('rounds');
  el.hidden = P.rounds.length < 1 || !$('ladder').checked;
  el.innerHTML = P.rounds.length ? `<span class="meta">이번 루틴</span>${P.rounds.map((r) => `<span class="rd">${esc(noteName(r.start))} <b>${fmtScore(r.total)}</b></span>`).join('')}` : '';
}
function renderBest() {
  const c = P.cfg, d = P.drill;
  let t = '';
  if (d === 'long' && c.longBest) t = `최고 기록: ${c.longBest.toFixed(1)}초`;
  if (d === 'siren' && c.sirenBest) t = `가장 넓은 음역: ${noteName(c.sirenBest.lo)} ~ ${noteName(c.sirenBest.hi)} (${Math.round(c.sirenBest.range)}반음)`;
  $('dBest').textContent = t;
  $('dBest').hidden = !t;
}
function render(mode, scroll) {
  const res = P.res[mode], box = $(mode === 'free' ? 'fRes' : 'dRes');
  if (!res) { box.hidden = true; box.innerHTML = ''; return; }
  const rep = res.rep;
  const lyr = cardLyrics(res);
  box.hidden = false;
  box.innerHTML = `<h2 class="rh">결과${res.meta?.name ? ` <span class="meta">${esc(res.meta.name)} · ${esc(noteName(res.meta.start))}부터</span>` : ''}</h2>
    <div class="sum"><div class="big"><span>${fmtScore(rep.total)}</span><small>점</small></div>
      <div class="cats wide">${rep.cats.map((c) => `<div class="cat"><span>${esc(c.label)}</span>${bar(c.score)}<b>${fmtScore(c.score)}</b></div>`).join('')}</div></div>
    <ul class="lines">${rep.lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>
    <p class="hint">${esc(rep.hint)}</p>
    ${rep.cards.map((c, i) => `<article class="card" data-i="${i}">
      <header><span class="t">${esc(c.title)}</span><span class="lyric">${esc(lyr?.[i] || c.sub)}</span><span class="score">${fmtScore(c.score)}</span></header>
      <canvas aria-label="${esc(c.title)} 음정 그래프"></canvas>
      ${c.chips ? `<div class="notechips">${c.chips.map((x) => `<span class="nc ${x.cls}">${esc(x.text)}</span>`).join('')}</div>` : ''}
      <div class="mini" style="grid-template-columns:repeat(${c.mini.length},minmax(0,1fr))">${c.mini.map((m) => `<div>${esc(m.label)}<b class="${m.score != null && m.score < 60 ? 'low' : ''}">${fmtScore(m.score)}</b>${bar(m.score)}</div>`).join('')}</div>
      <ul class="fb wide">${c.fb.map((f) => `<li><b>${esc(f.label)}</b><span>${esc(f.text)}</span></li>`).join('')}</ul>
      <div class="row"><button data-act="mine">${ICON.play}내 소리</button>${c.answer ? `<button data-act="answer">${ICON.ear}정답 듣기</button>` : ''}</div>
    </article>`).join('')}`;
  drawAll(mode);
  if (scroll) box.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function drawAll(mode) {
  const res = P.res[mode], box = $(mode === 'free' ? 'fRes' : 'dRes');
  if (!res || box.hidden) return;
  const colors = themeColors();
  box.querySelectorAll('.card').forEach((card) => {
    const c = res.rep.cards[Number(card.dataset.i)];
    drawPitch(card.querySelector('canvas'), c.chart, res.rep.take.midi, colors);
  });
}
function onCardClick(e) {
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const mode = e.currentTarget.id === 'fRes' ? 'free' : 'drill';
  const res = P.res[mode];
  const c = res.rep.cards[Number(btn.closest('.card').dataset.i)];
  if (btn.dataset.act === 'mine') playPCM(res.x, 16000, c.play[0] * FRAME_SEC - 0.1, c.play[1] * FRAME_SEC + 0.25);
  if (btn.dataset.act === 'answer') {
    if (res.kind === 'pattern') playNotes(patternNotes(res.meta));
    else if (res.kind === 'long' && res.meta.target != null) playTone(res.meta.target, 1.8);
  }
}
