// The phone editor. Everything happens on the phone: read the video, cut it, show it, save it.
//   cuts.js   decides what to cut      listen.js  turns the talking into words (background)
import * as M from 'mediabunny';
import * as C from './cuts.js';

const $ = id => document.getElementById(id);
const W = 1080, H = 1920, PIC_W = 432, PIC_MAXH = 1056;      // same sizes as tools/render.py
const view = $('view'), vctx = view.getContext('2d');

const newCaps = () => ({ on: false, mode: 'few', fixes: { few: {}, one: {} } });
let V = null;            // the open video: { track, fps, dur, rate, ch, env }
let words = [], pics = [], texts = [], caps = newCaps();
let ops = [], splits = [];   // what was dragged or split on the strip (seconds of the original)
let cuts = [], K = [], clips = [], live = [], len = 0, joined = null, chunks = [];
let at = 0;              // where we are, in seconds of the finished video
let heard = 'no';        // no | working | yes | failed
let history = [], selWord = null, selItem = null, selClip = null, outFile = null;

const show = id => ['start', 'busy', 'edit', 'done'].forEach(s => $(s).hidden = s !== id);
const clock = s => { s = Math.round(s); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };

/* ---------- open a video ---------- */
$('file').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) open(f); };

async function open(file) {
  $('startBad').textContent = '';
  busy('Cutting your pauses', 'This takes a few seconds.');
  try {
    if (!window.VideoDecoder || !window.VideoEncoder) throw new Error('old');
    const input = new M.Input({ source: new M.BlobSource(file), formats: M.ALL_FORMATS });
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('novideo');
    if (!await track.canDecode()) throw new Error('codec');
    const [dur, stats, sound] = await Promise.all([input.computeDuration(), track.computePacketStats(120), getSound(input)]);
    const fps = Math.min(60, Math.max(15, stats.averagePacketRate || 30));
    const mono = await to16k(sound);
    V = { track, dur: Math.min(dur, sound.duration || dur), fps, rate: sound.sampleRate, ch: channels(sound), env: C.envelope(mono, 16000), mono, thumbs: [] };
    V.sink = new M.CanvasSink(track, { width: 540, height: 960, fit: 'cover', poolSize: 24 });
    V.still = new M.CanvasSink(track, { width: 540, height: 960, fit: 'cover', poolSize: 2 });
    words = []; pics = []; texts = []; caps = newCaps(); ops = []; splits = []; history = []; at = 0; selWord = selItem = selClip = null; heard = 'working';
    recut(); show('edit'); panel(null); undoBtn(); await still();
    listen(mono); makeThumbs(V);
  } catch (e) {
    console.error(e);
    show('start');
    $('startBad').textContent = {
      old: 'Your phone needs an update for this to work. On iPhone: Settings, General, Software Update. Then try again.',
      novideo: 'I couldn\'t find a video in that file. Try picking a different one.',
      codec: 'This browser can\'t open that type of video. Try opening this page in Safari on iPhone, or Chrome on Android.',
      nosound: 'That video has no sound, so I can\'t find the pauses. Pick one where you\'re talking.',
    }[e.message] || 'That video didn\'t open. Close your other apps and try again, or pick a different video.';
  }
}

/** The sound of the clip. Copies the sound out first, so the phone never loads the whole video at once. */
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
    return b;
  }
}
const channels = b => Array.from({ length: Math.min(2, b.numberOfChannels) }, (_, c) => b.getChannelData(c));
async function to16k(b) {
  const o = new OfflineAudioContext(1, Math.ceil(b.duration * 16000), 16000), s = o.createBufferSource();
  s.buffer = b; s.connect(o.destination); s.start();
  return (await o.startRendering()).getChannelData(0);
}

/* ---------- listening (in the background) ---------- */
let worker = null, job = 0, modelReady = false, making = false, later = null;
// If a phone ran out of room while listening last time (the page just reloads), use the smaller model, then none.
const CRASH = 'tte-listen-crash', crashes = (() => { try { return +localStorage.getItem(CRASH) || 0; } catch { return 0; } })();
const crashMark = on => { try { on ? localStorage.setItem(CRASH, crashes + 1) : localStorage.setItem(CRASH, crashes); } catch {} };
function startWorker() {
  if (worker || crashes > 1) return;
  // The page can sit on another site than its files (see fg-page-code.txt), and a browser only starts a
  // background worker from its own site, so a one-line local one pulls in the real file.
  const file = new URL('./listen.js' + (crashes ? '?small' : ''), import.meta.url).href;
  worker = new Worker(URL.createObjectURL(new Blob([`import ${JSON.stringify(file)};`], { type: 'text/javascript' })), { type: 'module' });
  worker.onerror = () => { worker = null; if (heard === 'working') { crashMark(false); heard = 'failed'; status(); drawPanel(); } };
  worker.onmessage = ({ data: d }) => {
    if (d.type === 'load') listenNote = `Pauses are cut. Getting ready to find mistakes (first time only)... ${Math.round(d.got / d.of * 100)}%`;
    if (d.type === 'ready') { modelReady = true; listenNote = 'Pauses are cut. Listening for mistakes...'; }
    if (d.type === 'part' && d.id === job) listenNote = `Pauses are cut. Listening for mistakes... ${Math.round(d.done * 100)}%`;
    if (d.type === 'error' && (!d.id || d.id === job)) { console.error(d.message); crashMark(false); heard = 'failed'; status(); if (!modelReady) { worker.terminate(); worker = null; } drawPanel(); }
    if (d.type === 'words' && d.id === job) {
      crashMark(false);
      let got = C.tighten(d.words, V.env);
      if (!d.again) {                                      // listen again, closely, wherever talking was skipped
        const gaps = C.missed(V.env, got).slice(0, 8);
        if (gaps.length) { firstPass = got; listenNote = 'Double-checking for mistakes...'; worker.postMessage({ id: job, pcm: V.mono, parts: gaps.map(([s, e]) => [Math.max(0, s - .15), Math.min(V.dur, e + .15)]), again: true }); return status(); }
      } else got = addMissed(firstPass, got);
      const use = () => {
        const src = C.toSrc(K, at); stop(); heard = 'yes';
        words = C.findMistakes(got);
        recut(); at = Math.min(C.toOut(K, src), len); still(); drawPanel();
      };
      making ? later = use : use();                        // never change the cuts while the final video is being made
    }
    if (heard === 'working') status();
  };
}
let firstPass = [];
/** Adds what the second listen found. A sound that still isn't a word is an "um" only if it's one flat hum. */
function addMissed(a, b) {
  const junk = /^(you|thank|thanks|bye|the)[.!]*$/i, out = [...a], mid = w => (w.s + w.e) / 2;
  for (const [s, e] of C.missed(V.env, a)) {
    const fresh = b.filter(w => mid(w) > s - .1 && mid(w) < e + .1 && !a.some(x => x.s < mid(w) && mid(w) < x.e && x.e - x.s < 1.2));
    const real = e - s < .7 || fresh.every(w => junk.test(w.w)) ? fresh.filter(w => !junk.test(w.w)) : fresh;   // it makes up "you" and "thank you" for plain noise
    if (real.length) out.push(...real);
    else if (C.isHum(V.mono, 16000, s, e)) out.push({ w: 'um', s, e, off: 'filler' });
  }
  return out.sort((x, y) => x.s - y.s);
}
let listenNote = 'Pauses are cut. Listening for mistakes...';
function listen(pcm) {
  startWorker();
  if (!worker) { heard = 'failed'; status(); return; }
  // hand over pieces of up to 28 s that start and end in a pause
  const P = C.pauses(V.env), parts = []; let s = P[0]?.[0] === 0 ? Math.max(0, P[0][1] - .2) : 0;
  while (V.dur - s > 28) {
    const p = P.filter(p => (p[0] + p[1]) / 2 > s + 12 && (p[0] + p[1]) / 2 < s + 28).sort((a, b) => (b[1] - b[0]) - (a[1] - a[0]))[0];
    const e = p ? (p[0] + p[1]) / 2 : s + 28;
    parts.push([s, e]); s = e;
  }
  if (V.dur - s > .3) parts.push([s, V.dur]);
  listenNote = modelReady ? 'Pauses are cut. Listening for mistakes...' : 'Pauses are cut. Getting ready to find mistakes...';
  crashMark(true);
  worker.postMessage({ id: ++job, pcm, parts });
  status();
}

/* ---------- edits ---------- */
function recut() {
  cuts = C.applyOps(C.allCuts(V.env, words, V.dur), ops, V.dur); K = C.keeps(cuts, V.dur); len = C.total(K); joined = null;
  clips = C.clips(K, splits);
  // Which words show as cut: the ones taken out, plus any covered by a dragged cut. (An automatic pause cut only
  // ever removes quiet, so a word sitting on one was just timed a little off: it's still heard, and keeps its caption.)
  const cutIn = (w, list) => list.reduce((n, c) => n + Math.max(0, Math.min(c[1], w.e) - Math.max(c[0], w.s)), 0) / (w.e - w.s), dragged = ops.filter(o => o.cut).map(o => o.cut);
  live = words.map(w => { const gone = cutIn(w, cuts); return { ...w, off: w.off ? gone > .5 && w.off : gone > .8 && cutIn(w, dragged) > .8 && 'you' }; });
  recap(); at = Math.min(at, len); status(); strip();
}
const recap = () => { chunks = caps.on ? C.captionChunks(live, K, caps.fixes[caps.mode], caps.mode === 'one') : []; };
function status() {
  $('len').textContent = `${clock(V.dur)} is now ${clock(len)}`;
  const n = heard === 'yes' ? live.filter((w, i) => w.off && w.off !== 'you' && !(live[i - 1]?.off)).length : 0;
  $('note').textContent = heard === 'working' ? listenNote : heard === 'failed' ? 'Your pauses are cut, but I couldn\'t check for mistakes. Check your internet and open the video again.'
    : n ? `Pauses and ${n} mistake${n > 1 ? 's' : ''} cut. Tap Words to check.` : 'Pauses cut. I didn\'t hear any mistakes.';
  $('note').hidden = !!openPanel;
}
const snap = () => { history.push(JSON.stringify({ off: words.map(w => w.off), pics: pics.map(p => ({ ...p, img: 0 })), texts, caps, ops, splits })); if (history.length > 60) history.shift(); undoBtn(); };
const pool = new Map();   // pictures stay here so Undo can bring them back
const undoBtn = () => $('undo').disabled = !history.length;
$('undo').onclick = () => {
  const h = JSON.parse(history.pop()), src = C.toSrc(K, at);
  if (h.off.length === words.length) words.forEach((w, i) => w.off = h.off[i]);
  pics = h.pics.map(p => ({ ...p, img: pool.get(p.id) })); texts = h.texts; caps = h.caps; ops = h.ops; splits = h.splits;
  selItem = selWord = selClip = null; stop(); recut(); at = C.toOut(K, src); undoBtn(); drawPanel(); still();
};
$('again').onclick = async () => { stop(); if (history.length && !await ask('Start a new video? Your changes to this one will be lost.', 'New video')) return; job++; later = null; crashMark(false); show('start'); };

function ask(q, yes) {
  return new Promise(done => {
    const d = el('dialog', { className: 'ask' }), end = v => { d.close(); d.remove(); done(v); };
    d.append(el('p', { textContent: q }), el('button', { className: 'go', textContent: yes, onclick: () => end(true) }), el('button', { textContent: 'Keep editing', onclick: () => end(false) }));
    d.oncancel = () => end(false); document.body.append(d); d.showModal();
  });
}

/* ---------- drawing (the preview and the final video use the same code) ---------- */
const SIZE = { s: 41, m: 48, l: 55 };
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
function drawText(g, x) {
  const F = SIZE[x.size || 'm']; g.font = `${F}px "TT Text", Poppins, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'alphabetic'; g.lineJoin = 'round';
  const L = textLines(g, x.text), lh = 1.18 * F, top = x.y * H - L.length * lh / 2; if (!L.length) return null;
  const bw = Math.max(...L.map(l => g.measureText(l.trim()).width)), px = .32 * F, py = .13 * F, box = [W / 2 - bw / 2 - px, top - py, bw + 2 * px, L.length * lh + 2 * py];
  if (x.style !== 'outline') { g.fillStyle = x.style === 'black' ? '#000' : '#fff'; g.beginPath(); g.roundRect(...box, .2 * F); g.fill(); }
  L.forEach((l, i) => {
    const y = top + i * lh + lh / 2 + .71 * F / 2;
    if (x.style === 'outline') { g.strokeStyle = '#000'; g.lineWidth = .2 * F; g.strokeText(l.trim(), W / 2, y); }
    g.fillStyle = x.style === 'white' ? '#000' : '#fff'; g.fillText(l.trim(), W / 2, y);
  });
  return box;
}
function picBox(p) {
  const h = Math.min(PIC_W * p.img.height / p.img.width, PIC_MAXH);
  return [Math.min(Math.max(p.x * W - PIC_W / 2, 0), W - PIC_W), Math.min(Math.max(p.y * H - h / 2, 0), H - h), PIC_W, h];
}
const span = x => [C.toOut(K, x.s), Math.min(len, C.toOut(K, x.s) + x.d)];     // from when to when, in the finished video
const isUp = (x, t) => { if (pull?.saved && pull.x === x) return true; const [a, b] = span(x); return t >= a - .001 && t < b; };
function paint(g, size, frame, t, editing) {
  g.setTransform(1, 0, 0, 1, 0, 0);
  if (frame) g.drawImage(frame, 0, 0, size[0], size[1]);
  g.setTransform(size[0] / W, 0, 0, size[1] / H, 0, 0);
  for (const p of pics) if (p.img && isUp(p, t)) {
    const [x, y, w, h] = picBox(p), sh = p.img.width * h / w;                     // tall pictures are trimmed, not squashed
    g.drawImage(p.img, 0, (p.img.height - sh) / 2, p.img.width, sh, x, y, w, h);
    if (editing && selItem === p) outline(g, [x, y, w, h]);
  }
  for (const x of texts) if (x.text.trim() && isUp(x, t)) { const b = drawText(g, x); if (editing && selItem === x && b) outline(g, b); }
  const c = chunks.find(c => t >= c.s && t < c.e);
  if (c?.text) drawText(g, { text: c.text, style: 'outline', size: 'l', y: .66 });
}
function outline(g, [x, y, w, h]) { g.strokeStyle = '#e5624c'; g.lineWidth = 6; g.setLineDash([18, 12]); g.strokeRect(x - 5, y - 5, w + 10, h + 10); g.setLineDash([]); }

let lastFrame = null, wantStill = null;
const redraw = () => { paint(vctx, [view.width, view.height], lastFrame, at, !player); follow(); markWord(); $('edit').classList.toggle('picked', !!selItem); };
async function still(src) {                                 // show the frame we're paused on (or one being dragged to)
  peek = src ?? null; redraw();
  if (wantStill) { wantStill = 'again'; return; }
  do { wantStill = 'one'; const f = await V.still.getCanvas(peek ?? C.toSrc(K, at)); if (f && !player) { keepFrame(f.canvas); redraw(); } } while (wantStill === 'again');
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
/** Source times for finished-video frames, skipping ahead if the phone falls behind. */
async function* frameTimes(p, step) {
  for (let t = p.from; t < len && !p.dead; t += step) {
    if (p.t0 != null) { const now = AC.currentTime - p.t0; if (now > t + .1) t = now + .05; }
    while (p.q.length > 18 && !p.dead) await new Promise(r => setTimeout(r, 15));
    p.times.push(t); yield C.toSrc(K, t + step / 2);
  }
}
async function play() {
  if (player || !len) return;
  try { navigator.audioSession && (navigator.audioSession.type = 'playback'); } catch {}   // so it's heard with the ringer off
  AC ||= new (window.AudioContext || window.webkitAudioContext)();
  AC.resume();
  if (at > len - .1) at = 0;
  selItem = selClip = null; picked(); peek = null;
  const p = player = { from: at, q: [], times: [], t0: null, dead: false };
  $('edit').classList.add('playing');
  const step = 1 / Math.min(30, V.fps);
  (async () => {
    try { for await (const f of V.sink.canvasesAtTimestamps(frameTimes(p, step))) { if (p.dead) return; const t = p.times.shift(); if (f) p.q.push({ t, c: f.canvas }); if (p.q.length >= 12) p.go?.(); } }
    catch (e) { console.error(e); }
    p.go?.();
  })();
  await new Promise(r => { p.go = r; });
  if (p.dead) return;
  p.node = AC.createBufferSource(); p.node.buffer = sound(); p.node.connect(AC.destination);
  p.t0 = AC.currentTime + .03 - p.from; p.node.start(AC.currentTime + .03, p.from);
  const tick = () => {
    if (p.dead) return;
    at = Math.max(p.from, AC.currentTime - p.t0);
    if (at >= len) { at = len; stop(); return; }
    let f = null; while (p.q.length && p.q[0].t <= at) f = p.q.shift();
    if (f) keepFrame(f.c);
    redraw(); requestAnimationFrame(tick);
  };
  tick();
}
function stop() {
  const p = player; if (!p) return;
  p.dead = true; p.go?.(); try { p.node?.stop(); } catch {} player = null; $('edit').classList.remove('playing'); redraw();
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
    ...[...texts, ...pics].map(x => { const [a, b] = span(x); return block(('img' in x ? 'pic' : 'txt') + (selItem === x ? ' sel' : ''), x, a, b - a, under + x.lane * (ROW_H + 6), ROW_H, 'img' in x ? 'Picture' : x.text.trim() || 'Text'); }));
  follow();
}
function follow() {
  $('time').textContent = `${Math.floor(at / 60)}:${(at % 60).toFixed(1).padStart(4, '0')} / ${clock(len)}`;
  tl.setAttribute('aria-valuemax', len.toFixed(1)); tl.setAttribute('aria-valuenow', at.toFixed(1));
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
  else { selClip = null; selItem = t.x; panel('img' in t.x ? 'pics' : 'texts'); const [a, b] = span(t.x); if (at < a || at >= b) at = Math.min(len - .05, a + .01); }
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
  p.x.s = C.toSrc(K, a); p.x.d = b >= len - .02 && a <= .02 ? 999 : b - a; p.now = [a, b];
  p.b.style.left = tl.clientWidth / 2 + a * PPS + 'px'; p.b.style.width = (b - a) * PPS + 'px';
  at = p.side === 'r' ? Math.max(0, b - .04) : a + .01; still();
}
function endTime() { strip(); drawPanel(); still(); }

async function makeThumbs(v) {                             // little pictures for the strip
  const n = Math.min(60, Math.max(4, Math.ceil(v.dur))), step = v.thumbStep = v.dur / n;
  try {
    const sink = new M.CanvasSink(v.track, { width: 60, height: 104, fit: 'cover', poolSize: 1 });
    for await (const f of sink.canvasesAtTimestamps(Array.from({ length: n }, (_, i) => (i + .5) * step))) {
      if (V !== v) return; const c = el('canvas', { width: 60, height: 104 }); if (f) c.getContext('2d').drawImage(f.canvas, 0, 0);
      v.thumbs.push(c.toDataURL('image/jpeg', .6));
    }
    if (V === v && !pull) strip();
  } catch (e) { console.error(e); }
}
addEventListener('resize', () => { if (V && !$('edit').hidden) strip(); });

/* tap the video to play or pause; drag a picture or text to move it */
let drag = null;
const spot = e => { const r = view.getBoundingClientRect(), k = Math.min(r.width / W, r.height / H); return [(e.clientX - r.left - (r.width - W * k) / 2) / k, (e.clientY - r.top - (r.height - H * k) / 2) / k]; };
view.onpointerdown = e => {
  const [x, y] = spot(e), inb = b => b && x >= b[0] - 20 && x <= b[0] + b[2] + 20 && y >= b[1] - 20 && y <= b[1] + b[3] + 20;
  drag = { x, y, moved: false, item: null };
  if (!player) {
    vctx.setTransform(.5, 0, 0, .5, 0, 0);
    const t = [...texts].reverse().find(t => isUp(t, at) && t.text.trim() && inb(textBox(t)));
    const p = t ? null : [...pics].reverse().find(p => isUp(p, at) && inb(picBox(p)));
    drag.item = t || p || null; if (drag.item) { drag.ox = (drag.item.x ?? .5) - x / W; drag.oy = drag.item.y - y / H; }
  }
  try { view.setPointerCapture(e.pointerId); } catch {}
};
function textBox(t) { const g = hold2.getContext('2d'); return drawText(g, t); }
const hold2 = document.createElement('canvas');
view.onpointermove = e => {
  if (!drag) return; const [x, y] = spot(e);
  if (!drag.moved && Math.hypot(x - drag.x, y - drag.y) < 24) return;
  if (!drag.moved) { drag.moved = true; if (drag.item) { snap(); selItem = drag.item; selClip = null; picked(); } }
  if (drag.item) { if ('x' in drag.item) drag.item.x = clamp(x / W + drag.ox); drag.item.y = clamp(y / H + drag.oy); redraw(); }
};
const clamp = v => Math.min(.98, Math.max(.02, v));
view.onpointerup = () => {
  const d = drag; drag = null; if (!d || (d.moved && d.item)) return;
  if (d.item && selItem !== d.item) { selItem = d.item; selClip = null; panel('img' in d.item ? 'pics' : 'texts'); picked(); redraw(); }
  else if (!d.moved) player ? stop() : play();
};
view.onpointercancel = () => { drag = null; };

/* ---------- panels ---------- */
let openPanel = null;
const TITLES = { words: 'Words', pics: 'Pictures', texts: 'Text', caps: 'Captions' };
function panel(name) {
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
function drawPanel() { wbar(); ({ words: drawWords, pics: drawPics, texts: drawTexts, caps: drawCaps })[openPanel]?.(); }
const waiting = () => heard === 'failed' ? 'I couldn\'t get the words this time. Your pauses are still cut. Check your internet and open the video again to retry.' : 'I\'m still listening. Your words will show up here in a moment.';

function drawWords() {
  const box = $('words'); box.textContent = '';
  $('wordsHint').textContent = heard !== 'yes' ? waiting() : live.length ? 'Crossed-out words are cut. Tap a word, then drag the orange ends to pick more.' : 'I didn\'t hear any words in this video.';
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
  $('wbar').hidden = !(w || item || clip); $('wsplit').hidden = !clip; $('wall').hidden = !item || selItem.d > 900;
  if (w) {
    const [a, b] = w, off = live.slice(a, b + 1).every(x => x.off), n = b - a + 1;
    $('wbarT').textContent = off ? { repeat: 'You said it again, so this take is cut.', mistake: 'Cut as a mistake.', filler: 'Cut as filler.' }[live[a].off] || 'This is cut.' : `${n} word${n > 1 ? 's' : ''} picked`;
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
$('wall').onclick = () => { snap(); selItem.s = 0; selItem.d = 999; strip(); drawPanel(); still(); };
$('wx').onclick = () => { selWord = selItem = selClip = null; markSel(); picked(); redraw(); };

const here = () => C.toSrc(K, Math.min(at, Math.max(0, len - 1)));
$('picFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return; stop();
  try {
    const src = await createImageBitmap(f), k = Math.min(1, 1200 / Math.max(src.width, src.height)), img = el('canvas', { width: Math.round(src.width * k), height: Math.round(src.height * k) });
    img.getContext('2d').drawImage(src, 0, 0, img.width, img.height); src.close();
    snap(); const p = { id: crypto.randomUUID(), img, s: here(), d: 3, x: .75, y: .22 }; pool.set(p.id, img); pics.push(p); selItem = p; selClip = null; strip(); drawPanel(); redraw();
  } catch { $('picHint').textContent = 'That picture didn\'t open. Try a screenshot of it instead.'; }
};
function seg(opts, cur, set) { const s = el('div', { className: 'seg' }); for (const [v, t] of opts) { const b = el('button', { textContent: t, onclick: () => set(v) }); b.setAttribute('aria-pressed', v === cur); s.append(b); } return s; }
function drawPics() {
  $('picHint').textContent = 'img' in (selItem || {}) ? 'Drag it on the video to move it. Drag its ends on the strip to set when it starts and stops.' : pics.length ? 'Tap a picture on the strip to change it.' : 'It pops up at the spot you\'re stopped on.';
}
$('addText').onclick = () => { stop(); snap(); const t = { text: '', s: here(), d: 10, style: 'white', size: 'm', y: .2 }; texts.push(t); selItem = t; selClip = null; strip(); drawPanel(); $('textIn').focus(); };
$('textIn').oninput = e => { if (!selItem || !('text' in selItem)) return; selItem.text = e.target.value; const b = [...tlin.children].find(b => b.item === selItem); if (b) b.firstChild.textContent = selItem.text.trim() || 'Text'; redraw(); };
function drawTexts() {
  const x = selItem && 'text' in selItem ? selItem : null;
  $('textForm').hidden = !x; $('addText').hidden = !!x;
  $('textHint').textContent = x ? 'Drag its ends on the strip to set when it starts and stops.' : texts.length ? 'Tap a text on the strip to change it.' : 'It shows up at the spot you\'re stopped on.';
  if (!x) return;
  if ($('textIn').value !== x.text) $('textIn').value = x.text;
  $('textStyle').replaceWith(Object.assign(seg([['white', 'White'], ['black', 'Black'], ['outline', 'Outline']], x.style, v => { snap(); x.style = v; drawTexts(); redraw(); }), { id: 'textStyle' }));
}
$('capOn').onchange = e => { snap(); caps.on = e.target.checked; recap(); drawCaps(); redraw(); };
function drawCaps() {
  $('capOn').checked = caps.on; $('capOn').disabled = heard !== 'yes';
  $('capHint').textContent = heard !== 'yes' ? waiting() : caps.on ? 'Fix any word that\'s wrong. Then skip TikTok\'s Captions button when you post.' : 'Leave this off if you\'d rather add captions in TikTok.';
  $('capMode').replaceWith(Object.assign(seg([['few', 'A few words'], ['one', 'One word at a time']], caps.mode, v => { snap(); caps.mode = v; recap(); drawCaps(); redraw(); }), { id: 'capMode', hidden: !caps.on }));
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
  if (heard === 'working' && !await ask('I\'m still listening for mistakes. Make your video now with just the pauses cut?', 'Make it now')) return;
  making = true;
  busy('Making your video', 'Keep this page open until it\'s done.', true);
  let lock = null; try { lock = await navigator.wakeLock?.request('screen'); } catch {}
  try {
    await document.fonts.load('48px "TT Text"');
    AC ||= new (window.AudioContext || window.webkitAudioContext)();
    if (!await M.canEncodeAudio('aac', { numberOfChannels: V.ch.length, sampleRate: V.rate })) (await import('./vendor/mediabunny-aac-encoder.min.mjs')).registerAacEncoder();
    const c = el('canvas', { width: W, height: H }), g = c.getContext('2d', { alpha: false });
    const out = new M.Output({ format: new M.Mp4OutputFormat({ fastStart: 'in-memory' }), target: new M.BufferTarget() });
    const pic = new M.CanvasSource(c, { codec: 'avc', bitrate: V.fps > 40 ? 16e6 : 12e6, keyFrameInterval: 2 }), snd = new M.AudioBufferSource({ codec: 'aac', bitrate: 192e3 });
    out.addVideoTrack(pic, { frameRate: V.fps }); out.addAudioTrack(snd); await out.start();
    const n = Math.floor(len * V.fps), sink = new M.CanvasSink(V.track, { width: W, height: H, fit: 'cover', poolSize: 2 });
    function* times() { for (let i = 0; i < n; i++) yield C.toSrc(K, (i + .5) / V.fps); }
    const audio = (async () => { await snd.add(sound()); snd.close(); })();
    let i = 0;
    for await (const f of sink.canvasesAtTimestamps(times())) {
      if (cancel) { await out.cancel(); show('edit'); making = false; if (later) { later(); later = null; } return; }
      paint(g, [W, H], f?.canvas, i / V.fps, false);
      await pic.add(i / V.fps, 1 / V.fps); i++;
      if (i % 10 === 0) $('busyBar').firstElementChild.style.width = i / n * 100 + '%';
    }
    pic.close(); await audio; await out.finalize();
    outFile = new File([out.target.buffer], 'my-tiktok.mp4', { type: 'video/mp4' });
    if ($('out').src) URL.revokeObjectURL($('out').src);
    $('out').src = URL.createObjectURL(outFile);
    $('doneP').textContent = (canShare() ? 'Tap Save Video in the box that pops up. ' : '') + (caps.on ? 'Your captions are already on, so skip TikTok\'s Captions button.' : 'When you post it, tap Captions in TikTok.');
    show('done');
  } catch (e) {
    console.error(e); show('edit');
    if (await ask('Your video didn\'t finish. Close your other apps, then try again. Your changes are still here.', 'Try again')) $('make').click();
  } finally { making = false; lock?.release?.(); }
};
const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const canShare = () => { try { return apple && navigator.canShare?.({ files: [outFile] }); } catch { return false; } };
$('save').onclick = async () => {
  if (canShare()) { try { await navigator.share({ files: [outFile] }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  el('a', { href: $('out').src, download: outFile.name }).click();
};
$('backEdit').onclick = () => { $('out').pause(); show('edit'); if (later) { later(); later = null; } else still(); };
addEventListener('beforeunload', e => { if (V && !$('edit').hidden && history.length) e.preventDefault(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });
document.fonts.load('48px "TT Text"');

/* ---------- password (the same one as the client guide; only its fingerprint is stored here) ---------- */
const PASS = '034e5e27c9df87d000754105a436d041d340447eeb84d9350bb7258d8815795f', KEY = 'tte-phone-ok';
function unlock() {
  $('gate').hidden = true; show('start');
  startWorker();   // start fetching the listening model right away, so it's ready sooner
}
$('gate').onsubmit = async e => {
  e.preventDefault();
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode($('pw').value.trim().toUpperCase()));
  if ([...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('') !== PASS) { $('gateBad').textContent = "That's not it. Check the password and try again."; return; }
  try { localStorage.setItem(KEY, PASS); } catch {}
  $('pw').blur(); unlock();
};
try { if (localStorage.getItem(KEY) === PASS) unlock(); } catch {}
