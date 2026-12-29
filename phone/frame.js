// How a picture sits on the video: its size, quarter turns and crop. No page code in here, so it can be tested on its own.
//   z = how much of the video's width it takes up. r = quarter turns to the right. c = the part to show, [left, top, width, height] as shares of the turned picture.
export const WHOLE = [0, 0, 1, 1], START = .4, TALLEST = 1056 / 432;      // TALLEST: anything narrower than this is trimmed, as in tools/render.py

/** Where it goes on the video, [left, top, width, height]. m = the picture's own width and height. */
export function box(p, m, W, H) {
  const [, , cw, ch] = p.c || WHOLE, [mw, mh] = p.r % 2 ? [m.h, m.w] : [m.w, m.h], tall = Math.min(mh * ch / (mw * cw), TALLEST);
  const w = Math.min(W * (p.z || START), W, H / tall), h = w * tall;
  return [Math.min(Math.max(p.x * W - w / 2, 0), W - w), Math.min(Math.max(p.y * H - h / 2, 0), H - h), w, h];
}
/** The part of the unturned picture to draw, in its own pixels. */
export function part(p, pw, ph, w, h) {
  const r = p.r || 0, [cx, cy, cw, ch] = p.c || WHOLE, [rw, rh] = r % 2 ? [ph, pw] : [pw, ph];
  const x = cx * rw, sw = cw * rw, full = ch * rh, sh = Math.min(full, sw * h / w), y = cy * rh + (full - sh) / 2;      // tall pictures are trimmed, not squashed
  return r === 1 ? [y, ph - x - sw, sh, sw] : r === 2 ? [pw - x - sw, ph - y - sh, sw, sh] : r === 3 ? [pw - y - sh, x, sh, sw] : [x, y, sw, sh];
}
export function drawPic(g, pic, p, [x, y, w, h]) {
  const pw = pic.videoWidth || pic.width, ph = pic.videoHeight || pic.height, s = part(p, pw, ph, w, h), r = p.r || 0, [dw, dh] = r % 2 ? [h, w] : [w, h];
  g.save(); g.translate(x + w / 2, y + h / 2); g.rotate(r * Math.PI / 2); g.drawImage(pic, ...s, -dw / 2, -dh / 2, dw, dh); g.restore();
}
/** One quarter turn to the right. The same part stays in view. */
export function turn(p) {
  const [x, y, w, h] = p.c || WHOLE;
  p.r = ((p.r || 0) + 1) % 4; if (p.c) p.c = [1 - y - h, x, h, w];
}
/** Pulls one corner of the crop (0 = left top, 1 = right top, 2 = right bottom, 3 = left bottom), or moves all of it (-1). at, from = where the finger is and was, as shares. */
export function pullCrop([x, y, w, h], corner, [dx, dy], least = .08) {
  const fit = (v, a, b) => Math.min(b, Math.max(a, v));
  if (corner < 0) return [fit(x + dx, 0, 1 - w), fit(y + dy, 0, 1 - h), w, h];
  const left = corner === 0 || corner === 3, top = corner < 2;
  const x0 = left ? fit(x + dx, 0, x + w - least) : x, x1 = left ? x + w : fit(x + w + dx, x + least, 1), y0 = top ? fit(y + dy, 0, y + h - least) : y, y1 = top ? y + h : fit(y + h + dy, y + least, 1);
  return [x0, y0, x1 - x0, y1 - y0];
}
