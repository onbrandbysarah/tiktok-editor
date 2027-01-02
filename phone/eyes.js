// The editor's eyes: finds faces and hands in single pictures of the video, on the phone itself and off to the side, so the page stays smooth.
// Three small free models: palms and hands (MediaPipe's, Apache 2.0) and faces (YuNet, MIT), as kept by OpenCV. 8 MB, downloaded once.
import * as ort from 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort.wasm.min.mjs';
import { see } from './see.js';

const ORT = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort-wasm-simd-threaded', HUB = 'https://huggingface.co/opencv/', SHELF = 'tte-ears-1';
const FILES = {
  palm: ['palm_detection_mediapipe/resolve/233e619dcea1759bf6de707b9b904fe30881ea55/palm_detection_mediapipe_2023feb.onnx', 3905734],
  pose: ['handpose_estimation_mediapipe/resolve/4b2a0b446e5cf2f11fb6b2c7251091c035d2c1f7/handpose_estimation_mediapipe_2023feb.onnx', 4099621],
  face: ['face_detection_yunet/resolve/3cc26e7f1014a5ee5d74a42acee58bafc9d0a310/face_detection_yunet_2023mar.onnx', 232589],
};
ort.env.wasm.wasmPaths = { mjs: ORT + '.mjs', wasm: ORT + '.wasm' }; ort.env.wasm.numThreads = 1;
async function file([name, size]) {
  const shelf = await caches.open(SHELF).catch(() => null), have = await shelf?.match(HUB + name).catch(() => null);
  if (have) { const b = new Uint8Array(await have.arrayBuffer()); if (b.length === size) return b; }
  const r = await fetch(HUB + name); if (!r.ok) throw new Error('download ' + r.status);
  const b = new Uint8Array(await r.arrayBuffer()); if (b.length !== size) throw new Error('download cut off');
  await shelf?.put(HUB + name, new Response(b)).catch(() => {});
  return b;
}
const nets = (async () => {
  const got = await Promise.all(Object.entries(FILES).map(async ([k, f]) => [k, await file(f)])), out = {};
  for (const [k, b] of got) out[k] = await ort.InferenceSession.create(b, { executionProviders: ['wasm'] });
  return out;
})();
nets.catch(() => {});
let line = Promise.resolve();                               // one picture at a time
onmessage = ({ data: { id, pic, face } }) => { line = line.then(async () => { try { postMessage({ id, seen: await see(ort, await nets, pic, face) }); } catch (e) { postMessage({ id, error: String(e?.message || e) }); } }); };
