// node --test phone/test/cuts.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../cuts.js';
import { shapes, restarts } from '../repeats.js';
import { hearAll } from '../hear.js';
import { place } from '../place.js';
import { bestSpot } from '../spot.js';

const say = s => s.split(' ').map((w, i) => ({ w, s: i * .3, e: i * .3 + .25 }));
const left = s => C.findMistakes(say(s)).filter(w => !w.off).map(w => w.w).join(' ');

test('keeps the last take of a repeated line', () => {
  assert.equal(left('Hey guys, welcome. Hey guys, welcome back to my page'), 'Hey guys, welcome back to my page');
  assert.equal(left('Here is my simple plan to grow. Here is my plan. Here is my simple plan to grow this year.'), 'Here is my simple plan to grow this year.');
  assert.equal(left('So I want to I want to show you this'), 'So I want to show you this');
});
test('takes out ums', () => assert.equal(left('Um, today I will uh show you'), 'today I will show you'));
// "|" is a pause of 0.8 s
const talk = s => { let at = 0; return s.split(' ').flatMap(w => { if (w === '|') { at += .8; return []; } const x = { w, s: at, e: at + .25 }; at += .3; return [x]; }); };
const best = s => C.findMistakes(talk(s)).filter(w => !w.off).map(w => w.w).join(' ');
test('finds takes that were dropped, flubbed or said slightly differently', () => {
  assert.equal(best('If you want more clients you | If you want more clients on TikTok you need this'), 'If you want more clients on TikTok you need this');
  assert.equal(best('Here are three ways to grow you sales | Here are three ways to grow your sales today'), 'Here are three ways to grow your sales today');
  assert.equal(best('I help coaches sell. | My offer is for | sorry, let me start over. | My offer is for busy moms.'), 'I help coaches sell. My offer is for busy moms.');
  assert.equal(best('This is the best way to sell on stories. | This is the best | Next, reply to every comment.'), 'This is the best way to sell on stories. Next, reply to every comment.');
  assert.equal(best('Post every day. | oops | Then rest.'), 'Post every day. Then rest.');
});
test('dragged ends win over the automatic cuts', () => {
  assert.deepEqual(C.applyOps([[1, 2], [3, 4]], [{ keep: [1.5, 2] }, { cut: [3.5, 5] }], 9), [[1, 1.5], [3, 5]]);
  assert.deepEqual(C.applyOps([[1, 2]], [{ cut: [4, 5] }, { keep: [4, 5] }], 9), [[1, 2]]);
  assert.equal(C.clips([{ s: 1, e: 4, o: 0 }], [2]).length, 2);
});
test('leaves lines alone that only start the same way', () => {
  for (const s of ['You don\'t have to do any sales calls. You don\'t have to do any funky monkey You\'re going to make sales',
    'The first thing is email. The second thing is email too.', 'It is very very good']) assert.equal(left(s), s);
});

// 1 s quiet, 1 s tone, 0.8 s quiet, 1 s tone, 0.5 s quiet
const RATE = 16000, tone = t => (t >= 1 && t < 2) || (t >= 2.8 && t < 3.8);
const pcm = Float32Array.from({ length: 4.3 * RATE }, (_, i) => (tone(i / RATE) ? .3 : .0005) * Math.sin(i * .2));
const env = C.envelope(pcm, RATE);
test('cuts every pause and never the voice', () => {
  const K = C.keeps(C.allCuts(env, [], env.dur), env.dur);
  assert.equal(K.length, 2);
  assert.ok(K[0].s <= 1 && K[0].e >= 2 && K[1].s <= 2.8 && K[1].e >= 3.8);
  assert.ok(C.total(K) < 2.2);
  assert.ok(Math.abs(C.joinAudio([pcm], RATE, K)[0].length / RATE - C.total(K)) < .001);
  assert.ok(Math.abs(C.toOut(K, C.toSrc(K, 1.5)) - 1.5) < .001);
});
test('a word that is put back comes back', () => {
  const w = [{ w: 'one', s: 1, e: 2, off: 'repeat' }, { w: 'two', s: 2.8, e: 3.8, off: false }];
  const len = () => C.total(C.keeps(C.allCuts(env, w, env.dur), env.dur));
  const cut = len(); w[0].off = false;
  assert.ok(cut < 1.2 && len() > 2);
});
test('notices talking that no words were heard for', () => {
  assert.equal(C.missed(env, [{ w: 'one', s: 1, e: 2 }]).length, 1);
  assert.equal(C.missed(env, [{ w: 'one', s: 1, e: 2 }, { w: 'two', s: 2.8, e: 3.8 }]).length, 0);
});
test('one word at a time', () => {
  const w = [{ w: 'one', s: 1, e: 2 }, { w: 'two.', s: 2.8, e: 3.8 }], K = C.keeps(C.allCuts(env, w, env.dur), env.dur);
  assert.deepEqual(C.captionChunks(w, K, {}, true).map(c => c.text), ['one', 'two']);
});
test('captions follow the cut video and use fixes', () => {
  const w = [{ w: 'one', s: 1, e: 2 }, { w: 'two.', s: 2.8, e: 3.8 }], K = C.keeps(C.allCuts(env, w, env.dur), env.dur);
  const c = C.captionChunks(w, K, { 0: 'One, two!' });
  assert.equal(c.length, 1); assert.equal(c[0].text, 'One, two!'); assert.ok(c[0].s < .1);
});
test('a restart in the middle of a sentence, with or without a stumble', () => {
  assert.equal(left('We did a lot and now looking back at that and now looking back at that I would not'), 'We did a lot and now looking back at that I would not');
  assert.equal(left('Okay the first thing that you do first thing the first thing that you do is rest'), 'Okay the first thing that you do is rest');
});

// made-up talking: every "word" is its own mix of tones, said a little differently each time
const speak = (list, seed) => {
  let r = seed; const rnd = () => (r = (r * 16807) % 2147483647) / 2147483647, out = [];
  for (const w of list) {
    const n = Math.round((w === '-' ? .05 : .22 + rnd() * .04) * RATE);
    for (let i = 0; i < n; i++) { let v = (rnd() - .5) * .002; if (w !== '-') for (let k = 0; k < 4; k++) { const f0 = 200 + ((w * 7919 + k * 104729) % 3600), f1 = 200 + ((w * 6271 + k * 50021) % 3600); v += .08 * Math.sin(2 * Math.PI * (f0 + (f1 - f0) * i / n / 2) * i / RATE); } out.push(v); }
  }
  return Float32Array.from(out);
};
test('finds words said twice by their sound, and leaves other talking alone', () => {
  const find = list => { const p = speak(list, 7); return restarts(shapes(p, C.envelope(p, RATE))); };
  const [x, ...more] = find([1, 2, 3, '-', '-', 4, 5, 6, 7, 8, 9, '-', 4, 5, 6, 7, 8, 9, 10, 11, 12, '-', '-', 13]);
  assert.ok(x && !more.length); assert.ok(Math.abs(x.a - .85) < .15, 'starts at the first try: ' + x.a); assert.ok(Math.abs(x.c - x.a - 1.5) < .2);
  assert.equal(find([1, 2, 3, 4, 5, '-', 6, 7, 8, 9, 10, 11, 12, '-', 13]).length, 0);
});
test('hears every bit once, and splits where a phrase starts over', async () => {
  const list = [1, 2, 3, '-', '-', 4, 5, 6, 7, 8, 9, '-', 4, 5, 6, 7, 8, 9, 10, 11, 12, '-', '-', 13], p = speak(list, 7), asked = [];
  const words = await hearAll(p, C.envelope(p, RATE), (s, e) => { asked.push([s, e]); const n = Math.floor((e - s) / .25); return Array.from({ length: n }, (_, i) => ({ text: ' ' + 'abcdefgh'[asked.length].repeat(4) + 'qwertyuiopasdfghjklz'[i].repeat(4), timestamp: [i * .25, i * .25 + .24] })); });
  assert.ok(asked.length >= 2); assert.ok(words.filter(w => w.off === 'repeat').length >= 4); assert.ok(!words[0].off && !words.at(-1).off);
});
test('a quiet take next to a loud one still gets its pauses cut', () => {
  const soft = C.envelope(pcm.map(x => x * .1), RATE), both = C.joinEnvelopes([env, soft]);
  assert.ok(Math.abs(both.dur - 8.6) < .02); assert.equal(C.keeps(C.allCuts(both, [], both.dur), both.dur).length, 4);
});

const script = say('So I got a dog last year. Here is my weekly plan for you. Then I baked some bread at home. Follow me for more tips today.'), whole = [{ s: 0, e: 12, o: 0 }];
const spots = (items, looks) => place(items.map(x => ({ max: 3, ...x })), script, whole, looks).map(x => +x.s.toFixed(1));
test('pop-ups come up when their words are said', () => {
  assert.deepEqual(spots([{ hint: 'baked bread' }]), [4.8]);
  assert.deepEqual(spots([{ hint: 'my weekly plans' }, { hint: 'Baked some bread!' }]), [2.7, 4.8]);
});
test('pop-ups without words keep their order, go where they fit, and never overlap', () => {
  const [a, b] = place([{ max: 3 }, { max: 8 }], script, whole, [[0, .9, .1, 0], [0, 0, .9, .1]]);
  assert.ok(Math.abs(a.s - 2.1) < .01 && Math.abs(b.s - 4.2) < .01 && a.s + a.d <= b.s + .001);
  const many = place(Array.from({ length: 6 }, () => ({ max: 3 })), script, whole).sort((x, y) => x.s - y.s);
  many.forEach((x, i) => { assert.ok(x.d >= .5 && x.s + x.d <= 12.01); if (i) assert.ok(many[i - 1].s + many[i - 1].d <= x.s + .001); });
  assert.equal(place([{ max: 3 }], [], whole).length, 1);
});
test('pop-ups stay off the face and go where a hand points', () => {
  const face = [.35, .12, .35, .24], p = bestSpot({ w: .4, h: .2, faces: [face] });
  const over = Math.max(0, Math.min(p.x + .2, .7) - Math.max(p.x - .2, .35)) * Math.max(0, Math.min(p.y + .1, .36) - Math.max(p.y - .1, .12)) / (.35 * .24);
  assert.ok(over < .08, 'covers ' + over);
  const left = bestSpot({ w: .4, h: .12, faces: [face], point: { x: .15, y: .25, dx: -.2, dy: -1 } }), down = bestSpot({ w: .4, h: .12, faces: [face], point: { x: .8, y: .6, dx: .2, dy: 1 } });
  assert.ok(left.x < .3 && left.y < .2 && down.x > .7 && down.y > .65);
});
