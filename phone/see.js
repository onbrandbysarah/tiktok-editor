// Reads what the face and hand models say about one picture. No page code in here, so it can be tested on its own.
// A picture is { w, h, data }: its plain pixels, red green blue and see-through. That works the same in every browser, Safari included.

/** A square piece of the picture, n by n, as shares of 1. cx, cy = its middle, size = its side, both in pixels; turn = how far it's turned. Black where there's no picture. */
export function piece({ w, h, data }, cx, cy, size, turn, n, out = new Float32Array(n * n * 3)) {
  const c = Math.cos(turn) * size / n, s = Math.sin(turn) * size / n, half = n / 2 - .5; let o = 0;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const x = cx + (i - half) * c - (j - half) * s - .5, y = cy + (i - half) * s + (j - half) * c - .5, x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    if (x0 < 0 || y0 < 0 || x0 > w - 2 || y0 > h - 2) { out[o++] = out[o++] = out[o++] = 0; continue; }
    const a = (y0 * w + x0) * 4, b = a + w * 4;
    for (let k = 0; k < 3; k++) out[o++] = ((data[a + k] * (1 - fx) + data[a + 4 + k] * fx) * (1 - fy) + (data[b + k] * (1 - fx) + data[b + 4 + k] * fx) * fy) / 255;
  }
  return out;
}
/** Half the size, each dot the mean of four. Browsers shrink pictures roughly, and then a thin finger breaks up. */
export function half({ w, h, data }) {
  const W = w >> 1, H = h >> 1, out = new Uint8ClampedArray(W * H * 4);
  for (let y = 0, o = 0; y < H; y++) for (let x = 0; x < W; x++, o += 4) { const i = (y * 2 * w + x * 2) * 4, j = i + w * 4; for (let k = 0; k < 4; k++) out[o + k] = (data[i + k] + data[i + 4 + k] + data[j + k] + data[j + 4 + k]) / 4; }
  return { w: W, h: H, data: out };
}
const sure = x => 1 / (1 + Math.exp(-x));
/** Of boxes that are about the same one, keeps the surest. B = [{ p, x, y, w, h }], x and y in the middle. */
function best(B, most) {
  const keep = [], over = (a, b) => { const x = Math.min(a.x + a.w / 2, b.x + b.w / 2) - Math.max(a.x - a.w / 2, b.x - b.w / 2), y = Math.min(a.y + a.h / 2, b.y + b.h / 2) - Math.max(a.y - a.h / 2, b.y - b.h / 2), i = Math.max(0, x) * Math.max(0, y); return i / (a.w * a.h + b.w * b.h - i); };
  for (const b of B.sort((a, b) => b.p - a.p)) if (keep.length < most && !keep.some(k => over(k, b) > .3)) keep.push(b);
  return keep;
}

// where the palm model looks: a fine grid, two to a square, then a rough one, six to a square
const SPOTS = []; for (const [n, each] of [[24, 2], [12, 6]]) for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) for (let k = 0; k < each; k++) SPOTS.push([(i + .5) / n, (j + .5) / n]);
/** The palms in what the palm model says: [{ p, x, y, w, h, turn }] in pixels. side = the side of the square it looked at, around the middle of the picture. */
export function palms(boxes, scores, pic, side) {
  const B = [], px = v => v * side + pic.w / 2 - side / 2, py = v => v * side + pic.h / 2 - side / 2;
  SPOTS.forEach(([ax, ay], i) => {
    const p = sure(scores[i]); if (p < .5) return; const v = k => boxes[i * 18 + k] / 192;
    const wx = px(v(4) + ax), wy = py(v(5) + ay), mx = px(v(8) + ax), my = py(v(9) + ay);      // the wrist, and where the middle finger starts
    B.push({ p, x: px(v(0) + ax), y: py(v(1) + ay), w: v(2) * side, h: v(3) * side, turn: Math.atan2(my - wy, mx - wx) + Math.PI / 2 });
  });
  return best(B, 2);
}
/** The piece around a whole hand, from its palm: [cx, cy, size, turn]. */
export const around = b => { const up = b.h * .5; return [b.x + up * Math.sin(b.turn), b.y - up * Math.cos(b.turn), Math.max(b.w, b.h) * 2.6, b.turn]; };
/** The 21 points of a hand, 0 to 1 of the picture, from what the hand model says about that piece. */
export function points(L, [cx, cy, size, turn], pic) {
  const c = Math.cos(turn), s = Math.sin(turn);
  return Array.from({ length: 21 }, (_, i) => { const x = (L[i * 3] / 224 - .5) * size, y = (L[i * 3 + 1] / 224 - .5) * size; return { x: (cx + x * c - y * s) / pic.w, y: (cy + x * s + y * c) / pic.h }; });
}
/** The faces: [[left, top, width, height]], 0 to 1 of the picture. out = what the face model says, by name. */
export function faces(out, pic, side) {
  const B = [], k = side / 640;
  for (const s of [8, 16, 32]) { const n = 640 / s, cls = out['cls_' + s].data, obj = out['obj_' + s].data, b = out['bbox_' + s].data;
    for (let i = 0; i < n * n; i++) { const p = Math.sqrt(Math.max(0, cls[i] * obj[i])); if (p < .6) continue;
      B.push({ p, x: ((i % n + b[i * 4]) * s) * k + pic.w / 2 - side / 2, y: ((Math.floor(i / n) + b[i * 4 + 1]) * s) * k + pic.h / 2 - side / 2, w: Math.exp(b[i * 4 + 2]) * s * k, h: Math.exp(b[i * 4 + 3]) * s * k }); } }
  return best(B, 4).map(f => [(f.x - f.w / 2) / pic.w, (f.y - f.h * .3) / pic.h, f.w / pic.w, f.h * .8 / pic.h]);      // from the eyebrows down: over the hair is fine
}

/** Everything in one picture: { faces, hands }, hands as 21 points each. face = false leaves the faces out, which is quicker. nets = { palm, pose, face }. */
export async function see(ort, nets, pic, face = true) {
  while (pic.h > 700) pic = half(pic);
  const side = Math.max(pic.w, pic.h), T = (d, shape) => new ort.Tensor('float32', d, shape), cx = pic.w / 2, cy = pic.h / 2;
  const P = await nets.palm.run({ input_1: T(piece(pic, cx, cy, side, 0, 192), [1, 192, 192, 3]) }), hands = [];
  for (const b of palms(P.Identity.data, P.Identity_1.data, pic, side)) {
    const at = around(b), H = await nets.pose.run({ input_1: T(piece(pic, ...at, 224), [1, 224, 224, 3]) });
    if (H.Identity_1.data[0] > .5) hands.push(points(H.Identity.data, at, pic));
  }
  if (!face) return { faces: [], hands };
  const rgb = piece(pic, cx, cy, side, 0, 640), N = 640 * 640, bgr = new Float32Array(N * 3); for (let i = 0; i < N; i++) for (let k = 0; k < 3; k++) bgr[(2 - k) * N + i] = rgb[i * 3 + k] * 255;
  return { faces: faces(await nets.face.run({ input: T(bgr, [1, 3, 640, 640]) }), pic, side), hands };
}
