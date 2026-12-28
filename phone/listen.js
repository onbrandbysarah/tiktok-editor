// Turns the talking into words, on the phone itself. Runs in the background so the page stays smooth.
// The first time, it downloads a small free listening model (OpenAI Whisper); the phone keeps it after that.
import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.4.0';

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

onmessage = async ({ data: { id, pcm, parts, again } }) => {
  try {
    const hear = await ready, words = [];
    for (let i = 0; i < parts.length; i++) {
      const [s, e] = parts[i], bit = pcm.slice(Math.floor(s * 16000), Math.floor(e * 16000));
      const r = await hear(bit, { return_timestamps: 'word' });
      for (const c of r.chunks || []) {
        const w = c.text.trim(), a = c.timestamp[0], b = c.timestamp[1] ?? e - s;
        if (w && !/^[\[(♪*]/.test(w)) words.push({ w, s: s + a, e: s + Math.max(a + .05, Math.min(b, e - s)) });
      }
      if (!again) postMessage({ type: 'part', id, done: (i + 1) / parts.length });
    }
    postMessage({ type: 'words', id, words, again });
  } catch (e) { postMessage({ type: 'error', id, message: String(e?.message || e) }); }
};
