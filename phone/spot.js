// Finds a good place on the screen for a pop-up: where the person is pointing, and never over their face.
// The looking itself is done by eyes.js, on the phone. Loaded only when there are pop-ups.
let eyes = null, asked = 0;
function wake() {
  const w = new Worker(URL.createObjectURL(new Blob([`import ${JSON.stringify(new URL('./eyes.js', import.meta.url).href)};`], { type: 'text/javascript' })), { type: 'module' }), wait = new Map(); let idle = 0;
  w.onmessage = ({ data: d }) => { const a = wait.get(d.id); wait.delete(d.id); d.error ? a?.no(new Error(d.error)) : a?.ok(d.seen); clearTimeout(idle); if (d.error) stop(d.error); else if (!wait.size) idle = setTimeout(stop, 15000, 'resting'); };      // done for now: gives the memory back. The next look starts it up again
  const stop = why => { w.terminate(); if (eyes?.w === w) eyes = null; for (const a of wait.values()) a.no(new Error(why)); wait.clear(); };
  w.onerror = e => stop('eyes: ' + (e.message || 'stopped'));
  return { w, stop, look: (pic, face) => new Promise((ok, no) => { const id = ++asked; wait.set(id, { ok, no }); w.postMessage({ id, pic, face }, [pic.data.buffer]); }) };
}
/** Where a hand is pointing, as { x, y, dx, dy } (0 to 1 of the screen, plus a direction), or null. L = 21 hand points. */
export function pointing(L, wide = 9 / 16) {
  const d = (a, b) => Math.hypot((L[a].x - L[b].x) * wide, L[a].y - L[b].y);
  const out = (tip, mid) => d(tip, 0) > d(mid, 0) * 1.12;     // is that finger stretched out?
  const others = [[12, 10], [16, 14], [20, 18]].filter(([t, m]) => out(t, m)).length;
  const dx = (L[8].x - L[5].x) * wide, dy = L[8].y - L[5].y, n = Math.hypot(dx, dy) || 1;
  // pointing down, the wrist is behind the hand, so go by the finger itself: long and straight, and hanging lower than the rest
  const down = dy / n > .75 && n > .03 && d(5, 8) > (d(5, 6) + d(6, 7) + d(7, 8)) * .94 && d(5, 8) > Math.max(d(0, 9), d(5, 17)) * .95 && [12, 16, 20].filter(i => L[8].y - L[i].y > .015).length > 1;
  if (down && others < 2) return { x: L[8].x, y: L[8].y, dx: dx / n, dy: dy / n };
  if (!out(8, 6) || others > 1) return null;
  if (n < .03) return null;                                  // aimed at the camera
  // a bent finger, or one that meets the thumb, may just be holding something, like a little microphone
  const holds = d(4, 8) < d(0, 9) * .55 || d(5, 8) < (d(5, 6) + d(6, 7) + d(7, 8)) * .93;
  return { x: L[8].x, y: L[8].y, dx: dx / n, dy: dy / n, ...(holds && { holds }) };
}

/** Nobody points: the side they hold a hand up on, or else the emptier side, next to their face. */
function open(faces, hands) {
  const mean = (a, f) => a.reduce((s, x) => s + f(x), 0) / a.length, edge = hands.filter(h => h[0] < .25 || h[0] > .75);
  const mid = faces.length ? mean(faces, f => f[0] + f[2] / 2) : .4;
  if (faces.length && edge.length >= faces.length / 2) { const x = mean(edge, h => h[0]); if (x < .25 || x > .75) return { x: x < .5 ? 0 : 1, y: Math.max(.1, Math.min(.3, mean(edge, h => h[1]) - .2)) }; }
  return { x: mid > .54 ? 0 : 1, y: .15 };
}

/** The middle of the pop-up. usual = where this person likes them, for when nobody points. w, h = its size; faces = [[x, y, w, h]]; point = from pointing(); hands = [[x, y]] held up. All 0 to 1 of the screen. */
export function bestSpot({ w, h, faces = [], point = null, hands = [], usual = null }) {
  const aim = point ? { x: point.x + point.dx * (w / 2 + .05), y: point.y + point.dy * (h / 2 + .04) } : usual || open(faces, hands);      // right past the fingertip
  if (point) { aim.x = Math.max(w / 2 + .03, Math.min(1 - w / 2 - .02, aim.x)); aim.y = Math.max(h / 2 + .07, Math.min(.8 - h / 2, aim.y)); }      // as far as the screen goes
  let best = null;
  for (let x = w / 2 + .03; x <= 1 - w / 2 - .02; x += .02) for (let y = h / 2 + .07; y <= Math.max(h / 2 + .071, .8 - h / 2); y += .02) {
    const a = x - w / 2, b = y - h / 2;
    // how much of the face it hides; an ear or some hair is fine
    const over = Math.max(0, ...faces.map(f => Math.max(0, Math.min(a + w, f[0] + f[2]) - Math.max(a, f[0])) * Math.max(0, Math.min(b + h, f[1] + f[3]) - Math.max(b, f[1])) / (f[2] * f[3])));
    const tip = point ? Math.max(0, Math.min(point.x - a, a + w - point.x, point.y - b, b + h - point.y)) : 0;      // how far it covers the fingertip
    const cost = tip * 1.2 + Math.max(0, over - .07) * 12 + Math.hypot(x - aim.x, y - aim.y) + (Math.abs(x - .5) < .15 ? .15 : 0);
    if (!best || cost < best.cost) best = { cost, x, y };
  }
  return { x: best.x, y: best.y, cost: best.cost };
}

/** Leaves out hands that are the same the whole video through: that's holding a microphone, not pointing. calm = hands seen here and there in the video, seen = how many pictures that was. */
export const gestures = (points, calm, seen) => points.filter(p => calm.filter(q => q.dx * p.dx + q.dy * p.dy > .6 && (p.holds || q.holds && Math.hypot(q.x - p.x, q.y - p.y) < .12)).length < seen / 3);

/** What's in one picture: faces, pointing fingers and hands held up. f = a canvas. */
export async function seeFrame(f, face = true) {
  const { width: w, height: h } = f, seen = await (eyes ||= wake()).look({ w, h, data: f.getContext('2d').getImageData(0, 0, w, h).data }, face);
  return { faces: seen.faces, looked: face, ...hold(seen.hands, w / h) };
}
/** What the hands in a picture are doing. */
export function hold(all, wide = 9 / 16) {
  const points = [], hands = [], downs = [];
  for (const L of all) {
    const p = pointing(L, wide); if (p) points.push(p); if (L[9].y < .65 && L[9].y < L[0].y) hands.push([L[9].x, L[9].y]);
    if (L[8].y > L[5].y + .05 && L[8].y > L[0].y - .02 && L[8].y > L[6].y - .02) downs.push({ x: L[8].x, y: L[8].y, dx: 0, dy: 1 });      // hanging from the wrist, finger down
  }
  return { points, hands, downs };
}

/**
 * Every time they point: [{ s, e, n, P }]. seen = [{ t, points }] in order, t in seconds of the finished video; calm = the ones spread over the whole video.
 * A hand flying by isn't pointing: it has to stay about where it is for a moment.
 */
export function aims(seen, calm = []) {
  const often = calm.flatMap(f => f.points), runs = []; let on = [];
  for (const f of seen) {
    on = on.filter(r => f.t - r.e < .65 || (runs.push(r), false));
    for (const p of gestures(f.points, often, Math.max(1, calm.length))) {
      const r = on.find(r => { const q = r.P.at(-1); return q.t < f.t && p.dx * q.dx + p.dy * q.dy > .6 && Math.hypot(p.x - q.x, p.y - q.y) < .2; });
      if (r) { r.P.push({ ...p, t: f.t }); r.e = f.t; } else on.push({ s: f.t, e: f.t, P: [{ ...p, t: f.t }] });
    }
  }
  return [...runs, ...on].filter(r => r.P.length > 1 && r.e - r.s > .35 && r.P.filter(p => p.holds).length < r.P.length * .4).map(r => {
    const mean = k => r.P.reduce((n, p) => n + p[k], 0) / r.P.length, x = mean('x'), y = mean('y'), dy = mean('dy');
    return { ...r, n: r.P.length, low: y > .68 && Math.abs(dy) < .7 || x < -.02 || x > 1.02 || y > 1 };      // low = down by the table, more like counting or talking with their hands
  }).sort((a, b) => a.s - b.s);
}

/** Where a pop-up that comes up at s goes. run = the pointing that goes with it, if it's known. */
export function spotAt(s, w, h, seen, runs, usual = null, run = null, show = false) {
  const near = seen.filter(f => f.t > s - .9 && f.t < s + 2.1), within = (r, a, b) => r.P.filter(p => p.t >= a && p.t <= b);
  run ||= runs.filter(r => !r.low && r.n > 2).map(r => [within(r, s - .9, s + 2.1).length, r]).filter(x => x[0] > 1).sort((a, b) => b[0] - a[0])[0]?.[1];
  // "just like this": then a hand hanging down is pointing at what's below it, though the finger itself is hard to see from the front
  const hang = !run && show ? near.filter(f => f.t > s - .5 && f.t < s + 1.5).flatMap(f => f.downs || []) : []; if (hang.length > 1) run = { P: hang.map(p => ({ ...p, t: s })) };
  let P = run ? within(run, s - .5, s + 1.2) : []; if (run && P.length < 2) P = run.P;
  const mean = k => P.reduce((n, p) => n + p[k], 0) / P.length;
  const all = { faces: near.flatMap(f => f.faces), hands: near.flatMap(f => f.hands), usual, point: run ? { x: mean('x'), y: mean('y'), dx: mean('dx'), dy: mean('dy') } : null };
  // no room where they point, next to their face? Then a bit smaller, rather than somewhere else
  const fits = (run ? [1, .9, .8, .7] : [1]).map(k => { const b = bestSpot({ w: w * k, h: h * k, ...all }); return { ...b, k, cost: b.cost + (1 - k) * .3 }; }).sort((a, b) => a.cost - b.cost)[0];
  return { pointed: !!run, x: fits.x, y: fits.y, k: fits.k };
}
