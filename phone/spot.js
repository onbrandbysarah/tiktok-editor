// Finds a good place on the screen for a pop-up: where the person is pointing, and never over their face.
// Uses two small free models from Google (MediaPipe), on the phone itself. Loaded only when there are pop-ups.
const LIB = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0', MODELS = 'https://storage.googleapis.com/mediapipe-models/';
let eyes = null;
async function load() {
  const { FilesetResolver, FaceDetector, HandLandmarker } = await import(LIB + '/vision_bundle.mjs'), files = await FilesetResolver.forVisionTasks(LIB + '/wasm');
  const base = p => ({ baseOptions: { modelAssetPath: MODELS + p, delegate: 'CPU' }, runningMode: 'IMAGE' });
  return {
    face: await FaceDetector.createFromOptions(files, base('face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite')),
    hand: await HandLandmarker.createFromOptions(files, { ...base('hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task'), numHands: 2 }),
  };
}

/** Where a hand is pointing, as { x, y, dx, dy } (0 to 1 of the screen, plus a direction), or null. L = 21 hand points. */
export function pointing(L, wide = 9 / 16) {
  const d = (a, b) => Math.hypot((L[a].x - L[b].x) * wide, L[a].y - L[b].y);
  const out = (tip, mid) => d(tip, 0) > d(mid, 0) * 1.12;     // is that finger stretched out?
  const others = [[12, 10], [16, 14], [20, 18]].filter(([t, m]) => out(t, m)).length;
  if (!out(8, 6) || others > 1) return null;
  const dx = (L[8].x - L[5].x) * wide, dy = L[8].y - L[5].y, n = Math.hypot(dx, dy) || 1;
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
  const aim = point ? { x: point.x + point.dx * .45, y: point.y + point.dy * .3 } : usual || open(faces, hands);
  let best = null;
  for (let x = w / 2 + .03; x <= 1 - w / 2 - .02; x += .02) for (let y = h / 2 + .07; y <= Math.max(h / 2 + .071, .8 - h / 2); y += .02) {
    const a = x - w / 2, b = y - h / 2;
    // how much of the face it hides; an ear or some hair is fine
    const over = Math.max(0, ...faces.map(f => Math.max(0, Math.min(a + w, f[0] + f[2]) - Math.max(a, f[0])) * Math.max(0, Math.min(b + h, f[1] + f[3]) - Math.max(b, f[1])) / (f[2] * f[3])));
    const cost = Math.max(0, over - .07) * 12 + Math.hypot(x - aim.x, y - aim.y) + (Math.abs(x - .5) < .15 ? .15 : 0);
    if (!best || cost < best.cost) best = { cost, x, y };
  }
  return { x: best.x, y: best.y };
}

/** Leaves out hands that are the same the whole video through: that's holding a microphone, not pointing. calm = hands seen here and there in the video, seen = how many pictures that was. */
export const gestures = (points, calm, seen) => points.filter(p => !p.holds || calm.filter(q => q.dx * p.dx + q.dy * p.dy > .6).length < seen / 3);

/** calm = a few pictures from all over the video; usual = where they like their pictures; frames = pictures of the person from just before the pop-up comes up (that's when people point) and while it's up. */
export async function findSpot(frames, w, h, usual = null, calm = []) {
  const { face, hand } = await (eyes ||= load().catch(e => { eyes = null; throw e; })), faces = [], points = [], hands = [];
  for (const f of frames) {
    for (const { boundingBox: b } of face.detect(f).detections) faces.push([b.originX / f.width, b.originY / f.height, b.width / f.width, b.height / f.height]);
    for (const L of hand.detect(f).landmarks) { const p = pointing(L, f.width / f.height); if (p) points.push(p); if (L[9].y < .65 && L[9].y < L[0].y) hands.push([L[9].x, L[9].y]); }
    await new Promise(r => setTimeout(r));                   // let the page breathe
  }
  const often = []; if (points.some(p => p.holds)) for (const f of calm) for (const L of hand.detect(f).landmarks) { const p = pointing(L, f.width / f.height); if (p) often.push(p); }
  const real = gestures(points, often, calm.length);
  // a stray frame or two isn't pointing; go with the direction most of them agree on
  const same = (p, q) => p.dx * q.dx + p.dy * q.dy > .6, groups = real.map(p => real.filter(q => same(p, q))).sort((a, b) => b.length - a.length)[0] || [];
  const mean = k => groups.reduce((s, p) => s + p[k], 0) / groups.length;
  const pointed = groups.length > 2;
  return { pointed, ...bestSpot({ w, h, faces, hands, usual, point: pointed ? { x: mean('x'), y: mean('y'), dx: mean('dx'), dy: mean('dy') } : null }) };
}
