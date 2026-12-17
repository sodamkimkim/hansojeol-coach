// Lyrics shown while singing: the current line stands out and moves on when the singer pauses for breath.
import { syllables } from './analysis.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const QUIET = 0.24;         // seconds of quiet that end a line (three 85 ms audio blocks)
const SEC_PER_SYL = 0.25;   // first guess at sung seconds per syllable, learned as the take goes on

export class Prompter {
  // el: the box; opts.empty: text shown when there are no lines (null hides the box)
  constructor(el, { empty = null, tapHint = '' } = {}) {
    this.el = el; this.empty = empty; this.tapHint = tapHint;
    this.items = []; this.cur = 0; this.home = 0; this.live = false; this.log = [];
    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-l]');
      if (b) this.go(Number(b.dataset.l), true);
    });
  }

  // items: [{ text, dim? }]; expect: seconds of voice per line if known (from the original), else from syllables
  set(items, { expect = null, title = '' } = {}) {
    if (this.live) return;
    this.items = items; this.title = title;
    this.base = items.map((it, i) => (expect && expect[i] > 0 ? expect[i] : Math.max(1, syllables(it.text).length) * SEC_PER_SYL));
    this.exact = !!expect; // line lengths from the original are good; syllable counts are only a rough guide
    if (this.home >= items.length) this.home = 0;
    this.cur = this.home;
    this.render();
  }
  get size() { return this.items.length; }

  render() {
    const el = this.el;
    if (!this.items.length) {
      el.hidden = this.empty == null;
      el.innerHTML = this.empty ? `<p class="hint pempty">${esc(this.empty)}</p>` : '';
      return;
    }
    el.hidden = false;
    el.innerHTML = `${this.title ? `<p class="ptitle">${esc(this.title)}</p>` : ''}<ol>${this.items.map((it, i) => `<li><button type="button" data-l="${i}" class="${it.dim ? 'dim' : ''}">${esc(it.text)}</button></li>`).join('')}</ol>${this.tapHint ? `<p class="hint ptap">${esc(this.tapHint)}</p>` : ''}`;
    this.paint(true);
  }
  paint(instant) {
    const btns = this.el.querySelectorAll('[data-l]');
    btns.forEach((b, i) => {
      b.classList.toggle('cur', i === this.cur);
      b.classList.toggle('next', i === this.cur + 1);
      b.classList.toggle('past', this.live && i < this.cur);
      if (i === this.cur) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
    });
    const b = btns[this.cur];
    if (b) {
      const top = b.offsetTop - this.el.clientHeight * 0.22;
      if (instant) this.el.scrollTop = top; else this.el.scrollTo({ top, behavior: 'smooth' });
    }
  }

  go(i, manual) {
    if (!this.items.length) return;
    i = Math.max(0, Math.min(this.items.length - 1, i));
    if (this.live) {
      if (!manual) this.learn(i - this.cur);
      this.log.push({ i, t: this.t, manual: !!manual });
      this.vIn = 0;
      this.fired = true; // a tap during a pause must not be followed by an automatic step in the same pause
    } else this.home = i;
    this.cur = i;
    this.el.classList.toggle('live', this.live);
    this.paint();
  }
  expected(from, n) { let e = 0; for (let k = from; k < from + n && k < this.base.length; k++) e += this.base[k]; return e * this.scale; }
  // after lines end on their own, compare the voice time with what was expected, to time the next lines
  learn(n) {
    const e = this.expected(this.cur, n);
    if (e > 0 && this.vIn > 0.4) this.scale = Math.max(0.35, Math.min(3.5, this.scale * Math.sqrt(Math.max(0.5, Math.min(2, this.vIn / e)))));
    this.calib++;
  }

  start() {
    this.live = true;
    this.cur = this.home;
    this.log = [{ i: this.cur, t: 0, manual: false }];
    Object.assign(this, { t: 0, noise: null, peak: -120, lvl: null, v: false, vIn: 0, q: 0, fired: false, scale: 1, calib: 0 });
    this.el.classList.add('live');
    this.paint(true);
  }
  // one audio buffer: its level and the seconds recorded so far
  feed(db, sec) {
    if (!this.live || !this.items.length) return;
    const dt = Math.max(0, sec - this.t);
    this.t = sec;
    if (this.noise == null) this.noise = db;
    this.noise = Math.min(db, this.noise + 0.05 * dt);
    this.peak = Math.max(db, this.peak - 1.5 * dt);
    // quiet = well below the recent singing level (room echo keeps pauses only ~20 dB down), or near the floor
    const lo = Math.max(this.noise + 6, (this.lvl ?? this.peak) - 14);
    this.v = this.peak > this.noise + 15 && db >= (this.v ? lo : lo + 3);
    if (this.v) {
      if (db >= lo + 3) this.lvl = this.lvl == null ? db : this.lvl + 0.08 * (db - this.lvl);
      this.vIn += dt; this.q = 0; this.fired = false;
      return;
    }
    this.q += dt;
    if (this.fired || this.q < QUIET) return;
    const e1 = this.expected(this.cur, 1);
    if (this.vIn >= Math.max(0.5, 0.55 * e1)) {
      this.fired = true;
      if (this.cur >= this.items.length - 1) return;
      // a pause was missed earlier if the voice since the last change fits two lines much better than one
      // (only once the pace is known; with syllable counts the evidence has to be strong)
      let step = 1;
      if (this.cur < this.items.length - 2 && this.calib >= (this.exact ? 1 : 2)) {
        const e2 = this.expected(this.cur, 2), m1 = Math.abs(Math.log(this.vIn / e1)), m2 = Math.abs(Math.log(this.vIn / e2));
        if (this.exact ? this.vIn >= 1.5 * e1 && m2 + 0.2 < m1 : this.vIn >= 2.5 * e1 && this.vIn >= 0.8 * e2 && m2 + 0.3 < m1) step = 2;
      }
      this.go(this.cur + step, false);
    }
  }
  // ends the take; returns which line was shown when ([{ i, t }], seconds)
  stop() {
    if (!this.live) return null;
    this.live = false;
    const out = { log: this.log, end: this.t };
    this.cur = this.home;
    this.el.classList.remove('live');
    this.paint(true);
    return out;
  }
}

// Which lines were on screen during each sung span ([start, end] seconds): the main one, plus any shown for 30%+ of it.
export function linesForSpans(log, end, spans) {
  const segs = log.map((g, k) => ({ i: g.i, a: g.t, b: k + 1 < log.length ? log[k + 1].t : Math.max(end, g.t) + 1e6 }));
  return spans.map(([s, e]) => {
    const ov = new Map();
    for (const g of segs) {
      const o = Math.min(e, g.b) - Math.max(s, g.a);
      if (o > 0) ov.set(g.i, (ov.get(g.i) || 0) + o);
    }
    const ranked = [...ov.entries()].sort((x, y) => y[1] - x[1]);
    return ranked.filter(([, o], k) => k === 0 || o >= 0.3 * (e - s)).map(([i]) => i).sort((a, b) => a - b);
  });
}

// ---------------------------------------------------------------- finding lyrics
// The app never fetches lyrics itself: this opens an ordinary web search in a new tab, and the singer pastes what they copy.
export function cleanTitle(t) {
  const raw = String(t || '').replace(/\.(mp3|m4a|wav|flac|ogg|aac|webm)$/i, '');
  const s = raw
    .replace(/[\[(（【][^\])）】]*[\])）】]/g, ' ')                       // (Official Audio), [MV], (Live)
    .replace(/\bofficial\s+(music\s+)?(audio|video|mv)\b|\bM\/?V\b|\blyrics?(\s+video)?\b/gi, ' ')
    .replace(/^\s*\d{1,3}\s*[.\-_)]\s+/, '')                              // track numbers like "03. "
    .replace(/_+/g, ' ').replace(/\s*[-–—|]\s*$/, '').replace(/\s+/g, ' ').trim();
  return s || raw.trim();
}
// "가수 제목" for the search; the title is required, and a singer already in the title is not repeated
export function songQuery(artist, title) {
  const t = cleanTitle(title), a = cleanTitle(artist);
  if (!t) return '';
  return a && !t.toLowerCase().includes(a.toLowerCase()) ? `${a} ${t}` : t;
}
// "아이유 - 밤편지 (Official MV)" → { artist: '아이유', title: '밤편지' }; no dash → the whole name is the title
export function splitSongName(name) {
  const base = cleanTitle(name);
  const m = base.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  return m ? { artist: m[1].trim(), title: m[2].trim() } : { artist: '', title: base };
}
export function lyricsSearchUrl(title, site) {
  const q = encodeURIComponent(`${cleanTitle(title)} 가사`);
  return site === 'google' ? `https://www.google.com/search?q=${q}` : `https://search.naver.com/search.naver?query=${q}`;
}
// links: { naver, google } anchor elements; getTitle(): current title; onEmpty(): when there is no title yet
export function bindLyricsSearch(links, getTitle, onEmpty) {
  for (const [site, a] of Object.entries(links)) {
    a.target = '_blank'; a.rel = 'noopener noreferrer';
    const refresh = () => { const t = cleanTitle(getTitle()); a.href = t ? lyricsSearchUrl(t, site) : '#'; return t; };
    refresh();
    a.addEventListener('click', (e) => { if (!refresh()) { e.preventDefault(); onEmpty(); } });
  }
}
