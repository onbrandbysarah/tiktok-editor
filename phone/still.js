// Where nobody is talking, also with music, a fan or a breath there: a tiny free model (Silero VAD, MIT, 2 MB) says for every 32 ms how likely it is
// that someone talks. No page code in here, so it can be tested on its own.
const STEP = 512, RATE = 16000, LEFT = 64;

/** ort = the engine, net = the model. Gives back pcm => how likely someone is talking, every 32 ms. */
export const talking = (ort, net) => async pcm => {
  const out = new Float32Array(Math.ceil(pcm.length / STEP)), x = new Float32Array(LEFT + STEP), sr = new ort.Tensor('int64', BigInt64Array.from([BigInt(RATE)]), []);
  let state = new ort.Tensor('float32', new Float32Array(256), [2, 1, 128]);
  for (let i = 0; i < out.length; i++) {
    for (let j = 0; j < x.length; j++) x[j] = pcm[i * STEP - LEFT + j] || 0;
    const r = await net.run({ input: new ort.Tensor('float32', x.slice(), [1, x.length]), state, sr });
    out[i] = r.output.data[0]; state = r.stateN;
  }
  return out;
};

/** The stretches without talking, as [start, end], with a hair of room at each side. */
export function stills(likely, dur, low = .35) {
  const out = [], T = STEP / RATE;
  for (let i = 0; i < likely.length;) {
    if (likely[i] >= low) { i++; continue; }
    let j = i; while (j < likely.length && likely[j] < low) j++;
    const s = i ? i * T + .04 : 0, e = j < likely.length ? j * T - .06 : dur;
    if (e - s > .06) out.push([s, e]);
    i = j;
  }
  return out;
}
/** It can miss a soft word. What was heard as a word, nearly all inside a still stretch and not silent, stays. */
export function guard(still, words, env) {
  const db = env.db, peak = (s, e) => { let m = -99; for (let i = Math.max(0, Math.round(s * 100)); i < Math.min(db.length, Math.round(e * 100)); i++) m = Math.max(m, db[i]); return m; };
  let S = still;
  for (const w of words) {
    const e = Math.min(w.e, w.s + .12 + .05 * w.w.length), over = S.reduce((n, p) => n + Math.max(0, Math.min(p[1], e) - Math.max(p[0], w.s)), 0);
    if (over > .7 * (e - w.s) && peak(w.s, e) > env.voice) S = S.flatMap(([a, b]) => b <= w.s - .05 || a >= e + .05 ? [[a, b]] : [[a, w.s - .05], [e + .05, b]].filter(p => p[1] - p[0] > .06));
  }
  return S;
}
