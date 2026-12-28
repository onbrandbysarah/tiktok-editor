// Turns the talking into words, on the phone itself. Runs in the background so the page stays smooth.
// The first time, it downloads a free listening model (see ears.js); the phone keeps it after that.
import * as ort from 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort.wasm.min.mjs';
import { ears, smallEars } from './ears.js';
import { hearTake } from './hear.js';
import { meanings } from './again.js';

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
const SENSE = 'https://huggingface.co/Xenova/all-MiniLM-L6-v2/resolve/751bff37182d3f1213fa05d7196b954e230abad9/', PARTS = { 'onnx/model_quantized.onnx': 22972370, 'tokenizer.json': 711661 };
const senseFiles = () => Promise.all(Object.entries(PARTS).map(async ([name, size]) => {
  const shelf = await caches.open(SHELF).catch(() => null), have = await shelf?.match(SENSE + name).catch(() => null);
  if (have) { const b = new Uint8Array(await have.arrayBuffer()); if (b.length === size) return b; }
  const r = await fetch(SENSE + name); if (!r.ok) throw new Error('download ' + r.status);
  const b = new Uint8Array(await r.arrayBuffer()); if (b.length !== size) throw new Error('download cut off');
  await shelf?.put(SENSE + name, new Response(b)).catch(() => {});
  return b;
}));
let sense = null;                                           // starts downloading once the listening model is in
ready.then(() => { sense = senseFiles(); sense.catch(() => { sense = null; }); }, () => {});

let eyes = null;                                            // a second small free model that matches pictures to words
const jobs = {
  async listen({ id, pcm, env }) {
    return { type: 'words', id, heard: await hearTake(pcm, env, await ready, done => postMessage({ type: 'part', id, done })) };
  },
  async mean({ id, texts }) {
    const [model, tokens] = await (sense ||= senseFiles()), net = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] });
    try { return { type: 'means', id, vectors: await meanings(ort, net, JSON.parse(new TextDecoder().decode(tokens)).model.vocab)(texts) }; }
    finally { await net.release(); }                         // gives the memory back right away
  },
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
  line = line.then(() => jobs[data.type](data)).then(postMessage, e => postMessage({ type: { look: 'nolooks', mean: 'nomeans' }[data.type] || 'error', id: data.id, message: String(e?.message || e) }));
};
