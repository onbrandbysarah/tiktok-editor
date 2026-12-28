// Turns the talking into words, on the phone itself. Runs in the background so the page stays smooth.
// The first time, it downloads a small free listening model (OpenAI Whisper); the phone keeps it after that.
import { pipeline, env, RawImage } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.4.0';
import { hearAll } from './hear.js';

// "?small" is the lighter model, for phones that ran out of room with the normal one (see app.js)
const MODEL = `onnx-community/whisper-${import.meta.url.endsWith('?small') ? 'tiny' : 'base'}.en_timestamped`;
const ORT = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort-wasm-simd-threaded';
env.allowLocalModels = false;
env.backends.onnx.wasm.wasmPaths = { mjs: ORT + '.mjs', wasm: ORT + '.wasm' };   // the plain engine: half the download of the default
const files = {};
const ready = pipeline('automatic-speech-recognition', MODEL, {
  device: 'wasm', dtype: 'q8',
  progress_callback: p => {
    if (p.status !== 'progress' || !p.total) return;
    files[p.file] = [p.loaded, p.total];
    const v = Object.values(files);
    postMessage({ type: 'load', got: v.reduce((a, x) => a + x[0], 0), of: v.reduce((a, x) => a + x[1], 0) });
  },
});
ready.then(() => postMessage({ type: 'ready' }), e => postMessage({ type: 'error', message: String(e?.message || e) }));

let eyes = null;                                            // a second small free model that matches pictures to words
const jobs = {
  async listen({ id, pcm, env: loud, joins }) {
    const hear = await ready;
    // more than about 9 pieces of words a second means it's stuck in a loop, so it stops there (see wordsIn in hear.js)
    const ask = async (s, e) => (await hear(pcm.slice(Math.floor(s * 16000), Math.floor(e * 16000)), { return_timestamps: 'word', max_new_tokens: Math.min(440, Math.ceil(20 + (e - s) * 9)) })).chunks || [];
    return { type: 'words', id, words: await hearAll(pcm, loud, ask, { joins, step: done => postMessage({ type: 'part', id, done }) }) };
  },
  async look({ id, pictures, lines }) {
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
  line = line.then(() => jobs[data.type](data)).then(postMessage, e => postMessage({ type: data.type === 'look' ? 'nolooks' : 'error', id: data.id, message: String(e?.message || e) }));
};
