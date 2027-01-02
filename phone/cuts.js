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
  // the room's own noise comes from the quietest 2%, so a clip with hardly any pauses doesn't get its soft words cut
  const s = Float32Array.from(db).sort(), top = pct(s, .9);
  return { db, dur: pcm.length / rate, quiet: Math.min(top - 9, Math.max(pct(s, .02) + 8, top - 16)), voice: top - 15 };
}

/** Several takes as one: each is measured on its own first, so a quiet take next to a loud one still gets its pauses cut. */
export function joinEnvelopes(list) {
  if (list.length === 1) return list[0];
  const db = new Float32Array(list.reduce((n, e) => n + e.db.length, 0)); let o = 0, room = 0, dur = 0;
  for (const e of list) { db.set(e.db.map(d => d - e.quiet), o); o += e.db.length; dur += e.dur; room += (e.voice - e.quiet) / list.length; }
  return { db, dur, quiet: 0, voice: room };
}

/** Every quiet gap, as [start, end], keeping a hair of room at each side. */
export function pauses(env, air = 0.02, mingap = 0.12) {
  const { db, dur, quiet } = env, N = db.length, loud = Array.from(db, d => d > quiet);
  if (!loud.includes(true)) return env.still?.map(x => [...x]) || [];
  // fill dips under 80 ms (inside words), then drop clicks under 70 ms
  let last = -1;
  for (let i = 0; i < N; i++) if (loud[i]) { if (last >= 0 && i - last > 1 && i - last <= 8) loud.fill(true, last, i); last = i; }
  for (let i = 0; i < N;) { if (!loud[i]) { i++; continue; } let j = i; while (j < N && loud[j]) j++; if (j - i < 7) loud.fill(false, i, j); i = j; }
  const out = [];
  for (let i = 0; i < N;) {
    if (loud[i]) { i++; continue; }
    let j = i; while (j < N && !loud[j]) j++;
    const lead = i === 0, tail = j >= N;
    // Soft starts and endings ("h", "f", the "s" in "DMs") sit just above the room's own noise:
    // give them back before cutting, so no word loses its first or last sound.
    const soft = pct(Float32Array.from(db.subarray(i, j)).sort(), .2) + 6;
    let a = i, b = j;
    if (!lead) while (a < j && a - i < 12 && db[a] > soft) a++;
    if (!tail) while (b > a && j - b < 12 && db[b - 1] > soft) b--;
    const s = lead ? 0 : a * HOP + air, e = tail ? dur : b * HOP - air - .015;
    if (e - s >= (lead || tail ? .05 : mingap - 2 * air - .015)) out.push([r3(s), r3(e)]);
    i = j;
  }
  return env.still ? joined([...out, ...env.still]) : out;      // also where the little model in still.js says nobody talks
}
/** A quick "the" or "a" between two tiny pauses is too short to count as loud, but it was heard there: the pause goes around it. */
export function around(P, env, words) {
  const top = (s, e) => env.db.subarray(Math.max(0, Math.round(s * 100)), Math.round(e * 100) + 1).reduce((m, d) => Math.max(m, d), -99), on = words.filter(w => !w.off);
  const all = on.map(w => top(w.s, Math.min(w.e, w.s + .5))).sort((a, b) => a - b), usual = all[all.length >> 1];
  return P.flatMap(([s, e]) => {
    const w = s > .001 && e < env.dur - .001 && e - s < .6 && on.find(w => w.e - w.s < .3 && w.s > s + .03 && w.e < e - .03 && top(w.s - .04, w.e) > usual - 6);
    return w ? [[s, w.s - .06], [w.e + .04, e]].filter(([a, b]) => b - a > .05) : [[s, e]];
  });
}
const joined = list => list.sort((a, b) => a[0] - b[0]).reduce((m, [s, e]) => { const l = m[m.length - 1]; if (l && s <= l[1]) l[1] = Math.max(l[1], e); else m.push([s, e]); return m; }, []);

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

export const norm = w => w.toLowerCase().replace(/[^a-z0-9']/g, '').replace(/^gonna$/, 'going').replace(/^wanna$/, 'want');   // it's heard either way
function typos(a, b) {
  let p = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) { const c = [i]; for (let j = 1; j <= b.length; j++) c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] !== b[j - 1])); p = c; }
  return p[b.length];
}
// the same word, allowing for a cut-off ending or being heard slightly differently
export const same = (a, b) => a === b || (a.length > 3 && b.length > 3 && (a.startsWith(b) || b.startsWith(a) || typos(a, b) <= (Math.min(a.length, b.length) > 7 ? 2 : 1)));
export function lcs(a, b) {
  let p = new Array(b.length + 1).fill(0);
  for (const x of a) { const c = [0]; b.forEach((y, j) => c.push(same(x, y) ? p[j] + 1 : Math.max(p[j + 1], c[j]))); p = c; }
  return p[b.length];
}

/**
 * Places where someone may have stopped and started over, but the words alone don't prove it: the next line starts out like the one before it.
 * [{ from, to, a, b }]: from, to = the first try (places in words), a, b = both tries as text. ended() in again.js then says if the first one was dropped.
 */
export function restarts(W) {
  const k = W.map((_, i) => i).filter(i => !W[i].off), t = k.map(i => norm(W[i].w)), n = k.length, gap = i => i > 0 && i < n ? W[k[i]].s - W[k[i - 1]].e : 9, out = [];
  const full = i => i <= 0 || i >= n || /[.?!]$/.test(W[k[i - 1]].w), start = i => full(i) || /,$/.test(W[k[i - 1]].w) || gap(i) > .25, text = (a, b) => t.slice(a, b).join(' ');
  for (let j = 1; j < n - 2; j++) {
    if (!start(j) || full(j) && gap(j) < .3) continue;
    let far = j - 1; while (far > 0 && j - far < 24 && !full(far) && gap(far) < .6) far--;
    let end = j + 1; while (end < n && end - j < 24 && !full(end)) end++;
    for (let i = far; i < j - 1; i++) {
      if (i > far && !start(i)) continue;
      const A = t.slice(i, j).flatMap(spell), B = t.slice(j, end).flatMap(spell); if (B.length < 3) break;
      if (/^(and|then|but|or)$/.test(B[0]) && B[0] !== A[0] && !/^(and|then|but|or)$/.test(A[0])) continue;   // "I was tired, and I was ready to quit" goes on
      let m = 0; while (m < A.length && same(A[m], B[m] || '')) m++;
      // "I also want the, (a breath) blue one, I also want...": the new try only starts after that, so the whole of the first one goes
      if (!m && [1, 2, 3, 4].some(x => A.length > 2 && B[x + 1] && same(A[0], B[x]) && same(A[1], B[x + 1]) && same(A[2], B[x + 2] || ''))) continue;
      const near = lcs(A, B.slice(0, A.length + 2)) / A.length, big = A.filter(w => !LIGHT.test(w)), more = big.length && lcs(big, B) / big.length;
      if (m >= 2 && m / A.length >= .25 && !(full(j) && near < .5) || near >= .6 || m && more >= .5 && !full(j)) { out.push({ from: k[i], to: k[j], a: text(i, j), b: text(j, end), full: full(j), alike: m > 0 || near === 1, whole: A.length > 3 && lcs(A, B.slice(0, A.length + 1)) === A.length }); break; }
    }
  }
  return out;
}
const LIGHT = /^(a|an|the|and|so|but|or|if|to|in|on|of|at|with|is|are|was|were|be|am|i|you|we|they|he|she|it|that|this|my|your|our|for|just|do|have|will|would|not)$/;

/** Which words of a come back in b, in order: [place in a, place in b]. */
function pairUp(a, b) {
  const L = Array.from({ length: a.length + 1 }, () => new Uint8Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) L[i][j] = same(a[i], b[j]) ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = []; for (let i = 0, j = 0; i < a.length && j < b.length;) if (same(a[i], b[j])) out.push([i++, j++]); else if (L[i + 1][j] >= L[i][j + 1]) i++; else j++;
  return out;
}

const OPENS = /^(i|i'm|i'll|i've|you|you're|we|we're|they|he|she|it|it's|this|these|here|here's|so|and|but|okay|if|when|the|my|your|most|do|did|are|what|how|there|there's|let|let's|today|in|one)$/, NOT = /^(no|not|never|nobody|nothing|none|without|stop)$|n't$/;
// Words a sentence can't go on from like that: "you need to go to the, you want to...", "I'm going to, if you...". What comes next has to be a new try.
const NEEDS = /^(a|an|the|my|your|our|their)$/, AFRESH = /^(i|i'm|i'll|i've|you|you're|you'll|we|we're|we'll|they|they're|he|she|it|it's|if|when|let|let's|so|there|there's|here's|the|a|an|my|your|this|these|and|but|what|how|make|go)$/;
const TO = /^(to|i'm|we're|they're|you're)$/, NOTTO = /^(i|i'm|i'll|i've|we|we're|we'll|they|they're|he|she|if|let|let's|there's|here's)$/, WHO = /^(i|we|they|he|she)$/, NOTWHO = /^(i|i'm|we|we're|you|you're|they|they're|he|she|it's|if|the|my|your|let|let's|this|there's|here's)$/;
const HANGING = /^(a|an|the|my|your|our|their|to|of|for|with|and|or|but|because|if|that|than|is|are|was|were|i|we|they|he|she|i'm|you're|we're|they're|gonna|going|can|will|would|could|should|have|has|had|about|into|from|at|as|when|while|never|not|so|very|same|much|really|just)$/, ABOUT = /^(about|for|with|of|at|from|into|is|are|was|were|be|than|never|not)$/;
const SPELT = { "'re": 'are', "'ll": 'will', "'ve": 'have', "'d": 'would', "'m": 'am', "n't": 'not', "'s": 'is' };
/** "you're" as "you are", to compare. */
const spell = w => { const m = w.match(/^(.+?)('re|'ll|'ve|'d|'m|n't|'s)$/); return m ? [m[1], SPELT[m[2]]] : [w]; };
const dangles = (a, b) => NEEDS.test(a) && AFRESH.test(b) || TO.test(a) && NOTTO.test(b) || WHO.test(a) && NOTWHO.test(b);
const TWICE = /^(very|really|so|super|way|much|many|more|long|far|big|little|no|never|yes|yeah|yep|okay|ok|please|bye|hey|ha|blah|go|now|wait|had|hundred|thousand|zero|oh|one|two|three|four|five|six|seven|eight|nine|ten|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)$/;
const SMALL = /^(and|so|but|or|if|for|from|like|just|because|cause|then|that|the|a|an|to|in|on|of|is|are|was|you|i|we|they|it|you're|i'm|we're|they're|it's|well|okay|yeah|no)$/;
const REDO = /^((sorry|wait|okay|ok|oops|ugh|no) )*(let me |i'll |i will |i'm gonna |can i )?(start (that )?over|start again|try (that|it|this) again|redo (that|it|this)|do (that|it) again|say (that|it) again|scratch that|cut that( out)?)$/;
const OOPS = /^(oops|sorry|wait|wait no|no wait|ugh|shoot|dang it|okay sorry|sorry okay|hold on)$/;

/**
 * Marks what to leave out: off = 'filler' | 'repeat' | 'mistake'.
 * When a line is said more than once, the last full take stays.
 */
export function findMistakes(words) {
  const W = words.map(w => ({ ...w, off: w.off || (FILLER.test(w.w) ? 'filler' : false) }));
  for (let changed = true; changed;) {
    changed = false;
    // "going to" and "gonna" count as the same word, so the "to" goes along with it
    const k = W.map((_, i) => i).filter(i => !W[i].off).filter((x, i, all) => !(i && norm(W[x].w) === 'to' && /^(going|want)$/.test(norm(W[all[i - 1]].w)))), t = k.map(i => norm(W[i].w)), n = k.length;
    const drop = (a, b, why = 'repeat') => { for (let x = k[a]; x < (k[b] ?? W.length); x++) W[x].off ||= why; changed = true; };
    const gap = i => i > 0 && i < n ? W[k[i]].s - W[k[i - 1]].e : 9;
    const lull = i => i > 0 && i < n && k[i] > k[i - 1] + 1 ? 0 : gap(i);      // an "uh" or a first try in the middle doesn't end a line
    const ends = i => i <= 0 || i >= n || /[.?!]$/.test(W[k[i - 1]].w);                 // a sentence ends just before i
    const starts = [...k.keys()].filter(i => !i || /[.?!,]$/.test(W[k[i - 1]].w) || gap(i) > .25);

    // "We tried the blue one, we tried the green one, we...": the same opening three times, each one finished, is a list and not a mistake
    const inList = (i, j) => { while (i > 0 && !starts.includes(i) && same(t[i - 1], t[j - 1])) i--, j--; const hit = x => x !== i && x !== j && x >= 0 && x < n - 1 && same(t[x], t[i]) && same(t[x + 1], t[i + 1] || ''), A = t.slice(i, j).join(' '), e = starts.find(x => x > j) ?? n;
      return j > i + 2 && !HANGING.test(t[j - 1]) && t.slice(j, e).join(' ') !== A && t.slice(j, j + j - i).join(' ') !== A && starts.some(x => (x > j && x < j + 24 || x < i && x > i - 24) && hit(x)); };

    // "sorry, let me start over": out goes that, and the line it was about
    for (let a = 0; a < starts.length && !changed; a++) {
      const i = starts[a];
      for (let j = i + 1; j <= Math.min(n, i + 9) && !changed; j++) {
        if (j < n && !starts.includes(j)) continue;
        const line = t.slice(i, j).join(' ');
        if (REDO.test(line)) {
          let from = a; while (from > 0 && !(from < a && (ends(starts[from]) || gap(starts[from]) > .6))) from--;
          drop(starts[from], j, 'mistake');
        } else if (OOPS.test(line) && gap(i) > .25 && gap(j) > .25) drop(i, j, 'mistake');
      }
    }
    if (changed) continue;

    // "the, the", "I, I"
    // "business, business, business": any word said again right away. "Really, really" and "I love it. It works" stay.
    for (let i = 0; i < n - 1 && !changed; i++) {
      const a = t[i], b = t[i + 1], half = a.length > 4 && b.length > 4 && same(a, b);
      if (a && (a === b || half) && !TWICE.test(a) && !/\d/.test(a + b) && (!ends(i + 1) || t[i + 2] === b)) drop(i, i + 1);
    }
    if (changed) continue;

    // "...is a test, this is a test": the start of the first try is lost, or one word is swapped for another
    for (let i = 0; i < n && !changed; i++) if (ends(i)) for (let m = Math.min(12, (n - i - 1) >> 1); m >= 3 && !changed; m--)
      if (starts.includes(i + m) && !NOT.test(t[i + m]) && t.slice(i, i + m).every((x, j) => x && same(x, t[i + m + 1 + j]))) drop(i, starts.includes(i + m + 1) ? i + m + 1 : i + m);
    if (changed) continue;

    // "I want to, I want to show you": the same 2+ words twice in a row
    for (let i = 0; i < n && !changed; i++)
      for (let m = Math.min(12, (n - i) >> 1); m >= 2 && !changed; m--)
        if (t.slice(i, i + m).every((x, j) => x && same(x, t[i + m + j])) && !(m < 6 && !ends(i) && k.slice(i, i + m).some(x => /[.?!]$/.test(W[x].w)))) drop(i, i + m);     // "You need a plan. A plan tells you..." stays
    if (changed) continue;

    // "and now driving home, now driving, and now driving home": a stumble between two tries
    for (let i = 0; i < n && !changed; i++) for (let j = i + 4; j <= Math.min(n - 3, i + 24) && !changed; j++) {
      let m = 0; while (i + m < j && j + m < n && t[i + m] && same(t[i + m], t[j + m])) m++;
      if (m >= 3 && i + m < j && j - i - m <= m && t.slice(i + m, j).every(x => t.slice(i, i + m).some(y => same(x, y)))) drop(i, j);
    }
    if (changed) continue;

    // "and doing it like, (a breath) just like a picnic"
    for (let i = 1; i < n - 2 && !changed; i++) if (/^(like|so|and|but|because|to|for|with|about)$/.test(t[i]) && /^(just|like|really|even|maybe)$/.test(t[i + 1]) && t[i + 2] === t[i] && gap(i + 1) > .3) drop(i, i + 1);
    if (changed) continue;

    // "I'm just, I'm never": starting over after two words
    for (let i = 0; i < n - 3 && !changed; i++) if (/^(i|i'm|you|you're|we|we're|they|they're|it's)$/.test(t[i]) && /^(just|like|really|was|have)$/.test(t[i + 1]) && t[i + 2] === t[i]) drop(i, i + 2);
    if (changed) continue;

    // "now driving home at night, and, now driving home at night": only a small word or a cut-off one between two tries
    for (let i = 0; i < n && !changed; i++) for (let j = i + 4; j <= Math.min(n - 3, i + 24) && !changed; j++) {
      let m = 0; while (i + m < j && j + m < n && t[i + m] && same(t[i + m], t[j + m])) m++;
      const rest = t.slice(i + m, j);
      if (m >= (/^(and|but|so|or)$/.test(rest[0]) && !starts.includes(i) ? 5 : 3) && rest.length && rest.length <= 2 && rest.every((x, q) => SMALL.test(x) || !q && t[j + m]?.startsWith(x))) drop(i, j);
    }
    if (changed) continue;

    // "I think when people cook, I think when the average person cooks": dropped halfway, then said properly
    for (let i = 0; i < n && !changed; i++) for (let j = i + 4; j <= Math.min(n - 4, i + 14) && !changed; j++) {
      let m = 0; while (i + m < j && j + m < n && t[i + m] && same(t[i + m], t[j + m])) m++;
      const rest = j - i - m, last = t[j - 1];
      if (m >= 3 && rest > 0 && rest <= Math.min(4, m) && last.length > 3 && !/^(then|next|also|when|with|this|that|from)$/.test(last) && !inList(i, j) && !k.slice(i, j).some(x => /[.?!]$/.test(W[x].w)) && t.slice(j + m, j + m + rest + 3).some(x => same(last, x))) drop(i, j);
    }
    if (changed) continue;

    // "I'm never gonna use the elevator. I'm never gonna use that. Never gonna use it.": the full one stays
    for (let j = 4; j < n && !changed; j++) for (let i = Math.max(0, j - 12); i <= j - 4 && !changed; i++) {
      let m = 0; while (i + m < j && j + m < n && t[i + m] && same(t[i + m], t[j + m])) m++;
      let e = j + m; const rest = j - i - m;
      if (m < 3 || rest < 1 || rest > 4 || !/^(it|that|this|them)$/.test(t[e]) || t.slice(i + m, j).includes(t[e])) continue;
      e++; const swear = /^(damn|dang|thing|crap)$/.test(t[e]); if (swear) e++;
      if (!swear && !ends(e) && !/,$/.test(W[k[e - 1]].w)) continue;
      let from = j; while (from > j - 2 && !ends(from)) from--;        // "...the elevator. And just, I'm never..."
      drop(ends(from) ? from : j, e);
    }
    if (changed) continue;

    // "I bet you didn't know you can swap your curtain for a different I'm going to bet that you didn't know you can swap your curtain
    // so that...": dropped near its end and started over in one breath, so it was written down as one line
    let run = null;
    for (let j = 9; j < n - 6; j++) if (!ends(j) && OPENS.test(t[j])) for (let i = j - 9; i >= Math.max(0, j - 32); i--) {
      if (!ends(i) && gap(i) < .25) continue;
      const A = t.slice(i, j), B = t.slice(j, j + Math.ceil(A.length * 1.35) + 2), at = pairUp(A, B), last = at.length ? at[at.length - 1][0] : -1, end = at.length ? at[at.length - 1][1] : 0, hit = at.length / A.length;
      if (hit < .7 || B.length < A.length || A.length - 1 - last > 3 || A.some(w => NOT.test(w)) !== B.slice(0, end + 1).some(w => NOT.test(w))) continue;
      // two lines built the same way on purpose differ in the middle ("...on TikTok you need... on Instagram you need..."), a restart only at its ends
      const inA = new Set(at.map(x => x[0])), inB = new Set(at.map(x => x[1])), odd = (T, used, from, to) => T.some((w, x) => x >= from && x < to && !used.has(x) && !SMALL.test(w) && !/^(my|your|our|his|her|their|this|these|those|really|actually|can|could|will|would|going|do|did|have|has|be)$/.test(w));
      if (odd(A, inA, 3, last) || odd(B, inB, 0, end)) continue;
      if (!run || hit > run.hit) run = { hit, i, j };
    }
    if (run) { drop(run.i, run.j); continue; }

    // Stopped and started over. Where they start over is a pause or a comma (never a full stop, unless the line before it can't end there)
    for (const j of starts) {
      if (j < 1 || j > n - 3 || changed) continue;
      const last = t[j - 1], cut = dangles(last, t[j]), full = ends(j) && !cut;
      if (full) continue;
      let i = j - 1; while (i > 0 && !ends(i) && lull(i) < .6) i--;                                       // the line so far
      const next = [...k.keys()].find(x => x > j && ends(x)) ?? n, B = t.slice(j, next); if (B.length < 3) continue;
      // back to where the new try picks up from: the same first words, or the same kind of opening
      let from = -1, best = 0;
      for (let a = j - 1; a >= Math.max(i, j - 16); a--) { let m = 0; while (a + m < j && B[m] && same(t[a + m], B[m])) m++; if (m && (a === i || starts.includes(a) || m > 1) && m >= best) { best = m; from = a; } }
      const rest = j - from - best, stop = gap(j) > .3;
      const A = t.slice(i, j), long = A.flatMap(spell), pair = pairUp(long, B.flatMap(spell).slice(0, long.length + 4)), near = pair.length && pair[0][1] < 3 ? pair.length / long.length : 0;      // the new try starts out the same too: "tell me your, (a breath) pet names, hey, tell me your..." isn't one
      if (!cut && stop && A.length > 1 && A.length < 26 && HANGING.test(last) && near >= .5) { drop(i, j); continue; }      // "the best way to, the easiest way to grow"
      if (!cut && stop && from === i && ABOUT.test(last) && NOTTO.test(t[j])) { drop(i, j); continue; }
      if (cut) {
        if (from < 0) from = j - i <= 14 ? i : starts.filter(x => x < j && x >= i).pop() ?? -1;
        if (from >= 0) drop(from, j);
      } else if (from >= 0 && best >= 2 && rest <= 5) {
        // the same opening, then something else. In a list it comes back once more, and the pieces are about as long as each other
        const more = [...k.keys()].some(x => x > j && x < j + 24 && same(t[x], t[from]) && same(t[x + 1] || '', t[from + 1]) && starts.includes(x));
        if (!more && HANGING.test(last)) drop(from, j);
      }
    }
    if (changed) continue;

    // A line said again. Nearly all of the first take has to come back in the next one, so
    // "You don't have to do X. You don't have to do Y." is left alone. A take that was
    // dropped halfway (a pause, no full stop) needs a little less to count.
    outer: for (const j of starts) for (const i of starts) {
      const m = j - i;
      if (m < 2 || m > 400 || W[k[j]].s - W[k[i]].s > 180) continue;
      if (!same(t[i], t[j]) || (m > 2 && !same(t[i + 1], t[j + 1]))) continue;
      const A = t.slice(i, j), B = t.slice(j, j + Math.ceil(m * 1.25) + 1), hit = lcs(A, B) / m;
      const quit = !ends(j) && gap(j) > .4;
      if (ends(j) && !ends(i) && m < 6) continue;                             // "...the better you get. The better you get..."
      if (ends(j) && ends(j + m) && m > 4 && !starts.some(x => x > j && x < j + m) && !B.some(x => same(x, t[j - 1]))) continue;      // "...on day one. ...on day two."
      if (B.length >= m * .8 && hit >= (m < 5 ? 1 : quit ? .74 : .85) && !inList(i, j)) { drop(i, j); break outer; }
      // "I got my gym shoes." (a long silence) "I got my shoes": filmed again, give or take a word
      const f = starts.find(x => x > j) ?? n, D = t.slice(j, f), least = Math.min(m, D.length);
      if (gap(j) > 1.5 && least >= 4 && Math.abs(m - D.length) <= 1 && same(t[i + 2], t[j + 2]) && lcs(A, D) === least) { drop(i, j); break outer; }
      // the other way round: a full take, then only the start of it again before moving on
      const e = starts.find(x => x > j) ?? n, C = t.slice(j, e), c = C.length;
      if (c >= 2 && c < m * .75 && e < n && !ends(e) && gap(e) > .4 && lcs(C, A.slice(0, c + 2)) === c) { drop(j, e); break outer; }
    }
  }
  return W;
}

/** Stretches where someone is clearly talking but no words were heard (often a skipped repeat). */
export function missed(env, words) {
  const { db, voice } = env, taken = new Uint8Array(db.length);
  for (const w of words) taken.fill(1, Math.max(0, Math.round((w.s - .06) / HOP)), Math.round((w.e - w.s > 1.2 ? w.s + .6 : w.e + .06) / HOP));
  const out = [];
  for (let i = 0; i < db.length; i++) {
    if (taken[i] || db[i] <= voice) continue;
    const l = out[out.length - 1], blocked = l && taken.subarray(l.b, i).includes(1);
    if (l && !blocked && i - l.b < 35) { l.b = i + 1; l.n++; } else out.push({ a: i, b: i + 1, n: 1 });
  }
  return out.filter(x => x.n >= 14).map(x => [r3(x.a * HOP), r3(x.b * HOP)]);
}

/** Soft noises with silence on both sides: a bumped phone, a chair, a bag being picked up. Never a word: those are louder. */
export function bumps(env) {
  const P = [[-9, 0], ...pauses(env), [env.dur, env.dur + 9]].filter(p => p[1] - p[0] > .4), out = [];      // the real silences: tiny gaps inside a noise don't count
  for (let i = 1; i < P.length; i++) {
    const s = Math.max(0, P[i - 1][1]), e = Math.min(env.dur, P[i][0]);
    if (e - s < .03 || e - s > 3) continue;
    // the longer it lasts, the softer it has to be
    if (Math.max(...env.db.subarray(Math.round(s / HOP), Math.round(e / HOP))) < env.voice + (e - s > .6 ? 6 : 9)) out.push([s, e]);
  }
  return out;
}

/** How far the voice stands out from the room, in dB. Under about 32 there's music or noise behind it. */
export const spread = env => { const s = Float32Array.from(env.db).sort(); return pct(s, .9) - pct(s, .05); };
/** All cuts merged into clean [start, end] pairs. words[].off are the words to leave out. */
export function allCuts(env, words, dur) {
  const cuts = [], P = around(pauses(env), env, words);
  const loud = t => env.db[Math.floor(t / HOP)] > env.voice;
  const real = w => w.e - w.s < 1.2;                       // a longer "word" is a timing glitch over a silence
  // A tiny pause in the middle of a sentence is how people talk: cutting those is what makes a video choppy.
  const talk = (s, e) => words.some(w => w.talk && w.talk[0] < e && w.talk[1] > s);      // someone may be talking there, but it's hard to hear
  const before = s => words.filter(w => !w.off && w.s < s).pop()?.w || '.', inside = s => !/[.?!,]$/.test(before(s));      // in the middle of a sentence
  const beat = (s, e) => e - s < (talk(s, e) ? .2 : /,$/.test(before(s)) ? .09 : .13) && s > .001 && e < dur - .001 && !/[.?!]$/.test(before(s));
  for (const [s, e] of bumps(env)) if (!words.some(w => !w.off && w.s < e && w.e > s)) cuts.push([Math.max(0, s - .04), e + .04]);
  for (const [s, e] of P) {
    if (beat(s, e)) continue;
    const mid = (s + e) / 2;
    // a short dip can be part of a word; a real quarter second of quiet never is
    if (e - s < (env.still ? .17 : .25) && s > .001 && e < dur - .001 && words.some(w => !w.off && real(w) && w.s + .05 < mid && mid < (env.still ? Math.min(w.e, w.s + .1 + .06 * w.w.length) : w.e) - .05)) continue;
    cuts.push(s > .001 && e < dur - .001 && inside(s) ? [s + .02, e - .025] : [s, e]);      // a "t" or a "p" needs a hair of quiet before it
  }
  for (const w of words) for (const g of [w.hush, w.after]) if (g) cuts.push(g);      // no talking there, only music or noise (see hear.js)
  const kept = words.filter(w => !w.off);
  for (let i = -1; i < kept.length; i++) {
    const a = kept[i], b = kept[i + 1], from = a ? a.e : 0, to = b ? b.s : dur;
    const gone = words.filter(w => w.off && w.s >= from - .01 && w.e <= to + .01);
    if (gone.length) {                                     // words taken out (a restart brings its own exact seam)
      const s = a ? gone[0].from ?? from + .07 : 0, e = b ? gone[gone.length - 1].to ?? to - .08 : dur;
      if (e - s > .05) cuts.push([s, e]);
    } else if (a && b && to - from < 1.2 && real(a) && real(b)) {   // a breath between two words
      let s = from + .03, e = to - .03;
      while (s < e && (loud(s) || loud(s - HOP))) s += HOP;
      s += .03;
      while (e > s && (loud(e) || loud(e + HOP))) e -= HOP;
      e -= .06;
      if (e - s >= .12 && !beat(s, e) && !env.db.subarray(Math.round(s / HOP), Math.round(e / HOP)).some(d => d > env.voice)) cuts.push([s, e]);
    }
  }
  // Music or a noisy room never gets quiet enough: then go by the words alone, with more room at each side.
  // A word before a pause is often written down as lasting right through it, so its length says when it really ended.
  // A second or more was listened to again (see hear.js): if that didn't clear it, there may be talking in it, so it stays.
  const guess = !env.still && spread(env) < 32;
  if (guess) {
    if (kept[0]?.s > .4 && kept[0].s < 1 && !cuts.some(c => c[0] < .01)) cuts.push([0, kept[0].s - .14]);
    kept.forEach((a, i) => {
      const s = Math.min(a.e, a.s + .2 + .06 * a.w.replace(/\d/g, 'nine').length) + .12, to = kept[i + 1] ? kept[i + 1].s - .14 : dur, c = cuts.filter(c => c[1] > s && c[0] < to).sort((x, y) => x[0] - y[0])[0];
      const e = c ? c[0] : to; if (e - s > (c ? .05 : .15) && e - s < .9) cuts.push([s, e + (c ? .01 : 0)]);
    });
  }
  const out = merge(cuts, dur, kept); if (!guess) return out;
  const ends = w => Math.min(w.e, w.s + .2 + .06 * w.w.length), gone = words.filter(w => w.off && w.off !== 'filler');
  // a drum beat or a creak left over between two cuts, with no word in it
  for (let i = 1; i < out.length; i++) if (out[i][0] - out[i - 1][1] < .5 && !talk(out[i - 1][1], out[i][0]) && !kept.some(w => w.s < out[i][0] && ends(w) > out[i - 1][1])) { out[i - 1][1] = out[i][1]; out.splice(i--, 1); }
  return merge(out.map(([s, e]) => talk(s, e) || gone.some(w => w.s < e && w.e > s) ? [s, e] : widen(env, s, e, kept, dur)), dur, kept);
}
/** How loud the music is where nobody talks says where the talking next to it really stops and starts, better than the word times do. */
function widen(env, s, e, kept, dur) {
  const { db } = env, A = Math.round(s / HOP), B = Math.round(e / HOP); if (B - A < 15) return [s, e];
  const room = pct(Float32Array.from(db.subarray(A, B)).sort(), .9) + 1, a = kept.filter(w => w.s < s).pop(), b = kept.find(w => w.s > e - .1);
  const talk = i => db[i] > room && db[i + 1] > room, from = a ? Math.max(a.s + .15 + .04 * a.w.length, s - .4) : 0, to = b ? Math.min(b.s, e + .4) : dur;
  let x = A, y = B; while (x * HOP > from && !talk(x - 2)) x--; while (y * HOP < to && !talk(y)) y++;
  return [s < .001 ? s : Math.min(s, r3(x * HOP + .09)), e > dur - .001 ? e : Math.max(e, r3(y * HOP - .11))];
}

/** What the person dragged on the strip, in order: { cut: [s, e] } or { keep: [s, e] }, on top of the automatic cuts. */
export function applyOps(cuts, ops, dur) {
  let c = cuts.map(x => [...x]);
  for (const op of ops) {
    if (op.cut) c = [...c, op.cut].sort((a, b) => a[0] - b[0]).reduce((m, [s, e]) => { const l = m[m.length - 1]; if (l && s <= l[1] + .001) l[1] = Math.max(l[1], e); else m.push([s, e]); return m; }, []);
    else { const [a, b] = op.keep; c = c.flatMap(([s, e]) => e <= a || s >= b ? [[s, e]] : [[s, a], [b, e]].filter(x => x[1] - x[0] > .02)); }
  }
  return c.map(([s, e]) => [r3(Math.max(0, s)), r3(Math.min(dur, e))]).filter(x => x[1] > x[0]);
}
/** The blocks shown on the strip: the kept pieces, plus any splits the person made. */
export function clips(K, splits) {
  return K.flatMap(k => {
    const at = [k.s, ...splits.filter(x => x > k.s + .05 && x < k.e - .05).sort((a, b) => a - b), k.e];
    return at.slice(1).map((e, i) => ({ s: at[i], e, o: k.o + at[i] - k.s }));
  });
}

/** "Um" and "uh" are one short, flat hum. Real words change in loudness or have hissy sounds in them. */
export function isHum(pcm, rate, s, e) {
  if (e - s < .14 || e - s > .6) return false;
  const n = Math.floor(rate * .02), db = [], cross = [];
  for (let i = Math.floor((s + .02) * rate); i + n <= (e - .02) * rate; i += n) {
    let p = 0, z = 0;
    for (let j = i; j < i + n; j++) { p += pcm[j] ** 2; if (j > i && pcm[j] >= 0 !== pcm[j - 1] >= 0) z++; }
    db.push(10 * Math.log10(p / n + 1e-9)); cross.push(z / n);
  }
  const m = db.reduce((a, b) => a + b, 0) / db.length;
  return db.length > 4 && Math.max(...cross) < .13 && Math.sqrt(db.reduce((a, b) => a + (b - m) ** 2, 0) / db.length) < 4;
}

const CALM = .44;
/** Where the voice holds one vowel and no word is expected: [start, end] of what may be an "uh". look = the pitches of all the sound (ears.js). */
export function held(pcm, env, look, words) {
  const { db, voice } = env, D = look.data, L = look.T, T = Math.min(L, db.length), move = new Float32Array(T).fill(9), out = [];
  for (let t = 3; t < T - 3; t++) {
    if (db[t] < voice + 3) continue;
    let z = 0; for (let x = t * 160; x < t * 160 + 160; x++) if (pcm[x] >= 0 !== pcm[x - 1] >= 0) z++;
    if (z > 40) continue;                                  // a hiss, not a voice
    let m = 0; for (let b = 0; b < 80; b++) m += Math.abs(D[b * L + t + 3] - D[b * L + t - 3]);
    move[t] = m / 80;
  }
  const calm = move.map((_, t) => { let s = 0; for (let k = -2; k <= 2; k++) s += move[t + k] ?? 9; return s / 5; });
  for (let i = 0; i < T; i++) {
    if (calm[i] >= CALM) continue;
    let j = i; while (j < T && calm[j] < CALM) j++;
    let a = i, b = j; i = j;
    if (b - a < 10) continue;
    while (a > 0 && a > j - 108 && db[a - 1] > voice && move[a - 1] < 1) a--;      // up to the edges of the sound
    while (b < T && b < a + 108 && db[b] > voice && move[b] < 1) b++;
    if (b - a < 16 || b - a > 100) continue;
    const s = a * HOP, e = b * HOP; let said = 0;
    // a word's own end is often written down too early or too late, so its length says how long it lasts
    words.forEach((w, i) => { if (w.off !== 'filler') said += Math.max(0, Math.min(w.s + .1 + .06 * w.w.length, words[i + 1]?.s ?? 1e9, e) - Math.max(w.s - .04, s)); });
    if (said < .5 * (e - s)) out.push([r3(s), r3(e)]);
  }
  return out;
}

const MIN_CUT = .08, MIN_KEEP = .3;                        // shorter ones only make the picture jump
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

/** Captions, split by the same rules as tools/captions.py, or one word at a time. Times are in the finished video. */
export function captionChunks(words, K, fixes = {}, one = false) {
  const G = []; let cur = null;
  words.forEach((w, i) => {
    if (w.off) return;
    if (cur) {
      const p = words[cur[cur.length - 1]], len = cur.reduce((n, j) => n + words[j].w.length + 1, 0) + w.w.length;
      if (one || cur.length >= 4 || len > 26 || /[.?!]$/.test(p.w) || toOut(K, w.s) - toOut(K, p.e) > .5) { G.push(cur); cur = null; }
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

/** Frames a second for the final video, from the average of what they filmed. A phone often drops from 60 to 30 for a while in
 * a darker room, so the average can be anything: then it's 60 if a good part was filmed that way, else 30. */
export const smoothness = avg => { const f = [24, 25, 30, 50, 60].find(x => Math.abs(avg / x - 1) < .02); return f || (avg > 36 ? 60 : avg > 27 ? 30 : avg); };

/**
 * How to make the final video: [frames a second, bits a second], best first.
 * As sharp and smooth as what they filmed; the later ones are for a phone that can't keep up. best = bits a second of what they filmed.
 */
export function exportTries(fps, best, len) {
  const fit = b => Math.round(Math.max(8e6, Math.min(b, 2.8e9 / len))), slow = fps > 31 ? fps / 2 : fps;      // a very long video gets a little less, so the phone can hold it
  const top = fit(Math.min(32e6, Math.max(fps > 31 ? 24e6 : 16e6, (best || 0) * 1.2)));
  return [[fps, top], [fps, fit(16e6)], [slow, fit(16e6)], [slow, fit(10e6)]].filter(([f, b], i, all) => !all.slice(0, i).some(x => x[0] === f && x[1] <= b));
}
