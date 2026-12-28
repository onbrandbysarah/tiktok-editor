// node --test phone/test/cuts.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../cuts.js';

const say = s => s.split(' ').map((w, i) => ({ w, s: i * .3, e: i * .3 + .25 }));
const left = s => C.findMistakes(say(s)).filter(w => !w.off).map(w => w.w).join(' ');

test('keeps the last take of a repeated line', () => {
  assert.equal(left('Hey guys, welcome. Hey guys, welcome back to my page'), 'Hey guys, welcome back to my page');
  assert.equal(left('Here is my simple plan to grow. Here is my plan. Here is my simple plan to grow this year.'), 'Here is my simple plan to grow this year.');
  assert.equal(left('So I want to I want to show you this'), 'So I want to show you this');
});
test('takes out ums', () => assert.equal(left('Um, today I will uh show you'), 'today I will show you'));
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
test('captions follow the cut video and use fixes', () => {
  const w = [{ w: 'one', s: 1, e: 2 }, { w: 'two.', s: 2.8, e: 3.8 }], K = C.keeps(C.allCuts(env, w, env.dur), env.dur);
  const c = C.captionChunks(w, K, { 0: 'One, two!' });
  assert.equal(c.length, 1); assert.equal(c[0].text, 'One, two!'); assert.ok(c[0].s < .1);
});
