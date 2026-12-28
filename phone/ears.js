// The listening model: turns sound into words with times. It works through the sound in one go, a slice at a time, so it's
// quick and it writes down everything that was said, also a phrase that was said twice (a chat-style model like Whisper skips those).
// Model: NVIDIA Parakeet TDT-CTC 110M (CC BY 4.0), as 8-bit ONNX. No page code in here: the tests use it too.
export const RATE = 16000, SLICE = .08;                     // seconds of sound per slice the model gives back
const N = 512, HOP = 160, BANDS = 80, BIG = 10;

const FB = (() => {                                         // mel filters, as the model was trained with
  const knee = Math.log(6.4) / 27, mel = f => f >= 1000 ? 15 + Math.log(f / 1000) / knee : f * 3 / 200, hz = m => m >= 15 ? 1000 * Math.exp(knee * (m - 15)) : m * 200 / 3;
  const p = Array.from({ length: BANDS + 2 }, (_, i) => hz(mel(RATE / 2) * i / (BANDS + 1)));
  return Array.from({ length: BANDS }, (_, b) => {
    const w = []; let from = -1;
    for (let k = 0; k <= N / 2; k++) {
      const f = k * RATE / N, v = Math.min((f - p[b]) / (p[b + 1] - p[b]), (p[b + 2] - f) / (p[b + 2] - p[b + 1])) * 2 / (p[b + 2] - p[b]);
      if (v > 0) { if (from < 0) from = k; w.push(v); }
    }
    return { from: Math.max(0, from), w: Float64Array.from(w) };
  });
})();
const WIN = Float64Array.from({ length: N }, (_, i) => i < 56 || i >= 456 ? 0 : .5 - .5 * Math.cos(2 * Math.PI * (i - 56) / 399));
const COS = Float64Array.from({ length: N / 2 }, (_, i) => Math.cos(2 * Math.PI * i / N)), SIN = Float64Array.from({ length: N / 2 }, (_, i) => -Math.sin(2 * Math.PI * i / N));
const FLIP = Uint16Array.from({ length: N }, (_, i) => { let r = 0; for (let b = 1; b < N; b <<= 1) { r = r << 1 | (i & b ? 1 : 0); } return r; });
function fft(re, im) {
  for (let i = 0; i < N; i++) { const j = FLIP[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
  for (let h = 1; h < N; h <<= 1) for (let s = 0, d = N / 2 / h; s < N; s += h * 2) for (let i = 0; i < h; i++) {
    const c = COS[i * d], n = SIN[i * d], a = s + i, b = a + h, x = re[b] * c - im[b] * n, y = re[b] * n + im[b] * c;
    re[b] = re[a] - x; im[b] = im[a] - y; re[a] += x; im[a] += y;
  }
}
/** What the model looks at: how strong each of 80 pitches is, every 10 ms. */
export function pitches(pcm) {
  const T = 1 + Math.floor(pcm.length / HOP), out = new Float32Array(BANDS * T), re = new Float64Array(N), im = new Float64Array(N), pw = new Float64Array(N / 2 + 1);
  const at = i => i < 0 || i >= pcm.length ? 0 : i ? pcm[i] - .97 * pcm[i - 1] : pcm[0];
  for (let t = 0; t < T; t++) {
    const o = t * HOP - N / 2; im.fill(0);
    for (let i = 0; i < N; i++) re[i] = WIN[i] && WIN[i] * at(o + i);
    fft(re, im);
    for (let k = 0; k <= N / 2; k++) pw[k] = re[k] * re[k] + im[k] * im[k];
    for (let b = 0; b < BANDS; b++) { const { from, w } = FB[b]; let v = 0; for (let k = 0; k < w.length; k++) v += w[k] * pw[from + k]; out[b * T + t] = Math.log(v + 2 ** -24); }
  }
  for (let b = 0; b < BANDS; b++) {
    const r = out.subarray(b * T, b * T + T); let m = 0, v = 0;
    for (const x of r) m += x / T; for (const x of r) v += (x - m) ** 2;
    const sd = Math.sqrt(v / Math.max(1, T - 1)) + 1e-5; for (let i = 0; i < T; i++) r[i] = (r[i] - m) / sd;
  }
  return { data: out, T };
}

/** ort = onnxruntime, sound/spell = its two loaded halves of the model, vocab = the text of vocab.txt. Gives back ask(pcm) → [{ w, s, e }]. */
export function ears(ort, sound, spell, vocab) {
  const tok = []; for (const l of vocab.split('\n')) { const i = l.lastIndexOf(' '); if (i > 0) tok[+l.slice(i + 1)] = l.slice(0, i); }
  const NONE = tok.length - 1, f32 = (d, s) => new ort.Tensor('float32', d, s), i32 = v => new ort.Tensor('int32', Int32Array.of(v), [1]);
  const best = (a, from, to) => { let b = from; for (let i = from + 1; i < to; i++) if (a[i] > a[b]) b = i; return b; };
  return async pcm => {
    const { data, T } = pitches(pcm);
    const r = await sound.run({ audio_signal: f32(data, [1, BANDS, T]), length: new ort.Tensor('int64', BigInt64Array.of(BigInt(T)), [1]) });
    const h = r.outputs.data, [, D, L] = r.outputs.dims, words = [];
    let one = f32(new Float32Array(640), [1, 1, 640]), two = f32(new Float32Array(640), [1, 1, 640]), prev = NONE, here = 0;
    for (let t = 0; t < L;) {
      const x = new Float32Array(D); for (let d = 0; d < D; d++) x[d] = h[d * L + t];
      const o = await spell.run({ encoder_outputs: f32(x, [1, D, 1]), targets: new ort.Tensor('int32', Int32Array.of(prev), [1, 1]), target_length: i32(1), input_states_1: one, input_states_2: two });
      const s = o.outputs.data, y = best(s, 0, NONE + 1); let go = best(s, NONE + 1, s.length) - NONE - 1;
      if (y !== NONE) {
        const p = tok[y], e = (t + Math.max(1, go)) * SLICE, last = words[words.length - 1];
        one = o.output_states_1; two = o.output_states_2; prev = y;
        if (p[0] === '▁' || !last) words.push({ w: p.replace('▁', ''), s: t * SLICE, e }); else { last.w += p; last.e = e; }
        if (++here >= BIG && !go) go = 1;
      } else if (!go) go = 1;
      if (go) here = 0;
      t += go;
    }
    return words.filter(w => /[a-z0-9]/i.test(w.w));
  };
}

/** The small spare model (Conformer CTC), for phones that ran out of room with the good one. No capitals or full stops. */
export function smallEars(ort, model, vocab) {
  const tok = []; for (const l of vocab.split('\n')) { const i = l.lastIndexOf(' '); if (i > 0) tok[+l.slice(i + 1)] = l.slice(0, i); }
  return async pcm => {
    const { data, T } = pitches(pcm);
    const r = await model.run({ audio_signal: new ort.Tensor('float32', data, [1, BANDS, T]), length: new ort.Tensor('int64', BigInt64Array.of(BigInt(T)), [1]) });
    const { data: p, dims: [, L, D] } = r[model.outputNames[0]], step = SLICE / 2, words = []; let prev = D - 1;
    for (let t = 0; t < L; t++) {
      let b = 0; for (let i = 1; i < D; i++) if (p[t * D + i] > p[t * D + b]) b = i;
      if (b !== prev && b !== D - 1) { const last = words[words.length - 1], x = tok[b]; if (x[0] === '▁' || !last) words.push({ w: x.replace('▁', ''), s: t * step, e: (t + 2) * step }); else { last.w += x; last.e = (t + 2) * step; } }
      prev = b;
    }
    return words.filter(w => /[a-z0-9]/i.test(w.w)).map(w => ({ ...w, w: w.w.replace(/^i(?=$|')/, 'I') }));
  };
}
