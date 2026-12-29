// Finds a line that was said again in different words, by comparing what the lines mean. The meaning comes from a small free
// model on the phone (all-MiniLM-L6-v2, Apache 2.0). No page code in here, so it can be tested on its own.
import { norm, same } from './cuts.js';

const LITTLE = /^(a|an|the|and|so|but|or|if|for|from|like|just|because|cause|then|that|this|these|to|in|on|of|at|with|is|are|was|were|be|am|you|i|we|they|he|she|it|my|your|our|their|his|her|its|you're|i'm|we're|they're|it's|i'll|you'll|do|does|did|have|has|had|gonna|going|can|will|would|really|very|well|okay|now|here|there|what|when|how|not|don't)$/;
const HANGS = /^(a|an|the|and|so|but|or|if|for|from|like|because|cause|to|in|of|at|with|is|are|was|were|my|your|our|their|his|its|you're|i'm|we're|they're|it's|i|we|they|he|she|gonna|can|will|would|than|very|as|into|about)$/;
const NOT = /^(no|not|never|nobody|nothing|none|without|stop|cannot)$|n't$/;
// lists and stories say these one after another on purpose
const STEP = /^(first|second|third|next|then|two|three|four|five|finally|also|another|or)$/;

/** The lines as they were said: up to a full stop or a clear pause. from, to = places in words. */
export function said(words) {
  const L = []; let cur = null, last = null;
  words.forEach((w, i) => {
    if (w.off) return;
    if (cur && (/[.?!]$/.test(last.w) || w.s - last.e > .45 && !words[i - 1].off)) { cur.gap = w.s - last.e; cur = null; }
    if (!cur) L.push(cur = { from: i, t: [], text: '', full: false, gap: 9 });
    cur.to = i; cur.t.push(norm(w.w)); cur.text += (cur.text && ' ') + w.w; cur.full = /[.?!]$/.test(w.w); last = w;
  });
  return L;
}
/** The pairs worth comparing: a line and what comes right after it, also when one of them came out in two pieces. */
export function pairs(words) {
  const L = said(words), P = [], join = (a, b) => ({ from: a.from, to: b.to, t: [...a.t, ...b.t], text: a.text + ' ' + b.text, full: b.full, gap: b.gap });
  L.forEach((a, i) => {
    const b = L[i + 1], c = L[i + 2]; if (!b) return;
    P.push([a, b]);
    if (c && b.t.length < 3) P.push(a.full ? [a, join(b, c)] : [join(a, b), c]);      // "So...", "no, wait..."
    else if (c && !b.full && b.gap < 1.5) P.push([a, join(b, c)]);
    if (c && !a.full && a.t.length < 7 && b.t.length > 2) P.push([join(a, b), c]);
  });
  return P.filter(([a, b]) => a.t.length > 3 && b.t.length > 3 && a.t.length < 45 && b.t.length < 60);
}
const common = (a, b) => { let p = new Array(b.length + 1).fill(0); for (const x of a) { const c = [0]; b.forEach((y, j) => c.push(same(x, y) ? p[j] + 1 : Math.max(p[j + 1], c[j]))); p = c; } return p[b.length]; };

/** "I also need the post production. I also need the editing interface to be so much simpler.": the same opening, a word or two, then the same opening again and a much longer ending. People say this on purpose too ("This is for the moms. This is for the women who..."), so it's only ever a question. */
const opening = (A, B) => { let m = 0; while (m < A.length && m < B.length && same(A[m], B[m])) m++; return m; };
export const startedOver = (A, B) => { const m = opening(A, B), rest = A.length - m; return m > 3 && rest > 0 && rest < 3 && B.length - m > 2 * rest + 1 && !A.some(w => NOT.test(w)); };

/** 'yes' = said again, the first one can go. 'maybe' = worth asking. alike = how close in meaning they are, up to 1. */
export function verdict([a, b], alike) {
  const A = a.t, B = b.t, big = t => t.filter(w => !LITTLE.test(w)), quit = HANGS.test(A[A.length - 1]);      // never finished. (A missing full stop says little: the listening model often leaves it out.)
  const tail = big(A).slice(-1)[0], n = Math.min(A.length, B.length), over = common(A, B) / n;
  if (A.some(w => NOT.test(w)) !== B.some(w => NOT.test(w)) && !quit) return null;                          // "You need it. You do not need it."
  if (/\?$/.test(a.text) !== /\?$/.test(b.text) || /^(yes|yeah|yep|absolutely)$/.test(B[0])) return null;    // a question and its answer
  if (!quit && alike < .82 && tail && B.slice(0, 4).some(w => same(tail, w))) return null;                       // "You need a plan. A plan tells you..."
  const step = t => t.slice(0, 4).find(w => STEP.test(w)); if (step(A) && step(B) && step(A) !== step(B)) return null;   // "The first thing... The second thing..."
  if (!quit && startedOver(A, B)) return 'maybe';
  if (!quit && Math.max(A.length, B.length) > 2 * n + 1) return null;      // a second try is about as long as the first
  if (!quit && !(alike > .89 && n > 7) && n <= 9 && over >= .5 && Math.abs(A.length - B.length) < 3) return null;                     // "My son loves it. My daughter loves it."
  const long = Math.min(1, (n - 4) / 4);                     // very short lines are often said again on purpose
  if (quit) return alike > .56 ? 'yes' : alike > .48 ? 'maybe' : null;
  return alike > .84 - .06 * long ? 'yes' : alike > .74 - .1 * long ? 'maybe' : null;
}

/**
 * Marks the first try of a line that was said again in other words: off = 'again'. One it isn't sure about gets ask = its last word.
 * mean(texts) gives back one list of numbers per text, for what it means.
 */
export async function sayAgain(words, mean) {
  const W = words.map(w => ({ ...w })), known = new Map();
  for (let round = 0; round < 12; round++) {
    const P = pairs(W), need = [...new Set(P.flat().map(l => l.text))].filter(t => !known.has(t));
    if (need.length) (await mean(need)).forEach((v, i) => known.set(need[i], v));
    const L = said(W), inList = ([a, b]) => { const i = L.findIndex(l => l.from === a.from), j = L.findIndex(l => l.to === b.to); return [L[i - 1], L[j + 1]].some(l => l && opening(l.t, b.t) > 2); };      // three in a row is a list
    const all = P.map(p => { const [x, y] = p.map(l => known.get(l.text)); const alike = x.reduce((s, v, i) => s + v * y[i], 0); return { p, alike, is: verdict(p, alike) }; }).filter(x => x.is && !(x.alike < .74 && startedOver(x.p[0].t, x.p[1].t) && inList(x.p))).sort((a, b) => b.alike - a.alike);
    const sure = all.find(x => x.is === 'yes');
    if (sure) { const [a, b] = sure.p; for (let i = a.from; i < b.from; i++) W[i].off ||= 'again'; continue; }
    const taken = [];
    for (const { p: [a, b] } of all) if (!taken.some(([s, e]) => a.from <= e && b.to >= s)) { taken.push([a.from, b.to]); W[a.from].ask = [b.from - 1, b.to]; }
    break;
  }
  return W;
}

/** The model itself. ort = the engine, net = the model, vocab = its word pieces with their numbers. */
export function meanings(ort, net, vocab) {
  const pieces = text => {
    const out = [];
    for (const w of text.normalize('NFD').replace(/\p{Mn}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+|[^\s\p{L}\p{N}]/gu) || []) {
      const own = []; let i = 0;
      while (i < w.length) { let e = w.length; while (e > i && vocab[(i ? '##' : '') + w.slice(i, e)] === undefined) e--; if (e === i) { own.length = 0; own.push(vocab['[UNK]']); break; } own.push(vocab[(i ? '##' : '') + w.slice(i, e)]); i = e; }
      out.push(...own);
    }
    return [vocab['[CLS]'], ...out.slice(0, 126), vocab['[SEP]']];
  };
  return async texts => {
    const all = [];
    for (const t of texts) {
      const ids = pieces(t), n = ids.length, of = f => new ort.Tensor('int64', BigInt64Array.from(ids, f), [1, n]);
      const { data } = (await net.run({ input_ids: of(x => BigInt(x)), attention_mask: of(() => 1n), token_type_ids: of(() => 0n) })).last_hidden_state, d = data.length / n, v = new Float32Array(d);
      for (let i = 0; i < data.length; i++) v[i % d] += data[i];
      const size = Math.hypot(...v) || 1; all.push(v.map(x => x / size));
    }
    return all;
  };
}
