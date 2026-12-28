// Decides which bits of sound to listen to, and in what order, so that nothing said is skipped.
// ask(start, end) gives back what the listening model wrote for that bit: [{ text, timestamp: [from, to] }]. Runs in the background (listen.js) and in the tests.
import * as C from './cuts.js';
import { shapes, echoes, restarts } from './repeats.js';

const mid = w => (w.s + w.e) / 2;

/** Where to join two tries: in the pause before the second one, or at the quietest spot close by. */
function seam(env, P, { a, c, sure }) {
  const low = (t, back, on) => { let best = Math.round(t * 100); const at = best; for (let i = at - back; i <= at + on; i++) if (env.db[i] < env.db[best]) best = i; return best / 100; };
  const p = P.find(p => p[1] > c - .2 && p[0] < c + .08), q = P.find(p => p[1] > a - .2 && p[0] < a + .08);
  if (p) return { a: q ? q[0] : low(a, 8, 4), c: Math.max(p[0], p[1] - .02), sure };
  const to = low(c, 6, 3);
  return { a: a + to - c, c: to, sure };                    // no pause: leave both tries at the very same sound
}

/** Bits of up to 28 s that start and end in a pause. must = times a bit always has to end at. */
export function pieces(env, must = []) {
  const P = C.pauses(env), out = [], stops = [...must].sort((a, b) => a - b);
  let s = P[0]?.[0] === 0 ? Math.max(0, P[0][1] - .2) : 0;
  for (const end of [...stops, env.dur]) {
    while (end - s > 28) {
      const p = P.filter(p => (p[0] + p[1]) / 2 > s + 12 && (p[0] + p[1]) / 2 < s + 28).sort((a, b) => (b[1] - b[0]) - (a[1] - a[0]))[0];
      const e = p ? (p[0] + p[1]) / 2 : s + 28;
      out.push([s, e]); s = e;
    }
    if (end - s > .3) { out.push([s, end]); s = end; }
  }
  // no silence at the ends: the model makes things up when a bit trails off into nothing
  return out.map(([a, b]) => {
    const p = P.find(p => p[0] < a + .02 && p[1] > a), q = P.find(p => p[0] < b && p[1] > b - .02);
    return [p ? Math.max(a, p[1] - .15) : a, q ? Math.max(a + .1, Math.min(b, q[0] + .12)) : b];
  }).filter(([a, b]) => b - a > .25);
}

/** One bit, as words with times in the whole video. */
async function wordsIn(ask, s, e, deep = 0) {
  const w = [];
  for (const { text, timestamp: [a, b] } of await ask(s, e)) {
    const t = text.trim();
    if (/[a-z0-9]/i.test(t) && !/^[\[(♪*]/.test(t) && a < e - s - .02) w.push({ w: t, s: s + a, e: s + Math.max(a + .05, Math.min(b ?? e - s, e - s)) });
  }
  // nobody says this many words this fast: the model got stuck repeating itself, so try it in halves
  if (w.length > 8 + (e - s) * 5.5) return deep > 1 ? [] : [...await wordsIn(ask, s, (s + e) / 2, deep + 1), ...await wordsIn(ask, (s + e) / 2, e, deep + 1)];
  return w;
}

/** Adds what a closer listen found. A sound that still isn't a word is an "um" only if it's one flat hum. */
function addMissed(env, pcm, a, b, gaps) {
  const junk = /^(you|thank|thanks|bye|the)[.!]*$/i, out = [...a];
  for (const [s, e] of gaps) {
    const fresh = b.filter(w => mid(w) > s - .1 && mid(w) < e + .1 && !a.some(x => x.s < mid(w) && mid(w) < x.e && x.e - x.s < 1.2));
    const real = e - s < .7 || fresh.every(w => junk.test(w.w)) ? fresh.filter(w => !junk.test(w.w)) : fresh;   // it makes up "you" and "thank you" for plain noise
    // the word next to the gap, heard once more
    const plain = w => w?.w.toLowerCase().replace(/[^a-z0-9']/g, ''), before = a.filter(w => mid(w) <= s).pop(), after = a.find(w => mid(w) >= e);
    if (real.length === 1 && [before, after].some(w => plain(w) === plain(real[0]))) continue;
    if (real.length) out.push(...real);
    else if (C.isHum(pcm, 16000, s, e)) out.push({ w: 'um', s, e, off: 'filler' });
  }
  return out.sort((x, y) => x.s - y.s);
}

/** Every word said, with the ones to leave out marked. joins = where one take ends and the next begins. */
export async function hearAll(pcm, env, ask, { joins = [], step = () => {} } = {}) {
  // Words said twice are found by sound first, and each time gets listened to on its own.
  const P = C.pauses(env), sound = shapes(pcm, env);
  const again = restarts(sound).map(x => seam(env, P, x));
  const maybe = echoes(sound).filter(x => x.len > .4 && x.left >= .3 && x.left < 2).map(x => P.find(p => p[1] > x.c - .3 && p[0] < x.c + .1)).filter(Boolean).map(p => Math.max(p[0], p[1] - .08));
  const must = []; for (const t of [...joins, ...again.map(x => x.c), ...maybe]) if (!must.some(m => Math.abs(m - t) < .35)) must.push(t);
  const parts = pieces(env, must), all = async (list, n, of) => { const w = []; for (const [i, [s, e]] of list.entries()) { w.push(...await wordsIn(ask, s, e)); step((n + i + 1) / of); } return w; };

  let words = C.tighten(await all(parts, 0, parts.length + 1), env);
  const gaps = C.missed(env, words);
  if (gaps.length) {
    const near = gaps.slice(0, 12).map(([s, e]) => [Math.max(0, s - .15), Math.min(env.dur, e + .15)]);
    words = addMissed(env, pcm, words, C.tighten(await all(near, parts.length, parts.length + near.length), env), gaps);
  }
  for (const { a, c, sure } of again) {                      // the first try goes, if it's surely the same sound or the words agree
    const one = words.filter(w => mid(w) > a && mid(w) < c), two = words.filter(w => mid(w) >= c);
    if (!one.length || !(sure || C.saidAgain(one.map(w => w.w), two.slice(0, one.length * 2 + 2).map(w => w.w)))) continue;
    one.forEach(w => { w.off ||= 'repeat'; w.s = Math.max(w.s, a); w.e = Math.min(w.e, c); });
    one[0].from = a; one[one.length - 1].to = c;
  }
  return C.findMistakes(words);
}
