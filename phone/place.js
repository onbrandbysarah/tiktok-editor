// Decides when each picture or video pop-up comes up. No page code in here, so it can be tested on its own.
import { norm, same, toOut, total } from './cuts.js';

const CUE = /\b(here'?s|here is|this is|these are|look at|as you can see|you can see|check (this|it|out)|screenshot|picture|photo|see this|like this|for example)\b/i;

/** What's said in the finished video, line by line, with when each line starts and ends. */
export function lines(words, K) {
  const L = []; let cur = null, last = null;
  for (const w of words) {
    if (w.off) continue;
    const s = toOut(K, w.s), e = toOut(K, w.e);
    if (cur && (/[.?!]$/.test(last.w) || s - last.o > .5 || cur.words.length >= 14)) cur = null;
    if (!cur) L.push(cur = { words: [], s });
    cur.words.push({ w: w.w, s }); cur.e = e; last = { w: w.w, o: e };
  }
  return L.map(l => ({ ...l, text: l.words.map(w => w.w).join(' ') }));
}

// People often just ask for it out loud: "a video of little Nia", "Oscar pops up".
const KIND = /^(videos?|clips?|pictures?|pics?|photos?|images?|screenshots?|overlays?)$/, SKIP = /^(a|an|the|my|our|your|this|that|me|of|with|to|have|make|show|and|then|let|get|see|it|is|when|i|say|talk|about|put|here|at|part|where|on|in|for)$/;
export const SHOW = /^(this|these|here|heres|look|see|there|pictures?|pics?|photos?|screenshots?|images?|videos?|clips?)$/;
/**
 * The places a pop-up could come up: each time one is asked for, starting at its name, each time they point, and every other line.
 * runs = when they point, from spot.js. Pointing while saying "this" or "right here" is as good as asking for it; only pointing says less.
 */
export function openings(words, K, runs = []) {
  const all = base(words, K), free = [...runs];
  for (const o of all) if (o.asked) {
    const mine = free.filter(r => !r.low && r.s < (o.e ?? o.s) + 1.5 && r.e > o.s - 1); if (!mine.length) continue;
    o.run = mine.sort((a, b) => b.n - a.n)[0]; for (const r of mine) free.splice(free.indexOf(r), 1);
  }
  const L = lines(words, K), W = L.flatMap(l => l.words);
  for (const r of free) {
    const near = W.filter(w => w.s > r.s - .5 && w.s < r.e + 1.6 && SHOW.test(norm(w.w)) && !all.some(o => o.asked && w.s > o.s - 1.5 && w.s < o.e)), called = near.find(w => w.s > r.s - .3 && w.s < r.e + .3), first = W.find(w => Math.abs(w.s - r.s) < .35);
    const s = (called || first)?.s ?? r.s, l = L.findLast(l => l.s <= s + .01) || L[0], o = { s, e: Math.max(s + .5, l?.e ?? r.e), text: l?.text || '', run: r, called: near.length > 0 && !r.low && r.n > 2 };
    const k = all.findIndex(x => !x.asked && !x.run && Math.abs(x.s - (l?.s ?? -9)) < .01);      // it takes the place of its line
    if (k >= 0) all[k] = o; else all.push(o);
  }
  // "make a list just like this." They'd show it then, also where the pointing can't be seen. It comes up with the thing they name just before.
  W.forEach((w, i) => {
    if (i < 2 || !/^(this|these)$/.test(norm(w.w)) || norm(W[i - 1].w) !== 'like' || !/^(just|exactly|looks?)$/.test(norm(W[i - 2].w)) || !/[.,!?]$/.test(w.w) && W[i + 1]?.s < w.s + .6) return;
    const s = W.find(v => v.s > W[i - 2].s - .9).s; if (all.some(o => (o.asked || o.called) && o.s > s - 2 && o.s < w.s + .5)) return;
    const k = all.findLastIndex(o => o.s <= w.s && !o.run && !o.asked), o = { s, e: w.s + .5, text: all[k]?.text || '', called: true, show: true };
    if (k >= 0) all[k] = o; else all.push(o);
  });
  return all.sort((a, b) => a.s - b.s);
}
function base(words, K) {
  return lines(words, K).flatMap(l => {
    const W = l.words.map(w => norm(w.w)), asks = [];
    const ask = (a, b) => {                                  // words a to b name it
      while (a < b && SKIP.test(W[a])) a++; while (b > a && SKIP.test(W[b - 1])) b--;
      if (a < b && !asks.some(q => a < q.b && b > q.a)) asks.push({ a, b, s: l.words[a].s, e: l.words[b]?.s ?? l.e, text: l.words.slice(a, b).map(w => w.w).join(' '), asked: true });
    };
    const pop = i => /^popups?$/.test(W[i]) || /^(pops?|popping|shows?|comes?)$/.test(W[i]) && W[i + 1] === 'up' ;
    W.forEach((w, i) => { if (KIND.test(w) && W[i + 1] === 'of') { let b = i + 2; while (b < W.length && b < i + 6 && !pop(b) && !/[,.?!]$/.test(l.words[b - 1].w)) b++; if (!/[.?!]$/.test(l.words[i + 1].w)) ask(i + 2, b); } });
    W.forEach((w, i) => { if (i && /^pop/.test(w) && pop(i)) ask(Math.max(0, i - 2), i); });
    return asks.length ? asks.sort((p, q) => p.a - q.a) : [l];
  });
}

/** When the words typed for a pop-up are said, or null. Said more than once: when they point, if they do. */
export function whenSaid(hint, L, runs = []) {
  const W = L.flatMap(l => l.words), all = hint.split(/\s+/).map(norm).filter(Boolean), close = (a, b) => same(a, b) || a.length > 2 && b.length > 2 && a[0] === b[0] && Math.abs(a.length - b.length) < 2 && off1(a, b);
  const find = H => {
    let best = null;
    for (let i = 0; H.length && i < W.length; i++) {
      let at = i, hit = 0;                                   // in order, with room for a word or two in between
      for (const h of H) for (let j = at; j < Math.min(W.length, i + H.length + 2); j++) if (close(h, norm(W[j].w))) { hit++; at = j + 1; break; }
      const fit = hit / H.length + (runs.some(r => r.s < W[i].s + 1.5 && r.e > W[i].s - 1) ? .3 : 0);
      if (hit / H.length > .59 && fit > (best?.fit ?? 0) && close(H[0], norm(W[i].w))) best = { fit, s: W[i].s };
    }
    return best && best.s;
  };
  // "when I say Oscar", "picture of Oscar": it's the name that counts
  const key = all.filter(h => !SKIP.test(h) && !KIND.test(h)); let from = key.length ? all.indexOf(key[0]) : 0;
  while (from && /^(a|an|the|my|our|your)$/.test(all[from - 1])) from--;
  return find(all.slice(from)) ?? find(key) ?? key.sort((a, b) => b.length - a.length).filter(h => h.length > 2).map(h => find([h])).find(s => s != null) ?? null;
}
/** The same word but for one letter, as in Nia and Nya. */
function off1(a, b) { let i = 0; while (i < a.length && a[i] === b[i]) i++; return a.slice(i + 1) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i) || a.slice(i) === b.slice(i + 1); }

const orders = a => a.length < 2 ? [a] : a.flatMap((x, i) => orders([...a.slice(0, i), ...a.slice(i + 1)]).map(o => [x, ...o]));

/**
 * items: [{ hint, max }] in the order they were added; looks[i][j] = how well item i fits opening j (0 to 1), if known.
 * runs = when they point. Gives back [{ s, d, run }] in seconds of the finished video.
 */
export function place(items, words, K, looks = null, runs = []) {
  const len = total(K), L = openings(words, K, runs).map(l => ({ ...l, pull: l.asked ? l.run ? 2.8 : 1.6 : l.called ? 1.6 : (CUE.test(l.text) ? .4 : 0) + (l.run ? .4 : 0), named: l.asked, asked: l.asked || l.called })), n = items.length, first = Math.min(1.5, len / 4);
  const said = items.map(x => x.hint ? whenSaid(x.hint, lines(words, K), runs) : null), rest = [...items.keys()].filter(i => said[i] == null), at = [...said], sure = said.map(s => s != null);
  if (L.length >= rest.length && rest.length) {
    // They come up in the order they were added; each picks the line that fits it best, spread out when nothing stands out.
    const score = (i, r, j) => (looks?.[i] ? 2 * looks[i][j] : 0) + L[j].pull - 1.2 * Math.abs((L[j].s + L[j].e) / 2 / len - (r + .5) / rest.length) - (L[j].e < first && !L[j].asked ? 1 : 0) - (said.some(s => s != null && Math.abs(s - L[j].s) < (L[j].asked ? 1 : 3)) ? (L[j].asked ? 3 : 1) : 0) - (L[j].s > len - 2 && !L[j].named ? 1 : 0);
    const fit = order => {
      const S = [], from = [], pick = [];
      order.forEach((i, r) => {
        S[r] = []; from[r] = []; let best = r ? -1e9 : 0, b = -1;
        L.forEach((_, j) => { if (r && j && S[r - 1][j - 1] > best) { best = S[r - 1][j - 1]; b = j - 1; } S[r][j] = j < r ? -1e9 : best + score(i, r, j); from[r][j] = b; });
      });
      let j = S[order.length - 1].reduce((a, v, k, all) => v > all[a] ? k : a, 0); const total = S[order.length - 1][j];
      for (let r = order.length - 1; r >= 0; r--) { pick[r] = j; j = from[r][j]; }
      return { total, pick, order };
    };
    // Asked for out loud in another order than they were added? Only when the pictures clearly say so.
    let { pick, order, total: top } = fit(rest);
    if (looks && rest.length < 5 && L.some(l => l.asked)) for (const o of orders(rest)) {
      const wrong = o.reduce((n, x, a) => n + o.slice(a).filter(y => y < x).length, 0), f = fit(o);
      if (f.total - wrong > top) ({ pick, order } = f), top = f.total - wrong;
    }
    order.forEach((i, r) => { at[i] = L[pick[r]].s; sure[i] = !!L[pick[r]].asked; });
  } else rest.forEach((i, r) => { at[i] = first + (len - first) * r / rest.length; });
  const out = [], order = [...items.keys()].sort((a, b) => at[a] - at[b]); let end = 0;
  order.forEach((i, k) => {
    const s = Math.min(Math.max(at[i], sure[i] ? 0 : first, end), Math.max(0, len - 1)), next = k + 1 < order.length ? Math.max(at[order[k + 1]], s + 1.5) : len;
    const d = Math.max(.5, Math.min(items[i].max, next - s, len - s));
    const run = L.find(l => l.run && Math.abs(l.s - s) < .05)?.run || runs.find(r => !r.low && r.n > 2 && r.s < s + 1.5 && r.e > s - .9) || null;
    out[i] = { s, d, run }; end = s + d;
  });
  return out;
}
