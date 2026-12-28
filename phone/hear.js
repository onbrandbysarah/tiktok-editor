// From sound to words with the mistakes marked. ask(sound) is the listening model (ears.js), and gives back [{ w, s, e }].
// Runs in the background (listen.js) and in the tests.
import * as C from './cuts.js';
import { tidyNumbers } from './numbers.js';

const mid = w => (w.s + w.e) / 2;

/** Bits of up to 24 s that start and end in a pause, without the long silences. */
export function pieces(env) {
  const P = C.pauses(env), out = []; let s = 0;
  while (env.dur - s > 24) {
    const p = P.filter(p => (p[0] + p[1]) / 2 > s + 8 && (p[0] + p[1]) / 2 < s + 24).sort((a, b) => (b[1] - b[0]) - (a[1] - a[0]))[0];
    const e = p ? (p[0] + p[1]) / 2 : s + 24;
    out.push([s, e]); s = e;
  }
  out.push([s, env.dur]);
  // a long silence inside a bit splits it too: less to listen to
  for (const [a, b] of P) if (b - a > 1) { const i = out.findIndex(x => x[0] < a && x[1] > b); if (i >= 0) out.splice(i, 1, [out[i][0], (a + b) / 2], [(a + b) / 2, out[i][1]]); }
  return out.map(([a, b]) => {
    const p = P.find(p => p[0] < a + .02 && p[1] > a), q = P.find(p => p[0] < b && p[1] > b - .02);
    return [p ? Math.max(a, p[1] - .2) : a, q ? Math.max(a + .1, Math.min(b, q[0] + .25)) : b];
  }).filter(([a, b]) => b - a > .3);
}

/** Exactly where to cut a stretch that's left out: in the pause next to it, or else at the quietest spot close by. */
function seams(env, odd, words) {
  const P = C.pauses(env), low = (t, back, on) => { let best = Math.round(t * 100); const at = best; for (let i = Math.max(0, at - back); i <= Math.min(env.db.length - 1, at + on); i++) if (env.db[i] < env.db[best]) best = i; return best / 100; };
  const near = t => P.find(p => p[1] > t - .2 && p[0] < t + .08);
  for (let i = 0; i < words.length; i++) {
    if (!words[i].off || words[i].off === 'filler') continue;
    let j = i; while (j < words.length && words[j].off) j++;
    const last = words[i - 1], half = last && /[.?!,]$/.test(last.w) && odd.find(([s, e]) => s > last.e - .1 && e < words[i].s + .1);   // half a word before it goes too
    const at = half ? half[0] : words[i].s, p = near(at), next = words[j], q = next && near(next.s);
    words[i].from = p ? p[0] : low(at, 8, 4);
    if (next) words[j - 1].to = q ? Math.max(q[0], q[1] - .02) : low(next.s, 8, 3);
    i = j;
  }
  return words;
}

/** Every word said in one take, plus the odd sounds that aren't words. */
export async function hearTake(pcm, env, ask, step = () => {}) {
  const parts = pieces(env), all = parts.reduce((n, [s, e]) => n + e - s, 0); let words = [], done = 0;
  for (const [s, e] of parts) {
    for (const w of await ask(pcm.slice(Math.floor(s * 16000), Math.floor(e * 16000)))) words.push({ w: w.w, s: s + w.s, e: Math.min(e, s + w.e) });
    step((done += e - s) / all);
  }
  words = C.tighten(words, env);
  // A flat hum it wrote nothing for is an "um", if a closer listen finds no word in it either.
  const odd = C.missed(env, words);
  for (const [s, e] of odd.filter(([s, e]) => C.isHum(pcm, 16000, s, e)).slice(0, 12))
    if ((await ask(pcm.slice(Math.floor(Math.max(0, s - .15) * 16000), Math.floor((e + .15) * 16000)))).every(w => C.FILLER.test(w.w))) words.push({ w: 'um', s, e, off: 'filler' });
  return { words: words.sort((a, b) => a.s - b.s), odd };
}

/** All takes together, with what to leave out marked. heard = [{ words, odd, off }], off = when that take starts. */
export function finish(env, heard) {
  const later = off => w => ({ ...w, s: w.s + off, e: w.e + off });
  return seams(env, heard.flatMap(h => h.odd.map(([s, e]) => [s + h.off, e + h.off])), C.findMistakes(tidyNumbers(heard.flatMap(h => h.words.map(later(h.off))))));
}
