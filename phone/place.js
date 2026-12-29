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

// People often just ask for it out loud: "a video of baby Mia", "Brian pops up".
const KIND = /^(videos?|clips?|pictures?|pics?|photos?|images?|screenshots?|overlays?)$/, SKIP = /^(a|an|the|my|our|your|this|that|me|of|with|to|have|make|show|and|then|let|get|see|it|is|when|i|say|talk|about|put|here|at|part|where|on|in|for)$/;
/** The places a pop-up could come up: each time one is asked for, starting at its name, and every other line. */
export function openings(words, K) {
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

/** When the words typed for a pop-up are said, or null. */
export function whenSaid(hint, L) {
  const W = L.flatMap(l => l.words), all = hint.split(/\s+/).map(norm).filter(Boolean), close = (a, b) => same(a, b) || a.length > 2 && b.length > 2 && a[0] === b[0] && Math.abs(a.length - b.length) < 2 && off1(a, b);
  const find = H => {
    let best = null;
    for (let i = 0; H.length && i < W.length; i++) {
      let at = i, hit = 0;                                   // in order, with room for a word or two in between
      for (const h of H) for (let j = at; j < Math.min(W.length, i + H.length + 2); j++) if (close(h, norm(W[j].w))) { hit++; at = j + 1; break; }
      if (hit / H.length > (best?.hit ?? .59) && close(H[0], norm(W[i].w))) best = { hit: hit / H.length, s: W[i].s };
    }
    return best && best.s;
  };
  // "when I say Brian", "picture of Brian": it's the name that counts
  const key = all.filter(h => !SKIP.test(h) && !KIND.test(h)); let from = key.length ? all.indexOf(key[0]) : 0;
  while (from && /^(a|an|the|my|our|your)$/.test(all[from - 1])) from--;
  return find(all.slice(from)) ?? find(key) ?? key.sort((a, b) => b.length - a.length).filter(h => h.length > 2).map(h => find([h])).find(s => s != null) ?? null;
}
/** The same word but for one letter, as in Mia and Mya. */
function off1(a, b) { let i = 0; while (i < a.length && a[i] === b[i]) i++; return a.slice(i + 1) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i) || a.slice(i) === b.slice(i + 1); }

const orders = a => a.length < 2 ? [a] : a.flatMap((x, i) => orders([...a.slice(0, i), ...a.slice(i + 1)]).map(o => [x, ...o]));

/**
 * items: [{ hint, max }] in the order they were added; looks[i][j] = how well item i fits opening j (0 to 1), if known.
 * Gives back [{ s, d }] in seconds of the finished video.
 */
export function place(items, words, K, looks = null) {
  const len = total(K), L = openings(words, K), n = items.length, first = Math.min(1.5, len / 4);
  const said = items.map(x => x.hint ? whenSaid(x.hint, lines(words, K)) : null), rest = [...items.keys()].filter(i => said[i] == null), at = [...said], sure = said.map(s => s != null);
  if (L.length >= rest.length && rest.length) {
    // They come up in the order they were added; each picks the line that fits it best, spread out when nothing stands out.
    const score = (i, r, j) => (looks?.[i] ? 2 * looks[i][j] : 0) + (L[j].asked ? 1.6 : CUE.test(L[j].text) ? .4 : 0) - 1.2 * Math.abs((L[j].s + L[j].e) / 2 / len - (r + .5) / rest.length) - (L[j].e < first && !L[j].asked ? 1 : 0) - (said.some(s => s != null && Math.abs(s - L[j].s) < (L[j].asked ? 1 : 3)) ? (L[j].asked ? 3 : 1) : 0) - (L[j].s > len - 2 && !L[j].asked ? 1 : 0);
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
    out[i] = { s, d }; end = s + d;
  });
  return out;
}
