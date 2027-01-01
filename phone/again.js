// Finds a line that was said again in different words, by comparing what the lines mean. The meaning comes from a small free
// model on the phone (all-MiniLM-L6-v2, Apache 2.0). No page code in here, so it can be tested on its own.
import { norm, same, restarts, findMistakes } from './cuts.js';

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

/** "I also need the post production. I also need the editing interface to be so much simpler.": the same opening, a word or two, then the same opening again and a much longer ending. People say this on purpose too ("This is for the moms. This is for the women who..."), so the person is asked. */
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
  const mine = big(A), yours = big(B), shared = mine.filter(w => yours.some(x => same(x, w))).length / Math.max(1, Math.min(mine.length, yours.length));
  if (a.full && alike < .8 && shared < .3) return alike > .84 - .06 * long ? 'maybe' : null;      // two finished lines about the same subject, in other words
  return alike > .84 - .06 * long ? 'yes' : alike > .74 - .1 * long ? 'maybe' : null;
}

/** "I love the colors, I love the fonts, I love how easy it is": the same opening three times is a list. */
const listed = (W, { from, to }) => { const t = W.slice(Math.max(0, from - 24), to + 24).filter(w => !w.off).map(w => norm(w.w)), [a, b] = W.slice(from, to).filter(w => !w.off).map(w => norm(w.w)); return t.filter((w, i) => w === a && t[i + 1] === b).length > 2; };

/**
 * Marks the first try of a line that was said again in other words: off = 'again', or 'maybe' when it could be on purpose. The person is asked about both.
 * mean(texts) gives back one list of numbers per text, for what it means.
 */
export async function sayAgain(words, mean, ended = null) {
  const known = new Map(); let W = words.map(w => ({ ...w }));
  // stopped and started over: the first try goes when it isn't a finished line
  for (let round = 0; ended && round < 12; round++) {
    const R = restarts(W); if (!R.length) break;
    // asked twice: before what they said next, and before a line that has nothing to do with it
    const sure = await ended([...R.map(x => [x.a, x.b]), ...R.map(x => [x.a, 'this is so good'])]), next = sure.slice(0, R.length), alone = sure.slice(R.length), cut = R.filter((x, i) => next[i] < .0015 || next[i] < (x.full ? .02 : .04) && alone[i] < .025);
    // less sure: it goes too, and the person is asked if they meant to say it twice
    const may = cut.length ? [] : R.filter((x, i) => !x.full && x.alike && !listed(W, x) && (next[i] < .2 && alone[i] < .025 || next[i] < .06 && alone[i] < .09 || x.whole));
    if (!cut.length && !may.length) break;
    for (const { from, to } of cut) for (let i = from; i < to; i++) W[i].off ||= 'again';
    for (const { from, to } of may.slice(0, 1)) for (let i = from; i < to; i++) W[i].off ||= 'maybe';
    W = findMistakes(W);
  }
  for (let round = 0; round < 12; round++) {
    const P = pairs(W), need = [...new Set(P.flat().map(l => l.text))].filter(t => !known.has(t));
    if (need.length) (await mean(need)).forEach((v, i) => known.set(need[i], v));
    const L = said(W), inList = ([a, b]) => { const i = L.findIndex(l => l.from === a.from), j = L.findIndex(l => l.to === b.to); return [L[i - 1], L[j + 1]].some(l => l && opening(l.t, b.t) > 2); };      // three in a row is a list
    const all = P.map(p => { const [x, y] = p.map(l => known.get(l.text)); const alike = x.reduce((s, v, i) => s + v * y[i], 0); return { p, alike, is: verdict(p, alike) }; }).filter(x => x.is && !(x.is === 'maybe' && inList(x.p))).sort((a, b) => b.alike - a.alike);
    const sure = all.find(x => x.is === 'yes');
    if (sure) { const [a, b] = sure.p; for (let i = a.from; i < b.from; i++) W[i].off ||= 'again'; continue; }
    if (all[0]) { const [a, b] = all[0].p; for (let i = a.from; i < b.from; i++) W[i].off ||= 'maybe'; continue; }
    // the very same line, with one or two others in between
    const back = L.find((a, i) => a.full && a.t.length > 4 && [L[i + 2], L[i + 3]].some(b => b && Math.abs(a.t.length - b.t.length) < 2 && common(a.t, b.t) >= Math.max(a.t.length, b.t.length) - (a.t.length > 7 ? 1 : 0)));
    if (!back) break;
    for (let i = back.from; i <= back.to; i++) W[i].off ||= 'maybe';
  }
  return W;
}

/* ---------- the same thing covered twice ---------- */
// words that say nothing about the subject
const EMPTY = new Set("a an the and or but so if of to in on at for with from by as is are was were be been am i i'm im you your you're we our we're they them their they're he she his her it it's its this that that's these those there here just really actually like can could will would going gonna want go get got do did does don't not no have has had then when what how why who which up down out all some any one okay ok alright hey um uh well know think say said make now see also more very let let's me my i'll i've you'll about into because".split(' '));
const RECAP = /^(recap|summary|summarize|review|remember|reminder)$/, CUE = /^(okay|ok|alright|hey)$/;
const stem = w => w.replace(/'s$/, '').replace(/(ing|ed|es|s)$/, '');
/** Places where the same words come up in the same order: [place in a, place in b]. */
function inOrder(a, b) {
  const L = Array.from({ length: a.length + 1 }, () => new Uint8Array(b.length + 1)), out = [];
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) L[i][j] = a[i][0] === b[j][0] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  for (let i = 0, j = 0; i < a.length && j < b.length;) if (a[i][0] === b[j][0]) out.push([a[i++][1], b[j++][1]]); else if (L[i + 1][j] >= L[i][j + 1]) i++; else j++;
  return out;
}
/** Someone who talks a thing through and then does all of it again (to the camera, then as a tutorial): the same subjects come back in the same order. Both are whole, so it's only a question: ask = [last word of the first, last word of the second, 1]. */
export function twice(words) {
  const W = words.map(w => ({ ...w })), on = W.flatMap((w, i) => w.off ? [] : [i]), t = on.map(i => norm(W[i].w)), big = t.map(w => !w || EMPTY.has(w) ? '' : stem(w)), n = on.length;
  const start = b => { if (!b) return true; const p = W[on[b - 1]], w = W[on[b]]; return /[.?!]$/.test(p.w) || on[b] === on[b - 1] + 1 && w.s - p.e > .6 || CUE.test(t[b]) && /,$/.test(p.w); };
  const S = t.flatMap((_, b) => start(b) ? [b] : []), found = [];
  for (const b of S) if (b >= 12 && n - b >= 12 && !t.slice(b, b + 6).some(w => RECAP.test(w))) for (const k of [30, 45, 60, 80, 110, 150, 210]) {
    const of = (x, y) => big.slice(x, y).flatMap((w, i) => w ? [[w, x + i]] : []), A = of(Math.max(0, b - k), b), B = of(b, b + k); let at = inOrder(A, B);
    while (at.length > 1 && (at[1][0] - at[0][0] > 25 || at[1][1] - at[0][1] > 25)) at.shift();
    const same = new Set(at.map(x => big[x[0]])).size, share = same / Math.max(1, Math.min(A.length, B.length));
    if (same >= 6 && share >= .5 && same * share >= 3.3) found.push({ b, at, score: same * share });
  }
  const used = [];
  for (const { b, at } of found.sort((x, y) => y.score - x.score)) {
    const a = Math.max(...S.filter(s => s <= at[0][0])), next = S.find(s => s > at[at.length - 1][1]) ?? n, i = on[a], j = on[next - 1];
    if (b - a < 12 || next - b < 12 || used.some(([x, y]) => i <= y && j >= x)) continue;
    used.push([i, j]); for (let k = i; k <= j; k++) if (W[k].ask) delete W[k].ask;
    W[i].ask = [on[b - 1], j, 1];
  }
  return W;
}

/**
 * How sure a small language model is that a line can end where someone stopped (ALBERT base v2, Apache 2.0): it fills in the gap between the two tries,
 * and this is how often it would put a full stop or a comma there. pieces = its word pieces, [[text, score], ...].
 */
export function endings(ort, net, pieces) {
  const at = new Map(pieces.map(([p, score], i) => [p, [i, score]])), STOPS = ['.', '?', '!', ';', '▁.', '▁?'].flatMap(p => at.has(p) ? [at.get(p)[0]] : []), CLS = at.get('[CLS]')[0], SEP = at.get('[SEP]')[0], GAP = at.get('[MASK]')[0], COMMA = at.get(',')[0], UNK = at.get('<unk>')[0];
  const split = word => {                                    // the likeliest way to spell it with the pieces it knows
    const s = '▁' + word, best = [[0, -1, 0]];
    for (let e = 1; e <= s.length; e++) { best[e] = [-1e9, e - 1, UNK]; for (let b = Math.max(0, e - 16); b < e; b++) { const p = at.get(s.slice(b, e)), v = best[b][0] + (p ? p[1] : e - b === 1 ? -30 : -1e9); if (v > best[e][0]) best[e] = [v, b, p ? p[0] : UNK]; } }
    const out = []; for (let e = s.length; e > 0; e = best[e][1]) out.unshift(best[e][2]); return out;
  };
  return async pairs => {
    const out = [];
    for (const [a, b] of pairs) {
      const A = a.split(' ').slice(-30).flatMap(split), ids = [CLS, ...A, GAP, ...b.split(' ').slice(0, 30).flatMap(split), at.get('.')[0], SEP], n = ids.length, of = f => new ort.Tensor('int64', BigInt64Array.from(ids, f), [1, n]);
      const { logits } = await net.run({ input_ids: of(x => BigInt(x)), attention_mask: of(() => 1n), token_type_ids: of(() => 0n) }), V = logits.dims[2], row = logits.data.subarray((A.length + 1) * V, (A.length + 2) * V);
      let top = -1e9; for (const v of row) if (v > top) top = v; let all = 0, stop = 0; for (let i = 0; i < V; i++) all += Math.exp(row[i] - top); for (const i of STOPS) stop += Math.exp(row[i] - top);
      const comma = Math.exp(row[COMMA] - top); out.push((stop + comma) / all);
    }
    return out;
  };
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
