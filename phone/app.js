// The phone editor. Everything happens on the phone: read the videos, cut them, show them, save the result.
//   cuts.js     decides what to cut           listen.js   turns the talking into words (background), with hear.js + ears.js
//   place.js    decides when pop-ups come up  drafts.js   saves unfinished videos on the phone
//   still.js    says where nobody is talking (background)
//   aside.js    finds talk that wasn't meant for the video
//   again.js    finds lines said again in other words, and the same thing covered twice
//   frame.js    how a picture sits on the video: size, turn and crop
//   small.js    makes the small copy for watching (background)
import * as M from 'mediabunny';
import * as C from './cuts.js';
import * as Drafts from './drafts.js';
import { sayAgain, twice } from './again.js';
import { box, part, drawPic, turn, pullCrop, WHOLE, START } from './frame.js';
import { openings, place, SHOW } from './place.js';
import { finish, mark, stillIn } from './hear.js';

const $ = id => document.getElementById(id);
const W = 1080, H = 1920, PIC_W = 432;
const view = $('view'), vctx = view.getContext('2d');

const newCaps = () => ({ on: false, mode: 'few', y: .66, fixes: { few: {}, one: {} } });
let V = null;            // the open video: { parts: [{ track, off, dur, first }], fps, dur, rate, ch, env }
let words = [], pics = [], texts = [], caps = newCaps();
let ops = [], splits = [];   // what was dragged or split on the strip (seconds of the original)
let cuts = [], K = [], clips = [], live = [], len = 0, joined = null, chunks = [];
let at = 0;              // where we are, in seconds of the finished video
let heard = 'no';        // no | working | yes | failed
let history = [], selWord = null, selItem = null, selClip = null, outFile = null;

const show = id => ['start', 'folder', 'busy', 'edit', 'done'].forEach(s => $(s).hidden = s !== id);
const clock = s => { s = Math.round(s); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const isPic = x => !!x && 'id' in x;
const newId = () => crypto.randomUUID();

/* ---------- pictures and video pop-ups ---------- */
const media = new Map();   // id -> { file, img, w, h } and for videos also { vid, track, first, dur }. Kept so Undo can bring them back.
const MAX_POP = 8;         // a video pop-up starts out at most this long
async function readVideo(file) {
  const input = new M.Input({ source: new M.BlobSource(file), formats: M.ALL_FORMATS }), track = await input.getPrimaryVideoTrack();
  if (!track) throw new Error('novideo');
  if (!await track.canDecode()) throw new Error('codec');
  return { input, track, first: await track.getFirstTimestamp() };
}
const copyOf = (src, w, h) => { const c = el('canvas', { width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) }); c.getContext('2d').drawImage(src, 0, 0, c.width, c.height); return c; };
async function readPicture(file) {
  let src;
  try { src = await createImageBitmap(file); } catch { src = el('img', { src: URL.createObjectURL(file) }); await src.decode(); }
  const w = src.naturalWidth || src.width, h = src.naturalHeight || src.height, k = Math.min(1, 2000 / Math.max(w, h));      // sharp enough to fill the video
  return copyOf(src, w * k, h * k);
}
async function loadMedia(file, id = newId()) {
  let m;
  if (file.type.startsWith('video/') || /\.(mov|mp4|m4v|webm)$/i.test(file.name || '')) {
    const { input, track, first } = await readVideo(file), dur = await input.computeDuration();
    const f = await new M.CanvasSink(track, { width: PIC_W, poolSize: 1 }).getCanvas(first + Math.min(.1, dur / 2));
    if (!f) throw new Error('novideo');
    const vid = el('video', { muted: true, playsInline: true, preload: 'auto', src: URL.createObjectURL(file) });
    vid.onseeked = vid.onloadeddata = () => { if (V && !player && !$('edit').hidden) redraw(); };
    m = { track, first, dur: Math.max(.5, dur - first), vid, img: copyOf(f.canvas, f.canvas.width, f.canvas.height) };
  } else m = { img: await readPicture(file) };
  media.set(id, { ...m, file, w: m.img.width, h: m.img.height });
  return id;
}
const longest = p => media.get(p.id)?.dur ?? 3;             // how long a pop-up stays up at first
const popUp = (id, more) => ({ id, s: 0, d: Math.min(MAX_POP, longest({ id })), x: .75, y: .22, ...usualOf(mySpots()), ...more });

/* ---------- the first screen: videos, pop-ups, go ---------- */
let takes = [], extras = [];                                // [{ id, file, thumb, dur }] and [{ id, hint }]
const touch = matchMedia('(pointer:coarse)').matches;        // a phone or tablet, not a computer
if (!touch) { $('stays').textContent = 'Your videos stay on your computer. Nothing gets uploaded.'; $('save').textContent = 'Save my video'; }
const NOPE = {
  old: !touch ? 'This browser can\'t run the editor. Open this page in Chrome instead.' : 'Your phone needs an update for this to work. On iPhone: Settings, General, Software Update. Then try again.',
  novideo: 'I couldn\'t find a video in that file. Try picking a different one.',
  codec: !touch ? 'This browser can\'t open that type of video. Try Chrome, or open this page on your phone instead.' : 'This browser can\'t open that type of video. Try opening this page in Safari on iPhone, or Chrome on Android.',
  nosound: 'One of those videos has no sound, so I can\'t find the pauses. Pick ones where you\'re talking. You can add the silent one as a pop-up.',
};
const oops = e => { console.error(e); $('startBad').textContent = NOPE[e?.message] || 'That didn\'t open. Close your other apps and try again, or pick a different file.'; };

async function adding(input, work) {
  const files = [...input.files]; input.value = ''; if (!files.length) return;
  $('startBad').textContent = ''; $('start').classList.add('adding'); $('begin').disabled = true;
  if (!window.VideoDecoder || !window.VideoEncoder) oops(new Error('old'));
  else for (const f of files) { try { await work(f); } catch (e) { oops(e); } drawStart(); }
  $('start').classList.remove('adding'); drawStart();
}
$('file').onchange = e => adding(e.target, async file => {
  const { input, track, first } = await readVideo(file), dur = await input.computeDuration();
  if (!await input.getPrimaryAudioTrack()) throw new Error('nosound');
  const f = await new M.CanvasSink(track, { width: 96, height: 128, fit: 'cover', poolSize: 1 }).getCanvas(first + Math.min(.5, dur / 2));
  prep(file);                                                // it's already working while you add your pop-ups
  takes.push({ id: newId(), file, dur, thumb: f && copyOf(f.canvas, 96, 128) });
});
$('extra').onchange = e => adding(e.target, async file => { extras.push({ id: await loadMedia(file), hint: '' }); });

// On a computer, files can also be dropped right on their box
for (const [card, input] of [['cardV', 'file'], ['cardP', 'extra']]) {
  const c = $(card), hot = on => c.classList.toggle('hot', on);
  c.ondragover = e => { e.preventDefault(); hot(true); }; c.ondragleave = e => { if (!c.contains(e.relatedTarget)) hot(false); };
  c.ondrop = e => { e.preventDefault(); hot(false); if (!$('start').classList.contains('adding')) $(input).onchange({ target: { files: [...e.dataTransfer.files].filter(f => /^(video|image)\//.test(f.type) && (card === 'cardP' || /^video/.test(f.type))) } }); };
}
addEventListener('dragover', e => e.preventDefault()); addEventListener('drop', e => e.preventDefault());       // a near miss shouldn't leave the page

function drawStart() {
  const btn = (t, label, onclick, more = {}) => { const b = el('button', { type: 'button', className: 'mini', textContent: t, onclick, ...more }); b.setAttribute('aria-label', label); return b; };
  const move = (i, d) => { [takes[i], takes[i + d]] = [takes[i + d], takes[i]]; drawStart(); };
  $('takes').replaceChildren(...takes.map((t, i) => el('li', {}, t.thumb || el('span'), el('b', { textContent: takes.length > 1 ? `Take ${i + 1}` : 'Your video' }, el('small', { textContent: clock(t.dur) })),
    ...(takes.length > 1 ? [btn('↑', `Move take ${i + 1} up`, () => move(i, -1), { disabled: !i }), btn('↓', `Move take ${i + 1} down`, () => move(i, 1), { disabled: i === takes.length - 1 })] : []),
    btn('×', `Remove take ${i + 1}`, () => { takes.splice(i, 1); drawStart(); }))));
  $('extras').replaceChildren(...extras.map((x, i) => {
    const hint = el('input', { type: 'text', value: x.hint, placeholder: 'Show it when I say...', maxLength: 60, oninput: e => { x.hint = e.target.value; } });
    hint.setAttribute('aria-label', `Words that bring up pop-up ${i + 1}`);
    const m = media.get(x.id), k = Math.max(96 / m.w, 128 / m.h), c = el('canvas', { width: 96, height: 128 });
    c.getContext('2d').drawImage(m.img, 48 - m.w * k / 2, 64 - m.h * k / 2, m.w * k, m.h * k);
    return el('li', {}, c, hint, btn('×', `Remove pop-up ${i + 1}`, () => { extras.splice(i, 1); drawStart(); }));
  }));
  $('fileT').textContent = takes.length ? 'Add another take' : 'Add your video';
  $('takesHint').textContent = takes.length > 1 ? 'They\'ll play in this order, as one video. Use the arrows to move them.' : 'Filmed it in a few takes? Add them all, and I\'ll join them.';
  $('extraT').textContent = extras.length ? 'Add more' : 'Add pictures or videos';
  $('extrasHint').textContent = extras.length ? 'I\'ll place them for you, in this order. To pick the exact spot, type the words you say when it should pop up.' : 'These pop up on top of your video. Add them in the order you talk about them.';
  $('begin').disabled = !takes.length || $('start').classList.contains('adding');
}
$('begin').onclick = () => open(takes.map(t => t.file), extras.map(x => ({ ...x })));

/* ---------- open the videos ---------- */
const prepped = new Map();                                  // file -> { opened, said }: a video starts getting ready as soon as it's picked
let prepLine = Promise.resolve();                           // one at a time, to go easy on the phone
function prep(file, hear = true, small = null) {              // small = its light copy, from a draft
  let x = prepped.get(file);
  if (!x) {
    prepped.set(file, x = { file });
    x.opened = prepLine = prepLine.catch(() => {}).then(async () => {
      const { input, track, first } = await readVideo(file);
      const [end, stats, sound] = await Promise.all([input.computeDuration(), track.computePacketStats(), getSound(input)]);
      const dur = Math.floor(Math.min(end, sound.duration || end) * 100) / 100;      // whole 10 ms steps, so takes line up exactly
      const mono = (await to16k(sound)).slice(0, Math.round(dur * 16000));
      if (small) try { x.segs = await segsFrom(small); x.small = small; x.kept = true; } catch (e) { trouble(e); }
      return { track, first, dur, fps: stats.averagePacketRate || 30, ch: channels(sound), mono, env: C.envelope(mono, 16000), rate: stats.averageBitrate || 0 };
    });
    x.opened.then(o => { x.o = o; lightUp(); }, () => {});
  }
  if (hear && !x.said) { x.said = x.opened.then(o => listenTo(o, x)); x.said.catch(() => { x.said = null; }); }
  return x;
}
/* A phone's own videos are heavy (often 4K), too heavy to play smoothly while jumping over cuts. So a small copy is made in the
   background, a few seconds at a time and only of what stays in, just for watching here. The final video is always made from the original. */
let lighting = false;
const SEG = 6;                                              // seconds in each bit of the small copy
const segOf = (x, t) => x.segs?.find(s => s && t >= s.from && t < s.to);
/** Which bits are still missing, out of the ones that are needed: [missing, needed]. */
function need(x) {
  const on = V?.parts.filter(p => p.x === x) || [], miss = []; let all = 0;
  for (let i = 0; i * SEG < x.o.dur - .01; i++) {
    const a = i * SEG, b = Math.min(x.o.dur, a + SEG); if (on.length && !on.some(p => K.some(c => c.s < p.off + b && c.e > p.off + a))) continue;
    all++; if (!segOf(x, a + .001)) miss.push(i);
  }
  return [miss, all];
}
const unlit = x => (x.tries || 0) < 3 && need(x)[0].length > 0;
const litPart = x => { const [miss, all] = need(x); return all ? 1 - (miss.length - (miss.length ? x.lit || 0 : 0)) / all : 1; };
async function lightUp() {
  if (lighting) return; lighting = true;
  try {
    for (let x; !making && !document.hidden && (x = [...prepped.values()].find(x => x.o && unlit(x)));) {
      const i = need(x)[0][0]; x.tries = (x.tries || 0) + 1;
      try { const s = await makeLight(x, i); (x.segs ||= []).push(s); x.tries = 0; } catch (e) { if (making || document.hidden) x.tries--; else if (e.message !== 'stopped') console.warn(e); }
      x.lit = 0;
      if (x.segs && !need(x)[0].length) { x.small = x.segs.map(s => ({ from: s.from, to: s.to, blob: s.blob })); x.kept = null; if (V) autosave(); }
      if (V) { status(); if (!player && !making) still(peek ?? undefined); }
    }
  } finally { lighting = false; }
}
async function segFrom(blob, from, to) {
  const track = await new M.Input({ source: new M.BlobSource(blob), formats: M.ALL_FORMATS }).getPrimaryVideoTrack();
  if (!track) throw new Error('novideo');
  return { from, to, blob, track, still: new M.CanvasSink(track, { width: 540, height: 960, fit: 'cover', poolSize: 2 }) };
}
/** Out of a draft. Older drafts have the small copy in one piece. */
const segsFrom = small => Array.isArray(small) ? Promise.all(small.map(s => segFrom(s.blob, s.from, s.to))) : segFrom(small, 0, Infinity).then(s => [s]);
/* The making itself is small.js, in the background, and it rests while the video plays. Where a phone can't do that in the background, it's done right here. */
let maker = null, smallJob = null, jobs = 0;                     // maker = the worker, or 'here'
const resting = () => maker?.postMessage?.({ type: 'hold', on: !!player && !making });
function makerUp() {
  return maker ||= (() => {
    try {
      if (typeof OffscreenCanvas !== 'function') return 'here';
      const w = new Worker(URL.createObjectURL(new Blob([`import ${JSON.stringify(new URL('./small.js', import.meta.url).href)};`], { type: 'text/javascript' })), { type: 'module' });
      w.onmessage = ({ data: d }) => { if (!smallJob || d.id !== smallJob.id) return; if (d.buffer) smallJob.ok(d.buffer); else if (d.error) smallJob.bad(new Error(d.error)); else if (d.done) smallJob.tell(d.done); };
      w.onerror = e => { console.warn('small copy', e.message); maker = 'here'; smallJob?.bad(new Error('noworker')); };
      return w;
    } catch { return 'here'; }
  })();
}
async function makeLight(x, part) {
  const { first, dur } = x.o, from = part * SEG, end = Math.min(dur, from + SEG);
  const ask = { id: ++jobs, file: x.file, first, from, end, dur, fps: watchFps(x.o.fps), bitrate: Math.round(Math.max(1.2e6, Math.min(4e6, 5e8 / dur))) };      // a very long take gets a little less, so the phone can hold it
  const quit = () => making || document.hidden || prepped.get(x.file) !== x, tell = done => { x.lit = done; if (V && heard !== 'working' && !player) status(); };
  const here = async () => (await import('./small.js')).makeSmall(ask, () => !!player && !making, quit, tell);
  let buffer;
  if (x.here || makerUp() === 'here') buffer = await here();
  else {
    resting();
    let beat = Date.now();
    const look = setInterval(() => {
      if (player) beat = Date.now(); else if (Date.now() - beat > 25000) smallJob?.bad(new Error('silent'));      // it got stuck
      if (quit()) { maker.postMessage?.({ type: 'stop' }); smallJob?.bad(new Error('stopped')); }
    }, 100);
    try { buffer = await new Promise((ok, bad) => { smallJob = { id: ask.id, ok, bad, tell: d => { beat = Date.now(); tell(d); } }; maker.postMessage(ask); }); }
    catch (e) { if (e.message !== 'stopped') x.here = true; throw e; }      // the next try is made right here
    finally { clearInterval(look); smallJob = null; }
  }
  return segFrom(new Blob([buffer], { type: 'video/mp4' }), from, end >= dur ? Infinity : from + SEG);
}
/** Pictures a second for watching: about 30 is smooth, and a phone has twice the time for each. */
const watchFps = fps => { const f = C.smoothness(fps); return f > 31 ? f / Math.ceil(f / 30 - .05) : f; };
async function open(files, pops = [], saved = null, smalls = []) {
  $('startBad').textContent = '';
  const many = files.length > 1;
  if (saved) busy('Opening your draft', 'All your changes are still here.'); else busy('Cutting your pauses', 'This takes a few seconds.');
  try {
    if (!window.VideoDecoder || !window.VideoEncoder) throw new Error('old');
    const parts = [], sounds = [], envs = [], ears = []; let off = 0, fps = 15, best = 0;
    for (const [i, file] of files.entries()) {
      if (many) $('busyP').textContent = `Opening take ${i + 1} of ${files.length}.`;
      const x = prep(file, !saved?.state.heard, smalls[i]), o = await x.opened, { track, first, dur, mono } = o;
      fps = Math.max(fps, o.fps); best = Math.max(best, o.rate); envs.push(o.env); sounds.push(o); ears.push(x);
      parts.push({ x, track, off, dur, first, still: new M.CanvasSink(track, { width: 540, height: 960, fit: 'cover', poolSize: 2 }) }); off = Math.round((off + dur) * 100) / 100;
    }
    fps = C.smoothness(fps);
    const chs = Math.max(...sounds.map(s => s.ch.length)), RATE = 48000;
    const ch = Array.from({ length: chs }, (_, c) => { const all = new Float32Array(Math.round(off * RATE)); sounds.forEach((s, i) => all.set((s.ch[c] || s.ch[0]).subarray(0, Math.round(s.dur * RATE)), Math.round(parts[i].off * RATE))); return all; });
    V = { parts, files, dur: off, fps, best, rate: RATE, ch, env: C.joinEnvelopes(envs), joins: parts.slice(1).map(p => p.off), thumbs: [], back: !!saved?.state.heard };
    V.env.dur = off;
    words = []; pics = []; texts = []; caps = newCaps(); ops = []; splits = [...V.joins]; history = []; at = 0; selWord = selItem = selClip = null; openPanel = null; heard = 'working'; placing = false; draft = null;
    if (saved) { ({ words, pics, texts, caps, ops, splits } = saved.state); V.env.still = saved.state.still || null; draft = saved.id; heard = saved.state.heard ? 'yes' : 'working'; }
    recut();
    if (!saved) { pics = pops.map(x => popUp(x.id, { hint: x.hint.trim(), auto: true })); placePops(); if (pics.length) { const v = V; setTimeout(() => findAims(v, true).catch(trouble), 300); } }
    if (saved) at = Math.min(saved.state.at || 0, len);
    show('edit'); strip(); panel(null); undoBtn(); draftBtn(); await still();
    if (heard === 'working') hearing(ears);
    makeThumbs(V);
  } catch (e) { files.forEach(f => prepped.delete(f)); show('start'); oops(e); }
}

const partAt = t => V.parts.findLast(p => t >= p.off) || V.parts[0];
const inPart = (p, t) => Math.max(p.first, Math.min(t - p.off, p.dur - .001));
const inSeg = (s, p, t) => Math.max(0, Math.min(t - p.off, p.dur - .001) - s.from);
const segAt = t => { const p = partAt(t); return segOf(p.x, Math.max(0, Math.min(t - p.off, p.dur - .001))); };      // the small copy, once it's there
/** Frames of the whole video at the given (rising) times, moving from take to take. */
async function* framesAt(times, size, sharp = false) {                     // size = null: the bare frames, to draw and close yourself. sharp = always from the original, not from the small copy
  const it = times[Symbol.asyncIterator]?.() ?? times[Symbol.iterator](); let n = await it.next();
  try {
    while (!n.done) {
      const p = partAt(n.value), light = size && !sharp ? segAt(n.value) : null;
      const mine = async function* () { while (!n.done && partAt(n.value) === p && (!size || sharp || segAt(n.value) === light)) { yield light ? inSeg(light, p, n.value) : inPart(p, n.value); n = await it.next(); } };
      for await (const f of size ? new M.CanvasSink((light || p).track, { fit: 'cover', ...size }).canvasesAtTimestamps(mine()) : new M.VideoSampleSink(p.track).samplesAtTimestamps(mine())) yield f;
    }
  } finally { await it.return?.(); }
}

/** The sound of one take. Copies the sound out first, so the phone never loads the whole video at once. */
async function getSound(input) {
  const all = await input.getAudioTracks();
  if (!all.length) throw new Error('nosound');
  const tr = all.find(t => t.codec === 'aac') || all[0];
  const AC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  try {
    const out = new M.Output({ format: new M.Mp4OutputFormat(), target: new M.BufferTarget() });
    const conv = await M.Conversion.init({ input, output: out, video: { discard: true }, audio: t => t.id === tr.id ? {} : { discard: true }, showWarnings: false });
    await conv.execute();
    return await new AC(1, 1, 48000).decodeAudioData(out.target.buffer);
  } catch (e) {
    const parts = []; let n = 0;
    for await (const { buffer } of new M.AudioBufferSink(tr).buffers()) { parts.push(buffer); n += buffer.length; }
    const b = new AudioBuffer({ length: n, numberOfChannels: parts[0].numberOfChannels, sampleRate: parts[0].sampleRate });
    let o = 0;
    for (const p of parts) { for (let c = 0; c < b.numberOfChannels; c++) b.copyToChannel(p.getChannelData(c), c, o); o += p.length; }
    return b.sampleRate === 48000 ? b : resample(b, 48000, b.numberOfChannels);
  }
}
const channels = b => Array.from({ length: Math.min(2, b.numberOfChannels) }, (_, c) => b.getChannelData(c));
async function resample(b, rate, ch) {
  const o = new OfflineAudioContext(ch, Math.ceil(b.duration * rate), rate), s = o.createBufferSource();
  s.buffer = b; s.connect(o.destination); s.start();
  return o.startRendering();
}
const to16k = async b => (await resample(b, 16000, 1)).getChannelData(0);

/* ---------- listening (in the background) ---------- */
let worker = null, job = 0, modelReady = false, making = false, later = null, listenDone = 0, placing = false;
// If a phone ran out of room while listening last time (the page just reloads), use the smaller model, then none. Only for a day,
// never on a computer, and closing or leaving the page while it listens doesn't count: a missed mistake is worse than one more try.
const CRASH = 'tte-listen-crashes', crashes = (() => { try { const { n, at } = JSON.parse(localStorage.getItem(CRASH)); return touch && Date.now() - at < 864e5 ? n : 0; } catch { return 0; } })();
const crashMark = on => { try { crashes || on ? localStorage.setItem(CRASH, JSON.stringify({ n: crashes + (on ? 1 : 0), at: Date.now() })) : localStorage.removeItem(CRASH); } catch {} };
addEventListener('pagehide', () => crashMark(false));
document.addEventListener('visibilitychange', () => { if (document.hidden) crashMark(false); else if (waits.size) crashMark(true); });
function startWorker() {
  if (worker || crashes > 1) return;
  // The page can sit on another site than its files (see fg-page-code.txt), and a browser only starts a
  // background worker from its own site, so a one-line local one pulls in the real file.
  const file = new URL('./listen.js' + (crashes ? '?small' : ''), import.meta.url).href;
  worker = new Worker(URL.createObjectURL(new Blob([`import ${JSON.stringify(file)};`], { type: 'text/javascript' })), { type: 'module' });
  worker.onerror = () => { worker = null; giveUp('stopped'); };
  worker.onmessage = ({ data: d }) => {
    const w = waits.get(d.id);
    if (d.type === 'load') { listenNote = 'Getting ready to find your mistakes. This part is slow only the first time.'; listenDone = d.got / d.of; }
    if (d.type === 'ready') { modelReady = true; listenNote = HEARING; listenDone = 0; }
    if (d.type === 'part' && w) w.x.done = d.done;
    if (d.type === 'words' && w) { waits.delete(d.id); if (!waits.size) crashMark(false); w.res(d.heard); }
    if (d.type === 'error') { console.error(d.message); if (!modelReady) { worker.terminate(); worker = null; giveUp(d.message); } else if (w) { waits.delete(d.id); if (!waits.size) crashMark(false); w.rej(new Error(d.message)); } }
    if (/^(no)?means$/.test(d.type)) { sensing.get(d.id)?.(d.vectors); sensing.delete(d.id); if (d.message) console.warn(d.message); }
    if (d.type === 'looks' && d.id === job) whenFree(() => { stop(); placePops(d.looks); still(); spotPops(); });
    if (d.type === 'nolooks') { console.warn(d.message); spotPops(); }
    if (heard === 'working') status();
  };
}
const sensing = new Map(); let sensed = 0;
/** What each line means, from the phone's own small model. Never holds the video up for long. */
const askModel = type => texts => new Promise((res, rej) => {
  if (!worker) return rej(new Error('no worker'));
  const id = ++sensed, t = setTimeout(() => { sensing.delete(id); rej(new Error('too slow')); }, 40000);
  sensing.set(id, v => { clearTimeout(t); v ? res(v) : rej(new Error('no model')); }); worker.postMessage({ type, id, texts });
});
const mean = askModel('mean'), ended = pairs => askModel('ended')(pairs).catch(() => pairs.map(() => 1));      // 1 = the line is fine as it is
const waits = new Map(); let asks = 0;                      // takes being listened to right now
function giveUp(why) { crashMark(false); waits.forEach(w => w.rej(new Error(why))); waits.clear(); }
function listenTo({ mono, env }, x) {
  startWorker(); x.done = 0;
  if (!worker) return Promise.reject(new Error('no listener'));
  return new Promise((res, rej) => { waits.set(++asks, { x, res, rej }); crashMark(true); worker.postMessage({ type: 'listen', id: asks, pcm: mono, env }); });
}
/** Never change the video while the final one is being made. */
function whenFree(f) { if (!making) return f(); const before = later; later = () => { before?.(); f(); }; }
const HEARING = 'I\'m still finding your mistakes. Wait for this to finish before you check your video.';
let listenNote = HEARING;
let hearingNow = [];
/** Waits for every take to be heard, then takes the mistakes out. */
async function hearing(ears, again = false) {
  const v = V, me = ++job; heard = 'working'; hearingNow = ears; status();
  try {
    const all = await Promise.all(ears.map(x => x.said));
    if (V !== v || me !== job) return;
    const mono = new Float32Array(Math.round(V.dur * 16000)); for (const [i, x] of ears.entries()) mono.set((await x.opened).mono, Math.round(V.parts[i].off * 16000));
    const takes = all.map((h, i) => ({ ...h, off: V.parts[i].off })); V.env.still = stillIn(takes); let marked = mark(V.env, takes);
    try { crashMark(true); marked = await sayAgain(marked, mean, ended); } catch (e) { trouble(e); } finally { crashMark(false); }      // without it, only the repeats go
    marked = twice(marked);
    if (V !== v || me !== job) return;
    whenFree(() => {
      const src = C.toSrc(K, at); stop(); heard = 'yes'; words = finish(V.env, takes, mono, marked);
      recut(); placePops(); at = Math.min(C.toOut(K, src), len); still(); drawPanel(); autosave();
      lookAtPops();
      if (!drag && !/^(TEXTAREA|INPUT)$/.test(document.activeElement?.tagName) && !making && !$('edit').hidden && !document.querySelector('dialog[open]')) askTwice();      // they shouldn't have to go looking for it
    });
  } catch (e) {
    console.error(e); if (V !== v || me !== job) return;
    if (!again) { await new Promise(r => setTimeout(r, 3000)); if (V === v && me === job) return listenAgain(true); }      // often just the internet dropping out for a moment
    else { heard = 'failed'; status(); drawPanel(); }
  }
}

/** Listens again to the takes that didn't work. */
function listenAgain(last = false) {
  const X = V.parts.map(p => p.x);
  for (const x of X) if (!x.said) { x.said = x.opened.then(o => listenTo(o, x)); x.said.catch(() => { x.said = null; }); }
  hearing(X, last); drawPanel();
}
$('retry').onclick = () => listenAgain();

/** Puts the pop-ups nobody has moved yet where they fit what's being said. */
function placePops(looks) {
  const mine = pics.filter(p => p.auto); if (!mine.length || !len) return;
  const spots = place(mine.map(p => ({ hint: p.hint, max: Math.min(MAX_POP, longest(p)) })), live, K, looks && mine.map(p => looks[p.id]), V.seen ? aimsNow().runs : []);
  mine.forEach((p, i) => { p.s = C.toSrc(K, spots[i].s); p.d = spots[i].d; });
  strip();
}
/* Watching for pointing: a look at the person every so often, and closer where they point or say "this" or "here". What was seen is kept,
   by its time in the original, so after a cut, or for a picture added later, nothing has to be looked at twice. */
const TICK = 8;                                             // looks a second, where it matters
let spotJs = null, why = '';
const trouble = e => { console.warn(e); why = String(e?.message || e).slice(0, 120); };
async function watch(v, ticks) {
  v.seen ||= new Map(); ticks = [...new Set(ticks)].filter(k => !v.seen.has(k)).sort((a, b) => a - b);
  spotJs ||= await import('./spot.js');
  for (let i = 0; i < ticks.length; i += 8) {
    const before = v.watching, bit = ticks.slice(i, i + 8).filter(k => !v.seen.has(k)); let free; v.watching = new Promise(r => { free = r; });
    try {
      await before; if (V !== v) return; let n = 0;
      for await (const f of framesAt(bit.map(k => Math.min(v.dur - .01, k / TICK)), { width: 540, height: 960, poolSize: 2 }, true)) {
        const k = bit[n++], face = ![-2, -1, 1, 2].some(d => v.seen.get(k + d)?.looked);      // a face stays put, so it's looked for less often
        if (f) v.seen.set(k, await spotJs.seeFrame(f.canvas, face));
        do await new Promise(r => setTimeout(r, player ? 200 : 0)); while (player && V === v); if (V !== v) return;      // it rests while they watch, so that stays smooth
      }
    } finally { free(); }
  }
}
/** What was seen, in seconds of the finished video, and when they point. */
function aimsNow() {
  const seen = [...V.seen].map(([k, f]) => ({ k, t: k / TICK, ...f })).filter(f => K.some(c => f.t >= c.s && f.t < c.e)).sort((a, b) => a.t - b.t).map(f => ({ ...f, t: C.toOut(K, f.t) }));
  const calm = seen.length < 8 ? seen : Array.from({ length: 12 }, (_, i) => len * (i + .5) / 12).map(t => seen.reduce((a, f) => Math.abs(f.t - t) < Math.abs(a.t - t) ? f : a));
  return { seen, runs: seen.length ? spotJs.aims(seen, calm) : [] };
}
/** Looks through the whole video for pointing. early = the words aren't there yet. */
async function findAims(v, early = false) {
  const inside = k => K.some(c => k / TICK >= c.s && k / TICK < c.e), around = (a, b) => { const l = []; for (let k = Math.ceil(a * TICK); k <= b * TICK; k++) if (inside(k)) l.push(k); return l; };
  const all = around(0, v.dur), step = Math.max(3, Math.ceil(all.length / 260));
  if (!early) await watch(v, live.filter(w => !w.off && SHOW.test(C.norm(w.w))).slice(0, 30).flatMap(w => around(w.s - 1, w.e + .8)));
  await watch(v, all.filter((_, i) => i % step === 0)); if (V !== v) return;
  await watch(v, [...v.seen].filter(([, f]) => f.points.some(p => !p.holds)).flatMap(([k]) => around(k / TICK - .5, k / TICK + .5)));
}
/** Matches the pop-ups to what's being said and pointed at, and what's in the pictures to the words, for the ones without typed words. */
async function lookAtPops() {
  if (!pics.some(p => p.auto)) return;
  const v = V; placing = true; status();
  try { await findAims(v); } catch (e) { trouble(e); }      // without it, the words have to do
  if (V !== v) return;
  whenFree(() => placePops());
  const L = openings(live, K, v.seen ? aimsNow().runs : []).map(l => l.text), mine = pics.filter(p => p.auto && !p.hint);
  if (!worker || !mine.length || L.length < 2) return spotPops();
  const pictures = mine.map(p => { const m = media.get(p.id), c = copyOf(m.img, 224, 224), i = c.getContext('2d').getImageData(0, 0, 224, 224); return { id: p.id, data: i.data, width: 224, height: 224 }; });
  worker.postMessage({ type: 'look', id: job, pictures, lines: L });
}

/** Where this person puts their pictures: the last few they moved themselves, kept on this device. */
const SPOTS = 'tte-spots', mySpots = () => { try { return JSON.parse(localStorage.getItem(SPOTS)) || []; } catch { return []; } };
function keepSpot(p) { if (!isPic(p) || (picBox(p)[2] / W) * (picBox(p)[3] / H) > .5) return; try { localStorage.setItem(SPOTS, JSON.stringify([...mySpots().filter(s => s.id !== p.id), { id: p.id, x: p.x, y: p.y }].slice(-5))); } catch {} }
/** The middle one of them, so one odd spot doesn't count. */
const usualOf = l => { if (!l.length) return null; const mid = k => l.map(s => s[k]).sort((a, b) => a - b)[l.length >> 1]; return { x: mid('x'), y: mid('y') }; };

/** Only with ?gauge in the address: what it saw while placing, for a screenshot when a picture lands wrong. */
function sawNote() {
  if (!/[?&]gauge/.test(location.search)) return;
  const S = V.seen ? [...V.seen.values()] : [], n = k => S.filter(f => f[k].length).length, d = $('sawNote') || el('div', { id: 'sawNote', className: 'gauge' }); d.style.top = 'auto'; d.style.bottom = '4px'; view.parentNode.append(d);
  d.textContent = `looked at ${S.length}, face in ${n('faces')}, hand in ${n('hands')}, pointing ${V.seen && spotJs ? aimsNow().runs.map(r => r.s.toFixed(1) + '-' + r.e.toFixed(1)).join(' ') || 'never' : 'never'} | ${why || 'no trouble'}`;
}
/** Puts a pop-up where the person points, or else in their usual spot, but never over their face. */
function spotPop(p, usual = usualOf(mySpots())) {
  const { seen, runs } = aimsNow(), [a] = span(p); p.z0 ??= p.z || START; p.z = p.z0; const [, , w, h] = picBox(p);
  const o = openings(live, K, runs).find(o => (o.run || o.show) && Math.abs(o.s - a) < .06), { x, y, k, pointed } = spotJs.spotAt(a, w / W, h / H, seen, runs, usual, o?.run || null, o?.show);
  p.x = x; p.y = y; p.z = p.z0 * k; return pointed;
}
async function spotPops() {
  const v = V, near = p => { const [a] = span(p), l = []; for (let t = a - .9; t < Math.min(len, a + 2); t += .25) if (t >= 0) l.push(Math.round(C.toSrc(K, t) * TICK)); return l; };
  try {
    await watch(v, pics.filter(p => p.auto).flatMap(near)); if (V !== v) return;
    whenFree(() => {
      const mine = pics.filter(p => p.auto), left = mine.filter(p => !spotPop(p)), aimed = mine.filter(p => !left.includes(p));
      if (aimed.length && !mySpots().length) for (const p of left) spotPop(p, usualOf(aimed.map(p => ({ x: p.x, y: p.y }))));      // they pointed for some but not for others, and never moved one: the others go to that spot too
    });
  } catch (e) { trouble(e); }
  if (V !== v) return;
  placing = false; sawNote(); status(); if (!player && !making) still(); drawPanel(); autosave();
}
/** A picture added later goes where it's asked for or pointed at too, if nothing else is there yet. Otherwise it stays where the video was stopped. */
let moved = null;                                           // { p, was } = it went somewhere else than where they stopped
async function placeLate(fresh, from) {
  const v = V, was = fresh.map(p => p.s), same = () => V === v && heard === 'yes' && fresh.every((p, i) => pics.includes(p) && p.s === was[i]);
  for (const p of fresh) p.late = true; placing = true; status(); drawPanel();
  try {
    await findAims(v);
    if (same()) whenFree(() => {
      const open = openings(live, K, aimsNow().runs).filter(o => (o.asked || o.called) && !pics.some(p => !fresh.includes(p) && Math.abs(span(p)[0] - o.s) < 1.5)), start = from < 1 || from > len - .5;
      const spots = fresh.length > 1 || start ? open.slice(0, fresh.length) : open.sort((a, b) => Math.abs(a.s - from) - Math.abs(b.s - from)).slice(0, 1);
      if (spots.length === fresh.length) fresh.forEach((p, i) => { p.s = C.toSrc(K, spots[i].s); p.d = Math.min(p.d, Math.max(1, (spots[i + 1]?.s ?? len) - spots[i].s)); });
    });
    await watch(v, fresh.flatMap(p => { const [a] = span(p), l = []; for (let t = a - .9; t < Math.min(len, a + 2); t += .25) if (t >= 0) l.push(Math.round(C.toSrc(K, t) * TICK)); return l; }));
    if (V === v && fresh.every(p => pics.includes(p))) whenFree(() => {
      for (const p of fresh) if (p.late) spotPop(p);
      const a = span(fresh[0])[0]; if (fresh[0].s !== was[0] && Math.abs(a - from) > .3) { moved = { p: fresh[0], was: was[0], from }; if (!player && !drag && !pull) at = a; }
    });
  } catch (e) { trouble(e); }
  for (const p of fresh) delete p.late;
  if (V !== v) return;
  placing = false; sawNote(); status(); strip(); drawPanel(); if (!player && !making) still(); autosave();
}

/* ---------- drafts ---------- */
let draft = null, saving = false, saveSoon = 0;
const draftBtn = (t = 'Save draft') => { $('saveDraft').textContent = t; };
const stateNow = () => ({ words, pics, texts, caps, ops, splits, at, still: V.env.still, heard: heard === 'yes' });
async function saveDraft() {
  if (!V || saving) return false;
  saving = true; clearTimeout(saveSoon); const id = draft || newId(); draftBtn('Saving...');
  try {
    if (!draft) {                                           // the videos and pictures go in once, then only the changes
      navigator.storage?.persist?.().catch(() => {});
      const files = {}; V.files.forEach((f, i) => { files['take' + i] = f; });
      for (const [k, m] of media) if (pics.some(p => p.id === k)) files[k] = m.file;
      await Drafts.saveFiles(id, files);
    }
    for (const [i, { x }] of V.parts.entries()) if (x.small && x.kept !== id) try { if (x.kept !== true) await Drafts.saveFiles(id, { ['light' + i]: x.small }); x.kept = id; } catch (e) { trouble(e); }      // the light copy too, so it opens ready to watch
    const said = live.filter(w => !w.off).slice(0, 7).map(w => w.w).join(' ');
    await Drafts.save({ id, when: Date.now(), takes: V.files.length, len, said, thumb: lastFrame ? copyOf(lastFrame, 180, 320).toDataURL('image/jpeg', .75) : V.thumbs[0] || '', state: JSON.parse(JSON.stringify(stateNow())) });
    draft = id; saving = false; draftBtn('Saved ✓'); setTimeout(() => { if (!saving) draftBtn(); }, 1800);
    return true;
  } catch (e) {
    console.error(e); saving = false; draftBtn(); if (!draft) Drafts.remove(id).catch(() => {});
    await ask('That didn\'t save. Your ' + (touch ? 'phone' : 'computer') + ' may be low on space. Your video is still open, so you can finish it now.', [['ok', 'Okay']]);
    return false;
  }
}
/** Once it's a draft, every change after that saves by itself. */
function autosave() { if (!draft) return; clearTimeout(saveSoon); saveSoon = setTimeout(() => saveDraft(), 1200); }
$('saveDraft').onclick = () => saveDraft();
/** On the first screen, all drafts are one folder. It opens into a page with every draft on it. */
async function drawDrafts() {
  let all = []; try { all = await Drafts.list(); } catch (e) { trouble(e); }
  const pic = d => d.thumb ? el('img', { src: d.thumb, alt: '' }) : el('span');
  $('drafts').hidden = !all.length; $('draftN').textContent = `${all.length} video${all.length > 1 ? 's' : ''}`;
  $('draftPile').replaceChildren(...all.slice(0, 3).reverse().map(pic));
  if (!all.length && !$('folder').hidden) show('start');
  $('draftList').replaceChildren(...all.map(d => {
    const name = d.said ? d.said + '...' : 'Your video', del = el('button', { className: 'x', textContent: '×', onclick: async () => { if (await ask('Delete this draft? You can\'t get it back.', [['yes', 'Delete it'], ['', 'Keep it']])) { await Drafts.remove(d.id); drawDrafts(); } } });
    del.setAttribute('aria-label', 'Delete this draft: ' + name);
    return el('li', {}, el('button', { className: 'draft', onclick: () => openDraft(d) }, pic(d), el('em', { textContent: clock(d.len) }), el('b', { textContent: name }), el('small', { textContent: new Date(d.when).toLocaleDateString([], { month: 'short', day: 'numeric' }) })), del);
  }));
}
$('drafts').onclick = () => { show('folder'); scrollTo(0, 0); };
$('folderBack').onclick = () => show('start');
async function openDraft(d) {
  busy('Opening your draft', 'All your changes are still here.');
  try {
    const files = [], smalls = []; for (let i = 0; i < d.takes; i++) { files.push(await Drafts.file(d.id, 'take' + i)); smalls.push(await Drafts.file(d.id, 'light' + i).catch(() => null)); }
    for (const p of d.state.pics) if (!media.has(p.id)) await loadMedia(await Drafts.file(d.id, p.id), p.id);
    await open(files, [], d, smalls);
  } catch (e) { show('start'); oops(e); }
}

/* ---------- edits ---------- */
function recut() {
  cuts = C.applyOps(C.allCuts(V.env, words, V.dur), ops, V.dur); K = C.keeps(cuts, V.dur); len = C.total(K); joined = null;
  clips = C.clips(K, splits);
  // Which words show as cut: the ones taken out, plus any covered by a dragged cut. (An automatic pause cut only
  // ever removes quiet, so a word sitting on one was just timed a little off: it's still heard, and keeps its caption.)
  const cutIn = (w, list) => list.reduce((n, c) => n + Math.max(0, Math.min(c[1], w.e) - Math.max(c[0], w.s)), 0) / (w.e - w.s), dragged = ops.filter(o => o.cut).map(o => o.cut);
  live = words.map(w => { const gone = cutIn(w, cuts); return { ...w, off: w.off ? gone > .5 && w.off : gone > .8 && cutIn(w, dragged) > .8 && 'you' }; });
  recap(); at = Math.min(at, len); status(); strip(); lightUp();
}
const recap = () => { chunks = caps.on ? C.captionChunks(live, K, caps.fixes[caps.mode], caps.mode === 'one') : []; };
function status() {
  $('len').textContent = `${clock(V.dur)} is now ${clock(len)}`;
  const n = heard === 'yes' ? live.filter((w, i) => w.off && w.off !== 'you' && !(live[i - 1]?.off)).length : 0;
  const done = heard === 'working' && modelReady ? hearingNow.reduce((n, x) => n + (x.done || 0) / hearingNow.length, 0) : heard === 'yes' && !placing ? V.parts.reduce((n, p) => n + litPart(p.x) / V.parts.length, 0) : listenDone;
  const smooth = heard === 'yes' && !placing && V.parts.some(p => unlit(p.x)), busy = heard === 'working' || placing || smooth, pops = pics.filter(p => p.auto).length, m = unsure().length, q = questions().length;
  $('noteT').textContent = heard === 'working' ? listenNote : placing ? 'Almost done. I\'m placing your pop-ups.' : heard === 'failed' ? 'I couldn\'t check for mistakes, so they\'re still in. Check your internet.'
    : V.back ? 'Here\'s your draft, right where you left off.' + (smooth ? ' I\'m still smoothing the preview, so it may look choppy for a moment.' : '')
    : q ? `Done! Pauses and ${n} mistake${n > 1 ? 's' : ''} cut. ` + (questions().some(isAside) ? q > 1 ? `Can you check ${q} lines I cut?` : 'Was one part meant for your video?' : `Did you mean to say ${q > 1 ? `${q} lines` : 'one line'} twice?`)
    : (n ? `Done! Pauses and ${n} mistake${n > 1 ? 's' : ''} cut. ` : `Done! Pauses cut. ${m ? '' : 'I didn\'t hear any mistakes.'}`) + (m ? `Tap Words: ${unsure().some(i => words[i].ask[2]) ? 'you covered something twice, so pick which one to keep.' : `you may have said ${m > 1 ? m + ' lines' : 'a line'} twice.`}` : n ? 'Tap Words to check.' : '') + (pops ? ` I placed your pop-up${pops > 1 ? 's' : ''} too.` : '') + (smooth ? ' I\'m still smoothing the preview, so it may look choppy for a moment.' : '');
  $('retry').hidden = heard !== 'failed'; $('check').hidden = !q; $('check').textContent = q > 1 ? `Check ${q} lines` : 'Check it';
  $('note').className = 'note ' + (busy ? 'wait' : heard === 'yes' ? 'ok' : 'bad'); $('noteBar').style.width = Math.round(done * 100) + '%';
  $('note').hidden = !!openPanel && !busy && !wide.matches;                   // while it's still working, it stays in sight
}
const snap = () => { history.push(JSON.stringify({ off: words.map(w => w.off), ask: words.map(w => w.ask || 0), okd: words.map(w => w.okd || 0), pics, texts, caps, ops, splits })); if (history.length > 60) history.shift(); undoBtn(); autosave(); };
const undoBtn = () => $('undo').disabled = !history.length;
$('undo').onclick = () => {
  const h = JSON.parse(history.pop()), src = C.toSrc(K, at);
  if (h.off.length === words.length) words.forEach((w, i) => { w.off = h.off[i]; w.ask = h.ask[i]; w.okd = h.okd[i]; });
  pics = h.pics; texts = h.texts; caps = h.caps; ops = h.ops; splits = h.splits;
  selItem = selWord = selClip = null; stop(); recut(); at = C.toOut(K, src); undoBtn(); drawPanel(); still(); autosave();
};
async function leave() {
  stop();
  if (draft) { clearTimeout(saveSoon); if (!await saveDraft()) return; }
  else { const a = await ask('Save this as a draft so you can finish it later?', [['save', 'Save draft'], ['drop', 'Don\'t save it'], ['', 'Keep editing']]); if (!a || (a === 'save' && !await saveDraft())) return; }
  job++; later = null; prepped.clear(); $('out').pause(); V = null; draft = null; takes = []; extras = []; history = []; media.forEach(m => { if (m.vid) { m.vid.pause(); URL.revokeObjectURL(m.vid.src); } }); media.clear();
  drawStart(); drawDrafts(); show('start');
}
$('again').onclick = $('another').onclick = leave;

/** choices: [[value, words], ...], the first one stands out. Gives back the value, or '' when dismissed. */
function ask(q, choices) {
  return new Promise(done => {
    const d = el('dialog', { className: 'ask' }), end = v => { d.close(); d.remove(); done(v); };
    d.append(el('p', { textContent: q }), ...choices.map(([v, t], i) => el('button', { className: i ? '' : 'go', textContent: t, onclick: () => end(v) })));
    d.oncancel = () => end(''); document.body.append(d); d.showModal();
  });
}

/* ---------- drawing (the preview and the final video use the same code) ---------- */
const SIZE = { s: 41, m: 48, l: 55 }, sizeOf = x => SIZE[x.size || 'm'] || x.size;      // a name (how it starts out) or a number, once it's been changed
function textLines(g, t) {
  const lines = [];
  for (const para of t.split('\n')) {
    let cur = '';
    for (const w of para.split(' ')) { const x = cur ? cur + ' ' + w : w; if (cur && g.measureText(x).width > .84 * W) { lines.push(cur); cur = w; } else cur = x; }
    lines.push(cur);
  }
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return lines;
}
/** The color behind a text hugs every line, like TikTok's: one shape with rounded corners, also where it steps in or out. half = half of each line's width, 0 = an empty line. */
function behind(g, half, top, lh, py, r) {
  for (let a = 0; a < half.length; a++) {
    if (!half[a]) continue;
    let b = a; while (half[b + 1]) b++;
    const w = half.slice(a, b + 1);
    for (let again = true; again;) { again = false; for (let i = 1; i < w.length; i++) if (w[i] !== w[i - 1] && Math.abs(w[i] - w[i - 1]) < 2 * r) { w[i] = w[i - 1] = Math.max(w[i], w[i - 1]); again = true; } }      // nearly as wide: no tiny steps
    const side = [[w[0], top + a * lh - py]];
    for (let i = 1; i < w.length; i++) if (w[i] !== w[i - 1]) { const y = top + (a + i) * lh + (w[i - 1] > w[i] ? py : -py); side.push([w[i - 1], y], [w[i], y]); }
    side.push([w[w.length - 1], top + (b + 1) * lh + py]);
    const P = [...side.map(([x, y]) => [W / 2 + x, y]), ...side.reverse().map(([x, y]) => [W / 2 - x, y])];
    g.beginPath(); g.moveTo(W / 2, P[0][1]); P.forEach((p, i) => g.arcTo(...p, ...(P[i + 1] || [W / 2, P[0][1]]), r)); g.closePath(); g.fill();
    a = b;
  }
}
function drawText(g, x) {
  let F = sizeOf(x); const font = () => { g.font = `${F}px "TT Text", Poppins, sans-serif`; }; font();
  const longest = Math.max(...x.text.split(/\s+/).map(w => g.measureText(w).width)); if (longest > .92 * W) { F *= .92 * W / longest; font(); }      // one long word never runs off the sides
  g.textAlign = 'center'; g.textBaseline = 'alphabetic'; g.lineJoin = 'round';
  const L = textLines(g, x.text), lh = 1.18 * F, top = x.y * H - L.length * lh / 2; if (!L.length) return null;
  const bw = Math.max(...L.map(l => g.measureText(l.trim()).width)), px = .32 * F, py = .13 * F, box = [W / 2 - bw / 2 - px, top - py, bw + 2 * px, L.length * lh + 2 * py];
  if (x.style !== 'outline') { g.fillStyle = x.style === 'black' ? '#000' : '#fff'; behind(g, L.map(l => l.trim() ? g.measureText(l.trim()).width / 2 + px : 0), top, lh, py, .2 * F); }
  L.forEach((l, i) => {
    const y = top + i * lh + lh / 2 + .71 * F / 2;
    if (x.style === 'outline') { g.strokeStyle = '#000'; g.lineWidth = .2 * F; g.strokeText(l.trim(), W / 2, y); }
    g.fillStyle = x.style === 'white' ? '#000' : '#fff'; g.fillText(l.trim(), W / 2, y);
  });
  return box;
}
const picBox = p => box(p, media.get(p.id), W, H);
const span = x => [C.toOut(K, x.s), Math.min(len, C.toOut(K, x.s) + x.d)];     // from when to when, in the finished video
const isUp = (x, t) => { if (pull?.saved && pull.x === x) return true; const [a, b] = span(x); return t >= a - .001 && t < b; };
/** Keeps the pop-up videos in step with the video under them. */
function syncPops() {
  for (const p of pics) {
    const v = media.get(p.id)?.vid; if (!v) continue;
    const [a, b] = span(p), up = at >= a - .001 && at < b, t = Math.max(0, Math.min(at - a, v.duration - .05 || 0));
    if (up && player) { if (Math.abs(v.currentTime - t) > .3) v.currentTime = t; if (v.paused) v.play().catch(() => {}); }
    else { if (!v.paused) v.pause(); if (up && !v.seeking && v.readyState && Math.abs(v.currentTime - t) > .04) v.currentTime = t; }
  }
}
/** pops = the exact pop-up frames, when making the final video. */
function paint(g, size, frame, t, editing, pops) {
  g.setTransform(1, 0, 0, 1, 0, 0);
  if (frame) g.drawImage(frame, 0, 0, size[0], size[1]);
  g.setTransform(size[0] / W, 0, 0, size[1] / H, 0, 0);
  for (const p of pics) if (isUp(p, t)) {
    const m = media.get(p.id), pic = pops ? pops.get(p) || m.img : m.vid?.readyState > 1 ? m.vid : m.img;
    const b = picBox(p); drawPic(g, pic, p, b);
    if (editing && selItem === p) { outline(g, b); knob(g, b); }
  }
  for (const x of texts) if (x.text.trim() && isUp(x, t)) { const b = drawText(g, x); if (editing && selItem === x && b) outline(g, b); }
  const c = capAt(t), b = c && drawText(g, c); if (b && drag?.item === caps && drag.moved) outline(g, b);
}
const capAt = t => { const c = chunks.find(c => t >= c.s && t < c.e); return c?.text ? { text: c.text, style: 'outline', size: caps.size || 'l', y: caps.y ?? .66 } : null; };      // drafts from before captions could move have no y
function outline(g, [x, y, w, h]) { g.strokeStyle = '#e5624c'; g.lineWidth = 6; g.setLineDash([18, 12]); g.strokeRect(x - 5, y - 5, w + 10, h + 10); g.setLineDash([]); }

/** The dot on a picture's corner that makes it bigger or smaller. */
function knob(g, b) { const [x, y] = knobAt(b); g.fillStyle = '#fff'; g.strokeStyle = '#e5624c'; g.lineWidth = 12; g.beginPath(); g.arc(x, y, 26, 0, 7); g.fill(); g.stroke(); }
const knobAt = ([x, y, w, h]) => [Math.min(W - 34, x + w), Math.min(H - 34, y + h)];

let lastFrame = null, wantStill = null;
const redraw = () => { syncPops(); paint(vctx, [view.width, view.height], lastFrame, at, !player); follow(); markWord(); $('edit').classList.toggle('picked', !!selItem); };
async function still(src) {                                 // show the frame we're paused on (or one being dragged to)
  peek = src ?? null; redraw();
  if (wantStill) { wantStill = 'again'; return; }
  do { wantStill = 'one'; const t = peek ?? C.toSrc(K, at), p = partAt(t), light = segAt(t), f = await (light ? light.still.getCanvas(inSeg(light, p, t)) : p.still.getCanvas(inPart(p, t))); if (f && !player) { keepFrame(f.canvas); redraw(); } } while (wantStill === 'again');
  wantStill = null;
}
let peek = null;
const hold = document.createElement('canvas'); hold.width = 540; hold.height = 960;
function keepFrame(c) { hold.getContext('2d').drawImage(c, 0, 0); lastFrame = hold; }

/* ---------- playing ---------- */
let AC = null, player = null;
function sound() {
  if (joined) return joined;
  const ch = C.joinAudio(V.ch, V.rate, K), b = AC.createBuffer(ch.length, Math.max(1, ch[0].length), V.rate);
  ch.forEach((c, i) => b.copyToChannel(c, i));
  return joined = b;
}
/**
 * The pictures to show, in order, put in p.q. Every stretch without a cut is its own run, and the next one gets going while this
 * one still plays: jumping over a cut takes a moment, and that way nobody sees it.
 */
const RING = 28;                                            // pictures kept ready, in canvases that are used over and over
async function feed(p, step) {
  const slow = step * Math.max(1, Math.round(1 / 30 / step)), cans = p.cans = [], nap = ms => new Promise(r => setTimeout(r, ms)); let k = 0;
  const run = t0 => {                                       // from t0 (in the finished video) up to the next cut, take or bit of the small copy
    const c = K.find(c => t0 + step / 2 < c.o + c.e - c.s) || K[K.length - 1];
    const src = t => Math.min(c.e - .001, c.s + t + step / 2 - c.o), part = partAt(src(t0)), seg = segAt(src(t0)), next = V.parts[V.parts.indexOf(part) + 1];
    const end = Math.min(len, c.o + Math.min(c.e, next?.off ?? Infinity, seg ? part.off + seg.to : Infinity) - c.s), me = { times: [], on: false, easy: !!seg, next: t0 + step * Math.max(1, Math.ceil((end - step / 2 - t0) / step - 1e-6)) };
    const times = async function* () {
      for (let t = t0; t < me.next - step / 2 && !p.dead; t += seg ? step : slow) {
        if (p.t0 != null) { const late = AC.currentTime - p.t0 - t; if (late > .1) { t += step * Math.ceil((late + .05) / step); if (t >= me.next - step / 2) return; } }      // the phone fell behind: skip ahead
        while (!p.dead && !me.on && me.times.length > 6) await nap(8);      // once it plays, the decoder sets the pace
        me.times.push(t); yield seg ? inSeg(seg, part, src(t)) : inPart(part, src(t));
      }
    };
    me.it = new M.VideoSampleSink((seg || part).track).samplesAtTimestamps(times()); me.first = me.it.next(); me.first.catch(() => {});
    return me;
  };
  let now = null, ahead = null;
  try {
    for (now = run(p.from); now && !p.dead; now = ahead) {
      now.on = true; p.easy = now.easy; ahead = now.next < len - step / 2 ? run(now.next) : null;
      for (let r = await now.first; !r.done; r = await now.it.next()) {
        if (p.dead) { r.value?.close(); break; }
        const t = now.times.shift(), f = r.value; if (!f) continue;
        while (p.q.length > RING - 3 && !p.dead) await nap(8);      // never draw over one that's still waiting
        if (p.dead) { f.close(); break; }
        const c = cans[k] ||= el('canvas', { width: 540, height: 960 }); k = (k + 1) % RING;
        const g = c.getContext('2d', { alpha: false }); g.setTransform(1, 0, 0, 1, 0, 0); f.drawWithFit(g, { fit: 'cover' }); f.close();
        p.q.push({ t, c }); if (p.q.length >= 14) p.go?.();
      }
    }
  } finally {
    for (const r of new Set([now, ahead])) if (r) r.first.then(async x => { x.value?.close(); for await (const f of r.it) f?.close(); }).catch(() => {});      // let go of what was still on its way
  }
}
function wakeSound() {
  try { navigator.audioSession && (navigator.audioSession.type = 'playback'); } catch {}   // so it's heard with the ringer off
  if (AC && AC.state !== 'running') { AC.close().catch(() => {}); AC = null; }      // an iPhone can put its sound to sleep for good: start a new one
  AC ||= new (window.AudioContext || window.webkitAudioContext)();
  AC.resume().catch(() => {});
}
async function play(again = false) {
  if (player || !len) return;
  wakeSound();
  if (at > len - .1) at = 0;
  selItem = selClip = null; picked(); peek = null;
  const p = player = { from: at, q: [], times: [], t0: null, dead: false };
  $('edit').classList.add('playing'); resting();
  const step = 1 / watchFps(V.fps);
  feed(p, step).catch(e => console.error(e)).then(() => p.go?.());
  await new Promise(r => { p.go = r; });
  if (p.dead) return;
  p.node = AC.createBufferSource(); p.node.buffer = sound(); p.node.connect(AC.destination);
  p.t0 = AC.currentTime + .03 - p.from; p.node.start(AC.currentTime + .03, p.from);
  const was = AC.currentTime, ac = AC;
  setTimeout(() => { if (p.dead || ac.currentTime > was) return; stop(); ac.close().catch(() => {}); if (AC === ac) AC = null; if (!again) play(true); }, 900);      // the sound never started: once more from scratch
  // The sound's own clock moves in little jumps on some phones, which makes the picture stutter. So count the screen's time, and steer it gently to the sound.
  let clockAt = null, last = 0;
  const tick = when => {
    if (p.dead) return;
    const heardAt = AC.currentTime - p.t0; clockAt = clockAt == null ? heardAt : clockAt + Math.min(.1, Math.max(0, when - last) / 1000); last = when;
    const off = heardAt - clockAt; clockAt += Math.abs(off) > .08 ? off : off * .05;
    at = Math.max(p.from, at, clockAt);
    if (at >= len) { at = len; stop(); return; }
    let f = null; while (p.q.length && p.q[0].t <= at) f = p.q.shift();
    if (f) { lastFrame = f.c; redraw(); } else follow();      // drawn once, straight from where it was decoded, and only when there's a new one
    gauge?.(when, f, p); requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
/** Only with ?gauge in the address: how smoothly it's playing, in small print on the video, so a screen recording shows it. */
const gauge = /[?&]gauge/.test(location.search) ? (() => {
  const d = el('div', { className: 'gauge' }); view.parentNode.append(d); let ticks = [], shown = [], said = 0;
  return (when, f, p) => {
    if (ticks.length && when - ticks.at(-1) > 2000) { ticks = []; shown = []; }
    ticks.push(when); if (f) shown.push(when); if (when - said < 500) return; said = when;
    ticks = ticks.filter(t => when - t < 3000); shown = shown.filter(t => when - t < 3000);
    const most = a => Math.round(Math.max(0, ...a.slice(1).map((t, i) => t - a[i]))), rate = a => a.length > 1 ? Math.round((a.length - 1) * 1000 / (a.at(-1) - a[0])) : 0;
    d.textContent = `${rate(shown)} pics/s, longest wait ${most(shown)} ms | screen ${rate(ticks)}/s, ${most(ticks)} ms | ${p.easy ? 'small' : 'original'}, ${p.q.length} ready`;
  };
})() : null;
function stop() {
  const p = player; if (!p) return;
  if (lastFrame && lastFrame !== hold) keepFrame(lastFrame);      // the canvases it came from are about to go
  p.dead = true; p.go?.(); try { p.node?.stop(); } catch {} player = null; resting(); for (const c of p.cans || []) c.width = c.height = 0; $('edit').classList.remove('playing'); redraw();
}

/* ---------- the strip: slide it to move through the video, drag the ends of anything on it ---------- */
const PPS = 60, RULER = 22, CLIP_H = 52, ROW_H = 38;        // pixels per second, then row heights
const tl = $('tl'), tlin = $('tlin');
let pull = null, auto = -1;
const lanes = () => {                                       // pictures and text that overlap go on their own rows
  const L = [];
  for (const x of [...texts, ...pics].sort((a, b) => span(a)[0] - span(b)[0])) {
    const [a, b] = span(x); let i = L.findIndex(e => e <= a + .01); if (i < 0) i = L.length; L[i] = b; x.lane = i;
  }
  return L.length;
};
function strip() {
  if (!V) return;
  const rows = lanes(), half = tl.clientWidth / 2 || 190, under = RULER + CLIP_H + 6;
  tlin.style.cssText = `width:${len * PPS}px;height:${under + rows * (ROW_H + 6)}px;padding:0 ${half}px`;
  const block = (cls, x, o, w, y, h, ...kids) => {
    const b = el('div', { className: 'blk ' + cls }, el('div', { className: 'in' }, ...kids), el('div', { className: 'grip l' }), el('div', { className: 'grip r' }));
    b.style.cssText = `left:${half + o * PPS}px;width:${Math.max(6, w * PPS)}px;top:${y}px;height:${h}px`; b.item = x; return b;
  };
  const ticks = []; for (let t = 0; t <= len; t += 2) { const i = el('span', { className: 'tick', textContent: clock(t) }); i.style.left = half + t * PPS + 'px'; ticks.push(i); }
  tlin.replaceChildren(...ticks,
    ...clips.map(c => {
      const w = c.e - c.s, tiles = [];
      for (let x = 0; x < w * PPS; x += 30) { const t = V.thumbs[Math.min(V.thumbs.length - 1, Math.floor((c.s + x / PPS) / V.thumbStep))], i = el('i'); if (t) i.style.backgroundImage = `url(${t})`; tiles.push(i); }
      return block('clip' + (selClip && Math.abs(selClip.s - c.s) < .02 ? ' sel' : ''), c, c.o, w, RULER, CLIP_H, ...tiles);
    }),
    ...[...texts, ...pics].map(x => { const [a, b] = span(x); return block((isPic(x) ? 'pic' : 'txt') + (selItem === x ? ' sel' : ''), x, a, b - a, under + x.lane * (ROW_H + 6), ROW_H, isPic(x) ? media.get(x.id).vid ? 'Video' : 'Picture' : x.text.trim() || 'Text'); }));
  tidyRows(); follow();
}
function follow() {
  const now = `${Math.floor(at / 60)}:${(at % 60).toFixed(1).padStart(4, '0')} / ${clock(len)}`;
  if ($('time').textContent !== now) $('time').textContent = now;
  textSpot();
  if (!player) { tl.setAttribute('aria-valuemax', len.toFixed(1)); tl.setAttribute('aria-valuenow', at.toFixed(1)); }
  if (pull || Math.abs(tl.scrollLeft - at * PPS) < .6) return;
  tl.scrollLeft = at * PPS; auto = tl.scrollLeft;
}
let hand = false, handT = 0;                                // is a finger (or its momentum) moving the strip?
const grab = () => { hand = true; clearTimeout(handT); if (player) stop(); };
tl.addEventListener('touchstart', grab, { passive: true }); tl.addEventListener('wheel', grab, { passive: true });
tl.onscroll = () => {
  if (pull || player || !hand || Math.abs(tl.scrollLeft - auto) < .6) return;
  clearTimeout(handT); handT = setTimeout(() => { hand = false; }, 400);
  at = Math.max(0, Math.min(len - .02, tl.scrollLeft / PPS)); auto = tl.scrollLeft; still();
};
// Keys, for a computer: space plays, the arrows step, Delete cuts what's picked
addEventListener('keydown', e => {
  if (!V || $('edit').hidden || document.querySelector('dialog[open]') || /^(INPUT|TEXTAREA)$/.test(e.target.tagName)) return;
  const k = e.key;
  if (k === ' ' && e.target.tagName !== 'BUTTON') { e.preventDefault(); player ? stop() : play(); }
  else if ((k === 'Delete' || k === 'Backspace') && !$('wbar').hidden) { e.preventDefault(); $('wcut').click(); }
  else if (k.toLowerCase() === 'z' && (e.metaKey || e.ctrlKey) && !$('undo').disabled) { e.preventDefault(); $('undo').click(); }
  else if (/^Arrow(Left|Right)$/.test(k) && e.target !== tl) tl.onkeydown(e);
});
tl.onkeydown = e => { const d = { ArrowLeft: -.1, ArrowRight: .1 }[e.key]; if (!d) return; e.preventDefault(); stop(); at = Math.max(0, Math.min(len - .02, at + d)); still(); };

tlin.onpointerdown = e => {
  const b = e.target.closest('.blk'), side = e.target.classList.contains('l') ? 'l' : e.target.classList.contains('r') ? 'r' : 'move';
  const x = b?.item, on = !!b?.classList.contains('sel'), isClip = b?.classList.contains('clip');
  pull = null;
  const start = { b, x, side, isClip, x0: e.clientX, moved: false, id: e.pointerId, left: b ? parseFloat(b.style.left) : 0, w: b ? parseFloat(b.style.width) : 0, scroll: tl.scrollLeft };
  if (on && (side !== 'move' || !isClip)) { stop(); hand = false; pull = start; e.preventDefault(); try { tlin.setPointerCapture(e.pointerId); } catch {} }
  else if (e.pointerType === 'mouse') { grab(); start.pan = true; pull = start; try { tlin.setPointerCapture(e.pointerId); } catch {} }
  tapped = start;
};
let tapped = null;
tlin.onpointermove = e => {
  if (tapped && Math.abs(e.clientX - tapped.x0) > 6) tapped.moved = true;
  const p = pull; if (!p || !p.moved) return;
  if (p.pan) { tl.scrollLeft = p.scroll - (e.clientX - p.x0); at = Math.max(0, Math.min(len - .02, tl.scrollLeft / PPS)); auto = tl.scrollLeft; still(); return; }
  if (!p.saved) { snap(); p.saved = true; p.span = p.isClip ? null : span(p.x); }
  const box = tl.getBoundingClientRect(), edge = e.clientX > box.right - 28 ? 6 : e.clientX < box.left + 28 ? -6 : 0;
  if (edge) tl.scrollLeft += edge;                          // keep going when the finger reaches the side
  const d = (e.clientX - p.x0 + tl.scrollLeft - p.scroll) / PPS;
  p.isClip ? trimTo(p, d) : timeTo(p, d);
};
tlin.onpointercancel = tl.onpointercancel = () => { const p = pull; pull = null; tapped = null; if (p?.saved) { history.pop(); undoBtn(); strip(); still(); } };
tlin.onpointerup = () => {
  const p = pull, t = tapped; pull = null; tapped = null;
  if (p?.saved) { p.isClip ? endTrim(p) : endTime(p); return; }
  if (!t || t.moved) return;
  stop();
  if (!t.x) { selItem = selClip = null; picked(); redraw(); return; }
  if (t.isClip) { selClip = selClip && Math.abs(selClip.s - t.x.s) < .02 ? null : t.x; selItem = null; if (openPanel === 'pics' || openPanel === 'texts') panel(null); }
  else { selClip = null; selItem = t.x; panel(isPic(t.x) ? 'pics' : 'texts'); const [a, b] = span(t.x); if (at < a || at >= b) at = Math.min(len - .05, a + .01); }
  picked(); still();
};
/** Drag an end of a clip: inward cuts more, outward brings back what was cut there. */
function trimTo(p, d) {
  const c = p.x, i = clips.findIndex(x => Math.abs(x.s - c.s) < .02), lo = i > 0 ? clips[i - 1].e : 0, hi = clips[i + 1]?.s ?? V.dur;
  if (p.side === 'l') { p.to = Math.max(lo, Math.min(c.e - .15, c.s + d)); const m = (p.to - c.s) * PPS; p.b.style.left = p.left + m + 'px'; p.b.style.width = p.w - m + 'px'; }
  else { p.to = Math.min(hi, Math.max(c.s + .15, c.e + d)); p.b.style.width = p.w + (p.to - c.e) * PPS + 'px'; }
  still(p.side === 'l' ? p.to : Math.max(0, p.to - .04));
}
function endTrim(p) {
  const c = p.x, from = p.side === 'l' ? c.s : c.e, to = p.to ?? from;
  if (Math.abs(to - from) < .01) { history.pop(); undoBtn(); strip(); still(); return; }
  const inward = p.side === 'l' ? to > from : to < from, r = [Math.min(from, to), Math.max(from, to)];
  ops.push(inward ? { cut: r } : { keep: r });
  if (!inward && splits.length) splits = splits.filter(x => x < r[0] || x > r[1]);
  recut(); selClip = clips.find(x => p.side === 'l' ? Math.abs(x.s - to) < .03 : Math.abs(x.e - to) < .03) || null;
  at = p.side === 'l' ? C.toOut(K, to) + .01 : Math.max(0, C.toOut(K, to) - .05);
  strip(); picked(); if (openPanel) drawPanel(); still();
}
/** Drag an end of a picture or text to set when it starts or stops, or its middle to move it. */
function timeTo(p, d) {
  let [a, b] = p.span; const near = v => { for (const s of [0, len, p.at0 ??= at]) if (Math.abs(v - s) < .08) return s; return v; };
  if (p.side === 'l') a = near(Math.max(0, Math.min(b - .3, a + d)));
  else if (p.side === 'r') b = near(Math.min(len, Math.max(a + .3, b + d)));
  else { const m = Math.max(-a, Math.min(len - b, d)); a += m; b += m; }
  const most = isPic(p.x) ? media.get(p.x.id).dur ?? 1e9 : 1e9;        // a video pop-up can't outlast itself
  if (b - a > most) p.side === 'l' ? a = b - most : b = a + most;
  delete p.x.auto; p.x.s = C.toSrc(K, a); p.x.d = b >= len - .02 && a <= .02 && most > 1e8 ? 999 : b - a; p.now = [a, b];
  p.b.style.left = tl.clientWidth / 2 + a * PPS + 'px'; p.b.style.width = (b - a) * PPS + 'px';
  at = p.side === 'r' ? Math.max(0, b - .04) : a + .01; still();
}
function endTime() { autosave(); strip(); drawPanel(); still(); }

async function makeThumbs(v) {                             // little pictures for the strip
  const n = Math.min(60, Math.max(4, Math.ceil(v.dur))), step = v.thumbStep = v.dur / n;
  try {
    for await (const f of framesAt(Array.from({ length: n }, (_, i) => (i + .5) * step), { width: 60, height: 104, poolSize: 1 })) {
      if (V !== v) return; const c = el('canvas', { width: 60, height: 104 }); if (f) c.getContext('2d').drawImage(f.canvas, 0, 0);
      v.thumbs.push(c.toDataURL('image/jpeg', .6));
    }
    if (V === v && !pull) strip();
  } catch (e) { if (V === v) console.error(e); }
}
addEventListener('resize', () => { if (V && !$('edit').hidden) strip(); });

/* tap the video to play or pause; drag a picture or text to move it */
let drag = null;
const spot = e => { const r = view.getBoundingClientRect(), k = Math.min(r.width / W, r.height / H); return [(e.clientX - r.left - (r.width - W * k) / 2) / k, (e.clientY - r.top - (r.height - H * k) / 2) / k]; };
const fingers = new Map();
/** Resizes a picture around its middle. */
const resize = (p, z) => { delete p.z0; p.z = Math.min(1, Math.max(.12, z)); };
view.onpointerdown = e => {
  if (e.isPrimary) fingers.clear();
  fingers.set(e.pointerId, spot(e));
  if (fingers.size > 1) {                                    // two fingers: pinch the picked picture
    const p = drag?.item !== caps && isPic(drag?.item) ? drag.item : isPic(selItem) && !player ? selItem : null, [a, b] = [...fingers.values()];
    if (p && fingers.size === 2) { if (!drag?.moved) snap(); if (selItem !== p) { selItem = p; selClip = null; panel('pics'); picked(); } drag = { pinch: Math.max(30, Math.hypot(a[0] - b[0], a[1] - b[1])), item: p, z: picBox(p)[2] / W, moved: true }; }
    return;
  }
  const [x, y] = spot(e), inb = (b, m = 20) => b && x >= b[0] - m && x <= b[0] + b[2] + m && y >= b[1] - m && y <= b[1] + b[3] + m;
  drag = { x, y, cx: e.clientX, cy: e.clientY, moved: false, item: null };
  if (!player && isPic(selItem) && isUp(selItem, at)) {
    const b = picBox(selItem), [kx, ky] = knobAt(b);
    if (Math.hypot(x - kx, y - ky) < 75) { drag = { x, y, cx: e.clientX, cy: e.clientY, moved: false, item: selItem, knob: [b[0], b[1], b[2], Math.hypot(b[2], b[3])] }; try { view.setPointerCapture(e.pointerId); } catch {} return; }
  }
  if (!player) {
    vctx.setTransform(.5, 0, 0, .5, 0, 0);
    const t = [...texts].reverse().find(t => isUp(t, at) && t.text.trim() && inb(textBox(t)));
    const p = t ? null : [...pics].reverse().find(p => isUp(p, at) && inb(picBox(p)));
    drag.item = t || p || null;
  }
  vctx.setTransform(.5, 0, 0, .5, 0, 0);
  const c = capAt(at); if (c && inb(textBox(c), drag.item ? 20 : 100)) { caps.y = c.y; drag.item = caps; }      // captions can be moved while it plays, too
  if (drag.item) { drag.ox = (drag.item.x ?? .5) - x / W; drag.oy = drag.item.y - y / H; }
  try { view.setPointerCapture(e.pointerId); } catch {}
};
function textBox(t) { const g = hold2.getContext('2d'); return drawText(g, t); }
const hold2 = document.createElement('canvas');
view.onpointermove = e => {
  if (fingers.has(e.pointerId)) fingers.set(e.pointerId, spot(e));
  if (!drag) return; const [x, y] = spot(e);
  if (drag.pinch) { const [a, b] = [...fingers.values()]; if (b) { resize(drag.item, drag.z * Math.hypot(a[0] - b[0], a[1] - b[1]) / drag.pinch); picSize(); redraw(); } return; }
  if (drag.knob) {                                            // the corner follows the finger, the opposite one stays put
    if (!drag.moved) { if (!slid(e, .5)) return; drag.moved = true; snap(); }
    const [l, t, w, dg] = drag.knob, p = drag.item, h = Math.sqrt(dg * dg - w * w), k = ((x - l) * w + (y - t) * h) / (dg * dg);
    resize(p, Math.min(w * k, W - l, (H - t) * w / h) / W); const [, , nw, nh] = picBox(p); p.x = (l + nw / 2) / W; p.y = (t + nh / 2) / H; picSize(); redraw(); return;
  }
  if (!drag.moved && !slid(e)) return;
  if (!drag.moved) { drag.moved = true; if (drag.item === caps) snap(); else if (drag.item) { snap(); delete drag.item.auto; delete drag.item.late; selItem = drag.item; selClip = null; picked(); } }
  if (drag.item) { if ('x' in drag.item) drag.item.x = clamp(x / W + drag.ox); drag.item.y = drag.item === caps ? Math.min(.9, Math.max(.08, y / H + drag.oy)) : clamp(y / H + drag.oy); if (!player) redraw(); }
};
// a finger never holds quite still, so it takes a real slide to count as dragging (measured on the screen: the video can be small)
const slid = (e, k = 1) => Math.hypot(e.clientX - drag.cx, e.clientY - drag.cy) > (e.pointerType === 'mouse' ? 4 : 12) * k;
const clamp = v => Math.min(.98, Math.max(.02, v));
view.onpointerup = e => {
  fingers.delete(e.pointerId); if (drag?.pinch && fingers.size) return;
  const d = drag; drag = null; if (d?.item === caps) { if (d.moved) { if (!player) redraw(); return; } d.item = null; }      // a tap on a caption still plays
  if (d?.moved && d.item && !d.knob) keepSpot(d.item);
  if (!d || (d.moved && d.item)) return;
  const b = $('play').getBoundingClientRect(), onPlay = !player && !selItem && Math.hypot(d.cx - (b.left + b.right) / 2, d.cy - (b.top + b.bottom) / 2) < b.width / 2 + 6;      // the play button plays, whatever lies under it
  if (d.item && selItem !== d.item && !onPlay) { selItem = d.item; selClip = null; panel(isPic(d.item) ? 'pics' : 'texts'); picked(); redraw(); }
  else if (!d.moved) player ? stop() : play();
};
view.onpointercancel = e => { fingers.delete(e.pointerId); drag = null; };

/* ---------- panels ---------- */
let openPanel = null;
const TITLES = { words: 'Words', pics: 'Pictures', texts: 'Text', caps: 'Captions' };
const wide = matchMedia('(min-width:900px) and (min-height:540px)');      // a computer: the tools sit beside the video and stay open
wide.onchange = () => { if (V && !$('edit').hidden) panel(openPanel); };
function panel(name) {
  if (wide.matches) name ||= 'words';
  openPanel = name; selWord = null; if (name === 'words' || name === 'caps') selItem = selClip = null; status();
  $('panel').hidden = !name; $('edit').classList.toggle('open', !!name);
  document.querySelectorAll('#tools button').forEach(b => b.setAttribute('aria-pressed', b.dataset.tool === name));
  document.querySelectorAll('[data-panel]').forEach(p => p.classList.toggle('on', p.dataset.panel === name));
  if (name) { $('ptitle').textContent = TITLES[name]; $('panel').scrollTop = 0; }
  drawPanel();
}
document.querySelectorAll('#tools button').forEach(b => b.onclick = () => panel(openPanel === b.dataset.tool ? null : b.dataset.tool));
$('pclose').onclick = () => { selItem = null; panel(null); picked(); redraw(); };
/** Refresh everything that shows what's picked. */
function picked() { [...tlin.children].forEach(b => b.classList.toggle('sel', b.item === selItem && !!selItem || !!selClip && b.classList.contains('clip') && Math.abs(b.item.s - selClip.s) < .02)); drawPanel(); }
/** On a phone the open panel needs the room, so the strip only keeps the rows that matter to it. Moves the bars, never remakes them: a finger may be on one. */
function tidyRows() {
  const text = !wide.matches && openPanel === 'texts' && !!selItem && !isPic(selItem); $('edit').classList.toggle('typing', text);
  const show = x => wide.matches || !openPanel || x === selItem || !selItem && (openPanel === 'pics' ? isPic(x) : openPanel === 'texts' && !isPic(x));
  const bars = [...tlin.children].filter(b => b.item && !b.classList.contains('clip')), used = [...new Set(bars.filter(b => show(b.item)).map(b => b.item.lane))].sort((a, b) => a - b), under = RULER + CLIP_H + 6;
  bars.forEach(b => { b.hidden = !show(b.item); b.style.top = under + Math.max(0, used.indexOf(b.item.lane)) * (ROW_H + 6) + 'px'; });
  tlin.style.height = under + used.length * (ROW_H + 6) + 'px';
}
function drawPanel() { wbar(); tidyRows(); ({ words: drawWords, pics: drawPics, texts: drawTexts, caps: drawCaps })[openPanel]?.(); }
const waiting = () => heard === 'failed' ? 'I couldn\'t get the words this time. Your pauses are still cut. Check your internet, then tap Try again.' : 'I\'m still listening. Your words will show up here in a moment.';

/** Lines that may have been said twice in other words, still waiting for a yes or no. */
const unsure = () => heard !== 'yes' ? [] : words.flatMap((w, i) => w.ask && !live[i].off && live.slice(w.ask[0] + 1, w.ask[1] + 1).some(x => !x.off) ? [i] : []);
/** Lines cut as a mistake or an earlier try, as [first word, last word]. */
const cutLines = () => { const out = []; live.forEach((w, i) => { if (!w.off || w.off === 'you') return; const last = out.at(-1); if (last && last[1] === i - 1) last[1] = i; else out.push([i, i]); }); return out.filter(([a, b]) => b - a > 1 && live.slice(a, b + 1).some(w => w.off !== 'filler') || live.slice(a, b + 1).some(w => w.off === 'aside')); };
/** Cut because it sounds like talk to someone else in the room, not to the camera. */
const isAside = ([a, b]) => { const w = words.slice(a, b + 1); return w.filter(x => x.off === 'aside').length * 2 >= w.length; };
/** "now driving home [at night, now driving home] at night" is where it's cut, for the sound. "[now driving home at night,] now driving home at night" is easier to read. */
const readable = ([a, b]) => { while (a > 0 && !live[a - 1].off && C.norm(live[a - 1].w) === C.norm(live[b].w)) a--, b--; return [a, b]; };
let cutsOpen = false;
function drawCuts() {
  const L = heard === 'yes' ? cutLines() : [], box = $('cutList'); box.hidden = !L.length; box.open = cutsOpen;
  $('cutSum').textContent = `I cut ${L.length} line${L.length > 1 ? 's' : ''} ${L.some(isAside) ? 'that didn\'t sound meant for your video' + (L.every(isAside) ? '' : ', or that you said twice') : 'you started over or said twice'}`;
  $('cutRows').replaceChildren(...L.map(([a, b]) => {
    const [x, y] = readable([a, b]), t = live.slice(x, y + 1).map(w => w.w), row = el('div'), back = el('button', { textContent: 'Put it back', type: 'button', onclick: () => putBack(a, b) });
    row.append(el('p', { textContent: '"' + (t.length > 20 ? t.slice(0, 12).join(' ') + ' ... ' + t.slice(-5).join(' ') : t.join(' ')) + '"' }), back); return row;
  }));
}
/** Uncuts these words, the way they were said. */
function putBack(a, b) {
  snap(); stop(); const s = words[a].s; for (let i = a; i <= b; i++) { words[i].off = false; words[i].okd = 1; }
  if (ops.length) ops.push({ keep: [s, words[b].e] });      // so it also wins over earlier drags
  selWord = null; recut(); at = Math.max(0, Math.min(len, C.toOut(K, s))); drawPanel(); still();
}
/** The lines cut because they sound said twice, or not meant for the video, that the person hasn't said yes or no to yet: the ones it's least sure about first. */
const questions = () => { if (heard !== 'yes') return []; const may = ([a, b]) => words.slice(a, b + 1).some(w => /^(maybe|aside)$/.test(w.off)) ? 0 : 1; return cutLines().filter(([a, b]) => { const w = words.slice(a, b + 1); return !w.some(x => x.okd) && w.some(x => /^(repeat|again|maybe|aside)$/.test(x.off)); }).sort((x, y) => may(x) - may(y) || x[0] - y[0]); };
/** "Did you mean to say this twice?" or "Was this part meant for your video?", one line at a time. They're cut already, so doing nothing leaves them out. Gives back false if they closed it. */
let asking = false;
async function askTwice() {
  if (asking) return false; asking = true; stop();
  const all = questions().length; let from = null;
  const quiet = () => { try { from?.stop(); } catch {} from = null; };
  try {
    for (let n = 1, L; (L = questions()).length; n++) {
      const [A, B] = L[0], [a, b] = readable(L[0]), size = b - a + 1, text = t => '"' + (t.length > 24 ? t.slice(0, 14).join(' ') + ' ... ' + t.slice(-7).join(' ') : t.join(' ')) + '"', on = i => live[i] && (!live[i].off || i > b && i <= B);
      // the take that stayed is nearly always the one after it, now and then the one before
      const near = step => { const out = []; for (let i = step > 0 ? b + 1 : a - 1; live[i] && out.length < Math.min(24, size + 6); i += step) if (on(i)) { if (step < 0 && out.length && /[.?!]$/.test(live[i].w)) break; out.push(i); if (step > 0 && out.length >= size - 1 && /[.?!]$/.test(live[i].w)) break; } return step > 0 ? out : out.reverse(); };
      const match = i => live.slice(a, b + 1).some(w => C.same(C.norm(w.w), C.norm(live[i].w))), like = I => I.filter(match).length, next = near(1), prev = near(-1), kept = like(prev) > like(next) ? prev.slice(prev.findIndex(match)) : next, side = isAside(L[0]), first = side ? a : Math.min(a, kept[0] ?? a), last = side ? b : Math.max(b, kept.at(-1) ?? b), play = side ? 'Hear it' : 'Hear both';
      const said = await new Promise(done => {
        const d = el('dialog', { className: 'ask twice' }), end = v => { quiet(); d.close(); d.remove(); done(v); };
        const hear = el('button', { className: 'ghost', type: 'button', textContent: play, onclick: () => {
          if (from) { quiet(); hear.textContent = play; return; }
          wakeSound(); const x = Math.floor(Math.max(0, words[first].s - .1) * V.rate), y = Math.ceil(Math.min(V.dur, words[last].e + .15) * V.rate), buf = AC.createBuffer(V.ch.length, Math.max(1, y - x), V.rate); V.ch.forEach((c, i) => buf.copyToChannel(c.subarray(x, y), i));
          const me = from = AC.createBufferSource(); me.buffer = buf; me.connect(AC.destination); me.onended = () => { if (from === me) { from = null; hear.textContent = play; } }; me.start(); hear.textContent = 'Stop';
        } });
        d.append(...(all > 1 ? [el('small', { textContent: `${Math.min(n, all)} of ${all}` })] : []), el('h2', { textContent: side ? 'Was this part meant for your video?' : 'Did you mean to say this twice?' }),
          el('p', { className: 'cutit' }, el('b', { textContent: 'I cut' }), el('span', { textContent: text(live.slice(a, b + 1).map(w => w.w)) })), ...(kept.length && !side ? [el('p', {}, el('b', { textContent: 'I kept' }), el('span', { textContent: text(kept.map((i, x) => x === kept.length - 1 && !/[.?!]$/.test(live[i].w) ? live[i].w.replace(/,$/, '') + '...' : live[i].w)) }))] : []), hear,
          el('button', { className: 'go', type: 'button', textContent: 'No, leave it cut', onclick: () => end('cut') }), el('button', { className: 'yes', type: 'button', textContent: 'Yes, put it back', onclick: () => end('back') }), ...(L.length > 1 ? [el('button', { className: 'ghost', type: 'button', textContent: `Leave all ${L.length} cut`, onclick: () => end('all') })] : []));
        d.oncancel = () => end(''); document.body.append(d); d.showModal();
      });
      if (!said) return false;
      if (said === 'back') putBack(A, B);
      else { snap(); for (const [x, y] of said === 'all' ? L : [[A, B]]) for (let i = x; i <= y; i++) words[i].okd = 1; autosave(); }
      status();
    }
    return true;
  } finally { asking = false; }
}
$('check').onclick = askTwice;
$('cutList').ontoggle = () => { cutsOpen = $('cutList').open; };
function drawWords() {
  drawCuts();
  const box = $('words'); box.textContent = '';
  $('wordsHint').textContent = heard !== 'yes' ? waiting() : live.length ? 'Crossed-out words are cut. Tap a word, then drag the orange ends to pick more.' : 'I didn\'t hear any words in this video.';
  $('twice').replaceChildren(...unsure().map(i => {
    const [a, b, whole] = words[i].ask, say = (x, y) => { const t = live.slice(x, y + 1).filter(w => !w.off).map(w => w.w); return '"' + (t.length > 26 ? t.slice(0, 16).join(' ') + ' ... ' + t.slice(-7).join(' ') : t.join(' ')) + '"'; };
    const cut = (from, to) => { snap(); stop(); const s = words[from].s; for (let k = from; k <= to; k++) words[k].off ||= 'again'; if (ops.length) ops.push({ cut: [s, words[to].e] }); delete words[i].ask; selWord = null; recut(); at = Math.max(0, C.toOut(K, s) - 1); drawPanel(); still(); };
    const see = x => () => { stop(); at = C.toOut(K, live.slice(x).find(w => !w.off).s); still(); play(); }, card = el('div', { className: 'card2' }), row = el('div');
    if (whole) {                                              // the same thing, start to finish: either one could be the good one
      const one = (n, x, y, cutIt) => { const p = el('p', { textContent: `${n}. ${say(x, y)}` }), r = el('div'); r.append(el('button', { textContent: 'Watch it', onclick: see(x) }), el('button', { textContent: 'Keep this one', className: 'go2', onclick: cutIt })); return [p, r]; };
      row.append(el('button', { textContent: 'Keep both', onclick: () => { snap(); delete words[i].ask; drawPanel(); } }));
      card.append(el('p', { textContent: 'You covered this twice. Which one do you want to keep?' }), ...one(1, i, a, () => cut(a + 1, b)), ...one(2, a + 1, b, () => cut(i, a)), row); return card;
    }
    const q = el('p', { textContent: 'Did you say this twice?' }), one = el('p', { textContent: '1. ' + say(i, a) }), two = el('p', { textContent: '2. ' + say(a + 1, b) });
    row.append(el('button', { textContent: 'Cut the first one', className: 'go2', onclick: () => cut(i, a) }), el('button', { textContent: 'Keep both', onclick: () => { snap(); delete words[i].ask; drawPanel(); } }));
    card.append(q, one, two, row); return card;
  }));
  live.forEach((w, i) => { const s = el('span', { textContent: w.w, className: w.off ? 'off' : '' }); s.dataset.i = i; s.onclick = () => tapWord(i); box.append(s, ' '); });
  markWord(); markSel();
}
let nowWord = -1;
const wordEl = i => $('words').querySelector(`[data-i="${i}"]`);
function markWord() {
  if (openPanel !== 'words' || !live.length) return;
  const t = C.toSrc(K, at + .02), i = live.findIndex(w => !w.off && t < w.e), b = wordEl(i);
  if (i === nowWord && b?.classList.contains('now')) return;
  wordEl(nowWord)?.classList.remove('now'); b?.classList.add('now'); nowWord = i;
  if (player && b) { const r = b.getBoundingClientRect(), p = $('panel').getBoundingClientRect(); if (r.bottom > p.bottom - 20 || r.top < p.top + 50) $('panel').scrollTop += r.top - p.top - 80; }
}
function tapWord(i) {
  stop();
  if (selWord && i >= selWord[0] && i <= selWord[1]) selWord = null;
  else if (live[i].off) {                                   // a cut: pick the whole crossed-out part
    let a = i, b = i; while (a && live[a - 1].off) a--; while (live[b + 1]?.off) b++;
    selWord = [a, b];
  } else { selWord = [i, i]; at = C.toOut(K, live[i].s); still(); }
  markSel(); wbar();
}
function markSel() {
  $('words').querySelectorAll('span[data-i]').forEach(s => s.classList.toggle('sel', !!selWord && +s.dataset.i >= selWord[0] && +s.dataset.i <= selWord[1]));
  const [l, r] = wordGrips;
  if (!selWord) { l.remove(); r.remove(); return; }
  const a = wordEl(selWord[0]), b = wordEl(selWord[1]);
  if (a.previousSibling !== l) a.before(l); if (b.nextSibling !== r) b.after(r);
}
/* the two orange ends around the picked words: drag them to where the pick should start and stop */
const wordGrips = [0, 1].map(end => {
  const g = el('b', { className: 'wgrip' }); let on = false;
  g.onpointerdown = e => { on = true; e.preventDefault(); g.setPointerCapture(e.pointerId); };
  g.onpointermove = e => {
    if (!on) return;
    let best = null, near = 1e9;
    for (const s of $('words').querySelectorAll('span[data-i]')) { const r = s.getBoundingClientRect(), d = Math.max(0, r.top - e.clientY, e.clientY - r.bottom) * 9 + Math.abs(e.clientX - (r.left + r.right) / 2); if (d < near) { near = d; best = +s.dataset.i; } }
    const [a, b] = selWord, next = end ? [a, Math.max(a, best)] : [Math.min(b, best), b];
    if (next[0] !== a || next[1] !== b) { selWord = next; $('words').querySelectorAll('span[data-i]').forEach(s => s.classList.toggle('sel', +s.dataset.i >= next[0] && +s.dataset.i <= next[1])); wbar(); }
  };
  g.onpointerup = g.onpointercancel = () => { if (on) { on = false; markSel(); } };
  return g;
});
function wbar() {
  const w = openPanel === 'words' && selWord, item = selItem && (openPanel === 'pics' || openPanel === 'texts'), clip = selClip && !w && !item;
  $('wbar').hidden = !(w || item || clip); $('wsplit').hidden = !clip; $('wall').hidden = !item || selItem.d > 900 || isPic(selItem) && !!media.get(selItem.id).dur;
  if (w) {
    const [a, b] = w, off = live.slice(a, b + 1).every(x => x.off), n = b - a + 1;
    $('wbarT').textContent = off ? { repeat: 'You said it again, so this take is cut.', again: 'You said it again in other words, so this try is cut.', maybe: 'This sounds said twice, so it\'s cut.', aside: 'This didn\'t sound meant for your video, so it\'s cut.', mistake: 'Cut as a mistake.', filler: 'Cut as filler.' }[live[a].off] || 'This is cut.' : `${n} word${n > 1 ? 's' : ''} picked`;
    $('wcut').textContent = off ? 'Put it back' : 'Cut';
  } else if (item) { const [a, b] = span(selItem); $('wbarT').textContent = `Up for ${(b - a).toFixed(1)} sec`; $('wcut').textContent = 'Remove'; }
  else if (clip) { $('wbarT').textContent = 'Drag the ends to trim.'; $('wcut').textContent = 'Cut'; }
}
$('wcut').onclick = () => {
  snap();
  if (openPanel === 'words' && selWord) {
    const [a, b] = selWord, off = live.slice(a, b + 1).every(w => w.off), s = words[a].s, e = words[b].e;
    for (let i = a; i <= b; i++) words[i].off = off ? false : 'you';
    if (ops.length) ops.push(off ? { keep: [s, e] } : { cut: [s, e] });      // so it also wins over earlier drags
    selWord = null; recut(); at = Math.max(0, Math.min(len, C.toOut(K, s) - (off ? 0 : 1)));
  } else if (selItem) { for (const l of [pics, texts]) { const i = l.indexOf(selItem); if (i >= 0) l.splice(i, 1); } selItem = null; strip(); }
  else if (selClip) { const { s, e, o } = selClip; ops.push({ cut: [s, e] }); splits = splits.filter(x => x < s || x > e); selClip = null; recut(); at = Math.max(0, Math.min(len, o)); }
  drawPanel(); still();
};
$('wsplit').onclick = () => {
  const c = selClip, t = C.toSrc(K, at);
  if (t < c.s + .1 || t > c.e - .1) { $('wbarT').textContent = 'Slide this piece under the line first.'; return; }
  snap(); splits.push(t); recut(); selClip = clips.find(x => Math.abs(x.s - t) < .02) || null; strip(); picked();
};
$('picBack').onclick = () => { const { p, was, from } = moved; snap(); p.s = was; moved = null; at = from; if (V.seen) spotPop(p); selItem = p; strip(); drawPanel(); still(); };
$('wall').onclick = () => { snap(); delete selItem.auto; delete selItem.late; selItem.s = 0; selItem.d = 999; strip(); drawPanel(); still(); };
$('wx').onclick = () => { selWord = selItem = selClip = null; markSel(); picked(); redraw(); };

const here = () => C.toSrc(K, Math.min(at, Math.max(0, len - 1)));
$('picFile').onchange = async e => {
  const files = [...e.target.files]; e.target.value = ''; if (!files.length) return; stop();
  $('picHint').textContent = 'Opening...'; let s = here(), bad = false; const fresh = [], from = at; moved = null;
  for (const f of files) { try { fresh.push(popUp(await loadMedia(f))); } catch (err) { console.error(err); bad = true; } }
  if (fresh.length) {
    snap(); for (const p of fresh) { p.s = s; s = C.toSrc(K, Math.min(Math.max(0, len - 1), C.toOut(K, s) + p.d)); pics.push(p); }
    selItem = fresh[0]; selClip = null; strip();
    if (draft) await Drafts.saveFiles(draft, Object.fromEntries(fresh.map(p => [p.id, media.get(p.id).file]))).catch(console.error);
  }
  if (fresh.length && heard === 'working') { for (const p of fresh) p.auto = true; placePops(); } else if (fresh.length && heard === 'yes') placeLate(fresh, from);
  drawPanel(); redraw(); if (bad) $('picHint').textContent = 'One of those didn\'t open. Try a screenshot of it instead.';
};
function seg(opts, cur, set) { const s = el('div', { className: 'seg' }); for (const [v, t] of opts) { const b = el('button', { textContent: t, onclick: () => set(v) }); b.setAttribute('aria-pressed', v === cur); s.append(b); } return s; }
const picked1 = () => isPic(selItem) ? selItem : null;
function picSize() { const p = picked1(); if (p) $('picSize').value = Math.round((p.z || START) * 100); }
{ let moving = false; const r = $('picSize'); r.oninput = () => { const p = picked1(); if (!p) return; if (!moving) { snap(); moving = true; } resize(p, r.value / 100); redraw(); }; r.onchange = () => { moving = false; autosave(); }; }
$('picTurn').onclick = () => { const p = picked1(); if (!p) return; stop(); snap(); const h = picBox(p)[3]; turn(p); resize(p, h / W); picSize(); redraw(); };      // the same size as it was, just turned
$('picCrop').onclick = () => { const p = picked1(); if (p) { stop(); cropper(p); } };
/** The whole picture on its own, with four corners to pull in. */
function cropper(p) {
  const m = media.get(p.id), pic = m.vid?.readyState > 1 ? m.vid : m.img, pw = pic.videoWidth || pic.width, ph = pic.videoHeight || pic.height, [tw, th] = p.r % 2 ? [ph, pw] : [pw, ph], k = Math.min(1, 1400 / Math.max(tw, th));
  const c = el('canvas', { width: Math.round(tw * k), height: Math.round(th * k) }), g = c.getContext('2d'), d = el('dialog', { className: 'crop' }), area = el('div', { className: 'area' }), win = el('div', { className: 'win' }), row = el('div', { className: 'row' });
  g.translate(c.width / 2, c.height / 2); g.rotate((p.r || 0) * Math.PI / 2); g.drawImage(pic, -pw * k / 2, -ph * k / 2, pw * k, ph * k);
  let now = [...(p.c || WHOLE)], on = null;
  const show = () => { const [x, y, w, h] = now.map(v => v * 100 + '%'); Object.assign(win.style, { left: x, top: y, width: w, height: h }); }, end = () => { d.close(); d.remove(); };
  for (let i = 0; i < 4; i++) { const b = el('i', { className: 'c' + i }); b.dataset.c = i; win.append(b); }
  area.style.aspectRatio = tw + '/' + th; area.style.width = `min(100%, ${(tw / th).toFixed(4)} * (100dvh - 210px))`; area.append(c, win);
  area.onpointerdown = e => { if (on || !win.contains(e.target)) return; e.preventDefault(); on = { id: e.pointerId, c: +(e.target.dataset.c ?? -1), x: e.clientX, y: e.clientY, was: now }; area.setPointerCapture(e.pointerId); };
  area.onpointermove = e => { if (on?.id !== e.pointerId) return; const r = area.getBoundingClientRect(); now = pullCrop(on.was, on.c, [(e.clientX - on.x) / r.width, (e.clientY - on.y) / r.height]); show(); };
  area.onpointerup = area.onpointercancel = () => { on = null; };
  row.append(el('button', { textContent: 'Show all of it', onclick: () => { now = [...WHOLE]; show(); } }), el('button', { className: 'go', textContent: 'Done', onclick: () => {
    const all = now[2] > .995 && now[3] > .995; if (JSON.stringify(all ? null : now) !== JSON.stringify(p.c || null)) { snap(); const z = picBox(p)[2] / W * now[2] / (p.c || WHOLE)[2]; if (all) delete p.c; else p.c = now; resize(p, z); picSize(); } end(); redraw();
  } }));
  d.append(el('p', { textContent: 'Drag the corners to crop it.' }), area, row); d.oncancel = () => d.remove(); show(); document.body.append(d); d.showModal();
}
function drawPics() {
  const p = picked1(); $('picForm').hidden = !p; $('picAdd').hidden = !!p && !wide.matches; picSize();
  const away = moved && pics.includes(moved.p); $('picBack').hidden = !away;
  $('picHint').textContent = away ? 'I put it where you talk about it or point. Wrong spot?' : isPic(selItem) ? 'Drag it on the video to move it, or drag its corner dot to resize it. Drag its ends on the strip to set when it starts and stops.' + (media.get(selItem.id).vid ? ' Its own sound is off.' : '') : pics.length ? 'Tap a pop-up on the strip to change it.' : 'It pops up at the spot you\'re stopped on.';
}
/** Where a new text starts: right where it's stopped. Stopped at the very beginning, or after watching to the end, it's the hook, so at the beginning. */
const textFrom = () => at < 1 || at > len - .5 ? 0 : at;
function addText(from) {
  stop(); snap(); const s = C.toSrc(K, from), busyAt = texts.filter(x => x.text.trim() && span(x)[0] < from + 10 && span(x)[1] > from).map(x => x.y);
  const t = { text: '', s, d: 10, style: 'white', size: 'm', y: [.2, .34, .48].find(y => !busyAt.some(b => Math.abs(b - y) < .1)) ?? .2 }; texts.push(t);      // not on top of another one
  selItem = t; at = from; selClip = null; strip(); drawPanel(); still(); $('textIn').focus();
}
$('addText').onclick = () => { stop(); addText(textFrom()); };
$('addHook').onclick = () => addText(0);
let textWas = '';
/** Says where a new text would start. It changes along as they move through the video. */
function textSpot() {
  if (openPanel !== 'texts' || player) return;
  const from = textFrom(), mid = from > 0 && !texts.some(x => span(x)[0] < 1) && !(selItem && 'text' in selItem), now = [from && clock(Math.floor(from)), mid, texts.length, !!selItem].join(); if (now === textWas) return; textWas = now;
  $('addText').textContent = from ? `Add text here, at ${clock(Math.floor(from))}` : 'Add text at the beginning'; $('addHook').hidden = !mid;
  if (!(selItem && 'text' in selItem)) $('textHint').textContent = texts.length ? 'Tap a text on the strip to change it.' : from ? 'It starts right where you stopped and stays up for 10 seconds. Your hook goes at the very beginning.' : 'It starts at the beginning and stays up for 10 seconds. To add text later on, stop the video there first.';
}
$('textIn').oninput = e => { if (!selItem || !('text' in selItem)) return; selItem.text = e.target.value; textRows(); const b = [...tlin.children].find(b => b.item === selItem); if (b) b.firstChild.textContent = selItem.text.trim() || 'Text'; redraw(); autosave(); };
/** The size slider, for a text or for the captions. what() gives back whichever one it's for. */
function sizer(id, what, start) {
  const r = $(id); let moving = false;
  r.oninput = () => { const x = what(); if (!x) return; if (!moving) { snap(); moving = true; } x.size = +r.value; redraw(); };
  r.onchange = () => { moving = false; autosave(); };
  return () => { const x = what(); if (x) r.value = sizeOf({ size: x.size || start }); };
}
const textSize = sizer('textSize', () => selItem && 'text' in selItem ? selItem : null, 'm'), capSize = sizer('capSize', () => caps, 'l');
const textRows = () => { const t = $('textIn'); t.rows = 1; t.rows = Math.min(4, Math.max(1, Math.round((t.scrollHeight - 20) / 24))); };      // one line to start, taller as you type
function drawTexts() {
  const x = selItem && 'text' in selItem ? selItem : null;
  $('textForm').hidden = !x; $('addText').hidden = !!x;
  $('textHint').textContent = x ? 'Drag its ends on the strip to set when it starts and stops.' : '';
  textWas = ''; textSpot();
  if (!x) return;
  textSize();
  if ($('textIn').value !== x.text) $('textIn').value = x.text; textRows();
  $('textStyle').replaceWith(Object.assign(seg([['white', 'White'], ['black', 'Black'], ['outline', 'Outline']], x.style, v => { snap(); x.style = v; drawTexts(); redraw(); }), { id: 'textStyle' }));
}
$('capOn').onchange = e => { snap(); caps.on = e.target.checked; recap(); drawCaps(); if (caps.on && !player && !capAt(at)) { const c = chunks.find(c => c.s >= at) || chunks[0]; if (c) { at = c.s + .01; still(); } } redraw(); };
function drawCaps() {
  $('capOn').checked = caps.on; $('capOn').disabled = heard !== 'yes';
  $('capHint').textContent = heard !== 'yes' ? waiting() : caps.on ? 'Drag the captions on your video to move them up or down. Fix any word that\'s wrong below. Then skip TikTok\'s Captions button when you post.' : 'Leave this off if you\'d rather add captions in TikTok.';
  $('capMode').replaceWith(Object.assign(seg([['few', 'A few words'], ['one', 'One word at a time']], caps.mode, v => { snap(); caps.mode = v; recap(); drawCaps(); redraw(); }), { id: 'capMode', hidden: !caps.on }));
  $('capSizeRow').hidden = !caps.on; capSize();
  $('caps').className = caps.mode;
  $('caps').replaceChildren(...chunks.map(c => {
    const i = el('input', { type: 'text', value: c.text, onfocus: () => { stop(); at = c.s + .01; still(); }, onchange: e => { snap(); caps.fixes[caps.mode][c.key] = e.target.value; recap(); redraw(); } });
    i.setAttribute('aria-label', 'Caption at ' + clock(c.s)); return i;
  }));
}

/* ---------- the final video ---------- */
function busy(t, p, bar) { $('busyT').textContent = t; $('busyP').textContent = p; $('busyBar').hidden = !bar; $('busyX').hidden = !bar; $('busyBar').firstElementChild.style.width = '0'; show('busy'); }
let cancel = false;
$('busyX').onclick = () => { cancel = true; };
$('make').onclick = async () => {
  stop(); selItem = selClip = null; picked(); cancel = false;
  if ((heard === 'working' || placing) && await ask(placing ? 'I\'m still placing your pop-ups. Give it a few more seconds?' : 'I\'m still finding your mistakes. If you make your video now, any repeated lines will still be in it.', [['', 'Wait for it'], ['yes', 'Make it now anyway']]) !== 'yes') return;
  if (heard === 'failed') {
    const a = await ask('I couldn\'t check this video for mistakes, so any repeated lines are still in it.', [['again', 'Check it again'], ['make', 'Make it anyway']]);
    if (a !== 'make') { if (a) listenAgain(); return; }
  }
  if (questions().length && !await askTwice()) return;
  making = true;
  if (worker && !waits.size && !placing) { worker.terminate(); worker = null; modelReady = false; }      // gives the phone its memory back
  busy('Making your video', 'Keep this page open until it\'s done.', true);
  let lock = null, bad = null; try { lock = await navigator.wakeLock?.request('screen'); } catch {}
  try {
    await document.fonts.load('48px "TT Text"');
    AC ||= new (window.AudioContext || window.webkitAudioContext)();
    if (!await M.canEncodeAudio('aac', { numberOfChannels: V.ch.length, sampleRate: V.rate })) (await import('./vendor/mediabunny-aac-encoder.min.mjs')).registerAacEncoder();
    outFile = null;
    for (const [fps, bitrate] of C.exportTries(V.fps, V.best, len)) {      // best first; a phone that can't keep up gets the next one
      try { $('busyBar').firstElementChild.style.width = '0'; outFile = await render(fps, bitrate); break; }
      catch (e) { console.error(e); bad = e; if (cancel) break; }
    }
    if (cancel) { show('edit'); making = false; if (later) { later(); later = null; } return; }
    if (!outFile) throw bad;
    if ($('out').src) URL.revokeObjectURL($('out').src);
    $('out').src = URL.createObjectURL(outFile);
    $('doneP').textContent = (canShare() ? 'Tap Save Video in the box that pops up. ' : '') + (caps.on ? 'Your captions are already on, so skip TikTok\'s Captions button.' : 'When you post it, tap Captions in TikTok.');
    show('done');
  } catch (e) {
    console.error(e); show('edit');
    if (await ask('Your video didn\'t finish. Close your other apps, then try again. Your changes are still here. (' + String(e?.message || e?.name || e).slice(0, 90) + ')', [['yes', 'Try again'], ['', 'Go back']])) $('make').click();
  } finally { making = false; lock?.release?.(); lightUp(); }
};
/** How wide a pop-up video's frames must be to look sharp at its size and crop. */
const popWidth = (p, m) => { const [, , w, h] = picBox(p), k = p.r % 2 ? h / part(p, 1, m.h / m.w, w, h)[2] : w / part(p, 1, m.h / m.w, w, h)[2]; return Math.max(2, 2 * Math.round(Math.min(k, m.track.displayWidth) / 2)); };
/** Makes the whole video once, as a file. Stops with an error if nothing moves for 20 seconds while the page is open. */
async function render(fps, bitrate) {
  const c = el('canvas', { width: W, height: H }), g = c.getContext('2d', { alpha: false }); g.imageSmoothingQuality = 'high';
  const out = new M.Output({ format: new M.Mp4OutputFormat({ fastStart: 'in-memory' }), target: new M.BufferTarget() });
  const pic = new M.CanvasSource(c, { codec: 'avc', bitrate, keyFrameInterval: 2 }), snd = new M.AudioBufferSource({ codec: 'aac', bitrate: 256e3 });
  const n = Math.floor(len * fps), step = 1 / fps, exact = new Map(), clipsUp = pics.filter(p => media.get(p.id).track).map(p => ({ p, m: media.get(p.id), up: span(p) }));
  let i = 0, still = 0, seen = -1, dead = false, watch;
  async function popFrames(t) {                              // the pop-up videos, frame by frame
    for (const c of clipsUp) {
      if (t < c.up[0] - .001 || t >= c.up[1]) continue;
      c.it ||= new M.CanvasSink(c.m.track, { width: popWidth(c.p, c.m), poolSize: 2 }).canvasesAtTimestamps((function* () { for (let x = t; x < c.up[1] + step; x += step) yield c.m.first + Math.min(Math.max(0, x - c.up[0]), c.m.dur - .02); })());
      const f = (await c.it.next()).value; if (f) exact.set(c.p, f.canvas);
    }
  }
  function* times() { for (let i = 0; i < n; i++) yield C.toSrc(K, (i + .5) / fps); }
  const work = async () => {
    out.addVideoTrack(pic, { frameRate: fps }); out.addAudioTrack(snd); await out.start();
    const audio = (async () => { await snd.add(sound()); snd.close(); })(); audio.catch(() => {});
    for await (const f of framesAt(times(), null)) {
      if (cancel || dead) { f?.close(); throw new Error('stopped'); }
      if (f) { g.setTransform(1, 0, 0, 1, 0, 0); f.drawWithFit(g, { fit: 'cover' }); f.close(); }
      await popFrames(i / fps); paint(g, [W, H], null, i / fps, false, exact);
      await pic.add(i / fps, 1 / fps); i++;
      if (i % 10 === 0) $('busyBar').firstElementChild.style.width = i / n * 100 + '%';
    }
    pic.close(); await audio; await out.finalize();
    return new File([out.target.buffer], 'my-tiktok.mp4', { type: 'video/mp4' });
  };
  const stuck = new Promise((_, no) => { watch = setInterval(() => {
    if (cancel) no(new Error('stopped'));
    if (i !== seen || document.hidden) { seen = i; still = 0; } else if (++still >= 40) no(new Error('stuck at ' + Math.round(i / n * 100) + '%'));
  }, 500); });
  const job = work(); job.catch(() => {});
  try { return await Promise.race([job, stuck]); }
  finally {
    dead = true; clearInterval(watch); for (const c of clipsUp) c.it?.return?.().catch(() => {});
    if (out.state !== 'finalized') await Promise.race([out.cancel().catch(() => {}), new Promise(r => setTimeout(r, 1500))]);
    c.width = c.height = 0;                                  // gives the memory back right away
  }
}
const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const canShare = () => { try { return apple && navigator.canShare?.({ files: [outFile] }); } catch { return false; } };
$('save').onclick = async () => {
  if (canShare()) { try { await navigator.share({ files: [outFile] }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  el('a', { href: $('out').src, download: outFile.name }).click();
};
$('backEdit').onclick = () => { $('out').pause(); show('edit'); if (later) { later(); later = null; } else still(); };
addEventListener('beforeunload', e => { if (V && !$('edit').hidden && history.length && !draft) e.preventDefault(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) { stop(); if (draft && saveSoon) saveDraft(); } else { freshen(); lightUp(); } });
document.fonts.load('48px "TT Text"');

/* ---------- opened from the home screen, like an app ---------- */
const page = (() => { try { return parent.document && parent; } catch { return window; } })();   // on the FG page, the outer page is the one that gets saved
const isApp = page.navigator.standalone || page.matchMedia('(display-mode: standalone)').matches;
document.body.classList.toggle('app', isApp); $('homeTip').hidden = isApp || !apple;
{
  const d = page.document, icon = new URL('icon.png?2', import.meta.url).href, here = page.location.origin + page.location.pathname, name = 'Video Editor';
  d.querySelectorAll('link[rel~="apple-touch-icon"],link[rel="apple-touch-icon-precomposed"],link[rel=manifest],meta[name="apple-mobile-web-app-title"]').forEach(x => x.remove());
  const add = (tag, o) => { const e = d.createElement(tag); for (const k in o) e.setAttribute(k, o[k]); d.head.append(e); };
  add('link', { rel: 'apple-touch-icon', href: icon }); add('meta', { name: 'apple-mobile-web-app-title', content: name }); add('meta', { name: 'apple-mobile-web-app-capable', content: 'yes' }); add('meta', { name: 'mobile-web-app-capable', content: 'yes' });
  if (/^https?:/.test(here)) add('link', { rel: 'manifest', href: 'data:application/manifest+json,' + encodeURIComponent(JSON.stringify({ name, short_name: name, start_url: here, scope: here, display: 'standalone', background_color: '#004346', theme_color: '#004346', icons: [{ src: icon, sizes: '512x512', type: 'image/png', purpose: 'any' }] })) });
}
/** A phone keeps an app open in the background for days. When it comes back to an empty first screen, get the newest version. */
const mine = import.meta.url.match(/tiktok-editor@([0-9a-f]{40})\//)?.[1];
async function freshen() {
  if (!mine || V || takes.length || extras.length || $('start').hidden && $('gate').hidden) return;
  try {
    const now = (await (await fetch('https://raw.githubusercontent.com/onbrandbysarah/tiktok-editor/main/phone/release.txt?t=' + Date.now())).text()).trim();
    if (/^[0-9a-f]{40}$/.test(now) && now !== mine && !V && !takes.length && !extras.length) page.location.reload();
  } catch {}
}

/* ---------- password (the same one as the client guide; only its fingerprint is stored here) ---------- */
const PASS = '034e5e27c9df87d000754105a436d041d340447eeb84d9350bb7258d8815795f', KEY = 'tte-phone-ok';
function unlock() {
  $('gate').hidden = true; drawStart(); drawDrafts(); show('start');
  startWorker();   // start fetching the listening model right away, so it's ready sooner
}
$('gate').onsubmit = async e => {
  e.preventDefault();
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode($('pw').value.trim().toUpperCase()));
  if ([...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('') !== PASS) { $('gate').querySelector('.go').textContent = 'Open my editor'; $('gateBad').textContent = "That's not it. Check the password and try again."; return; }
  try { localStorage.setItem(KEY, PASS); } catch {}
  $('pw').blur(); unlock();
};
try { if (localStorage.getItem(KEY) === PASS) unlock(); } catch {}
try { sessionStorage.removeItem('tte-tries'); } catch {}
if ($('gate').early) $('gate').requestSubmit();      // the button was tapped before all of this had loaded
