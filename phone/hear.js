// From sound to words with the mistakes marked. ask(sound) is the listening model (ears.js), and gives back [{ w, s, e }].
// Runs in the background (listen.js) and in the tests.
import * as C from './cuts.js';
import { tidyNumbers } from './numbers.js';
import { pitches } from './ears.js';
import { stills, guard } from './still.js';
import { asides } from './aside.js';

const mid = w => (w.s + w.e) / 2;
// the last word before a silence is often written down as lasting all through it, so only the start of a long one counts
const spoken = w => (w.s + Math.min(w.e, w.s + .3 + .1 * C.norm(w.w).length)) / 2;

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

/**
 * Exactly where to cut each stretch that's left out. A phrase said twice can be joined before, after or at any word inside it,
 * so this tries them all: best is a pause on both sides, next best a spot where the two tries sound the same.
 */
function seams(env, odd, words, pcm) {
  const P = C.around(C.pauses(env), env, words), at = t => Math.max(0, Math.min(env.db.length - 1, Math.round(t * 100))), same = (a, b) => a && b && !b.off && C.norm(a.w) === C.norm(b.w);
  let ears = null; const sound = () => ears ||= pitches(pcm);       // only worked out when it's needed
  // the pause just before a word, if there is one (the word's own time can be a little off right after a pause)
  const rest = i => { const w = words[i], b = words[i - 1]; return w && P.filter(p => p[1] > w.s - .25 && p[0] < w.s + .1 && (!b || p[1] > b.s - .1)).sort((x, y) => (y[1] - y[0]) - (x[1] - x[0]))[0]; };
  const alike = (a, c) => { const { data, T } = sound(); let d = 0; for (let k = -3; k <= 3; k++) for (let b = 0; b < 80; b += 2) d += (data[b * T + Math.max(0, Math.min(T - 1, a + k))] - data[b * T + Math.max(0, Math.min(T - 1, c + k))]) ** 2; return Math.sqrt(d / 280); };
  // where a word really starts: sound right before it that no word was heard for belongs to it
  const start = i => { const w = words[i], b = words[i - 1], o = odd.find(([s, e]) => e < w.s + .05 && e > w.s - .15 && (!b || s > b.e - .05)); return o ? o[0] : w.s; };
  for (let i = 0; i < words.length; i++) {
    if (!words[i].off || words[i].off === 'filler') continue;
    let j = i; while (j < words.length && words[j].off) j++;
    let lo = 0, hi = 0;
    if (j < words.length) { while (i + lo > 0 && !words[i + lo - 1].off && C.norm(words[i + lo - 1].w) === C.norm(words[j + lo - 1].w)) lo--; while (hi < j - i && same(words[i + hi], words[j + hi])) hi++; }
    let best = null;
    for (let d = lo; d <= hi; d++) {
      const x = i + d, y = j + d, p = rest(x), q = y < words.length ? rest(y) : [0, env.dur], ends = x > 0 && /[.?!]$/.test(words[x - 1].w);
      if (p && q || y >= words.length) { const cost = -2 - (ends ? 1 : 0) - Math.min(.5, p ? p[1] - p[0] : 0) - Math.min(.5, q[1] - q[0]); if (!best || cost < best.cost) best = { cost, d, from: p ? p[0] : words[x].s, to: y >= words.length ? env.dur : Math.max(q[0], q[1] - .02) }; continue; }
      if (best?.cost < -1.5) continue;
      const sx = start(x), sy = start(y);
      if (p || q) {                                          // a pause on one side: the other side only has to be soft
        const w = p ? sy : sx; let t = at(w); for (let k = at(w - .12); k <= at(w + .01); k++) if (env.db[k] < env.db[t]) t = k;
        const cost = (q ? .2 : .35) + Math.max(0, env.db[t] - env.quiet) / 15 + (!q && d === hi ? .3 : 0); if (!best || cost < best.cost) best = { cost, d, from: p ? p[0] : t / 100, to: q ? Math.max(q[0], q[1] - .02) : t / 100 };
      }
      for (let a = at(sx - .12); a <= at(sx + .08); a++) for (let c = at(sy - .12); c <= at(sy + .08); c++) {
        const loud = Math.max(0, Math.max(env.db[a], env.db[c]) - env.quiet) / 15, step = Math.abs(env.db[a] - env.db[c]) / 12, cost = alike(a, c) * (.35 + .65 * Math.min(1, loud)) + loud * .6 + step * .4 + (d === hi ? .3 : d === lo ? .15 : 0);
        if (!best || cost < best.cost) best = { cost, d, from: a / 100, to: c / 100 };
      }
    }
    if (!best) { i = j; continue; }
    // a word or three said again in one breath, with no clean place to cut: a clipped word sounds worse than leaving it
    if (best.cost > .9 && j - i < 4 && words[i].off === 'repeat') { for (let k = i; k < j; k++) words[k].off = false; i = j; continue; }
    for (let k = i; k < i + best.d; k++) words[k].off = false; for (let k = j; k < j + best.d; k++) words[k].off = 'repeat';
    for (let k = j + best.d; k < j; k++) words[k].off = false; for (let k = i + best.d; k < i; k++) words[k].off = 'repeat';
    const x = i + best.d, y = j + best.d, last = words[x - 1];
    const half = best.d === 0 && last && /[.?!,]$/.test(last.w) && odd.find(([s, e]) => s > last.e - .1 && e < words[x].s + .1);      // half a word before it goes too
    if (half) best.from = P.find(p => p[1] > half[0] - .2 && p[0] < half[0] + .05)?.[0] ?? half[0];
    words[x].from = best.from; words[y - 1].to = best.cost > -1.5 ? best.to + inStep(pcm, best.from, best.to) : best.to;
    i = Math.max(j, y);
  }
  return words;
}
/** A nudge of a few thousandths of a second, so the two sound waves line up where they join. */
function inStep(pcm, a, c) {
  const A = Math.round(a * 16000), B = Math.round(c * 16000), n = 240; let best = 0, top = -2;
  for (let k = -100; k <= 100; k += 2) { let ab = 0, aa = 1e-9, bb = 1e-9; for (let i = -n; i < n; i++) { const x = pcm[A + i] || 0, y = pcm[B + k + i] || 0; ab += x * y; aa += x * x; bb += y * y; } const r = ab / Math.sqrt(aa * bb); if (r > top) { top = r; best = k; } }
  return best / 16000;
}

/**
 * "Uh" and "um". The listening model leaves nearly all of them out of what it writes, so they're found in the sound: a voice that holds
 * one vowel, where there's no word. A real word can be held too ("sooo good"), so each one is checked by listening: nothing but a hum
 * in the sound itself, and the words around it stay the same when it's taken out.
 */
export async function ums(pcm, env, ask, words) {
  const cut = (a, b) => pcm.subarray(Math.max(0, Math.round(a * 16000)), Math.max(0, Math.round(b * 16000))), plain = ws => ws.filter(w => !HUM.test(w.w)).map(w => C.norm(w.w)).filter(Boolean);
  const out = words.map(w => ({ ...w })); let tries = 0;
  for (const [s, e] of C.held(pcm, env, pitches(pcm), words)) {
    if (++tries > 80) break;
    if (plain(await ask(cut(s - .06, e + .06))).length) continue;
    const lone = [s - .04, e + .03].every(t => env.db.subarray(Math.max(0, Math.round(t * 100) - 3), Math.round(t * 100) + 3).some(d => d < env.voice));      // quiet on both sides: if it were a word, it would have heard it
    const from = s - 1.3, to = e + 1.3, a = cut(from, s), b = cut(e, to), less = new Float32Array(a.length + b.length); less.set(a); less.set(b, a.length);
    const after = lone ? [] : plain(await ask(less)), stays = ws => { const n = ws.length - C.lcs(ws, after); return !n || n === 1 && C.lcs(ws.filter(w => !TINY.test(w)), after.filter(w => !TINY.test(w))) === ws.filter(w => !TINY.test(w)).length; };      // it hears an "of" or an "a" one time and not the next
    // (the words at both ends of that bit can be cut in half, so they don't count)
    if (!lone && !stays(plain(words.filter(w => w.s > from + .1 && Math.min(w.e, w.s + .5) < to - .1))) && !stays(plain(await ask(cut(from, to))).slice(1, -1))) continue;
    for (const w of out) if (w.off !== 'filler') { if (w.s < s && w.e > s) w.e = s; else if (w.s >= s && w.s < e) { w.s = e; w.e = Math.max(w.e, e + .08); } }
    for (let i = out.length - 1; i >= 0; i--) if (out[i].off === 'filler' && out[i].s < e && out[i].e > s) out.splice(i, 1);
    out.push({ w: 'um', s, e, off: 'filler', from: s, to: e });
  }
  return out;
}
const TINY = /^(a|an|the|of|in|on|to|at|and|is|him|it)$/;
const HUM = /^(u+h+|u+m+|h+u+h+|o+h+|a+h+|a+w+|h*m+|e+r+m*|e+h+)?[,.!?]*$/i;

/** Every word said in one take, plus the odd sounds that aren't words. */
export async function hearTake(pcm, env, ask, step = () => {}, talking = null) {
  let still = null; try { if (talking) still = stills(await talking(pcm), env.dur); } catch (e) { console.warn(e); }      // without it, the loudness has to do
  env = { ...env, still };
  const parts = pieces(env), all = parts.reduce((n, [s, e]) => n + e - s, 0); let words = [], done = 0;
  for (const [s, e] of parts) {
    for (const w of await ask(pcm.slice(Math.floor(s * 16000), Math.floor(e * 16000)))) words.push({ w: w.w, s: s + w.s, e: Math.min(e, s + w.e) });
    step((done += e - s) / all);
  }
  words = C.tighten(words, env);
  // Talking it wrote no words for (it skips a line said twice now and then): listen to just that bit once more.
  const unheard = () => C.missed(env, words.map(w => ({ ...w, e: Math.min(w.e, w.s + .3 + .1 * w.w.length) })));
  for (const [s, e] of unheard().filter(([s, e]) => e - s > .45 && !C.isHum(pcm, 16000, s, e)).slice(0, 20)) {
    const from = Math.max(0, s - 1), more = C.tighten((await ask(pcm.slice(Math.floor(from * 16000), Math.floor((e + .6) * 16000)))).map(w => ({ w: w.w, s: from + w.s, e: from + w.e })), env).filter(w => mid(w) > s - .05 && mid(w) < e + .05);
    const extra = more.filter(w => !words.some(x => w.s < Math.min(x.e, x.s + .3 + .1 * x.w.length) - .06 && w.e > x.s + .06 || Math.abs(w.s - x.s) < .25 && C.norm(w.w) === C.norm(x.w)));
    // Only what's also said right before or after: in music and noise it hears words that nobody said.
    const by = words.filter(w => w.s > s - 6 && w.s < e + 6).map(w => C.norm(w.w)), again = extra.filter(w => by.some(b => C.same(b, C.norm(w.w)))).length;
    if (extra.length > 1 && again >= extra.length / 2) words.push(...extra);
  }
  words.sort((a, b) => a.s - b.s);
  const odd = C.missed(env, words);
  words = await ums(pcm, env, ask, words);
  words.sort((a, b) => a.s - b.s);
  // Music or a noisy room hides the silences: a long stretch without a word, and a closer listen hears none either, goes too.
  if (still) env.still = still = guard(still, words, env);
  const P = C.pauses(env);
  for (let i = 0; i <= words.length && words.length; i++) {
    const a = words[i - 1], b = words[i], from = a ? Math.min(a.e, a.s + .9) : 0, to = b ? b.s : env.dur;      // a "word" of seconds long is one with music after it
    if (to - from < 1 || P.reduce((n, [s, e]) => n + Math.max(0, Math.min(e, to) - Math.max(s, from)), 0) > .8 * (to - from)) continue;
    let talk = false;
    for (let t = from + .2; t < to - .3 && !talk; t += 20) talk = (await ask(pcm.slice(Math.floor(t * 16000), Math.floor(Math.min(to - .1, t + 20) * 16000)))).some(w => !C.FILLER.test(w.w));
    if (talk) { if (a || b) (a || b).talk = [from, to]; continue; }
    if (a) a.e = from;
    if (b) b.hush = [a ? from + .25 : 0, to - .15]; else a.after = [from + .25, to];
  }
  return { words, odd, still };
}

/** Where nobody talks, in all takes together. Goes into env.still. */
export const stillIn = heard => heard.every(h => h.still) ? heard.flatMap(h => h.still.map(([s, e]) => [s + h.off, e + h.off])) : null;
/** All takes together, with what to leave out marked. heard = [{ words, odd, still, off }], off = when that take starts. */
export function mark(env, heard) {
  const bumps = C.bumps(env), said = heard.flatMap(h => h.words.map(w => { const x = { ...w, s: w.s + h.off, e: w.e + h.off }; for (const k of ['hush', 'after', 'talk']) if (w[k]) x[k] = w[k].map(t => t + h.off); return x; }));
  const words = said.filter(w => !bumps.some(([s, e]) => spoken(w) > s - .1 && spoken(w) < e + .1));      // it can hear a "that" in a bumped phone
  return C.findMistakes(asides(env, tidyNumbers(words)));
}
/** Then exactly where to cut. pcm = all the sound. */
export const finish = (env, heard, pcm, words = mark(env, heard)) => seams(env, heard.flatMap(h => h.odd.map(([s, e]) => [s + h.off, e + h.off])), words, pcm);
