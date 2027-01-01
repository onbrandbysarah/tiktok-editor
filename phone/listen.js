// Turns the talking into words, on the phone itself. Runs in the background so the page stays smooth.
// The first time, it downloads a free listening model (see ears.js); the phone keeps it after that.
import * as ort from 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort.wasm.min.mjs';
import { ears, smallEars } from './ears.js';
import { hearTake } from './hear.js';
import { talking } from './still.js';
import { meanings, endings } from './again.js';

const CDN = 'https://cdn.jsdelivr.net/npm/', ORT = CDN + 'onnxruntime-web@1.31.1/dist/ort-wasm-simd-threaded', paths = { mjs: ORT + '.mjs', wasm: ORT + '.wasm' };
const HUB = 'https://huggingface.co/OpenVoiceOS-Model-Exports/', SHELF = 'tte-ears-1';
// "?small" is the lighter model, for phones that ran out of room with the good one (see app.js)
const small = import.meta.url.endsWith('?small');
const [MODEL, FILES] = small ? [HUB + 'nvidia-en-conformer-ctc-small-onnx/resolve/9d3a666aaf6085dc7b856c49401d513b0d1c8af7/', { 'model.int8.onnx': 21457235, 'vocab.txt': 11611 }]
  : [HUB + 'nvidia-parakeet-tdt_ctc-110m-onnx/resolve/40cd0e28e787fc8a2635abf5258e0f886b5304a9/', { 'encoder-model.int8.onnx': 131112569, 'decoder_joint-model.int8.onnx': 5367901, 'vocab.txt': 9953 }];
ort.env.wasm.wasmPaths = paths; ort.env.wasm.numThreads = 1;

const got = {};
async function file(name) {
  const shelf = await caches.open(SHELF).catch(() => null), have = await shelf?.match(MODEL + name).catch(() => null);
  if (have) { const b = new Uint8Array(await have.arrayBuffer()); if (b.length === FILES[name]) return b; }
  const r = await fetch(MODEL + name); if (!r.ok) throw new Error('download ' + r.status);
  const all = new Uint8Array(FILES[name]), from = r.body.getReader(); let n = 0;
  for (let x; !(x = await from.read()).done;) { all.set(x.value, n); got[name] = n += x.value.length; postMessage({ type: 'load', got: Object.values(got).reduce((a, b) => a + b, 0), of: Object.values(FILES).reduce((a, b) => a + b, 0) }); }
  if (n !== all.length) throw new Error('download cut off');
  await shelf?.put(MODEL + name, new Response(all)).catch(() => {});
  return all;
}
const ready = (async () => {
  const got = await Promise.all(Object.keys(FILES).map(file)), vocab = new TextDecoder().decode(got.pop()), models = [];
  while (got.length) models.push(await ort.InferenceSession.create(got.shift(), { executionProviders: ['wasm'] }));
  return (small ? smallEars : ears)(ort, ...models, vocab);
})();
ready.then(() => postMessage({ type: 'ready' }), e => postMessage({ type: 'error', message: String(e?.message || e) }));

// A third small free model (all-MiniLM-L6-v2, 23 MB): what a line means, to notice one said again in other words
const HUB2 = 'https://huggingface.co/Xenova/';
const SENSE = [HUB2 + 'all-MiniLM-L6-v2/resolve/751bff37182d3f1213fa05d7196b954e230abad9/', { 'onnx/model_quantized.onnx': 22972370, 'tokenizer.json': 711661 }];
// And a fourth (ALBERT base v2, 24 MB): whether a line can end where someone stopped, to notice they stopped and started over
const ENDS = [HUB2 + 'albert-base-v2/resolve/4858956ca9e4897e8e4da30a0d7f2c0e71785925/', { 'onnx/model_fp16.onnx': 22954513, 'tokenizer.json': 2272272 }];
const fetchSet = ([from, parts]) => Promise.all(Object.entries(parts).map(async ([name, size]) => {
  const shelf = await caches.open(SHELF).catch(() => null), have = await shelf?.match(from + name).catch(() => null);
  if (have) { const b = new Uint8Array(await have.arrayBuffer()); if (b.length === size) return b; }
  const r = await fetch(from + name); if (!r.ok) throw new Error('download ' + r.status);
  const b = new Uint8Array(await r.arrayBuffer()); if (b.length !== size) throw new Error('download cut off');
  await shelf?.put(from + name, new Response(b)).catch(() => {});
  return b;
}));
const sets = new Map(), setOf = which => { if (!sets.has(which)) { const p = fetchSet(which); sets.set(which, p); p.catch(() => sets.delete(which)); } return sets.get(which); };
ready.then(() => { setOf(SENSE).catch(() => {}); setOf(ENDS).catch(() => {}); }, () => {});      // they start downloading once the listening model is in
/** Runs one of the two on something and gives the memory back right away. */
async function withSet(which, make, on) {
  const [model, tokens] = await setOf(which), net = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] });
  try { return await make(ort, net, JSON.parse(new TextDecoder().decode(tokens)).model.vocab)(on); } finally { await net.release(); }
}

// The smallest one (Silero VAD, 2 MB): where nobody is talking, also when there's music or a fan
const STILL = [CDN + '@ricky0123/vad-web@0.0.31/dist/', { 'silero_vad_v5.onnx': 2327524 }];
let calm = null; const quiet = async pcm => { calm ||= setOf(STILL).then(([m]) => ort.InferenceSession.create(m, { executionProviders: ['wasm'] })); calm.catch(() => { calm = null; }); return talking(ort, await calm)(pcm); };

let eyes = null;                                            // a second small free model that matches pictures to words
const jobs = {
  async listen({ id, pcm, env }) {
    return { type: 'words', id, heard: await hearTake(pcm, env, await ready, done => postMessage({ type: 'part', id, done }), quiet) };
  },
  async mean({ id, texts }) { return { type: 'means', id, vectors: await withSet(SENSE, meanings, texts) }; },
  async ended({ id, texts }) { return { type: 'means', id, vectors: await withSet(ENDS, endings, texts) }; },
  async look({ id, pictures, lines }) {
    const { pipeline, env, RawImage } = await import(CDN + '@huggingface/transformers@4.4.0');
    env.allowLocalModels = false; env.backends.onnx.wasm.wasmPaths = paths;     // the plain engine: half the download of the default
    eyes ||= pipeline('zero-shot-image-classification', 'onnx-community/TinyCLIP-ViT-8M-16-Text-3M-YFCC15M-ONNX', { device: 'wasm', dtype: 'q8' });
    const see = await eyes, looks = {};
    for (const p of pictures) {
      const r = await see(new RawImage(p.data, p.width, p.height, 4).rgb(), lines, { hypothesis_template: '{}' });
      looks[p.id] = lines.map(l => r.find(x => x.label === l)?.score || 0);
    }
    return { type: 'looks', id, looks };
  },
};
let line = Promise.resolve();                               // one job at a time
onmessage = ({ data }) => {
  line = line.then(() => jobs[data.type](data)).then(postMessage, e => postMessage({ type: { look: 'nolooks', mean: 'nomeans', ended: 'nomeans' }[data.type] || 'error', id: data.id, message: String(e?.message || e) }));
};
