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

/** When the words typed for a pop-up are said, or null. */
export function whenSaid(hint, L) {
  const H = hint.split(/\s+/).map(norm).filter(Boolean), W = L.flatMap(l => l.words);
  let best = null;
  for (let i = 0; H.length && i < W.length; i++) {
    let at = i, hit = 0;                                     // in order, with room for a word or two in between
    for (const h of H) for (let j = at; j < Math.min(W.length, i + H.length + 2); j++) if (same(h, norm(W[j].w))) { hit++; at = j + 1; break; }
    if (hit / H.length > (best?.hit ?? .59) && same(H[0], norm(W[i].w))) best = { hit: hit / H.length, s: W[i].s };
  }
  return best && best.s;
}

/**
 * items: [{ hint, max }] in the order they were added; looks[i][line] = how well item i fits what's said (0 to 1), if known.
 * Gives back [{ s, d }] in seconds of the finished video.
 */
export function place(items, words, K, looks = null) {
  const len = total(K), L = lines(words, K), n = items.length, first = Math.min(1.5, len / 4);
  const said = items.map(x => x.hint ? whenSaid(x.hint, L) : null), rest = [...items.keys()].filter(i => said[i] == null), at = [...said];
  if (L.length >= rest.length && rest.length) {
    // They come up in the order they were added; each picks the line that fits it best, spread out when nothing stands out.
    const score = (i, r, j) => (looks?.[i] ? 2 * looks[i][j] : 0) + (CUE.test(L[j].text) ? .4 : 0) - 1.2 * Math.abs((L[j].s + L[j].e) / 2 / len - (r + .5) / rest.length) - (L[j].e < first ? 1 : 0);
    const S = [], from = [];
    rest.forEach((i, r) => {
      S[r] = []; from[r] = []; let best = r ? -1e9 : 0, b = -1;
      L.forEach((_, j) => { if (r && j && S[r - 1][j - 1] > best) { best = S[r - 1][j - 1]; b = j - 1; } S[r][j] = j < r ? -1e9 : best + score(i, r, j); from[r][j] = b; });
    });
    let j = S[rest.length - 1].reduce((a, v, k, all) => v > all[a] ? k : a, 0);
    for (let r = rest.length - 1; r >= 0; r--) { at[rest[r]] = L[j].s; j = from[r][j]; }
  } else rest.forEach((i, r) => { at[i] = first + (len - first) * r / rest.length; });
  const out = [], order = [...items.keys()].sort((a, b) => at[a] - at[b]); let end = 0;
  order.forEach((i, k) => {
    const s = Math.min(Math.max(at[i], said[i] == null ? first : 0, end), Math.max(0, len - 1)), next = k + 1 < order.length ? Math.max(at[order[k + 1]], s + 1.5) : len;
    const d = Math.max(.5, Math.min(items[i].max, next - s, len - s));
    out[i] = { s, d }; end = s + d;
  });
  return out;
}
