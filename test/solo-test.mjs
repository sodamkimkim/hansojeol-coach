// Checks the no-original analyses on synthetic voices with known faults, plus real vocals if given.
// Usage: node test/solo-test.mjs [vocal16k.wav ...]
import { analyzeFree, analyzePattern, analyzeLongTone, analyzeSiren } from '../js/solo.js';
import { FRAME_SEC } from '../js/dsp.js';
import { synth, framesOf, rng } from './synth.mjs';
import { decode } from './util.mjs';

const show = (name, rep, opt = {}) => {
  console.log(`\n=== ${name}`);
  if (rep.error) { console.log('  ERROR', rep.error); return; }
  console.log(`  total ${rep.total} | ${rep.cats.map((c) => `${c.label} ${c.score ?? '–'}`).join(' · ')}`);
  for (const l of rep.lines) console.log('  - ' + l);
  const cards = opt.cards === false ? [] : rep.cards.slice(0, opt.cards ?? 99);
  for (const c of cards) {
    console.log(`  [${c.title}] ${c.score} | ${c.mini.map((m) => `${m.label} ${m.score ?? '–'}`).join(' · ')}${c.chips ? ' | ' + c.chips.map((x) => x.text).join(' ') : ''}`);
    if (opt.fb) for (const f of c.fb) console.log(`      ${f.label}: ${f.text}`);
  }
};

// ---- free singing: melody on a 16th grid at 90 bpm
const SCALE = [0, 2, 4, 5, 7, 9, 11];
function melody(seed, { phrases = 10, tonic = 57, bpm = 90 } = {}) {
  const R = rng(seed), s16 = 60 / bpm / 4, ev = [];
  let t = 1.0, deg = 7;
  for (let p = 0; p < phrases; p++) {
    const n = 6 + Math.floor(R.u() * 5);
    for (let k = 0; k < n; k++) {
      deg = Math.max(3, Math.min(12, deg + [-2, -1, -1, 1, 1, 2, 0, 3, -3][Math.floor(R.u() * 9)]));
      const m = tonic + 12 * Math.floor(deg / 7) + SCALE[deg % 7] - 12;
      const last = k === n - 1;
      const d16 = last ? [8, 12, 16][Math.floor(R.u() * 3)] : [2, 2, 2, 3, 4, 4, 6][Math.floor(R.u() * 7)];
      ev.push({ t, d: d16 * s16, m, phrase: p, k, n, last });
      t += d16 * s16;
    }
    t += [4, 6, 8][Math.floor(R.u() * 3)] * s16;
  }
  return { ev, total: t + 1 };
}
function render(ev, total, f) {
  const nF = Math.round(total / FRAME_SEC), out = Array.from({ length: nF }, () => ({ m: NaN }));
  ev.forEach((e, idx) => {
    const p = f(e, idx);
    const a = Math.round((e.t + (p.dt || 0)) / FRAME_SEC);
    const nx = ev[idx + 1];
    const legatoEnd = nx && nx.phrase === e.phrase ? Math.round((nx.t + (p.dtNext || 0)) / FRAME_SEC) : Math.round((e.t + e.d) / FRAME_SEC);
    const L = legatoEnd - a;
    let wv = 0;
    for (let i = 0; i < L; i++) {
      let m = e.m + (p.c || 0) / 100;
      if (p.scoop && i < 6) m -= p.scoop * (1 - i / 6);
      if (p.sag && i > L / 2) m += (p.sag / 100) * ((i - L / 2) / (L / 2));
      if (p.wob) { wv += p.R.g() * 0.25; wv *= 0.97; m += (p.wob / 100) * wv; }
      let amp = 1;
      if (p.fade && i > L / 2) amp *= Math.pow(10, (-p.fade * ((i - L / 2) / (L / 2))) / 20);
      if (a + i >= 0 && a + i < nF) out[a + i] = { m, a: amp, vib: p.vib && i > 12 ? p.vib : 0, br: p.br || 0 };
    }
  });
  return out;
}

const mel = melody(11);
{
  const R = rng(5);
  const jit = mel.ev.map(() => R.g() * 0.012);
  const fr = render(mel.ev, mel.total, (e, i) => ({ c: 17 + R.g() * 8, dt: jit[i], dtNext: jit[i + 1], vib: e.d >= 0.6 ? 45 : 0 }));
  show('free / good singer (σ8c, +17c tuning, vibrato, 12ms jitter, metronome 90)', analyzeFree(synth(fr), { bpm: 90 }), { cards: 3, fb: true });
  show('free / good singer, no metronome', analyzeFree(synth(fr), {}), { cards: 0 });
}
{
  const R = rng(9);
  const jit = mel.ev.map(() => R.g() * 0.05);
  const fr = render(mel.ev, mel.total, (e, i) => ({
    c: -60 * (e.t / mel.total) + R.g() * 30, dt: jit[i], dtNext: jit[i + 1], R,
    scoop: e.k === 0 || (R.u() < 0.3) ? 1 : 0, wob: e.d >= 0.5 ? 28 : 0,
    sag: e.last ? -70 : 0, fade: e.last && e.phrase % 2 ? 20 : 0, br: 0.3,
  }));
  show('free / sloppy (σ30c, drift −60c, scoops, wobble, end sag/fade, 50ms jitter, breathy)', analyzeFree(synth(fr), { bpm: 90 }), { cards: 3, fb: true });
}
{
  // syncopated 16ths + rushing in phrase 3
  const R = rng(2);
  const fr = render(mel.ev, mel.total, (e) => ({ c: R.g() * 6, dt: e.phrase === 3 ? -0.06 : R.g() * 0.015 }));
  const rep = analyzeFree(synth(fr), { bpm: 90 });
  show('free / accurate, phrase 4 rushed by 60ms', rep, { cards: 0 });
  console.log('  phrase rhythm:', rep.cards.map((c) => `${c.title}:${c.mini.find((m) => m.k === 'rhythm').score}`).join(' '));
  console.log('  phrase 4 fb:', rep.cards[3].fb.find((f) => f.label === '박자').text);
}

// ---- patterns
const P5 = [0, 2, 4, 5, 7, 5, 4, 2, 0].map((s) => 55 + s);
function sing(notes, bpm, f, staccato = false) {
  const beat = 60 / bpm, nts = [];
  notes.forEach((m, k) => {
    const p = f(k) || {};
    const last = k === notes.length - 1;
    const d = (staccato ? 0.3 : last ? 2 : 1) * beat * (p.len || 1) * (p.tempo || 1);
    nts.push({ m: m + (p.c || 0) / 100, d, gap: staccato ? (beat - 0.3 * beat) * (p.tempo || 1) : 0, scoop: p.scoop, vib: p.vib });
  });
  return synth(framesOf(nts, { lead: 1.2, tail: 1 }));
}
show('pattern 5-note / accurate', analyzePattern(sing(P5, 80, () => ({ c: 5 })), { notes: P5, bpm: 80 }), { fb: true });
show('pattern / 4th note −45c', analyzePattern(sing(P5, 80, (k) => ({ c: k === 3 ? -45 : 0 })), { notes: P5, bpm: 80 }), { fb: true });
show('pattern / whole thing +1 semitone, octave down', analyzePattern(sing(P5, 80, () => ({ c: 100 - 1200 })), { notes: P5, bpm: 80 }), { fb: true });
show('pattern / 30c flat, faster 20%, 6th note short', analyzePattern(sing(P5, 80, (k) => ({ c: -30, tempo: 0.8, len: k === 5 ? 0.45 : 1 })), { notes: P5, bpm: 80 }), { fb: true });
show('pattern / skipped 3 notes (sang only first 6)', analyzePattern(sing(P5.slice(0, 6), 80, () => ({})), { notes: P5, bpm: 80 }), { fb: true });
const ARP = [0, 4, 7, 12, 7, 4, 0].map((s) => 57 + s);
show('staccato arpeggio / accurate', analyzePattern(sing(ARP, 100, () => ({}), true), { notes: ARP, bpm: 100, staccato: true }), { fb: true });
show('staccato / scoops on 3 notes', analyzePattern(sing(ARP, 100, (k) => ({ scoop: k % 2 ? 0 : 1.2 }), true), { notes: ARP, bpm: 100, staccato: true }), { fb: true });

// ---- long tone
const lt = (o) => synth(framesOf([{ m: 57, d: o.d, vib: o.vib, sag: o.sag, wob: o.wob, fade: o.fade, br: o.br }], { lead: 1, tail: 1 }));
show('long tone / 14s steady, vibrato', analyzeLongTone(lt({ d: 14, vib: 40 }), { target: 57 }), { fb: true });
show('long tone / 8s, −40c sag, fade 10dB, target 58', analyzeLongTone(lt({ d: 8, sag: -40, fade: 10 }), { target: 58 }), { fb: true });
show('long tone / 20s wobbly, breathy, no target', analyzeLongTone(lt({ d: 20, wob: 35, br: 0.3 }), {}), { fb: true });

// ---- siren
function siren(lo, hi, upS, downS, breakAt) {
  const fr = [];
  for (let i = 0; i < 40; i++) fr.push({ m: NaN });
  const up = Math.round(upS / FRAME_SEC), dn = Math.round(downS / FRAME_SEC);
  for (let i = 0; i < up; i++) { const m = lo + (hi - lo) * (i / up); fr.push(breakAt && Math.abs(m - breakAt) < 0.35 ? { m: NaN } : { m }); }
  for (let i = 0; i < dn; i++) fr.push({ m: hi - (hi - lo) * (i / dn) });
  for (let i = 0; i < 40; i++) fr.push({ m: NaN });
  return synth(fr);
}
show('siren / 45→72→45 smooth', analyzeSiren(siren(45, 72, 3, 3)), { fb: true });
show('siren / 48→70 with a break near 64 going up', analyzeSiren(siren(48, 70, 3, 3, 64)), { fb: true });

// ---- real vocals (separated studio vocals): anchors for "good"
for (const f of process.argv.slice(2)) {
  const [v] = decode(f, 16000, 1);
  const rep = analyzeFree(v, {});
  show(`free / real vocal ${f.split('/').pop()}`, rep, { cards: 0 });
  const dist = {};
  for (const c of rep.cards) for (const m of c.mini) (dist[m.label] ||= []).push(m.score);
  console.log('  per-phrase:', Object.entries(dist).map(([k, v]) => `${k} ${v.map((x) => x ?? '–').join(',')}`).join(' | '));
}
