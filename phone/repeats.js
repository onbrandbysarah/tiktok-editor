// Finds words said twice by their sound alone. The listening model tidies up speech, so when someone restarts
// ("and now looking back at that, and now looking back at that") it often writes the words down only once.
const HOP = 320, WIN = 400, FFT = 512, MEL = 26, CEP = 13;       // 16 kHz sound, a look every 20 ms

const mel = f => 1127 * Math.log(1 + f / 700), hz = m => 700 * (Math.exp(m / 1127) - 1);
const EDGES = Array.from({ length: MEL + 2 }, (_, i) => hz(mel(100) + (mel(7000) - mel(100)) * i / (MEL + 1)) * FFT / 16000);
const HANN = Float32Array.from({ length: WIN }, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / WIN));
const DCT = Array.from({ length: CEP }, (_, c) => Float32Array.from({ length: MEL }, (_, m) => Math.cos(Math.PI * (c + 1) * (m + .5) / MEL)));

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
  for (let s = 2; s <= n; s <<= 1) {
    const h = s >> 1;
    for (let k = 0; k < h; k++) {
      const c = Math.cos(-2 * Math.PI * k / s), d = Math.sin(-2 * Math.PI * k / s);
      for (let i = k; i < n; i += s) { const a = re[i + h] * c - im[i + h] * d, b = re[i + h] * d + im[i + h] * c; re[i + h] = re[i] - a; im[i + h] = im[i] - b; re[i] += a; im[i] += b; }
    }
  }
}

/** The shape of the sound (not its loudness or pitch) at every moment someone is talking. */
export function shapes(pcm, env) {
  const at = [], rows = [];
  for (let i = 0; i * HOP + WIN < pcm.length; i++) {
    if (env.db[Math.min(env.db.length - 1, 2 * i + 1)] <= env.quiet) continue;
    const re = new Float32Array(FFT), im = new Float32Array(FFT), o = i * HOP;
    for (let j = 0; j < WIN; j++) re[j] = (pcm[o + j] - .97 * (pcm[o + j - 1] || 0)) * HANN[j];
    fft(re, im);
    const e = new Float32Array(MEL);
    for (let m = 0; m < MEL; m++) {
      const [a, b, c] = [EDGES[m], EDGES[m + 1], EDGES[m + 2]];
      for (let k = Math.ceil(a); k < c; k++) e[m] += (re[k] ** 2 + im[k] ** 2) * (k < b ? (k - a) / (b - a) : (c - k) / (c - b));
      e[m] = Math.log(e[m] + 1e-7);
    }
    at.push(i * HOP / 16000); rows.push(DCT.map(d => { let s = 0; for (let m = 0; m < MEL; m++) s += d[m] * e[m]; return s; }));
  }
  const n = rows.length, D = CEP * 2, X = new Float32Array(n * D);
  for (let c = 0; c < CEP; c++) {
    for (let i = 0; i < n; i++) { X[i * D + c] = rows[i][c]; X[i * D + CEP + c] = rows[Math.min(n - 1, i + 2)][c] - rows[Math.max(0, i - 2)][c]; }
    for (const k of [c, CEP + c]) {
      let m = 0, v = 0; for (let i = 0; i < n; i++) m += X[i * D + k]; m /= n || 1;
      for (let i = 0; i < n; i++) v += (X[i * D + k] - m) ** 2; v = Math.sqrt(v / (n || 1)) || 1;
      for (let i = 0; i < n; i++) X[i * D + k] = (X[i * D + k] - m) / v;
    }
  }
  for (let i = 0; i < n; i++) { let s = 0; for (let k = 0; k < D; k++) s += X[i * D + k] ** 2; s = Math.sqrt(s) || 1; for (let k = 0; k < D; k++) X[i * D + k] /= s; }
  return { at, X, n, D };
}

const LIKE = .35, MAXLAG = 750;                                  // how alike counts as the same sound; look up to 15 s of talking ahead
/** Stretches that sound the same: { a, b } comes back as { c, d } (seconds). left = seconds of other talking between the two. */
export function echoes({ at, X, n, D }, { like = LIKE, from = 0, to = n, near = 12, far = Math.min(MAXLAG, n), least = 5 } = {}) {
  const L = far, W = L + 3;
  // for the last three rows, by how far apart: score so far, where that path began, and its best score
  const S = [0, 1, 2].map(() => new Float32Array(W)), O = [0, 1, 2].map(() => new Int32Array(W * 2)), B = [0, 1, 2].map(() => new Float32Array(W));
  const found = [];
  for (let i = from; i < to; i++) {
    const s0 = S[i % 3], o0 = O[i % 3], s1 = S[(i + 2) % 3], o1 = O[(i + 2) % 3], s2 = S[(i + 1) % 3], o2 = O[(i + 1) % 3], b0 = B[i % 3], b1 = B[(i + 2) % 3], b2 = B[(i + 1) % 3];
    s0.fill(0);
    for (let l = near; l < L && i + l < n; l++) {
      const x = i * D, y = (i + l) * D; let dot = 0; for (let k = 0; k < D; k++) dot += X[x + k] * X[y + k];
      const g = Math.max(-.6, dot - like);
      // straight on, or one side a bit faster (a small toll keeps the path honest)
      let v = s1[l], o = o1, b = b1, p = l;
      if (s1[l - 1] - .12 > v) { v = s1[l - 1] - .12; p = l - 1; }
      if (s2[l + 1] - .12 > v) { v = s2[l + 1] - .12; o = o2; b = b2; p = l + 1; }
      const t = v + g, top = v > 0 ? Math.max(t, b[p]) : t;
      if (t <= 0 || t < top - 3) continue;                       // it stopped being the same a while ago
      s0[l] = t; b0[l] = top; if (v > 0) { o0[2 * l] = o[2 * p]; o0[2 * l + 1] = o[2 * p + 1]; } else { o0[2 * l] = i; o0[2 * l + 1] = i + l; }
      if (t > least && t === top) found.push([t, o0[2 * l], i, o0[2 * l + 1], i + l]);
    }
  }
  found.sort((p, q) => q[0] - p[0]);
  const out = [];
  for (const [score, a, b, c, d] of found) {
    if (out.some(e => a < e.ib && b > e.ia && c < e.id && d > e.ic)) continue;
    out.push({ score, ia: a, ib: b, ic: c, id: d, a: at[a], b: at[b] + .02, c: at[c], d: at[d] + .02, left: Math.max(0, c - b - 1) * .02, len: (b - a) * .02 });
    if (out.length > 40) break;
  }
  return out;
}

/** Someone said it, stopped, and said it again right away: { a, c } = where each try starts, sure = no need to check the words. */
export function restarts(sh) {
  return echoes(sh).filter(x => x.left < .3 && x.len > .4).map(x => {
    // the ends of a match are fuzzy, so line it up once more, asking for a closer likeness this time
    const rate = x.score / (x.ib - x.ia), lag = [x.ic - x.ia, x.id - x.ib];
    const y = echoes(sh, { like: LIKE + rate * .5, from: x.ia, to: x.ib + 1, near: Math.max(12, Math.min(...lag) - 8), far: Math.max(...lag) + 9, least: 1.5 })[0] || x;
    return { ...x, a: y.a, c: y.c, sure: x.left < .1 && (rate > .3 && x.len > .7 || rate > .4 && x.len > .55) };
  });
}
