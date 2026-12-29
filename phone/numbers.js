// The listening model writes numbers out ("one hundred percent", "twenty twenty six"). Captions read better as 100% and 2026.
const ONES = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const plain = w => w.toLowerCase().replace(/[^a-z]/g, '');

/** The number that starts at t[i], and how many words it takes. */
function read(t, i) {
  const two = j => { if (t[j] in TENS) { const u = ONES.indexOf(t[j + 1]); return u > 0 && u < 10 ? [TENS[t[j]] + u, 2] : [TENS[t[j]], 1]; } const u = ONES.indexOf(t[j]); return u >= 0 ? [u, 1] : null; };
  const a = two(i); if (!a) return null;
  const b = two(i + a[1]);
  if ((a[0] === 19 || a[0] === 20) && b && b[0] >= 10) return [a[0] * 100 + b[0], a[1] + b[1], true];      // a year
  let [v, n] = a, sum = 0, big = false;
  for (;;) {
    if (t[i + n] === 'hundred') { v *= 100; n++; big = true; const j = t[i + n] === 'and' ? 1 : 0, c = two(i + n + j); if (c) { v += c[0]; n += j + c[1]; } }
    else if (t[i + n] === 'thousand' || t[i + n] === 'million') { sum += v * (t[i + n] === 'million' ? 1e6 : 1000); v = 0; n++; big = true; const c = two(i + n); if (c) { v = c[0]; n += c[1]; } else break; }
    else break;
  }
  return [sum + v, n, false, big];
}
export function tidyNumbers(words) {
  const t = words.map(w => plain(w.w)), out = [];
  const open = (i, n) => words.slice(i, i + n - 1).every(w => !/[.?!,]$/.test(w.w));      // "one, two, three" is counting, not a number
  for (let i = 0; i < words.length;) {
    let r = read(t, i);
    if (!r || !open(i, r[1])) { const w = words[i++]; out.push(/^mister$/.test(w.w) ? { ...w, w: 'Mr.' } : w); continue; }
    let [v, n, year] = r, text = year || v < 1000 ? String(v) : v.toLocaleString('en-US');
    const next = t[i + n], tail = words[i + n - 1].w.match(/[.?!,]*$/)[0];
    if (!tail && (next === 'percent' || next === 'dollars' || next === 'dollar')) { text = next === 'percent' ? text + '%' : '$' + text; n++; }
    else if (!tail && v === 2 && next === 'thousands') { text = '2000s'; n++; }
    else if (n === 1 && v < 20) { out.push(words[i++]); continue; }                          // "one thing", "two of them" stay words
    out.push({ ...words[i], w: text + words[i + n - 1].w.match(/[.?!,]*$/)[0], e: words[i + n - 1].e }); i += n;
  }
  return out;
}
