// Analysis without an original recording: free a cappella singing, and drills where the app
// plays the answer (scale patterns, staccato, long tone, siren). Returns ready-to-render reports.
import { analyzeVoice, FRAME_SEC, median, noteName } from './dsp.js';
import { segmentNotes, segmentPhrases, align } from './analysis.js';

const isV = (m) => !Number.isNaN(m);
const clamp = (x, a = 0, b = 100) => Math.max(a, Math.min(b, x));
const fold = (x) => x - 12 * Math.round(x / 12);           // semitones, nearest octave
const wrapC = (c) => c - 100 * Math.round(c / 100);        // cents, nearest semitone
const fr = (sec) => Math.round(sec / FRAME_SEC);
const r0 = (x) => Math.round(x);
const r1 = (x) => Math.round(x * 10) / 10;
const sgnTxt = (c) => { const v = r0(c); return `${v > 0 ? '+' : v < 0 ? '−' : '±'}${Math.abs(v)}`; };

function pctl(arr, p) {
  if (!arr.length) return NaN;
  const s = Array.from(arr).sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))];
}
function wmean(vals, ws) { let s = 0, w = 0; vals.forEach((v, i) => { s += v * ws[i]; w += ws[i]; }); return w ? s / w : NaN; }
// circular mean of values with the given period (cents: 100, grid phase: 100 = one grid step)
function circ(vals, ws, period) {
  let c = 0, s = 0, W = 0;
  vals.forEach((v, i) => { const w = ws ? ws[i] : 1, a = (2 * Math.PI * v) / period; c += w * Math.cos(a); s += w * Math.sin(a); W += w; });
  if (!W) return { mean: 0, R: 0 };
  return { mean: (Math.atan2(s, c) * period) / (2 * Math.PI), R: Math.hypot(c, s) / W };
}
function linfit(t, v) {
  const n = v.length, mt = t.reduce((a, b) => a + b, 0) / n, mv = v.reduce((a, b) => a + b, 0) / n;
  let num = 0, den = 0;
  for (let k = 0; k < n; k++) { num += (t[k] - mt) * (v[k] - mv); den += (t[k] - mt) ** 2; }
  const b = den ? num / den : 0;
  return { b, at: (x) => mv + b * (x - mt) };
}
function weighted(scores, W) {
  let s = 0, w = 0;
  for (const k in W) if (scores[k] != null) { s += W[k] * scores[k]; w += W[k]; }
  return w ? Math.round(s / w) : null;
}
const cat = (k, label, score) => ({ k, label, score: score == null ? null : Math.round(score) });

// ---------------------------------------------------------------- shared measurements
// Held-note behaviour: wobble after removing the linear trend, vibrato, and the trend itself (cents).
export function heldNote(midi, s, e) {
  const len = e - s, a = s + Math.floor(0.2 * len), b = e - Math.floor(0.1 * len);
  const t = [], v = [];
  for (let i = a; i < b; i++) if (isV(midi[i])) { t.push(i); v.push(midi[i]); }
  if (v.length < 12) return null;
  const lf = linfit(t, v);
  const res = v.map((x, k) => x - lf.at(t[k]));
  const n = v.length, e0 = res.reduce((x, y) => x + y * y, 0);
  const sd = Math.sqrt(e0 / n) * 100;
  let vib = null;
  if (e0 > 0 && n >= 20) {
    let best = 0, bl = 0;
    for (let L = 5; L <= 13; L++) {
      let c = 0;
      for (let k = 0; k + L < n; k++) c += res[k] * res[k + L];
      c /= (e0 * (n - L)) / n;
      if (c > best) { best = c; bl = L; }
    }
    const ext = Math.SQRT2 * sd;
    if (best >= 0.4 && bl >= 6 && bl <= 12 && ext >= 15 && ext <= 160 && n >= 2.5 * bl) vib = { rate: 1 / (bl * FRAME_SEC), ext };
  }
  return { sd, vib, drift: lf.b * (t[n - 1] - t[0]) * 100, n };
}

function toneStats(a, s, e) {
  const sp = [], hn = [];
  for (let i = Math.max(2, s); i < Math.min(a.n - 2, e); i++) {
    if (isV(a.midi[i]) && isV(a.midi[i - 2]) && isV(a.midi[i + 2])) { sp.push(a.spr[i]); hn.push(a.hnr[i]); }
  }
  if (sp.length < 10) return null;
  return { spr: median(sp), hnr: median(hn), n: sp.length };
}
// Singing power ratio (2-4 kHz peak vs 0-2 kHz peak) and harmonics-to-noise. Mic and room matter a lot.
const SPR_LO = -34, SPR_HI = -16, HNR_LO = 6, HNR_HI = 16;
function toneScore(t) {
  if (!t) return null;
  const a = clamp(40 + (60 * (t.spr - SPR_LO)) / (SPR_HI - SPR_LO));
  const b = clamp(40 + (60 * (t.hnr - HNR_LO)) / (HNR_HI - HNR_LO));
  return 0.5 * a + 0.5 * b;
}
function toneText(t) {
  if (!t) return ['소리가 짧아서 판단하지 않았어요.'];
  const out = [];
  if (t.spr < SPR_LO + 6) out.push('2~4kHz 울림이 약해요 (소리가 먹히거나 얇게 들려요).');
  else if (t.spr > SPR_HI - 2) out.push('2~4kHz 울림이 또렷해요.');
  if (t.hnr < HNR_LO + 4) out.push('숨이 많이 섞인 소리예요.');
  else if (t.hnr > HNR_HI - 1) out.push('소리가 선명해요.');
  if (!out.length) out.push('울림과 선명도가 보통이에요.');
  return out;
}
// high vs low register comparison over voiced frames
function registerText(a) {
  const fr2 = [];
  for (let i = 2; i < a.n - 2; i++) if (isV(a.midi[i]) && isV(a.midi[i - 2]) && isV(a.midi[i + 2])) fr2.push(i);
  if (fr2.length < 150) return null;
  const lo = pctl(fr2.map((i) => a.midi[i]), 0.25), hi = pctl(fr2.map((i) => a.midi[i]), 0.75);
  if (hi - lo < 4) return null;
  const top = fr2.filter((i) => a.midi[i] >= hi), bot = fr2.filter((i) => a.midi[i] <= lo);
  const dH = median(top.map((i) => a.hnr[i])) - median(bot.map((i) => a.hnr[i]));
  if (dH < -4) return '높은 음에서 숨이 새거나 소리가 거칠어져요.';
  return null;
}

// Attacks that start below the note and slide up (scooping).
function scoops(midi, notes) {
  let attacks = 0, count = 0;
  notes.forEach((n, k) => {
    if (n.s < 3 || isV(midi[n.s - 1]) || isV(midi[n.s - 2]) || isV(midi[n.s - 3])) return;
    if (n.len < 6) {          // a short fragment leading straight into the real note
      const nx = notes[k + 1];
      if (!nx || nx.s > n.e + 1 || nx.len < 12) return;
      attacks++;
      if (nx.m - n.m >= 0.5 && nx.m - n.m <= 3) count++;
      return;
    }
    if (n.len < 12) return;
    attacks++;
    const early = [];
    for (let i = n.s; i < n.s + 3; i++) if (isV(midi[i])) early.push(midi[i]);
    if (early.length && median(early) < n.m - 0.5) count++;
  });
  return { attacks, count };
}

function refineNotes(midi, notes) {
  for (const n of notes) {
    n.len = n.e - n.s;
    const ia = n.s + Math.floor(0.2 * n.len), ib = n.e - Math.floor(0.15 * n.len);
    const v = [];
    for (let i = ia; i < ib; i++) if (isV(midi[i])) v.push(midi[i]);
    n.m = v.length >= 3 ? median(v) : n.midi;
    n.t = ((n.s + n.e) / 2) * FRAME_SEC;
  }
  return notes;
}

// ---------------------------------------------------------------- free singing
const FREE_W = { pitch: 0.35, steady: 0.15, rhythm: 0.2, breath: 0.15, tone: 0.15 };
const FREE_L = { pitch: '음정', steady: '안정감', rhythm: '박자', breath: '호흡', tone: '공명' };
export const pitchScore = (mae) => clamp(100 - 3.2 * Math.max(0, mae - 12));
export const steadyScore = (sd) => clamp(100 - 2.5 * Math.max(0, sd - 14));

// Rhythm against a metronome: onsets vs an 8th or 16th grid. Latency is unknown, so the overall
// offset is fitted and only consistency (and per-phrase rushing/dragging) is judged.
function rhythmOf(notes, bpm) {
  const on = notes.filter((n) => n.len >= 4);
  if (on.length < 6 || !bpm) return null;
  const beat = 60 / bpm, T = (n) => (n.s + 0.5) * FRAME_SEC;
  const ph = (g) => on.map((n) => ((T(n) / g) % 1) * 100);
  const r8 = circ(ph(beat / 2), null, 100), r16 = circ(ph(beat / 4), null, 100);
  // where the beat sits: from the 8th grid unless the singing clearly lives on 16ths
  let g = beat / 2, R = r8;
  if (beat / 4 >= 0.1 && r8.R < 0.8 * Math.pow(r16.R, 0.25)) { g = beat / 4; R = r16; }
  const off = (R.mean / 100) * g;
  // each note is then judged against the nearest 16th, so syncopation is not marked as an error
  const fine = beat / 4 >= 0.1 ? beat / 4 : beat / 2;
  on.forEach((n) => { const u = (T(n) - off) / fine; n.dms = (u - Math.round(u)) * fine * 1000; });
  const mad = on.reduce((s, n) => s + Math.abs(n.dms), 0) / on.length;
  return { g: fine, grid: fine === beat / 4 ? 16 : 8, mad, on };
}
const rhythmScore = (mad, g) => clamp(100 - (100 * Math.max(0, mad - 22)) / Math.max(10, g * 250 - 22));

export function analyzeFree(x, opts = {}) {
  const a = analyzeVoice(x, { dynRange: 34 });
  const midi = a.midi;
  const notes = refineNotes(midi, segmentNotes(midi));
  const phrases = segmentPhrases(midi, notes);
  if (!phrases.length || notes.length < 3) return { error: '노래 소리가 거의 안 들렸어요. 마이크 가까이에서 조금 더 길게 불러 보세요.' };

  // tuning: each sung note's offset from the nearest semitone, against a slowly moving reference
  const cand = notes.filter((n) => n.len >= 8 && n.stable);
  cand.forEach((n) => { n.dev = 100 * (n.m - Math.round(n.m)); n.w = Math.min(n.len, 50); });
  const G = circ(cand.map((n) => n.dev), cand.map((n) => n.w), 100);
  const SIG = 6;
  for (const n of cand) {
    const vs = [], ws = [];
    for (const o of cand) {
      if (o === n) continue;
      const w = o.w * Math.exp(-((o.t - n.t) ** 2) / (2 * SIG * SIG));
      if (w > 0.05) { vs.push(o.dev); ws.push(w); }
    }
    n.ref = ws.reduce((s, w) => s + w, 0) >= 40 ? circ(vs, ws, 100).mean : G.mean;
    n.err = wrapC(n.dev - n.ref);
  }
  for (const n of notes) {
    if (n.ref == null) {
      let best = null;
      for (const c of cand) if (!best || Math.abs(c.t - n.t) < Math.abs(best.t - n.t)) best = c;
      n.ref = best ? best.ref : G.mean;
    }
    n.target = Math.round(n.m - n.ref / 100) + n.ref / 100;
  }
  const rh = rhythmOf(notes, opts.bpm);
  const sc = scoops(midi, notes);

  const cards = [], per = [];
  phrases.forEach((p, pi) => {
    const pn = p.notes.map((k) => notes[k]);
    const pc = pn.filter((n) => n.err != null);
    const fb = { pitch: [], steady: [], rhythm: [], breath: [], tone: [] };
    const sc2 = {};
    // pitch
    let mae = null;
    if (pc.length >= 2) {
      mae = wmean(pc.map((n) => Math.abs(n.err)), pc.map((n) => n.w));
      sc2.pitch = pitchScore(mae);
      const worst = pc.filter((n) => n.len >= 10).reduce((w, n) => (!w || Math.abs(n.err) > Math.abs(w.err) ? n : w), null);
      if (worst && Math.abs(worst.err) >= 30) {
        const k = pn.indexOf(worst);
        fb.pitch.push(`${k + 1}번째 음(${noteName(worst.target)})이 ${r0(Math.abs(worst.err))}센트 ${worst.err < 0 ? '낮아요' : '높아요'}.`);
      }
      fb.pitch.push(mae < 15 ? (fb.pitch.length ? '나머지는 반음 칸에 잘 맞아요.' : '반음 칸에 잘 맞아요.') : mae < 22 ? '대체로 맞지만 조금씩 어긋나요.' : '음이 반음 칸 사이에 걸칠 때가 많아요.');
    } else fb.pitch.push('길게 낸 음이 적어서 판단하지 않았어요.');
    // steadiness of held notes (vibrato is fine)
    const held = pn.filter((n) => n.len >= fr(0.4)).map((n) => ({ n, h: heldNote(midi, n.s, n.e) })).filter((o) => o.h && Math.abs(o.h.drift) < 80);
    if (held.length) {
      const sd = median(held.map((o) => (o.h.vib ? Math.min(o.h.sd, 10) : o.h.sd)));
      sc2.steady = steadyScore(sd);
      const shaky = held.filter((o) => !o.h.vib && o.h.sd >= 22);
      const vib = held.filter((o) => o.h.vib);
      if (shaky.length) fb.steady.push(`긴 음 ${held.length}개 중 ${shaky.length}개가 흔들렸어요 (±${r0(Math.max(...shaky.map((o) => o.h.sd)))}센트).`);
      if (vib.length) fb.steady.push(`비브라토가 있어요 (초당 ${r1(median(vib.map((o) => o.h.vib.rate)))}회).`);
      if (!fb.steady.length) fb.steady.push('긴 음을 흔들림 없이 유지했어요.');
    } else fb.steady.push('0.4초 넘게 끈 음이 없어서 판단하지 않았어요.');
    // rhythm (metronome only)
    let pMean = null;
    if (rh) {
      const on = pn.filter((n) => n.dms != null);
      if (on.length >= 3) {
        const mad = on.reduce((s, n) => s + Math.abs(n.dms), 0) / on.length;
        pMean = on.reduce((s, n) => s + n.dms, 0) / on.length;
        const spread = on.reduce((s, n) => s + Math.abs(n.dms - pMean), 0) / on.length;
        sc2.rhythm = rhythmScore(mad, rh.g);
        if (pMean <= -35) fb.rhythm.push(`박보다 앞서 나가요 (평균 ${r0(-pMean)}ms 급해요).`);
        else if (pMean >= 35) fb.rhythm.push(`박보다 늦게 따라가요 (평균 ${r0(pMean)}ms 끌려요).`);
        if (spread > 30) fb.rhythm.push(spread <= 45 ? '박에서 조금씩 어긋나요.' : '박에서 들쭉날쭉해요.');
        else if (!fb.rhythm.length) fb.rhythm.push('박에 잘 맞아요.');
      } else fb.rhythm.push('음이 적어서 판단하지 않았어요.');
    } else fb.rhythm.push('메트로놈을 켜고 부르면 채점해요.');
    // breath: how the last held note ends
    const lastHeld = pn.slice(-2).reverse().find((n) => n.len >= fr(0.4));
    let sag = false, fade = false;
    if (lastHeld) {
      let b = 100;
      const h = heldNote(midi, lastHeld.s, lastHeld.e);
      if (h && h.drift <= -40 && h.drift > -100) { sag = true; b -= 20; fb.breath.push(`끝음이 ${r0(-h.drift)}센트 처져요.`); }
      const ia = lastHeld.s + Math.floor(0.2 * lastHeld.len), t = Math.floor((lastHeld.e - ia) / 3);
      if (t >= 4) {
        const d1 = median(Array.from(a.rmsDb.slice(ia, ia + t))), d3 = median(Array.from(a.rmsDb.slice(lastHeld.e - t, lastHeld.e)));
        if (d1 - d3 > 15) { fade = true; b -= 20; fb.breath.push(`끝음 소리가 금방 약해져요 (${r0(d1 - d3)}dB).`); }
      }
      sc2.breath = b;
      if (!fb.breath.length) fb.breath.push('끝음까지 힘 있게 유지했어요.');
    } else fb.breath.push('끝음이 짧아서 판단하지 않았어요.');
    // tone
    const ts = toneStats(a, p.s, p.e);
    sc2.tone = toneScore(ts);
    fb.tone.push(...toneText(ts));

    const total = weighted(sc2, FREE_W);
    const off = pc.length ? circ(pc.map((n) => n.ref), pc.map((n) => n.w), 100).mean / 100 : pn.length ? pn[0].ref / 100 : 0;
    per.push({ sc: sc2, mae, sag, fade, pMean, t: (p.s + p.e) / 2 * FRAME_SEC, len: (p.e - p.s) * FRAME_SEC });
    cards.push({
      title: `${pi + 1}번 소절`, sub: `${mmss(p.s * FRAME_SEC)} · ${r1((p.e - p.s) * FRAME_SEC)}초`, score: total,
      chart: {
        s: Math.max(0, p.s - 5), e: Math.min(a.n, p.e + 5), lineOff: off,
        bars: pn.map((n) => ({ s: n.s, e: n.e, midi: n.target - off, cls: n.err == null ? 'dim' : Math.abs(n.err) >= 30 ? 'bad' : '' })),
      },
      mini: Object.keys(FREE_W).map((k) => cat(k, FREE_L[k], sc2[k])),
      fb: Object.keys(FREE_W).map((k) => ({ label: FREE_L[k], text: fb[k].join(' ') })),
      play: [p.s, p.e], nNotes: pn.length,
    });
  });

  // ---- summary
  const avg = (k) => { const v = per.map((p) => p.sc[k]).filter((s) => s != null); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
  const S = {};
  for (const k of Object.keys(FREE_W)) S[k] = avg(k);
  if (sc.attacks >= 5 && sc.count / sc.attacks >= 0.35 && S.steady != null) S.steady = clamp(S.steady - 20 * (sc.count / sc.attacks));
  const lines = [], extra = { scoops: sc };
  if (cand.length >= 4) {
    const mae = wmean(cand.map((n) => Math.abs(n.err)), cand.map((n) => n.w));
    extra.mae = mae;
    lines.push(`음정: 반음 칸에서 평균 ${r0(mae)}센트 어긋났어요 (100센트 = 반음, 15센트 안쪽이면 정확한 편).`);
  }
  // drift of the tuning reference: the line (cents over the whole take) that best lines all notes up on the grid
  if (cand.length >= 10 && phrases.length >= 3) {
    const t0 = cand[0].t, span = Math.max(1, cand[cand.length - 1].t - t0);
    const Rof = (beta) => circ(cand.map((n) => n.dev - beta * ((n.t - t0) / span)), cand.map((n) => n.w), 100).R;
    let best = 0, bR = Rof(0);
    const R0 = bR;
    for (let b = -150; b <= 150; b += 5) { const r = Rof(b); if (r > bR) { bR = r; best = b; } }
    for (let b = best - 4; b <= best + 4; b++) { const r = Rof(b); if (r > bR) { bR = r; best = b; } }
    extra.drift = best; extra.driftR = [R0, bR];
    if (Math.abs(best) >= 30 && bR >= R0 + 0.04 && bR >= 0.35) lines.push(`뒤로 갈수록 음이 전체적으로 ${r0(Math.abs(best))}센트 ${best < 0 ? '내려갔어요. 반주 없이 부르면 흔해요. 긴 음 뒤에 음을 다시 잡아 보세요.' : '올라갔어요.'}`);
  }
  if (sc.attacks >= 5 && sc.count / sc.attacks >= 0.35) lines.push(`음을 아래에서 끌어올리며 시작할 때가 많아요 (${sc.attacks}번 중 ${sc.count}번). 첫 소리부터 음 높이를 바로 짚어 보세요.`);
  if (cand.length >= 6) {
    const tg = cand.map((n) => n.target);
    lines.push(`이번에 낸 음역: ${noteName(pctl(tg, 0.03))} ~ ${noteName(pctl(tg, 0.97))}.`);
  }
  const lens = per.map((p) => p.len);
  lines.push(`한 숨에 평균 ${r1(lens.reduce((s, x) => s + x, 0) / lens.length)}초, 가장 길게 ${r1(Math.max(...lens))}초 불렀어요.`);
  const nSag = per.filter((p) => p.sag).length, nFade = per.filter((p) => p.fade).length;
  const nEnd = per.filter((p) => p.sc.breath != null).length;
  if (nSag + nFade >= 3 && nSag + nFade >= 0.3 * nEnd) lines.push(`소절 끝에서 음이 처지거나 소리가 빨리 약해진 곳이 ${nSag + nFade}번 있어요 (숨 지지).`);
  if (rh) {
    lines.push(`박자: BPM ${opts.bpm} ${rh.grid}분음표 박에서 평균 ${r0(rh.mad)}ms 어긋났어요.`);
    const pm = per.filter((p) => p.pMean != null);
    if (pm.length >= 3) {
      const lf = linfit(pm.map((p) => p.t), pm.map((p) => p.pMean));
      const ch = lf.b * (pm[pm.length - 1].t - pm[0].t);
      if (Math.abs(ch) >= 40) lines.push(`뒤로 갈수록 박보다 ${ch < 0 ? '앞서 나가요 (빨라져요)' : '늦어져요 (느려져요)'}.`);
    }
  } else lines.push('박자는 메트로놈을 켜고 부르면 채점해요.');
  const rg = registerText(a);
  if (rg) lines.push(rg);
  const total = weighted(S, FREE_W);
  return {
    kind: 'free', total,
    cats: Object.keys(FREE_W).map((k) => cat(k, FREE_L[k], S[k])),
    lines, cards,
    extra,
    hint: '원곡 없이 분석해서, 다른 음을 정확한 높이로 부르면 틀린 줄 몰라요. 회색 막대는 가장 가까운 반음 칸, 빨간 선이 내 음정이에요. 공명은 마이크와 방 울림 영향이 커서 참고로만 보세요.',
    take: { n: a.n, midi },
  };
}

function mmss(sec) { return `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`; }

// ---------------------------------------------------------------- pattern drills (app plays the answer)
// o: { notes: [midi], bpm, staccato }
export function patternRef(o) {
  const fpb = Math.max(8, fr(60 / o.bpm)), pad = 15, tl = [];
  let j = pad;
  o.notes.forEach((m, k) => {
    const last = k === o.notes.length - 1;
    const L = o.staccato ? Math.max(5, Math.round(fpb * 0.35)) : last ? 2 * fpb : fpb;
    tl.push({ s: j, e: j + L, midi: m, stable: true });
    j += o.staccato ? fpb : L;
  });
  const n = j + pad, rm = new Float32Array(n).fill(NaN);
  for (const t of tl) for (let i = t.s; i < t.e; i++) rm[i] = t.midi;
  return { n, fpb, midi: rm, notes: tl, phrases: [{ id: 0, s: tl[0].s, e: tl[tl.length - 1].e, notes: tl.map((_, k) => k), lyric: '' }] };
}

export function analyzePattern(x, o) {
  const a = analyzeVoice(x, { dynRange: 34 });
  const take = { n: a.n, midi: a.midi, rmsDb: a.rmsDb, spr: a.spr, hnr: a.hnr };
  const ref = patternRef(o), tl = ref.notes, um = a.midi;
  const al = align(ref, take, 0, ref.n, 'free');
  if (!al) return { error: '목소리가 거의 안 들렸어요. 마이크 가까이에서 다시 불러 보세요.' };
  const firstU = new Int32Array(ref.n).fill(-1), lastU = new Int32Array(ref.n).fill(-1);
  for (let k = 0; k < al.pu.length; k++) { const i = al.pu[k], j = al.pr[k]; if (firstU[j] < 0) firstU[j] = i; lastU[j] = i; }
  const runOf = (i) => { let s = i, e = i; while (s > 0 && isV(um[s - 1])) s--; while (e < a.n && isV(um[e])) e++; return [s, e]; };

  const res = tl.map((t, k) => {
    let ua = Infinity, ub = -1;
    for (let j = t.s; j < t.e; j++) if (firstU[j] >= 0) { ua = Math.min(ua, firstU[j]); ub = Math.max(ub, lastU[j]); }
    if (ub < 0) return { k, t, miss: true };
    const vs = [];
    for (let i = ua; i <= ub; i++) if (isV(um[i])) vs.push(i);
    if (vs.length < Math.max(3, 0.25 * (ub - ua + 1))) return { k, t, miss: true, ua, ub };
    let s = ua, e = ub + 1;
    if (o.staccato) [s, e] = runOf(vs[Math.floor(vs.length / 2)]);
    const len = e - s, ia = s + Math.floor(len * (o.staccato ? 0.15 : 0.2)), ib = e - Math.floor(len * 0.2);
    const inner = [];
    for (let i = ia; i < ib; i++) if (isV(um[i])) inner.push(um[i]);
    const m = inner.length >= 2 ? median(inner) : median(vs.map((i) => um[i]));
    const early = [];
    for (let i = s; i < Math.min(e, s + 6) && early.length < 3; i++) if (isV(um[i])) early.push(um[i]);
    return { k, t, s, e, m, abs: 100 * fold(m - t.midi), att: early.length ? 100 * (median(early) - m) : 0 };
  });
  const got = res.filter((r) => !r.miss);
  if (got.length < Math.max(2, Math.ceil(tl.length / 2))) return { error: '들려준 음과 맞는 부분을 찾지 못했어요. 들어 본 다음 같은 순서로 불러 보세요.' };
  // transposition: common offset of all notes (cents); intervals judged after removing it
  const bias = median(got.map((r) => r.abs));
  for (const r of got) r.rel = 100 * fold((r.abs - bias) / 100);
  const transposed = Math.abs(bias) >= 50;
  const oct = Math.round(median(got.map((r) => (r.m - r.t.midi - bias / 100) / 12)));
  const mae = got.reduce((s, r) => s + Math.abs(r.rel), 0) / got.length;
  const noteSc = res.map((r) => (r.miss ? 0 : clamp(100 - 2 * Math.max(0, Math.abs(r.rel) - 12))));
  const sc = {};
  sc.pitch = 0.7 * (noteSc.reduce((s, x) => s + x, 0) / noteSc.length) + 0.3 * Math.min(...noteSc);
  sc.match = clamp(100 - 1.2 * Math.max(0, Math.abs(bias) - 15));
  // timing
  const fb = { pitch: [], match: [], rhythm: [], steady: [] };
  if (o.staccato) {
    const ons = got.map((r) => r.s), ioi = [];
    for (let k = 1; k < ons.length; k++) ioi.push(ons[k] - ons[k - 1]);
    if (ioi.length >= 2) {
      const mI = median(ioi);
      const cv = Math.sqrt(ioi.reduce((s, x) => s + (x - mI) ** 2, 0) / ioi.length) / mI;
      const ratio = mI / ref.fpb;
      const shortness = median(got.slice(0, -1).map((r, i) => (r.e - r.s) / Math.max(1, ioi[i] || mI)));
      sc.rhythm = clamp(100 - 300 * Math.max(0, cv - 0.1) - 100 * Math.max(0, Math.abs(Math.log(ratio)) - 0.2) - 60 * Math.max(0, shortness - 0.7));
      if (Math.abs(ratio - 1) >= 0.15) fb.rhythm.push(`들려준 것보다 ${r0(Math.abs(1 / ratio - 1) * 100)}% ${ratio < 1 ? '빠르게' : '느리게'} 불렀어요.`);
      if (cv >= 0.15) fb.rhythm.push('음 사이 간격이 고르지 않아요.');
      if (shortness > 0.7) fb.rhythm.push('음을 더 짧게 끊어 보세요 (음 사이에 쉼이 들리게).');
      if (!fb.rhythm.length) fb.rhythm.push('짧고 고르게 잘 끊었어요.');
    } else fb.rhythm.push('음이 적어서 판단하지 않았어요.');
    // attack accuracy
    const atts = got.map((r) => r.att);
    const bad = got.filter((r) => r.att <= -40 || r.att >= 40);
    sc.steady = clamp(100 - 1.2 * Math.max(0, median(atts.map(Math.abs)) - 15) - 8 * bad.length);
    if (bad.length) fb.steady.push(`${bad.map((r) => `${r.k + 1}번째`).join(', ')} 음의 첫 소리가 ${bad.every((r) => r.att < 0) ? '아래에서 끌어올려졌어요' : '정확한 높이에서 벗어났어요'}.`);
    else fb.steady.push('첫 소리부터 음 높이를 바로 짚었어요.');
  } else {
    const lastSung = got[got.length - 1];   // the final note sung is held, whether or not it is the pattern's last
    const d = got.filter((r) => r.k < tl.length - 1 && r !== lastSung).map((r) => ({ r, len: r.e - r.s }));
    if (d.length >= 2) {
      const mL = median(d.map((x) => x.len));
      const cv = Math.sqrt(d.reduce((s, x) => s + (x.len - mL) ** 2, 0) / d.length) / mL;
      const ratio = mL / ref.fpb;
      sc.rhythm = clamp(100 - 250 * Math.max(0, cv - 0.12) - 100 * Math.max(0, Math.abs(Math.log(ratio)) - 0.2));
      if (Math.abs(ratio - 1) >= 0.15) fb.rhythm.push(`들려준 것보다 ${r0(Math.abs(1 / ratio - 1) * 100)}% ${ratio < 1 ? '빠르게' : '느리게'} 불렀어요.`);
      const w = d.reduce((x, y) => (Math.abs(y.len - mL) > Math.abs(x.len - mL) ? y : x), d[0]);
      if (Math.abs(w.len / mL - 1) >= 0.35) fb.rhythm.push(`${w.r.k + 1}번째 음이 다른 음보다 ${w.len < mL ? '짧아요' : '길어요'}.`);
      if (!fb.rhythm.length) fb.rhythm.push('음 길이가 고르고 빠르기도 맞아요.');
    } else fb.rhythm.push('음이 적어서 판단하지 않았어요.');
    const held = got.filter((r) => r.e - r.s >= fr(0.4)).map((r) => heldNote(um, r.s, r.e)).filter((h) => h && Math.abs(h.drift) < 80);
    if (held.length) {
      const sd = median(held.map((h) => (h.vib ? Math.min(h.sd, 10) : h.sd)));
      sc.steady = steadyScore(sd);
      fb.steady.push(sd < 14 ? '음을 흔들림 없이 유지했어요.' : `음이 흔들려요 (±${r0(sd)}센트).`);
    } else fb.steady.push('빠른 패턴이라 흔들림은 보지 않았어요.');
  }
  // pitch feedback
  const miss = res.filter((r) => r.miss);
  if (miss.length) fb.pitch.push(`${miss.map((r) => `${r.k + 1}번째`).join(', ')} 음을 못 찾았어요.`);
  const worst = got.reduce((w, r) => (Math.abs(r.rel) > Math.abs(w.rel) ? r : w), got[0]);
  if (Math.abs(worst.rel) >= 30) fb.pitch.push(`${worst.k + 1}번째 음(${noteName(worst.t.midi + 12 * oct)})이 ${r0(Math.abs(worst.rel))}센트 ${worst.rel < 0 ? '낮아요' : '높아요'}.`);
  const flagged = Math.abs(worst.rel) >= 30 || miss.length > 0;
  fb.pitch.push(mae < 18 ? (flagged ? '나머지 음은 간격이 정확해요.' : '음 사이 간격이 정확해요.') : mae < 35 ? '음 사이 간격이 조금씩 어긋나요.' : '음 사이 간격이 많이 어긋나요.');
  if (transposed) fb.match.push(`들려준 음보다 ${r1(Math.abs(bias) / 100)}반음 ${bias < 0 ? '낮게' : '높게'} 불렀어요. 음 간격은 그 높이 기준으로 채점했어요.`);
  else if (Math.abs(bias) >= 20) fb.match.push(`전체적으로 들려준 음보다 ${r0(Math.abs(bias))}센트 ${bias < 0 ? '낮아요' : '높아요'}.`);
  else fb.match.push('들려준 음 높이에 잘 맞췄어요.');
  if (oct) fb.match.push(`${Math.abs(oct)}옥타브 ${oct < 0 ? '아래' : '위'}로 불렀어요 (감점 없음).`);

  const W = { pitch: 0.4, match: 0.25, rhythm: 0.2, steady: 0.15 };
  const L = { pitch: '음 간격', match: '음 높이', rhythm: '박자', steady: o.staccato ? '첫 소리' : '안정감' };
  const total = weighted(sc, W);
  const s0 = Math.max(0, Math.min(...got.map((r) => r.s)) - 10), e0 = Math.min(a.n, Math.max(...got.map((r) => r.e)) + 10);
  const chips = res.map((r) => {
    const name = noteName(r.t.midi + 12 * oct);
    if (r.miss) return { text: `${name} ?`, cls: 'miss' };
    const c = transposed ? r.rel : r.abs;
    return { text: `${name} ${sgnTxt(c)}`, cls: Math.abs(c) < 25 ? 'ok' : c < 0 ? 'low' : 'high' };
  });
  const lines = [...fb.match, ...fb.pitch.slice(0, 2), fb.rhythm[0]];
  return {
    kind: 'pattern', total,
    cats: Object.keys(W).map((k) => cat(k, L[k], sc[k])),
    lines,
    cards: [{
      title: '음마다', sub: `${tl.length}개 음 · BPM ${o.bpm}`, score: total,
      chart: { s: s0, e: e0, lineOff: 0, bars: res.filter((r) => !r.miss).map((r) => ({ s: r.s, e: r.e, midi: r.t.midi + 12 * oct + (transposed ? bias / 100 : 0), cls: Math.abs(r.rel) >= 30 ? 'bad' : '' })) },
      chips,
      mini: Object.keys(W).map((k) => cat(k, L[k], sc[k])),
      fb: Object.keys(W).map((k) => ({ label: L[k], text: fb[k].join(' ') })),
      play: [s0, e0], answer: true,
    }],
    hint: '음마다 숫자는 들려준 음과의 차이(센트, 100센트 = 반음)예요. 회색 막대가 정답 음, 빨간 선이 내 음정이에요.',
    take: { n: a.n, midi: um },
    extra: { bias, oct, mae },
  };
}

// ---------------------------------------------------------------- long tone
export function analyzeLongTone(x, o = {}) {
  const a = analyzeVoice(x, { dynRange: 34 });
  const m = a.midi;
  let best = null;
  for (let i = 0; i < a.n;) {
    if (!isV(m[i])) { i++; continue; }
    let j = i, last = i;
    while (j < a.n && (isV(m[j]) || j - last <= 5)) { if (isV(m[j])) last = j; j++; }
    if (!best || last + 1 - i > best.e - best.s) best = { s: i, e: last + 1 };
    i = last + 1;
  }
  if (!best || best.e - best.s < fr(1)) return { error: '한 음을 1초 넘게 길게 내 주세요.' };
  const dur = (best.e - best.s) * FRAME_SEC;
  const ia = best.s + fr(0.25), ib = best.e - fr(0.15);
  const idx = [];
  for (let i = ia; i < ib; i++) if (isV(m[i])) idx.push(i);
  if (idx.length < 20) return { error: '한 음을 1초 넘게 길게 내 주세요.' };
  const vals = idx.map((i) => m[i]);
  const med = median(vals);
  const hasT = o.target != null;
  const oct = hasT ? Math.round((med - o.target) / 12) : 0;
  const T = hasT ? o.target + 12 * oct : Math.round(med);
  const bias = 100 * (med - T);
  const q = Math.max(3, Math.floor(vals.length / 4));
  const drift = 100 * (median(vals.slice(-q)) - median(vals.slice(0, q)));
  // slow wander vs. fast jitter (vibrato detected on the fast part)
  const W2 = 12, ma = vals.map((_, k) => { let s = 0, c = 0; for (let j = Math.max(0, k - W2); j <= Math.min(vals.length - 1, k + W2); j++) { s += vals[j]; c++; } return s / c; });
  const lf = linfit(idx, ma);
  const wander = Math.sqrt(ma.reduce((s, v, k) => s + (v - lf.at(idx[k])) ** 2, 0) / ma.length) * 100;
  const fast = vals.map((v, k) => v - ma[k]);
  const jit = Math.sqrt(fast.reduce((s, v) => s + v * v, 0) / fast.length) * 100;
  let vib = null;
  {
    const e0 = fast.reduce((s, v) => s + v * v, 0), n = fast.length;
    let bst = 0, bl = 0;
    for (let L = 5; L <= 13; L++) { let c = 0; for (let k = 0; k + L < n; k++) c += fast[k] * fast[k + L]; c /= (e0 * (n - L)) / n; if (c > bst) { bst = c; bl = L; } }
    const ext = Math.SQRT2 * jit;
    if (bst >= 0.4 && bl >= 6 && bl <= 12 && ext >= 15 && ext <= 160) vib = { rate: 1 / (bl * FRAME_SEC), ext };
  }
  const inTune = ma.filter((v) => Math.abs(100 * (v - T)) <= 25).length / ma.length;
  // loudness steadiness
  const db = idx.map((i) => a.rmsDb[i]);
  const dbs = db.map((_, k) => { let s = 0, c = 0; for (let j = Math.max(0, k - W2); j <= Math.min(db.length - 1, k + W2); j++) { s += db[j]; c++; } return s / c; });
  const dlf = linfit(idx, dbs);
  const volSd = Math.sqrt(dbs.reduce((s, v, k) => s + (v - dlf.at(idx[k])) ** 2, 0) / dbs.length);
  const volTrend = median(db.slice(-q)) - median(db.slice(0, q));
  const ts = toneStats(a, best.s, best.e);

  const sc = {
    breath: clamp(20 + 4 * dur),
    pitch: hasT ? clamp(100 - 1.5 * Math.max(0, Math.abs(bias) - 10)) : null,
    steady: clamp(100 - 3 * Math.max(0, wander - 6) - (vib ? 0 : 3 * Math.max(0, jit - 8)) - 0.6 * Math.max(0, Math.abs(drift) - 20)),
    volume: clamp(100 - 10 * Math.max(0, volSd - 1.5) - 3 * Math.max(0, Math.abs(volTrend) - 4)),
    tone: toneScore(ts),
  };
  const fb = { breath: [], pitch: [], steady: [], volume: [], tone: [] };
  fb.breath.push(`${r1(dur)}초 동안 한 숨에 유지했어요.${dur < 10 ? ' 10초를 먼저 목표로 해 보세요.' : dur < 20 ? ' 20초까지 늘려 보세요.' : ''}`);
  if (hasT) {
    if (Math.abs(bias) < 20) fb.pitch.push(`목표 음 ${noteName(T)}에 잘 맞췄어요 (${sgnTxt(bias)}센트).`);
    else fb.pitch.push(`목표 음 ${noteName(T)}보다 평균 ${r0(Math.abs(bias))}센트 ${bias < 0 ? '낮아요' : '높아요'}.`);
    if (oct) fb.pitch.push(`${Math.abs(oct)}옥타브 ${oct < 0 ? '아래' : '위'}로 불렀어요 (감점 없음).`);
    fb.pitch.push(`±25센트 안에 머문 시간 ${r0(inTune * 100)}%.`);
  } else fb.pitch.push(`${noteName(T)} 근처 음이에요 (${sgnTxt(bias)}센트). 목표 음을 고르면 음정도 채점해요.`);
  if (Math.abs(drift) >= 20) fb.steady.push(`끝으로 갈수록 ${r0(Math.abs(drift))}센트 ${drift < 0 ? '내려갔어요' : '올라갔어요'}.`);
  if (wander >= 10) fb.steady.push(`음이 천천히 출렁여요 (±${r0(wander)}센트).`);
  if (vib) fb.steady.push(`비브라토: 초당 ${r1(vib.rate)}회, 폭 ±${r0(vib.ext)}센트.`);
  else if (jit >= 12) fb.steady.push(`음이 잘게 떨려요 (±${r0(jit)}센트).`);
  if (!fb.steady.length) fb.steady.push('음 높이를 고르게 유지했어요.');
  if (volTrend <= -6) fb.volume.push(`뒤로 갈수록 소리가 ${r0(-volTrend)}dB 작아져요 (숨이 모자라기 전에 미리 아껴 보세요).`);
  else if (volTrend >= 6) fb.volume.push(`뒤로 갈수록 소리가 ${r0(volTrend)}dB 커져요.`);
  if (volSd >= 2.5) fb.volume.push(`소리 크기가 출렁여요 (±${r1(volSd)}dB).`);
  if (!fb.volume.length) fb.volume.push('소리 크기가 일정해요.');
  fb.tone.push(...toneText(ts));
  const Wt = { breath: 0.3, pitch: 0.2, steady: 0.25, volume: 0.1, tone: 0.15 };
  const L = { breath: '유지 시간', pitch: '음정', steady: '안정감', volume: '소리 크기', tone: '공명' };
  const total = weighted(sc, Wt);
  let lo = T - 1.5, hi = T + 1.5;
  for (const v of vals) { lo = Math.min(lo, v - 0.3); hi = Math.max(hi, v + 0.3); }
  return {
    kind: 'long', total,
    cats: Object.keys(Wt).map((k) => cat(k, L[k], sc[k])),
    lines: [fb.breath[0], fb.pitch[0], fb.steady[0], fb.volume[0]],
    cards: [{
      title: '롱톤', sub: `${r1(dur)}초`, score: total,
      chart: { s: Math.max(0, best.s - 5), e: Math.max(best.s + 10, best.e - 3), lineOff: 0, bars: [{ s: best.s, e: best.e - 3, midi: T }], band: 0.25, bandMidi: T, lo: Math.max(lo, T - 4), hi: Math.min(hi, T + 4), every: true },
      mini: Object.keys(Wt).map((k) => cat(k, L[k], sc[k])),
      fb: Object.keys(Wt).map((k) => ({ label: L[k], text: fb[k].join(' ') })),
      play: [best.s, best.e], answer: hasT,
    }],
    hint: '띠는 목표 음 ±25센트예요. 빨간 선이 그 안에 오래 머물수록 좋아요.',
    take: { n: a.n, midi: m },
    extra: { dur },
  };
}

// ---------------------------------------------------------------- siren (glide low -> high -> low)
export function analyzeSiren(x) {
  const a = analyzeVoice(x, { dynRange: 34, globalOctave: false });
  const m = a.midi;
  let best = null;
  for (let i = 0; i < a.n;) {
    if (!isV(m[i])) { i++; continue; }
    let j = i, last = i;
    while (j < a.n && (isV(m[j]) || j - last <= 25)) { if (isV(m[j])) last = j; j++; }
    const vc = (() => { let c = 0; for (let k = i; k <= last; k++) if (isV(m[k])) c++; return c; })();
    if (!best || vc > best.vc) best = { s: i, e: last + 1, vc };
    i = last + 1;
  }
  if (!best || best.vc < fr(1.5)) return { error: '낮은 음에서 높은 음까지 2초 넘게 미끄러지듯 이어서 내 주세요.' };
  const { s, e } = best;
  const v = [];
  for (let i = s; i < e; i++) if (isV(m[i])) v.push(m[i]);
  const lo = pctl(v, 0.03), hi = pctl(v, 0.97), range = hi - lo;
  // smoothed contour
  const sm = new Float32Array(a.n).fill(NaN);
  for (let i = s; i < e; i++) {
    if (!isV(m[i])) continue;
    let t = 0, c = 0;
    for (let k = Math.max(s, i - 7); k <= Math.min(e - 1, i + 7); k++) if (isV(m[k])) { t += m[k]; c++; }
    sm[i] = t / c;
  }
  let peak = s;
  for (let i = s; i < e; i++) if (isV(sm[i]) && (!isV(sm[peak]) || sm[i] > sm[peak])) peak = i;
  // breaks: gaps inside the glide and sudden jumps (register flips)
  const br = [];
  let prev = -1;
  for (let i = s; i < e; i++) {
    if (!isV(m[i])) continue;
    if (prev >= 0) {
      if (i - prev - 1 >= 3) br.push({ i: prev, at: m[prev], gap: true });
      else if (Math.abs(m[i] - m[prev]) >= 1.5) br.push({ i: prev, at: (m[i] + m[prev]) / 2, gap: false });
    }
    prev = i;
  }
  const breaks = [];
  for (const b of br) { const l = breaks[breaks.length - 1]; if (l && b.i - l.i < 10) continue; breaks.push(b); }
  // bumpiness and extra turns
  let bs = 0, bc = 0;
  for (let i = s; i < e; i++) if (isV(m[i]) && isV(sm[i])) { bs += (m[i] - sm[i]) ** 2; bc++; }
  const bump = bc ? Math.sqrt(bs / bc) * 100 : 0;
  const turns = [];
  let dir = 0, ext = null;
  for (let i = s; i < e; i++) {
    if (!isV(sm[i])) continue;
    if (ext == null) { ext = { i, v: sm[i] }; continue; }
    const d = sm[i] - ext.v;
    if (dir >= 0 && d > 0) { ext = { i, v: sm[i] }; dir = 1; }
    else if (dir <= 0 && d < 0) { ext = { i, v: sm[i] }; dir = -1; }
    else if (Math.abs(d) >= 1.5) { turns.push(ext); dir = -dir || (d > 0 ? 1 : -1); ext = { i, v: sm[i] }; }
  }
  const extra = Math.max(0, turns.filter((t) => Math.abs(t.i - peak) > 10).length - 1);
  const ts = toneStats(a, s, e);
  const sc = {
    range: clamp(30 + 3 * range),
    smooth: clamp(100 - 18 * breaks.length - 2.5 * Math.max(0, bump - 12) - 10 * extra),
    tone: toneScore(ts),
  };
  const fb = { range: [], smooth: [], tone: [] };
  const oc = Math.floor(range / 12), rest = Math.round(range - 12 * oc);
  fb.range.push(`${noteName(lo)} ~ ${noteName(hi)} (${r0(range)}반음${oc ? `, ${oc}옥타브${rest ? ` ${rest}반음` : ''}` : ''}).`);
  if (breaks.length) {
    const names = [...new Set(breaks.map((b) => noteName(b.at)))].slice(0, 3).join(', ');
    fb.smooth.push(`${names} 근처에서 소리가 ${breaks.some((b) => b.gap) ? '끊기거나 ' : ''}뒤집혔어요. 목소리가 바뀌는 구간일 수 있어요. 소리를 작고 가볍게 해서 넘어가 보세요.`);
    const up = breaks.filter((b) => b.i < peak).length, down = breaks.length - up;
    if (up && !down) fb.smooth.push('내려올 때는 매끄러웠어요.');
    if (down && !up) fb.smooth.push('올라갈 때는 매끄러웠어요.');
  } else fb.smooth.push('끊기거나 뒤집힌 곳 없이 이어졌어요.');
  if (extra) fb.smooth.push('중간에 음이 오르내렸어요. 한 방향으로 천천히 미끄러져 보세요.');
  else if (bump >= 20) fb.smooth.push('선이 울퉁불퉁해요. 속도를 일정하게 해 보세요.');
  fb.tone.push(...toneText(ts));
  const rg = registerText(a);
  if (rg) fb.tone.push(rg);
  const Wt = { range: 0.4, smooth: 0.4, tone: 0.2 };
  const L = { range: '음역', smooth: '매끄러움', tone: '공명' };
  const total = weighted(sc, Wt);
  return {
    kind: 'siren', total,
    cats: Object.keys(Wt).map((k) => cat(k, L[k], sc[k])),
    lines: [`음역: ${fb.range[0]}`, fb.smooth[0]],
    cards: [{
      title: '사이렌', sub: `${r1((e - s) * FRAME_SEC)}초`, score: total,
      chart: { s: Math.max(0, s - 10), e: Math.min(a.n, e + 10), lineOff: 0, bars: [], marks: breaks.map((b) => ({ i: b.i, midi: b.at })), lo: lo - 2, hi: hi + 2 },
      mini: Object.keys(Wt).map((k) => cat(k, L[k], sc[k])),
      fb: Object.keys(Wt).map((k) => ({ label: L[k], text: fb[k].join(' ') })),
      play: [s, e],
    }],
    hint: '빨간 점은 소리가 끊기거나 갑자기 뛴 곳이에요. 음역은 가장 낮은·높은 3%를 빼고 쟀어요.',
    take: { n: a.n, midi: m },
    extra: { lo, hi, range },
  };
}
