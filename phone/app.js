// The phone editor. Everything happens on the phone: read the video, cut it, show it, save it.
//   cuts.js   decides what to cut      listen.js  turns the talking into words (background)
import * as M from 'mediabunny';
import * as C from './cuts.js';

const $ = id => document.getElementById(id);
const W = 1080, H = 1920, PIC_W = 432, PIC_MAXH = 1056;      // same sizes as tools/render.py
const view = $('view'), vctx = view.getContext('2d');

let V = null;            // the open video: { track, fps, dur, rate, ch, env }
let words = [], pics = [], texts = [], caps = { on: false, fixes: {} };
let cuts = [], K = [], len = 0, joined = null, chunks = [];
let at = 0;              // where we are, in seconds of the finished video
let heard = 'no';        // no | working | yes | failed
let history = [], selWord = null, selItem = null, outFile = null;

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
    V = { track, dur: Math.min(dur, sound.duration || dur), fps, rate: sound.sampleRate, ch: channels(sound), env: C.envelope(mono, 16000), sink: null };
    V.sink = new M.CanvasSink(track, { width: 540, height: 960, fit: 'cover', poolSize: 12 });
    V.still = new M.CanvasSink(track, { width: 540, height: 960, fit: 'cover', poolSize: 2 });
    words = []; pics = []; texts = []; caps = { on: false, fixes: {} }; history = []; at = 0; selWord = selItem = null; heard = 'working';
    recut(); show('edit'); panel(null); undoBtn(); await still();
    listen(mono);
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
      const use = () => {
        const src = C.toSrc(K, at); stop(); heard = 'yes';
        words = C.findMistakes(C.tighten(d.words, V.env));
        recut(); at = Math.min(C.toOut(K, src), len); still(); drawPanel();
      };
      making ? later = use : use();                        // never change the cuts while the final video is being made
    }
    if (heard === 'working') status();
  };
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
  cuts = C.allCuts(V.env, words, V.dur); K = C.keeps(cuts, V.dur); len = C.total(K); joined = null;
  chunks = caps.on ? C.captionChunks(words, K, caps.fixes) : [];
  at = Math.min(at, len);
  status();
}
function status() {
  $('len').textContent = `${clock(V.dur)} is now ${clock(len)}`;
  $('note').textContent = heard === 'working' ? listenNote : ''; $('note').hidden = heard !== 'working';
}
const snap = () => { history.push(JSON.stringify({ off: words.map(w => w.off), pics: pics.map(p => ({ ...p, img: 0 })), texts, caps })); if (history.length > 60) history.shift(); undoBtn(); };
const pool = new Map();   // pictures stay here so Undo can bring them back
const undoBtn = () => $('undo').disabled = !history.length;
$('undo').onclick = () => {
  const h = JSON.parse(history.pop()), src = C.toSrc(K, at);
  if (h.off.length === words.length) words.forEach((w, i) => w.off = h.off[i]);
  pics = h.pics.map(p => ({ ...p, img: pool.get(p.id) })); texts = h.texts; caps = h.caps;
  selItem = selWord = null; stop(); recut(); at = C.toOut(K, src); undoBtn(); drawPanel(); still();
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
const isUp = (x, t) => { const [a, b] = span(x); return t >= a - .001 && t < b; };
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
const redraw = () => { paint(vctx, [view.width, view.height], lastFrame, at, !player); slide(len ? at / len * 1000 : 0); markWord(); $('edit').classList.toggle('picked', !!selItem); };
const slide = v => { $('scrub').value = v; $('scrub').style.setProperty('--p', v / 10 + '%'); };
async function still() {                                    // show the frame we're paused on
  redraw();
  if (wantStill) { wantStill = 'again'; return; }
  do { wantStill = 'one'; const f = await V.still.getCanvas(C.toSrc(K, at)); if (f && !player) { keepFrame(f.canvas); redraw(); } } while (wantStill === 'again');
  wantStill = null;
}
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
    while (p.q.length > 8 && !p.dead) await new Promise(r => setTimeout(r, 15));
    p.times.push(t); yield C.toSrc(K, t + step / 2);
  }
}
async function play() {
  if (player || !len) return;
  try { navigator.audioSession && (navigator.audioSession.type = 'playback'); } catch {}   // so it's heard with the ringer off
  AC ||= new (window.AudioContext || window.webkitAudioContext)();
  AC.resume();
  if (at > len - .1) at = 0;
  selItem = null;
  const p = player = { from: at, q: [], times: [], t0: null, dead: false };
  $('edit').classList.add('playing');
  const step = 1 / Math.min(30, V.fps);
  (async () => {
    try { for await (const f of V.sink.canvasesAtTimestamps(frameTimes(p, step))) { if (p.dead) return; const t = p.times.shift(); if (f) p.q.push({ t, c: f.canvas }); if (p.q.length >= 4) p.go?.(); } }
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
    if (at >= len) { at = len; stop(); slide(1000); return; }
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
$('scrub').oninput = e => { stop(); at = Math.min(len - .02, e.target.value / 1000 * len); still(); };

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
  if (!drag.moved) { drag.moved = true; if (drag.item) { snap(); selItem = drag.item; } }
  if (drag.item) { if ('x' in drag.item) drag.item.x = clamp(x / W + drag.ox); drag.item.y = clamp(y / H + drag.oy); redraw(); }
};
const clamp = v => Math.min(.98, Math.max(.02, v));
view.onpointerup = () => {
  const d = drag; drag = null; if (!d || (d.moved && d.item)) return;
  if (d.item && selItem !== d.item) { selItem = d.item; panel('img' in d.item ? 'pics' : 'texts'); redraw(); }
  else if (!d.moved) player ? stop() : play();
};
view.onpointercancel = () => { drag = null; };

/* ---------- panels ---------- */
let openPanel = null;
const TITLES = { words: 'Words', pics: 'Pictures', texts: 'Text', caps: 'Captions' };
function panel(name) {
  openPanel = name; selWord = null;
  $('panel').hidden = !name; $('edit').classList.toggle('open', !!name);
  document.querySelectorAll('#tools button').forEach(b => b.setAttribute('aria-pressed', b.dataset.tool === name));
  document.querySelectorAll('[data-panel]').forEach(p => p.classList.toggle('on', p.dataset.panel === name));
  if (name) { $('ptitle').textContent = TITLES[name]; $('panel').scrollTop = 0; }
  drawPanel();
}
document.querySelectorAll('#tools button').forEach(b => b.onclick = () => panel(openPanel === b.dataset.tool ? null : b.dataset.tool));
$('pclose').onclick = () => { selItem = null; panel(null); redraw(); };
function drawPanel() { wbar(); ({ words: drawWords, pics: drawPics, texts: drawTexts, caps: drawCaps })[openPanel]?.(); }
const waiting = () => heard === 'failed' ? 'I couldn\'t get the words this time. Your pauses are still cut. Check your internet and open the video again to retry.' : 'I\'m still listening. Your words will show up here in a moment.';

function drawWords() {
  const box = $('words'); box.textContent = '';
  $('wordsHint').textContent = heard !== 'yes' ? waiting() : words.length ? 'Crossed-out words are cut. Tap a word to cut it or put it back.' : 'I didn\'t hear any words in this video.';
  words.forEach((w, i) => { box.append(el('span', { textContent: w.w, className: w.off ? 'off' : '', onclick: () => tapWord(i) }), ' '); });
  markWord(); markSel();
}
let nowWord = -1;
function markWord() {
  if (openPanel !== 'words' || !words.length) return;
  const t = C.toSrc(K, at + .02), i = words.findIndex(w => !w.off && t < w.e), box = $('words').children;
  if (i === nowWord && box[i]?.classList.contains('now')) return;
  box[nowWord]?.classList.remove('now'); box[i]?.classList.add('now'); nowWord = i;
  if (player && box[i]) { const r = box[i].getBoundingClientRect(), p = $('panel').getBoundingClientRect(); if (r.bottom > p.bottom - 20 || r.top < p.top + 50) $('panel').scrollTop += r.top - p.top - 80; }
}
function tapWord(i) {
  stop();
  if (words[i].off) {                                       // a cut: pick the whole crossed-out part
    let a = i, b = i; while (a && words[a - 1].off) a--; while (words[b + 1]?.off) b++;
    selWord = [a, b];
  } else if (selWord && !words[selWord[0]].off && !(selWord[0] === i && selWord[1] === i)) selWord = [Math.min(selWord[0], i), Math.max(selWord[1], i)];
  else if (selWord && selWord[0] === i) selWord = null;
  else selWord = [i, i];
  if (selWord && !words[i].off) { at = C.toOut(K, words[i].s); still(); }
  markSel(); wbar();
}
const markSel = () => [...$('words').children].forEach((s, i) => s.classList.toggle('sel', !!selWord && i >= selWord[0] && i <= selWord[1]));
function wbar() {
  const on = openPanel === 'words' && !!selWord; $('wbar').hidden = !on; if (!on) return;
  const [a, b] = selWord, off = words[a].off, n = b - a + 1;
  $('wbarT').textContent = off ? (off === 'repeat' ? 'Cut because you said it again.' : 'This is cut.') : n > 1 ? `${n} words picked` : 'Tap another word to pick everything in between.';
  $('wcut').textContent = off ? 'Put it back' : 'Cut';
}
$('wcut').onclick = () => {
  const [a, b] = selWord, off = !!words[a].off; snap();
  for (let i = a; i <= b; i++) words[i].off = off ? false : 'you';
  selWord = null; recut(); at = Math.max(0, Math.min(len, C.toOut(K, words[a].s) - (off ? 0 : 1))); drawPanel(); still();
};
$('wx').onclick = () => { selWord = null; markSel(); wbar(); };

const here = () => C.toSrc(K, Math.min(at, Math.max(0, len - 1)));
$('picFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return; stop();
  try {
    const src = await createImageBitmap(f), k = Math.min(1, 1200 / Math.max(src.width, src.height)), img = el('canvas', { width: Math.round(src.width * k), height: Math.round(src.height * k) });
    img.getContext('2d').drawImage(src, 0, 0, img.width, img.height); src.close();
    snap(); const p = { id: crypto.randomUUID(), img, s: here(), d: 3, x: .75, y: .22 }; pool.set(p.id, img); pics.push(p); selItem = p; drawPics(); redraw();
  } catch { $('pics').prepend(el('p', { className: 'bad', textContent: 'That picture didn\'t open. Try a screenshot of it instead.' })); }
};
function seg(opts, cur, set) { const s = el('div', { className: 'seg' }); for (const [v, t] of opts) { const b = el('button', { textContent: t, onclick: () => set(v) }); b.setAttribute('aria-pressed', v === cur); s.append(b); } return s; }
const row = (x, top, ...rest) => el('div', { className: 'row' + (selItem === x ? ' sel' : ''), onclick: () => { if (selItem === x) return; stop(); selItem = x; at = Math.min(len - .05, span(x)[0]); drawPanel(); still(); } }, el('div', { className: 'top' }, ...top), ...rest);
const del = (list, x) => el('button', { className: 'del', textContent: 'Remove', onclick: e => { e.stopPropagation(); snap(); list.splice(list.indexOf(x), 1); selItem = null; drawPanel(); redraw(); } });
const near = d => d > 60 ? 999 : d;
function drawPics() {
  $('pics').replaceChildren(...pics.map(p => row(p, [Object.assign(new Image(), { src: p.img.toDataURL('image/jpeg', .6), alt: 'Your picture' }), el('span', { textContent: `Pops up at ${clock(span(p)[0])}` }), del(pics, p)],
    seg([[2, '2 sec'], [3, '3 sec'], [5, '5 sec'], [8, '8 sec']], p.d, v => { snap(); p.d = v; drawPics(); redraw(); }))));
}
$('addText').onclick = () => { stop(); snap(); const t = { text: '', s: here(), d: 10, style: 'white', size: 'm', y: .2 }; texts.push(t); selItem = t; drawTexts(); $('texts').lastChild.querySelector('textarea').focus(); };
function drawTexts() {
  $('texts').replaceChildren(...texts.map(x => {
    const a = el('textarea', { rows: 2, value: x.text, placeholder: 'Type your text', oninput: e => { x.text = e.target.value; redraw(); }, onfocus: () => { if (selItem !== x) { selItem = x; at = Math.min(len - .05, span(x)[0]); still(); } }, onclick: e => e.stopPropagation() });
    a.setAttribute('aria-label', 'Your text');
    return row(x, [el('span', { textContent: `Shows at ${clock(span(x)[0])}` }), del(texts, x)], a,
      seg([['white', 'White'], ['black', 'Black'], ['outline', 'Outline']], x.style, v => { snap(); x.style = v; drawTexts(); redraw(); }),
      seg([[3, '3 sec'], [10, '10 sec'], [999, 'Whole video']], near(x.d), v => { snap(); x.d = v; if (v === 999) x.s = 0; drawTexts(); redraw(); }));
  }));
}
$('capOn').onchange = e => { snap(); caps.on = e.target.checked; recut(); drawCaps(); redraw(); };
function drawCaps() {
  $('capOn').checked = caps.on; $('capOn').disabled = heard !== 'yes';
  $('capHint').textContent = heard !== 'yes' ? waiting() : caps.on ? 'Fix any word that\'s wrong. Then skip TikTok\'s Captions button when you post.' : 'Leave this off if you\'d rather add captions in TikTok.';
  $('caps').replaceChildren(...chunks.map(c => el('div', { className: 'row' }, (() => {
    const i = el('input', { type: 'text', value: c.text, onfocus: () => { stop(); at = c.s + .01; still(); }, onchange: e => { snap(); caps.fixes[c.key] = e.target.value; chunks = C.captionChunks(words, K, caps.fixes); redraw(); } });
    i.setAttribute('aria-label', 'Caption at ' + clock(c.s)); return i;
  })())));
}

/* ---------- the final video ---------- */
function busy(t, p, bar) { $('busyT').textContent = t; $('busyP').textContent = p; $('busyBar').hidden = !bar; $('busyX').hidden = !bar; $('busyBar').firstElementChild.style.width = '0'; show('busy'); }
let cancel = false;
$('busyX').onclick = () => { cancel = true; };
$('make').onclick = async () => {
  stop(); selItem = null; cancel = false;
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
