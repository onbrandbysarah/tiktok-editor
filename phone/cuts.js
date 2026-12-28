// Works out what to cut. No page code in here, so it can be tested on its own (see test/).
// Same tight style as tools/autocut.py + tools/make_edit.py: every sentence starts right after the last one.

export const FILLER = /^(u+m+|u+h+m*|e+r+m+|a+h+|h+m+|m+h*m+)[,.!?]*$/i;
const HOP = 0.01;
const r3 = x => Math.round(x * 1000) / 1000;
const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * p)))];

/** Loudness every 10 ms, plus the levels that count as "voice" and "quiet" in this clip. */
export function envelope(pcm, rate) {
  const n = Math.floor(rate * HOP), db = new Float32Array(Math.floor(pcm.length / n));
  for (let i = 0; i < db.length; i++) {
    let sum = 0;
    for (let j = i * n, e = j + n; j < e; j++) sum += pcm[j] * pcm[j];
    db[i] = 20 * Math.log10(Math.sqrt(sum / n) + 1e-9);
  }
  const s = Float32Array.from(db).sort(), top = pct(s, .9);
  return { db, dur: pcm.length / rate, quiet: Math.max(pct(s, .1) + 8, top - 16), voice: top - 15 };
}

/** Every quiet gap, as [start, end], keeping a hair of room at each side. */
export function pauses(env, air = 0.03, mingap = 0.12) {
  const { db, dur, quiet } = env, N = db.length, loud = Array.from(db, d => d > quiet);
  if (!loud.includes(true)) return [];
  // fill dips under 80 ms (inside words), then drop clicks under 70 ms
  let last = -1;
  for (let i = 0; i < N; i++) if (loud[i]) { if (last >= 0 && i - last > 1 && i - last <= 8) loud.fill(true, last, i); last = i; }
  for (let i = 0; i < N;) { if (!loud[i]) { i++; continue; } let j = i; while (j < N && loud[j]) j++; if (j - i < 7) loud.fill(false, i, j); i = j; }
  const out = [];
  for (let i = 0; i < N;) {
    if (loud[i]) { i++; continue; }
    let j = i; while (j < N && !loud[j]) j++;
    const lead = i === 0, tail = j >= N, s = lead ? 0 : i * HOP + air, e = tail ? dur : j * HOP - air;
    if (e - s >= (lead || tail ? .05 : mingap - 2 * air)) out.push([r3(s), r3(e)]);
    i = j;
  }
  return out;
}

/** Pull word edges in to where the voice really starts and stops. */
export function tighten(words, env) {
  const q = t => env.db[Math.min(env.db.length - 1, Math.max(0, Math.floor(t / HOP)))] <= env.quiet;
  return words.map(w => {
    let { s, e } = w;
    while (e - s > .12 && q(s)) s += HOP;
    while (e - s > .12 && q(e - HOP)) e -= HOP;
    return { ...w, s: r3(s), e: r3(e) };
  });
}

const norm = w => w.toLowerCase().replace(/[^a-z0-9']/g, '');
const same = (a, b) => a === b || (a.length > 3 && b.length > 3 && (a.startsWith(b) || b.startsWith(a)));
function lcs(a, b) {
  let p = new Array(b.length + 1).fill(0);
  for (const x of a) { const c = [0]; b.forEach((y, j) => c.push(same(x, y) ? p[j] + 1 : Math.max(p[j + 1], c[j]))); p = c; }
  return p[b.length];
}

/** Marks fillers and repeated takes with off = 'filler' | 'repeat'. The last take is the one that stays. */
export function findMistakes(words) {
  const W = words.map(w => ({ ...w, off: FILLER.test(w.w) ? 'filler' : false }));
  for (let changed = true; changed;) {
    changed = false;
    const k = W.map((_, i) => i).filter(i => !W[i].off), t = k.map(i => norm(W[i].w));
    const drop = (a, b) => { for (let x = a; x < b; x++) W[k[x]].off = 'repeat'; changed = true; };
    // "I want to, I want to show you": the same 2+ words twice in a row
    for (let i = 0; i < k.length && !changed; i++)
      for (let n = Math.min(8, (k.length - i) >> 1); n >= 2 && !changed; n--)
        if (t.slice(i, i + n).every((x, j) => x && x === t[i + n + j])) drop(i, i + n);
    if (changed) continue;
    // a line said again: nearly all of the first take has to come back in the next one, so
    // "You don't have to do X. You don't have to do Y." is left alone
    const starts = k.map((_, i) => i).filter(i => !i || /[.?!,]$/.test(W[k[i - 1]].w) || W[k[i]].s - W[k[i - 1]].e > .25);
    outer: for (const j of starts) for (const i of starts) {
      const n = j - i;
      if (n < 2 || n > 60 || W[k[j]].s - W[k[i]].s > 45) continue;
      if (!same(t[i], t[j]) || (n > 2 && !same(t[i + 1], t[j + 1]))) continue;
      const A = t.slice(i, j), B = t.slice(j, j + Math.ceil(n * 1.25) + 1);
      if (B.length >= n * .8 && lcs(A, B) / n >= (n < 5 ? 1 : .85)) { drop(i, j); break outer; }
    }
  }
  return W;
}

/** All cuts merged into clean [start, end] pairs. words[].off are the words to leave out. */
export function allCuts(env, words, dur) {
  const cuts = [], P = pauses(env);
  const loud = t => env.db[Math.floor(t / HOP)] > env.voice;
  const real = w => w.e - w.s < 1.2;                       // a longer "word" is a timing glitch over a silence
  for (const [s, e] of P) {
    const mid = (s + e) / 2;
    if (s > .001 && e < dur - .001 && words.some(w => !w.off && real(w) && w.s + .05 < mid && mid < w.e - .05)) continue;
    cuts.push([s, e]);
  }
  const kept = words.filter(w => !w.off);
  for (let i = -1; i < kept.length; i++) {
    const a = kept[i], b = kept[i + 1], from = a ? a.e : 0, to = b ? b.s : dur;
    const gone = words.some(w => w.off && w.s >= from - .01 && w.e <= to + .01);
    if (gone) {                                            // words taken out
      const s = a ? from + .06 : 0, e = b ? to - .05 : dur;
      if (e - s > .05) cuts.push([s, e]);
    } else if (a && b && to - from < 1.2 && real(a) && real(b)) {   // a breath between two words
      let s = from + .03, e = to - .03;
      while (s < e && (loud(s) || loud(s - HOP))) s += HOP;
      s += .03;
      while (e > s && (loud(e) || loud(e + HOP))) e -= HOP;
      e -= .03;
      if (e - s >= .1) cuts.push([s, e]);
    }
  }
  return merge(cuts, dur, kept);
}

const MIN_CUT = .12, MIN_KEEP = .3;                        // shorter ones only make the picture jump
export function merge(cuts, dur, kept = []) {
  const m = [];
  for (const [s, e] of [...cuts].sort((a, b) => a[0] - b[0])) {
    const l = m[m.length - 1];
    if (l && s <= l[1]) l[1] = Math.max(l[1], e); else m.push([s, e]);
  }
  const out = [];
  for (const [s, e] of m) {
    if (e - s < MIN_CUT && s > .001 && e < dur - .001) continue;
    const l = out[out.length - 1];
    if (l && s - l[1] < MIN_KEEP && !kept.some(w => l[1] < (w.s + w.e) / 2 && (w.s + w.e) / 2 < s)) l[1] = e;
    else out.push([r3(s), r3(e)]);
  }
  return out;
}

/** The pieces that stay, each with the time it starts in the finished video. */
export function keeps(cuts, dur) {
  const K = []; let t = 0, o = 0;
  for (const [s, e] of [...cuts, [dur, dur]]) { if (s - t > .001) { K.push({ s: t, e: s, o }); o += s - t; } t = e; }
  return K;
}
export const total = K => K.length ? K[K.length - 1].o + K[K.length - 1].e - K[K.length - 1].s : 0;
export function toSrc(K, o) { for (const k of K) if (o < k.o + k.e - k.s) return k.s + Math.max(0, o - k.o); return K.length ? K[K.length - 1].e : 0; }
export function toOut(K, t) { for (const k of K) if (t < k.e) return k.o + Math.max(0, t - k.s); return total(K); }

/** The finished sound: kept pieces joined with a 20 ms cross-fade so nothing clicks. */
export function joinAudio(channels, rate, K) {
  const XF = .02, len = Math.round(total(K) * rate), h = Math.round(XF / 2 * rate);
  return channels.map(ch => {
    const out = new Float32Array(len);
    K.forEach((k, i) => {
      const a = Math.round(k.s * rate), at = Math.round(k.o * rate), n = Math.round((k.o + k.e - k.s) * rate) - at;
      const x0 = i ? -h : 0, x1 = n + (i < K.length - 1 ? h : 0);
      for (let x = x0; x < x1; x++) {
        const v = ch[a + x] || 0, p = at + x;
        if (p < 0 || p >= len) continue;
        let g = 1;
        if (i && x < h) g = Math.sin((x + h) / (2 * h) * Math.PI / 2);
        if (i < K.length - 1 && x >= n - h) g *= Math.cos((x - n + h) / (2 * h) * Math.PI / 2);
        out[p] += v * g;
      }
    });
    return out;
  });
}

/** Captions, split by the same rules as tools/captions.py. Times are in the finished video. */
export function captionChunks(words, K, fixes = {}) {
  const G = []; let cur = null;
  words.forEach((w, i) => {
    if (w.off) return;
    if (cur) {
      const p = words[cur[cur.length - 1]], len = cur.reduce((n, j) => n + words[j].w.length + 1, 0) + w.w.length;
      if (cur.length >= 4 || len > 26 || /[.?!]$/.test(p.w) || toOut(K, w.s) - toOut(K, p.e) > .5) { G.push(cur); cur = null; }
    }
    (cur ||= []).push(i);
  });
  if (cur) G.push(cur);
  const end = total(K);
  return G.map((g, n) => ({
    ids: g, key: g[0], s: toOut(K, words[g[0]].s),
    e: Math.min(end, toOut(K, words[g[g.length - 1]].e) + .6, n + 1 < G.length ? toOut(K, words[G[n + 1][0]].s) : 1e9),
    text: (g[0] in fixes ? fixes[g[0]] : g.map(j => words[j].w).join(' ')).replace(/[.,;:]+$/, '').trim(),
  }));
}
