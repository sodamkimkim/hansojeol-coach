// Reference building, alignment (DTW) and per-phrase scoring / feedback.
import { analyzeVoice, FRAME_SEC, median, noteName } from './dsp.js';

const isV = (m) => !Number.isNaN(m);
const fold = (x) => x - 12 * Math.round(x / 12);          // octave-folded semitone difference in [-6, 6]
const clamp = (x, a = 0, b = 100) => Math.max(a, Math.min(b, x));
const fr = (sec) => Math.round(sec / FRAME_SEC);

// ---------------------------------------------------------------- reference
export function buildReference(vocal16k) {
  const a = analyzeVoice(vocal16k, { dynRange: 30 });
  const notes = segmentNotes(a.midi);
  const phrases = segmentPhrases(a.midi, notes);
  return { n: a.n, midi: a.midi, rmsDb: a.rmsDb, spr: a.spr, hnr: a.hnr, notes, phrases };
}

export function analyzeTake(x16k) {
  const a = analyzeVoice(x16k, { dynRange: 34 });
  return { n: a.n, midi: a.midi, rmsDb: a.rmsDb, spr: a.spr, hnr: a.hnr };
}

export function segmentNotes(midi) {
  const n = midi.length, raw = [];
  let s = -1, vals = [], dev = 0, devStart = -1;
  const close = (a, b) => { if (b > a) raw.push({ s: a, e: b }); };
  for (let i = 0; i <= n; i++) {
    const m = i < n ? midi[i] : NaN;
    if (!isV(m)) { if (s >= 0) close(s, dev ? devStart : i); if (s >= 0 && dev) close(devStart, i); s = -1; dev = 0; continue; }
    if (s < 0) { s = i; vals = [m]; dev = 0; continue; }
    const cur = median(vals.slice(-10));
    if (Math.abs(m - cur) > 0.8) {
      if (!dev) devStart = i;
      dev++;
      if (dev >= 3) { close(s, devStart); s = devStart; vals = Array.from(midi.slice(devStart, i + 1)); dev = 0; }
    } else {
      if (dev) { for (let k = devStart; k < i; k++) vals.push(midi[k]); dev = 0; }
      vals.push(m);
    }
  }
  // merge notes shorter than 80 ms into an adjacent note
  const out = [];
  for (const nt of raw) {
    const prev = out[out.length - 1];
    if (nt.e - nt.s < 4 && prev && prev.e === nt.s) { prev.e = nt.e; continue; }
    if (prev && prev.e - prev.s < 4 && prev.e === nt.s) { prev.e = nt.e; continue; }
    out.push({ ...nt });
  }
  const notes = out.filter((x) => x.e - x.s >= 4);
  for (const nt of notes) {
    const v = Array.from(midi.slice(nt.s, nt.e)).filter(isV);
    nt.midi = median(v);
    nt.stable = median(v.map((x) => Math.abs(x - nt.midi))) < 0.45;   // unstable = glide / tracking noise
  }
  return notes;
}

export function segmentPhrases(midi, notes) {
  const n = midi.length;
  let segs = [];
  let i = 0;
  while (i < n) {
    if (!isV(midi[i])) { i++; continue; }
    let j = i;
    while (j < n && isV(midi[j])) j++;
    const last = segs[segs.length - 1];
    if (last && i - last.e < fr(0.32)) last.e = j; else segs.push({ s: i, e: j });
    i = j;
  }
  const voicedIn = (sg) => { let c = 0; for (let k = sg.s; k < sg.e; k++) if (isV(midi[k])) c++; return c; };
  segs = segs.filter((sg) => voicedIn(sg) >= fr(0.25));
  // merge phrases shorter than 1 s into the closer neighbour (if that gap is < 1.5 s)
  let changed = true;
  while (changed) {
    changed = false;
    for (let k = 0; k < segs.length; k++) {
      const sg = segs[k];
      if (sg.e - sg.s >= fr(1.0)) continue;
      const gp = k > 0 ? sg.s - segs[k - 1].e : Infinity;
      const gn = k < segs.length - 1 ? segs[k + 1].s - sg.e : Infinity;
      if (Math.min(gp, gn) > fr(1.5)) continue;
      if (gp <= gn) { segs[k - 1].e = sg.e; segs.splice(k, 1); } else { segs[k + 1].s = sg.s; segs.splice(k, 1); }
      changed = true; break;
    }
  }
  // split phrases longer than 10 s at their largest inner gap (middle half preferred)
  const split = (sg) => {
    if (sg.e - sg.s <= fr(10)) return [sg];
    let best = -1, bestLen = 0;
    const a = sg.s + Math.floor((sg.e - sg.s) * 0.2), b = sg.s + Math.floor((sg.e - sg.s) * 0.8);
    let k = a;
    while (k < b) {
      if (isV(midi[k])) { k++; continue; }
      let j = k; while (j < sg.e && !isV(midi[j])) j++;
      if (j - k > bestLen) { bestLen = j - k; best = k; }
      k = j;
    }
    if (best < 0 || bestLen < 3) {
      // no gap: split at a note boundary near the middle
      const mid = (sg.s + sg.e) >> 1;
      let nb = -1, nd = Infinity;
      for (const nt of notes) if (nt.s > sg.s + fr(2) && nt.s < sg.e - fr(2) && Math.abs(nt.s - mid) < nd) { nd = Math.abs(nt.s - mid); nb = nt.s; }
      if (nb < 0) return [sg];
      return [...split({ s: sg.s, e: nb }), ...split({ s: nb, e: sg.e })];
    }
    let e1 = best; while (e1 > sg.s && !isV(midi[e1 - 1])) e1--;
    let s2 = best + bestLen;
    return [...split({ s: sg.s, e: e1 }), ...split({ s: s2, e: sg.e })];
  };
  segs = segs.flatMap(split);
  return segs.map((sg, idx) => {
    const ns = [];
    notes.forEach((nt, k) => { if (nt.s >= sg.s && nt.s < sg.e) ns.push(k); });
    return { id: idx, s: sg.s, e: sg.e, notes: ns, lyric: '' };
  });
}

// ---------------------------------------------------------------- alignment
function coarse(midi, s, e, B) {
  const out = [];
  for (let b = s; b < e; b += B) {
    const v = [];
    for (let k = b; k < Math.min(e, b + B); k++) if (isV(midi[k])) v.push(midi[k]);
    out.push(v.length >= 2 ? median(v) : NaN);
  }
  return Float32Array.from(out);
}

function localCost(u, r, shift) {
  const vu = isV(u), vr = isV(r);
  if (vu && vr) return Math.min(Math.abs(fold(u - r - shift)), 2.5) / 2.5;
  if (vu || vr) return 0.7;
  return 0;
}

// subsequence DTW (free start/end along ref) over a band: for user row i, ref columns [lo[i], hi[i]]
function bandDTW(U, Rf, lo, hi, shift, wantPath, prior) {
  const N = U.length;
  const off = new Int32Array(N + 1);
  for (let i = 0; i < N; i++) off[i + 1] = off[i] + (hi[i] - lo[i] + 1);
  const D = new Float32Array(off[N]);
  const P = wantPath ? new Uint8Array(off[N]) : null;
  const get = (i, j) => (i < 0 || j < lo[i] || j > hi[i]) ? Infinity : D[off[i] + j - lo[i]];
  for (let i = 0; i < N; i++) {
    for (let j = lo[i]; j <= hi[i]; j++) {
      const c = localCost(U[i], Rf[j], shift);
      const pen = (isV(U[i]) || isV(Rf[j])) ? 0.15 : 0;
      let best, dir;
      if (i === 0) { best = prior ? prior.start(j) : 0; dir = 0; }
      else {
        best = get(i - 1, j - 1); dir = 0;
        const v = get(i - 1, j) + pen; if (v < best) { best = v; dir = 1; }
      }
      const h = j > lo[i] ? D[off[i] + j - 1 - lo[i]] + pen : Infinity;
      if (h < best) { best = h; dir = 2; }
      D[off[i] + j - lo[i]] = c + best;
      if (P) P[off[i] + j - lo[i]] = dir;
    }
  }
  let endJ = lo[N - 1], endC = Infinity;
  for (let j = lo[N - 1]; j <= hi[N - 1]; j++) { const v = get(N - 1, j) + (prior ? prior.end(j) : 0); if (v < endC) { endC = v; endJ = j; } }
  if (!wantPath) return { cost: endC };
  const pu = [], pr = [];
  let i = N - 1, j = endJ;
  while (i >= 0) {
    pu.push(i); pr.push(j);
    if (i === 0) break;
    const dir = P[off[i] + j - lo[i]];
    if (dir === 0) { i--; j--; } else if (dir === 1) { i--; } else { j--; }
  }
  pu.reverse(); pr.reverse();
  return { cost: endC, pu, pr };
}

// Aligns a take to ref frames [rangeS, rangeE). selS/selE (optional) is the part the singer chose:
// ties between repeated melodies are broken towards it.
export function align(ref, take, rangeS, rangeE, keyMode = 'free', selS = null, selE = null) {
  // trim user silence
  const um = take.midi;
  let first = -1, last = -1;
  for (let i = 0; i < um.length; i++) if (isV(um[i])) { let j = i; while (j < um.length && isV(um[j])) j++; if (j - i >= 5) { if (first < 0) first = i; last = j; } i = j; }
  if (first < 0) return null;
  const uS = Math.max(0, first - 10), uE = Math.min(um.length, last + 10);
  const rS = Math.max(0, rangeS), rE = Math.min(ref.n, rangeE);

  // coarse pass (100 ms blocks), try all 12 key shifts
  const B = 5;
  const mkPrior = (scale) => selS == null ? null : {
    start: (j) => 0.004 * scale * Math.abs(rS + j * scale - selS),
    end: (j) => 0.004 * scale * Math.abs(rS + j * scale - selE),
  };
  const Uc = coarse(um, uS, uE, B), Rc = coarse(ref.midi, rS, rE, B);
  const Nc = Uc.length, Mc = Rc.length;
  const loC = new Int32Array(Nc).fill(0), hiC = new Int32Array(Nc).fill(Mc - 1);
  let shifts = keyMode === 'free' ? [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] : [0];
  let bestS = 0, bestCost = Infinity;
  if (shifts.length > 1) {
    for (const s of shifts) { const { cost } = bandDTW(Uc, Rc, loC, hiC, s, false, mkPrior(B)); if (cost < bestCost) { bestCost = cost; bestS = s; } }
  }
  const cp = bandDTW(Uc, Rc, loC, hiC, bestS, true, mkPrior(B));
  // fractional key offset from coarse path
  const dev = [];
  for (let k = 0; k < cp.pu.length; k++) { const u = Uc[cp.pu[k]], r = Rc[cp.pr[k]]; if (isV(u) && isV(r)) { const d = fold(u - r - bestS); if (Math.abs(d) < 1) dev.push(d); } }
  let shift = bestS + (dev.length ? median(dev) : 0);
  if (keyMode !== 'free') shift = 0;

  // fine pass (20 ms) in a band around the coarse path
  const U = um.slice(uS, uE), Rf = ref.midi.slice(rS, rE);
  const N = U.length, M = Rf.length, R = 20;
  const lo = new Int32Array(N).fill(M), hi = new Int32Array(N).fill(-1);
  for (let k = 0; k < cp.pu.length; k++) {
    for (let i = cp.pu[k] * B; i < Math.min(N, cp.pu[k] * B + B); i++) {
      lo[i] = Math.min(lo[i], Math.max(0, cp.pr[k] * B - R));
      hi[i] = Math.max(hi[i], Math.min(M - 1, cp.pr[k] * B + B - 1 + R));
    }
  }
  for (let i = 1; i < N; i++) { if (hi[i] < 0) { lo[i] = lo[i - 1]; hi[i] = hi[i - 1]; } lo[i] = Math.max(lo[i], lo[i - 1]); hi[i] = Math.max(hi[i], hi[i - 1]); }
  for (let i = 0; i < N; i++) if (lo[i] > hi[i]) lo[i] = hi[i];
  const fp = bandDTW(U, Rf, lo, hi, shift, true, mkPrior(1));
  const pu = Int32Array.from(fp.pu, (v) => v + uS), pr = Int32Array.from(fp.pr, (v) => v + rS);

  // final key offset (pitch class) + octave from the fine path
  const d2 = [], d3 = [];
  for (let k = 0; k < pu.length; k++) {
    const u = um[pu[k]], r = ref.midi[pr[k]];
    if (isV(u) && isV(r)) { const d = fold(u - r - Math.round(shift)); if (Math.abs(d) < 1) d2.push(d); d3.push(u - r); }
  }
  const keyPC = fold(Math.round(shift) + (d2.length ? median(d2) : 0));   // what the user actually sang, [-6,6]
  const scoreShift = keyMode === 'free' ? keyPC : 0;
  const octave = d3.length ? Math.round((median(d3) - scoreShift) / 12) : 0;
  return { pu, pr, keyPC, octave, off: scoreShift + 12 * octave, keyMode, uS, uE };
}

// ---------------------------------------------------------------- scoring
function rangeMaps(al, nRef, nUser) {
  const firstU = new Int32Array(nRef).fill(-1), lastU = new Int32Array(nRef).fill(-1), refOf = new Int32Array(nUser).fill(-1);
  for (let k = 0; k < al.pu.length; k++) {
    const i = al.pu[k], j = al.pr[k];
    if (firstU[j] < 0) firstU[j] = i;
    lastU[j] = i;
    if (refOf[i] < 0) refOf[i] = j;
  }
  return { firstU, lastU, refOf };
}

const WEIGHTS = { pitch: 0.35, rhythm: 0.2, tempo: 0.15, breath: 0.15, tone: 0.15 };
export const CATS = [
  ['pitch', '음정'], ['rhythm', '리듬'], ['tempo', '박자'], ['breath', '호흡'], ['tone', '공명']
];

export function evaluate(ref, take, al, phraseIds) {
  const { firstU, lastU, refOf } = rangeMaps(al, ref.n, take.n);
  const um = take.midi, off = al.off;
  const pathMin = al.pr[0], pathMax = al.pr[al.pr.length - 1];
  const results = [];
  for (const pid of phraseIds) {
    const p = ref.phrases[pid];
    let cov = 0;
    for (let j = p.s; j < p.e; j++) if (firstU[j] >= 0) cov++;
    if (cov < 0.6 * (p.e - p.s) || p.e <= pathMin || p.s >= pathMax) { results.push({ pid, sung: false }); continue; }
    let js = p.s; while (js < p.e && firstU[js] < 0) js++;
    let je = p.e - 1; while (je > js && lastU[je] < 0) je--;
    const us = firstU[js], ue = lastU[je] + 1;
    // melody check: share of the reference's voiced frames matched within a semitone
    let rv = 0, ok = 0;
    for (let k = 0; k < al.pu.length; k++) {
      const j = al.pr[k];
      if (j < p.s || j >= p.e || !isV(ref.midi[j])) continue;
      rv++;
      const u = um[al.pu[k]];
      if (isV(u) && Math.abs(fold(u - al.off - ref.midi[j])) < 1) ok++;
    }
    const ratio = (ue - us) / Math.max(1, je + 1 - js);
    if ((rv && ok / rv < 0.3) || ratio > 1.9 || ratio < 0.5) { results.push({ pid, sung: false, mismatch: true }); continue; }
    results.push({ pid, sung: true, us, ue, ratio });
  }
  const sung = results.filter((r) => r.sung);
  const gRatio = sung.length ? median(sung.map((r) => r.ratio)) : 1;

  for (const res of results) {
    if (!res.sung) continue;
    const p = ref.phrases[res.pid];
    const fb = { pitch: [], rhythm: [], tempo: [], breath: [], tone: [] };
    // ---- notes
    const noteRes = [];
    p.notes.forEach((ni, k) => {
      const nt = ref.notes[ni];
      let a = Infinity, b = -1;
      for (let j = nt.s; j < nt.e; j++) if (firstU[j] >= 0) { a = Math.min(a, firstU[j]); b = Math.max(b, lastU[j]); }
      if (b < 0) { noteRes.push({ k, nt, missing: true }); return; }
      const errs = [];
      let voiced = 0;
      const len = b - a + 1, ia = a + Math.floor(len * 0.2), ib = b - Math.floor(len * 0.2);
      for (let i = a; i <= b; i++) if (isV(um[i])) { voiced++; if (i >= ia && i <= ib) errs.push(fold(um[i] - off - nt.midi)); }
      if (voiced < Math.max(2, 0.3 * len) || !errs.length) { noteRes.push({ k, nt, a, b, missing: true }); return; }
      noteRes.push({ k, nt, a, b, err: 100 * median(errs), dur: (nt.e - nt.s) * (nt.stable ? 1 : 0.4), voiced });
    });
    const present = noteRes.filter((r) => !r.missing);
    const missing = noteRes.filter((r) => r.missing && r.nt.e - r.nt.s >= 8);
    const wsum = present.reduce((s, r) => s + r.dur, 0) || 1;
    const mae = present.reduce((s, r) => s + Math.abs(r.err) * r.dur, 0) / wsum;
    const bias = present.length ? median(present.map((r) => r.err)) : 0;
    let sPitch = clamp(100 - 0.9 * Math.max(0, mae - 15) - Math.min(30, 6 * missing.length));
    const lyr = syllables(p.lyric);
    const label = (k) => {
      const nOrd = `${k + 1}번째 음`;
      if (lyr.length && Math.abs(lyr.length - p.notes.length) <= Math.max(1, 0.25 * p.notes.length)) {
        const idx = Math.min(lyr.length - 1, Math.round(k * lyr.length / p.notes.length));
        return `${nOrd}(‘${lyr[idx]}’)`;
      }
      return nOrd;
    };
    if (present.length) {
      if (Math.abs(bias) >= 25) fb.pitch.push(`전체적으로 ${Math.round(Math.abs(bias))}센트 ${bias < 0 ? '낮게' : '높게'} 불렀어요.`);
      const b0 = Math.abs(bias) >= 25 ? bias : 0;
      // a reference recorded through a speaker (마이크로 원곡 듣기) gets short notes wrong more often: only call out longer ones
      const minLen = ref.src === 'mic' ? 15 : 10;
      const cand = present.filter((r) => r.nt.stable && r.nt.e - r.nt.s >= minLen);
      const worst = cand.length ? cand.reduce((w, r) => (Math.abs(r.err - b0) > Math.abs(w.err - b0) ? r : w), cand[0]) : null;
      const rel = worst ? worst.err - b0 : 0;
      if (worst && Math.abs(worst.err) >= 40 && Math.abs(rel) >= 30) {
        fb.pitch.push(`${label(worst.k)} ${noteName(worst.nt.midi + off)}이(가) ${Math.round(Math.abs(worst.err))}센트 ${worst.err < 0 ? '낮아요' : '높아요'}.`);
        // one clearly wrong note must show in the score too, not only in the text
        sPitch = Math.min(sPitch, clamp(100 - 0.5 * (Math.abs(rel) - 15)));
      }
      if (!fb.pitch.length) fb.pitch.push(mae < 25 ? '음정이 정확해요.' : '음정이 대체로 맞아요.');
    }
    if (missing.length) fb.pitch.push(`${missing.length}개 음이 거의 안 들렸어요.`);

    // ---- tempo (duration vs original, and vs the singer's own pace)
    const rel = res.ratio / gRatio;
    const dRel = Math.abs(Math.log(rel)), dAbs = Math.abs(Math.log(res.ratio));
    const sTempo = clamp(100 - 220 * Math.max(0, dRel - 0.04) - 60 * Math.max(0, dAbs - 0.12));
    const pct = Math.round((res.ratio - 1) * 100);
    const gPct = Math.round((gRatio - 1) * 100);
    if (dRel > 0.08) fb.tempo.push(`${rel < 1 ? '다른 소절보다 급해졌어요' : '다른 소절보다 늘어졌어요'} (원곡 대비 ${Math.abs(pct)}% ${pct > 0 ? '느림' : '빠름'}).`);
    else if (Math.abs(pct) >= 6 && Math.abs(gPct) < 5) fb.tempo.push(`원곡보다 ${Math.abs(pct)}% ${pct > 0 ? '느리게' : '빠르게'} 불렀어요.`);
    if (!fb.tempo.length) fb.tempo.push(Math.abs(pct) < 6 ? '빠르기가 원곡과 비슷해요.' : '자기 빠르기를 고르게 지켰어요.');

    // ---- rhythm: note onsets vs. linear time-scaling of the phrase
    const devs = [];
    for (const r of present) {
      if (r.k === 0) continue;
      const uOn = firstU[r.nt.s];
      if (uOn < 0) continue;
      const expected = res.us + (r.nt.s - p.s) * res.ratio;
      devs.push({ r, ms: (uOn - expected) * FRAME_SEC * 1000 / res.ratio });
    }
    const mad = devs.length ? devs.reduce((s, d) => s + Math.abs(d.ms), 0) / devs.length : 0;
    const w = devs.length ? devs.reduce((x, d) => (Math.abs(d.ms) > Math.abs(x.ms) ? d : x), devs[0]) : null;
    const sRhythm = clamp(100 - 0.35 * Math.max(0, mad - 40) - (w ? 0.12 * Math.max(0, Math.abs(w.ms) - 100) : 0));
    if (w) {
      if (Math.abs(w.ms) >= 120) fb.rhythm.push(`${label(w.r.k)}이(가) ${(Math.abs(w.ms) / 1000).toFixed(2)}초 ${w.ms > 0 ? '늦게' : '일찍'} 들어갔어요.`);
    }
    if (!fb.rhythm.length) fb.rhythm.push(mad < 60 ? '음 길이와 타이밍이 원곡과 잘 맞아요.' : '타이밍이 약간 흔들려요.');

    // ---- breath
    let sBreath = 100;
    const breaks = [];
    for (let i = res.us + 3; i < res.ue - 3;) {
      if (isV(um[i])) { i++; continue; }
      let j = i; while (j < res.ue && !isV(um[j])) j++;
      if (j - i >= fr(0.26) && j < res.ue - 2) {
        let rv = 0, rc = 0;
        for (let k = i; k < j; k++) { const rj = refOf[k]; if (rj >= 0) { rc++; if (isV(ref.midi[rj])) rv++; } }
        const rGap = refOf[j] >= 0 && refOf[i] >= 0 ? refOf[j] - refOf[i] : 99;
        if ((rc && rv / rc >= 0.5) || rGap < fr(0.15)) breaks.push(i);
      }
      i = j;
    }
    if (breaks.length) {
      sBreath -= 18 * breaks.length;
      fb.breath.push(`원곡은 이어 부르는 곳에서 ${breaks.length}번 끊겼어요 (중간에 숨).`);
    }
    // ending: from the last note lasting >= 0.25 s (among the last 3) to the phrase end
    let endK = -1;
    for (let k = noteRes.length - 1; k >= Math.max(0, noteRes.length - 3); k--) if (noteRes[k].nt.e - noteRes[k].nt.s >= fr(0.25)) { endK = k; break; }
    const es = endK >= 0 ? noteRes[endK].nt.s : -1;
    const ua = es >= 0 ? firstU[es] : -1;
    if (ua >= 0) {
      let refV = 0; for (let j = es; j < p.e; j++) if (isV(ref.midi[j])) refV++;
      let userV = 0, lastV = ua;
      for (let i = ua; i < Math.min(take.n, res.ue + fr(0.3)); i++) { if (isV(um[i])) { userV++; lastV = i; } else if (i >= res.ue && i - lastV > 3) break; }
      const expected = refV * gRatio;
      if (refV >= fr(0.3) && userV < 0.65 * expected) {
        sBreath -= 15;
        fb.breath.push(`끝음을 원곡보다 ${(((expected - userV) * FRAME_SEC) / gRatio).toFixed(1)}초 일찍 끊었어요 (숨 부족?).`);
      }
      const ue2 = Math.max(ua + 3, Math.min(lastV + 1, res.ue));
      const t3 = (a, b, arr) => { const L = b - a, t = Math.max(1, Math.floor(L / 3)); return [median(Array.from(arr.slice(a, a + t))), median(Array.from(arr.slice(b - t, b)))]; };
      if (ue2 - ua >= 9 && p.e - es >= 9) {
        const [u1, u3] = t3(ua, ue2, take.rmsDb), [r1, r3] = t3(es, p.e, ref.rmsDb);
        if ((u1 - u3) - (r1 - r3) > 8) { sBreath -= 10; fb.breath.push('끝음에서 소리가 원곡보다 빨리 약해져요 (숨 지지 부족).'); }
      }
      const errs = [];
      for (let i = ua; i < ue2; i++) { const rj = refOf[i]; if (rj >= 0 && isV(um[i]) && isV(ref.midi[rj])) errs.push(fold(um[i] - off - ref.midi[rj])); }
      if (errs.length >= 12) {
        const t = Math.floor(errs.length / 3);
        const sag = median(errs.slice(-t)) - median(errs.slice(0, 2 * t));
        if (sag < -0.35) { sBreath -= 10; fb.breath.push(`끝음 음정이 ${Math.round(-sag * 100)}센트 처져요.`); }
      }
    }
    sBreath = clamp(sBreath);
    if (!fb.breath.length) fb.breath.push('숨 위치와 끝음 유지가 좋아요.');

    // ---- tone / resonance (reference only: mic and room matter)
    const uS2 = [], rS2 = [], uH = [], rH = [];
    for (let k = 0; k < al.pu.length; k++) {
      const i = al.pu[k], j = al.pr[k];
      if (j < p.s || j >= p.e || !isV(um[i]) || !isV(ref.midi[j])) continue;
      uS2.push(take.spr[i]); rS2.push(ref.spr[j]); uH.push(take.hnr[i]); rH.push(ref.hnr[j]);
    }
    let sTone = 70;
    let dSpr = 0, dHnr = 0;
    if (uS2.length >= 10) {
      dSpr = median(uS2) - median(rS2); dHnr = median(uH) - median(rH);
      sTone = clamp(100 - 5 * Math.min(12, Math.max(0, -dSpr - 3)) - 4 * Math.min(10, Math.max(0, -dHnr - 3)));
      if (dSpr < -5) fb.tone.push(`2~4kHz 울림이 원곡보다 ${Math.round(-dSpr)}dB 약해요 (소리가 얇거나 먹힌 느낌).`);
      if (dHnr < -4) fb.tone.push('숨이 섞인 소리예요 (원곡보다 덜 선명함).');
      if (!fb.tone.length) fb.tone.push('울림과 선명도가 원곡과 비슷해요.');
    } else fb.tone.push('판단할 만큼 소리가 길지 않았어요.');

    const scores = { pitch: Math.round(sPitch), rhythm: Math.round(sRhythm), tempo: Math.round(sTempo), breath: Math.round(sBreath), tone: Math.round(sTone) };
    const total = Math.round(Object.entries(WEIGHTS).reduce((s, [k, w]) => s + w * scores[k], 0));
    Object.assign(res, { scores, total, fb, bias, mae, notes: noteRes, dSpr, dHnr });
  }

  // ---- summary
  const done = results.filter((r) => r.sung);
  const summary = { sungCount: done.length, total: done.length ? Math.round(done.reduce((s, r) => s + r.total, 0) / done.length) : 0, lines: [] };
  for (const [k] of CATS) summary[k] = done.length ? Math.round(done.reduce((s, r) => s + r.scores[k], 0) / done.length) : 0;
  if (!done.length) {
    summary.lines.push('고른 구간과 맞는 노래를 찾지 못했어요. 구간을 확인하고 원곡 멜로디대로 다시 불러 보세요.');
    return { phrases: results, summary, gRatio };
  }
  const kp = Math.round(al.keyPC * 10) / 10;
  const octTxt = al.octave === 0 ? '' : ` (${Math.abs(al.octave)}옥타브 ${al.octave < 0 ? '아래' : '위'})`;
  if (al.keyMode === 'free') {
    if (Math.abs(kp) < 0.3) summary.lines.push(`원곡 키 그대로 불렀어요${octTxt}.`);
    else summary.lines.push(`원곡보다 ${Math.abs(Math.round(kp))}반음 ${kp < 0 ? '낮은' : '높은'} 키로 불렀어요${octTxt}. 키는 감점하지 않았어요.`);
  } else if (Math.abs(kp) >= 0.3) {
    summary.lines.push(`원곡 키보다 약 ${Math.abs(kp).toFixed(1)}반음 ${kp < 0 ? '낮게' : '높게'} 불렀어요${octTxt}. 원곡 키 기준이라 음정 점수에 반영됐어요.`);
  } else summary.lines.push(`원곡 키에 맞게 불렀어요${octTxt}.`);
  const pct = Math.round((gRatio - 1) * 100);
  if (Math.abs(pct) >= 5) summary.lines.push(`전체적으로 원곡보다 ${Math.abs(pct)}% ${pct > 0 ? '느리게' : '빠르게'} 불렀어요.`);
  if (done.length >= 3) {
    // drift: least-squares slope of phrase pitch bias over time
    const xs = done.map((r) => ref.phrases[r.pid].s * FRAME_SEC), ys = done.map((r) => r.bias);
    const mx = xs.reduce((a, b) => a + b) / xs.length, my = ys.reduce((a, b) => a + b) / ys.length;
    let num = 0, den = 0;
    xs.forEach((x, i) => { num += (x - mx) * (ys[i] - my); den += (x - mx) ** 2; });
    const drift = den ? (num / den) * (xs[xs.length - 1] - xs[0]) : 0;
    summary.drift = drift;
    if (Math.abs(drift) >= 30) summary.lines.push(`뒤로 갈수록 음이 ${Math.round(Math.abs(drift))}센트 ${drift < 0 ? '내려갔어요 (무반주에서 흔해요. 긴 음 뒤에 음정을 다시 잡아 보세요)' : '올라갔어요'}.`);
  }
  if (summary.pitch < 50) summary.lines.push('원곡 멜로디와 많이 달라요. 고른 구간이 맞는지 원곡 목소리를 들어 확인해 보세요.');
  if (done.length >= 2) {
    const worst = done.reduce((w, r) => (r.total < w.total ? r : w), done[0]);
    summary.worst = worst.pid;
  }
  return { phrases: results, summary, gRatio };
}

// Full scoring of a take for the chosen phrases [from, to]. Phrases sung outside the choice are scored too.
export function scoreTake(ref, take, from, to, keyMode) {
  const P = ref.phrases;
  const selS = P[from].s, selE = P[to].e;
  let f = -1, l = -1;
  for (let i = 0; i < take.n; i++) if (isV(take.midi[i])) { if (f < 0) f = i; l = i; }
  if (f < 0) return null;
  // the take is much longer than the chosen span: search the whole song
  const pad = fr(10);
  let rS = selS - pad, rE = selE + pad;
  if (l - f > 1.5 * (selE - selS) + fr(4)) { rS = 0; rE = ref.n; }
  const al = align(ref, take, rS, rE, keyMode, selS, selE);
  if (!al) return null;
  const lo = al.pr[0], hi = al.pr[al.pr.length - 1];
  const ids = [];
  P.forEach((p, i) => { if ((i >= from && i <= to) || (p.e > lo && p.s < hi)) ids.push(i); });
  const ev = evaluate(ref, take, al, ids);
  ev.phrases = ev.phrases.filter((r) => r.sung || (r.pid >= from && r.pid <= to));
  return { al, ev };
}

// ---------------------------------------------------------------- lyrics
export function syllables(text) {
  if (!text) return [];
  const out = [];
  for (const w of text.split(/\s+/)) {
    if (!w) continue;
    const hangul = w.match(/[\uac00-\ud7a3]/g);
    if (hangul) { out.push(...hangul); continue; }
    const groups = w.toLowerCase().match(/[aeiouy]+/g);
    const c = groups ? Math.max(1, groups.length - (/[^aeiou]e$/.test(w.toLowerCase()) && groups.length > 1 ? 1 : 0)) : (/[0-9a-z]/i.test(w) ? 1 : 0);
    for (let i = 0; i < c; i++) out.push(i === 0 ? w : '');
  }
  return out.filter((s) => s !== '' || true);
}

// Pasted lyrics as singable lines: blank lines and section marks like [후렴] or (Chorus) dropped.
export function lyricLines(text) {
  return (text || '').split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !/^\[.*\]$/.test(s) && !/^\(.*\)$/.test(s));
}

// Distribute pasted lyric lines over phrases by matching syllable counts to note counts.
export function distributeLyrics(text, phrases) {
  const lines = Array.isArray(text) ? text : lyricLines(text);
  const K = lines.length, P = phrases.length;
  if (!K || !P) return phrases.map(() => '');
  const sy = lines.map((l) => Math.max(1, syllables(l).length));
  const nc = phrases.map((p) => Math.max(1, p.notes.length));
  const fit = (a, b) => Math.abs(Math.log((a + 1) / (b + 1)));
  const INF = 1e9;
  const D = Array.from({ length: K + 1 }, () => new Float64Array(P + 1).fill(INF));
  const back = Array.from({ length: K + 1 }, () => new Array(P + 1).fill(null));
  D[0][0] = 0;
  for (let k = 0; k <= K; k++) for (let p = 0; p <= P; p++) {
    const cur = D[k][p];
    if (cur >= INF) continue;
    const relax = (k2, p2, c, op) => { if (k2 <= K && p2 <= P && cur + c < D[k2][p2]) { D[k2][p2] = cur + c; back[k2][p2] = { k, p, op }; } };
    let s = 0;
    for (let a = 1; a <= 3 && k + a <= K; a++) { s += sy[k + a - 1]; if (p < P) relax(k + a, p + 1, fit(s, nc[p]) + 0.25 * (a - 1), { t: 'lines', a }); }
    let c = 0;
    for (let b = 1; b <= 3 && p + b <= P; b++) { c += nc[p + b - 1]; if (b >= 2 && k < K) relax(k + 1, p + b, fit(sy[k], c) + 0.3 * (b - 1), { t: 'split', b }); }
    if (p < P) relax(k, p + 1, 1.0, { t: 'skipP' });
    if (k < K) relax(k + 1, p, 1.2, { t: 'skipL' });
  }
  const out = phrases.map(() => '');
  let k = K, p = P;
  while (k > 0 || p > 0) {
    const b = back[k][p];
    if (!b) break;
    if (b.op.t === 'lines') out[b.p] = lines.slice(b.k, b.k + b.op.a).join(' / ');
    else if (b.op.t === 'split') {
      const words = lines[b.k].split(/\s+/);
      const counts = []; for (let q = 0; q < b.op.b; q++) counts.push(nc[b.p + q]);
      const tot = counts.reduce((x, y) => x + y, 0);
      let wi = 0, acc = 0;
      for (let q = 0; q < b.op.b; q++) {
        acc += counts[q];
        const until = q === b.op.b - 1 ? words.length : Math.max(wi + 1, Math.round(words.length * acc / tot));
        out[b.p + q] = words.slice(wi, until).join(' ');
        wi = until;
      }
    }
    k = b.k; p = b.p;
  }
  return out;
}
