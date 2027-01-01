// Makes the small copy of a video that's only for watching in the editor, a few seconds at a time.
// It runs in the background (as a worker): turning a drawn picture into video makes an iPhone wait, and on the page itself that wait would freeze the picture that's playing.
import * as M from './vendor/mediabunny.min.mjs';

const nap = ms => new Promise(r => setTimeout(r, ms));
/** ask = { file, first, from, end, dur, fps, bitrate }; held() = wait for now; stopped() = give up; tell(0..1) = how far it is. Gives the bytes of an MP4. */
export async function makeSmall(ask, held, stopped, tell) {
  const { file, first, from, end, dur, fps, bitrate } = ask, n = Math.max(1, Math.ceil((end - from) * fps - .01));
  const input = new M.Input({ source: new M.BlobSource(file), formats: M.ALL_FORMATS }), track = await input.getPrimaryVideoTrack();
  const c = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(540, 960) : Object.assign(document.createElement('canvas'), { width: 540, height: 960 }), g = c.getContext('2d', { alpha: false });
  const out = new M.Output({ format: new M.Mp4OutputFormat({ fastStart: 'in-memory' }), target: new M.BufferTarget() }), pic = new M.CanvasSource(c, { codec: 'avc', bitrate, keyFrameInterval: .5 });
  const times = async function* () { for (let i = 0; i < n; i++) { while (held() && !stopped()) await nap(30); if (stopped()) return; yield first + Math.min(from + (i + .5) / fps, dur - .001); } };
  try {
    out.addVideoTrack(pic, { frameRate: fps }); await out.start();
    let i = 0;
    for await (const f of new M.VideoSampleSink(track).samplesAtTimestamps(times())) {
      while (held() && !stopped()) await nap(30);           // watching comes first
      if (stopped()) { f?.close(); break; }
      if (f) { f.drawWithFit(g, { fit: 'cover' }); f.close(); }
      await pic.add(i / fps, 1 / fps); i++; if (i % 15 === 0) tell(i / n);
    }
    if (stopped()) throw new Error('stopped');
    pic.close(); await out.finalize();
    return out.target.buffer;
  } finally { if (out.state !== 'finalized') out.cancel().catch(() => {}); c.width = c.height = 0; input.dispose?.(); }
}

if (typeof document === 'undefined') {
  let hold = false, job = 0;
  onmessage = async ({ data: d }) => {
    if (d.type === 'hold') { hold = d.on; return; }
    if (d.type === 'stop') { job = 0; return; }
    job = d.id;
    try { const buffer = await makeSmall(d, () => hold, () => job !== d.id, done => postMessage({ id: d.id, done })); postMessage({ id: d.id, buffer }, [buffer]); }
    catch (e) { postMessage({ id: d.id, error: e.message || String(e) }); }
  };
  postMessage({ ready: true });
}
