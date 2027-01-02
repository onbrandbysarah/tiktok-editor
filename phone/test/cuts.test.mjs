// node --test phone/test/cuts.test.mjs
import { asides } from '../aside.js';
import { stills } from '../still.js';
import { stillIn } from '../hear.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../cuts.js';
import { hearTake, finish } from '../hear.js';
import { tidyNumbers } from '../numbers.js';
import { openings, place } from '../place.js';
import { aims, bestSpot, gestures, spotAt } from '../spot.js';
import { around, half, piece, points } from '../see.js';
import { sayAgain, verdict, twice, endings } from '../again.js';
import { box, part, turn, pullCrop } from '../frame.js';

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
  for (const s of ['You don\'t have to do any morning runs. You don\'t have to do any silly llama You\'re going to bake bread',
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
  assert.equal(left('We did a lot and now driving home at night and now driving home at night I would not'), 'We did a lot and now driving home at night I would not');
  assert.equal(left("And like now driving home at night and now driving home at night at the end of 2026, you're like"), "And like now driving home at night at the end of 2026, you're like");
  assert.equal(left('You are going to bake bread straight from your Cook You\'re going to bake bread straight from your Cookbook today'), 'You are going to bake bread straight from your Cookbook today');
  assert.equal(left('Okay the first thing that you do first thing the first thing that you do is rest'), 'Okay the first thing that you do is rest');
});

test('a sentence dropped halfway, and one said again with "it" or "that"', () => {
  assert.equal(left('And I think when people cook I think when the average person cooks about it they laugh'), 'And I think when the average person cooks about it they laugh');
  assert.equal(left("No, I'm never gonna use the elevator. I'm never gonna use that damn never going to use it. And like now"), "No, I'm never gonna use the elevator. And like now");
  assert.equal(left("No, I'm just I'm never gonna use the elevator. And just I'm never gonna use that. And like now"), "No, I'm never gonna use the elevator. And like now");
  for (const s of ['You need a content plan. A content plan tells you what to post', 'He said it would never work. She said it would never work. My mom said so', 'The more you post, the better you get. The better you get, the more you sell', "Of course you're riding the elevator, of course everyone's riding the elevator, personal life", 'You need to post the video. You need to post it every single day', 'The more you post the more you sell and the more you rest', 'You can grow your page and you can grow your list', 'Tell me what you want and tell me what you need today']) assert.equal(left(s), s);
});
// words with a pause or an "uh" between them: a number is seconds of silence, "uh" is one that was found in the sound
const spoke = (...bits) => { let t = 0; const W = []; for (const b of bits) { if (typeof b === 'number') { t += b; continue; } for (const w of b.split(' ')) { W.push({ w: w === 'uh' ? 'um' : w, s: t, e: t + .2, ...(w === 'uh' && { off: 'filler' }) }); t += .22; } } return C.findMistakes(W).filter(w => !w.off).map(w => w.w).join(' '); };
test('an "uh" or a breath in the middle of a false start', () => {
  assert.equal(spoke('The shed is tiny. Now for this we are going to first need a few more wooden boards', .3, 'uh', .2, 'from the back from the back of the', .9, 'for this we are first going to borrow', .8, 'For this we are first going to need a few more wooden boards and some nails.'), 'The shed is tiny. For this we are first going to need a few more wooden boards and some nails.');
  assert.equal(spoke('Bye now.', 1, 'Hey, tell me about your', .32, 'pet names and', 1, 'hey, tell me about your funny pet names and tricks. Write it below.'), 'Bye now. hey, tell me about your funny pet names and tricks. Write it below.');
  assert.equal(spoke('You can do it like', 1.5, 'just like a picnic with your kids'), 'You can do it just like a picnic with your kids');
  assert.equal(spoke('I like tea', .3, 'uh', .3, 'and I like cake'), 'I like tea and I like cake');
  const W = say('I also want the blue kettle, I also want the kitchen to be much bigger'); W.forEach((w, i) => { if (i > 3) { w.s += .3; w.e += .3; } });
  assert.ok(C.restarts(W).some(x => x.from === 0 && x.to === 6) && !C.restarts(W).some(x => x.to === 4));
});
const hearAll = async (p, e, ask) => finish(e, [{ ...await hearTake(p, e, ask), off: 0 }], p);
test('hears each bit once and cuts a repeat at the pause', async () => {
  const asked = [], words = await hearAll(pcm, env, x => { asked.push(x.length / RATE); return 'now looking back'.split(' ').map((w, i) => ({ w, s: .2 + i * .9, e: 1.1 + i * .9 })); });
  assert.equal(asked.filter(t => t > 3).length, 1, asked.join(' '));       // and short bits again, to check for an "uh"
  const two = await hearAll(pcm, env, () => 'now looking back now looking back again'.split(' ').map((w, i) => ({ w, s: i < 3 ? .2 + i * .3 : 2 + (i - 3) * .25, e: i < 3 ? .45 + i * .3 : 2.2 + (i - 3) * .25 })));
  assert.equal(two.filter(w => w.off).length, 3);
  const K = C.keeps(C.allCuts(env, two, env.dur), env.dur);
  assert.ok(K.length === 1 && K[0].s > 2.6 && K[0].s <= 2.8, JSON.stringify(K)); assert.equal(words.length, 3);
});
test('numbers read like captions', () => {
  const t = s => tidyNumbers(say(s)).map(w => w.w).join(' ');
  assert.equal(t('one hundred percent of cats in the late two thousands, not twenty twenty six.'), '100% of cats in the late 2000s, not 2026.');
  assert.equal(t('I made five thousand dollars in thirty one days with one thing'), 'I made $5,000 in 31 days with one thing');
  assert.equal(t('one, two, three'), 'one, two, three');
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

const asks = 'Here is my first clip. I would love to have a video of little Nia pop up. Then it would be nice for a video of Oscar pop up. After that we can go on with all my other tips.'.split(' ').map((w, i) => ({ w, s: i * .4, e: i * .4 + .35 }));
const askK = [{ s: 0, e: 20, o: 0 }], when = w => +(asks.findIndex(x => x.w === w) * .4).toFixed(1);
const ups = (items, looks) => place(items.map(x => ({ max: 4, ...x })), asks, askK, looks).map(x => +x.s.toFixed(1));
test('a pop-up asked for out loud comes up at its name', () => {
  const [nia, oscar] = [when('little'), when('Oscar')];
  assert.deepEqual(openings(asks, askK).filter(o => o.asked).map(o => o.text.replace(/\W+$/, '')), ['little Nia', 'Oscar']);
  assert.deepEqual(ups([{}, {}]), [nia, oscar]);
  assert.deepEqual(ups([{ hint: 'when I say Oscar' }, {}]), [oscar, nia]);
  assert.deepEqual(ups([{ hint: 'picture of Oscar' }, { hint: 'Nya' }]), [oscar, when('Nia')]);
  const O = openings(asks, askK), like = k => O.map(o => o.asked && o.text.includes(k) ? .9 : .02);
  assert.deepEqual(ups([{}, {}], [like('Oscar'), like('Nia')]), [oscar, nia]);
  assert.deepEqual(ups([{}, {}], [O.map(() => .2), O.map(() => .2)]), [nia, oscar]);
});
test('a pop-up goes on the emptier side, or by a hand held up, never over the face', () => {
  const size = { w: .4, h: .3 }, right = [[.45, .3, .35, .2]], left = [[.15, .3, .35, .2]];
  assert.ok(bestSpot({ ...size, faces: right }).x < .4); assert.ok(bestSpot({ ...size, faces: left }).x > .6);
  assert.ok(bestSpot({ ...size, faces: left, hands: [[.1, .4]] }).x < .4);
  for (const faces of [left, right]) { const s = bestSpot({ ...size, faces }), f = faces[0]; assert.ok(s.y + .15 <= f[1] + .03 || s.x + .2 <= f[0] + .03 || s.x - .2 >= f[0] + f[2] - .03); }
});
test('the final video is made at full quality first, in whole numbers, with gentler ones to fall back on', () => {
  for (const [fps, best, len] of [[60, 24117797, 11], [59.7, 0, 10.55], [30, 18.3e6, 200.37], [29.97, 53e6, 700], [24, NaN, 5]]) {
    const T = C.exportTries(fps, best, len); assert.ok(T.length && T[0][0] === fps);
    T.forEach(([f, b], i) => { assert.ok(Number.isInteger(b) && b >= 8e6 && b <= 32e6 && f <= fps); if (i) assert.ok(b < T[i - 1][1] || f < T[i - 1][0]); });
  }
  assert.deepEqual(C.exportTries(60, 24117797, 11)[0], [60, 28941356]);
});

// stands in for the model: lines about the same thing point the same way
const about = keys => async texts => texts.map(t => { const v = keys.map(k => k.test(t) ? 1 : 0).concat(.3); const n = Math.hypot(...v); return v.map(x => x / n); });
test('a line said again in other words: the first try goes, and one it is not sure about is marked to ask', async () => {
  const run = async (s, keys) => (await sayAgain(talk(s), about(keys))), kept = W => W.filter(w => !w.off).map(w => w.w).join(' ');
  const hook = [/hook|grab/i, /story/i, /scroll/i];
  assert.equal(kept(await run('Here is a story for you. | You want to make sure your hook is | Your hook needs to grab people right away. | Or they scroll past you today.', hook)), 'Here is a story for you. Your hook needs to grab people right away. Or they scroll past you today.');
  assert.equal(kept(await run('My daughter loves this hook. | My son loves this hook.', hook)), 'My daughter loves this hook. My son loves this hook.');
  assert.equal(kept(await run('You need a big hook. | You do not need a big hook.', hook)), 'You need a big hook. You do not need a big hook.');
  assert.equal(kept(await run('Do you want a better hook today? | Yes you want a better hook today.', hook)), 'Do you want a better hook today? Yes you want a better hook today.');
  const asks = async s => (await run(s, [/plan|post/, /budget|editing/, /people/])).some(w => w.off === 'maybe');
  assert.ok(await asks('I also need the cake topping. | I also need the frosting part to be so much thicker at the end.'));        // dropped, then started over
  assert.ok(!await asks('You need to have a plan. | You need to have a budget. | You need to have a reason for people to stay until the end.'));
  assert.equal(kept(await run('You need a good plan for this. | Most people never do it. | You need a good plan for this. | So here is mine.', [/plan/, /people/, /mine/])), 'Most people never do it. You need a good plan for this. So here is mine.');
  assert.equal(kept(await run('I love it. | It works. | I love it. | Go.', hook)), 'I love it. It works. I love it. Go.');
  const L = [{ t: ['my', 'boss', 'was', 'surprised', 'when', 'i', 'told', 'him', 'that'], full: true, text: 'x.' }, { t: ['i', 'told', 'my', 'boss', 'and', 'he', 'was', 'shocked', 'too'], full: true, text: 'y.' }];
  assert.deepEqual([.9, .7, .5].map(x => verdict(L, x)), ['yes', 'maybe', null]);
});
test('a faint noise in a long silence goes, also when it was taken for words, and a line filmed again counts', () => {
  const level = t => (t >= .5 && t < 1.9) || (t >= 9 && t < 10.5) ? .2 : t >= 5.2 && t < 5.5 || t >= 5.64 && t < 5.95 ? .04 : .001;
  const e = C.envelope(Float32Array.from({ length: 11 * RATE }, (_, i) => level(i / RATE) * Math.sin(i * .2)), RATE);
  assert.deepEqual(C.bumps(e).length, 1);
  assert.ok(C.total(C.keeps(C.allCuts(e, [{ w: 'Hi.', s: .5, e: 1.9 }, { w: 'order', s: 5.2, e: 5.9, off: 'noise' }, { w: 'there', s: 9, e: 10.5 }], e.dur), e.dur)) < 3.4);
  const quiet = (a, gap, b) => { const x = say(a), y = say(b), o = x.at(-1).e + gap; return C.findMistakes([...x, ...y.map(w => ({ ...w, s: w.s + o, e: w.e + o }))]).filter(w => !w.off).map(w => w.w).join(' '); };
  assert.equal(quiet('I got my gym shoes.', 6, 'I got my shoes. Ready to go'), 'I got my shoes. Ready to go');
  assert.equal(quiet('I got my gym shoes.', .5, 'I got my shoes. Ready to go'), 'I got my gym shoes. I got my shoes. Ready to go');
});
test('the final video is as smooth as what was filmed, also when the phone switched halfway', () => {
  assert.deepEqual([24, 29.98, 60, 40, 31.2, 59, 20].map(C.smoothness), [24, 30, 60, 60, 30, 60, 20]);
});
test('a long stretch with only music in it goes, one with talking in it stays', async () => {
  // music as loud as a soft voice, all the way through; talking in seconds 0-2 and 6-8
  const n = 9 * RATE, x = Float32Array.from({ length: n }, (_, i) => { const t = i / RATE; return (t < 2 || t >= 6 && t < 8 ? .3 : .12) * Math.sin(i * .2) * (.8 + .2 * Math.sin(i * .001)); }), e = C.envelope(x, RATE);
  const ask = more => async pcm => pcm.length > 8 * RATE ? [{ w: 'Hello', s: .1, e: 1.9 }, { w: 'again.', s: 6.1, e: 7.9 }] : more;
  const len = async more => { const w = await hearAll(x, e, ask(more)); return C.total(C.keeps(C.allCuts(e, w, e.dur), e.dur)); };
  assert.ok(await len([]) < 6); assert.ok(await len([{ w: 'wait', s: 1, e: 1.4 }]) > 8);
});

const flat = s => s.split(' ').map((w, i) => ({ w, s: i * .3, e: i * .3 + .25 })), stays = W => C.findMistakes(W).filter(w => !w.off).map(w => w.w).join(' ');
test('a line started over in the same breath: the first try goes, lines built alike on purpose stay', () => {
  const end = "I'm going to bet that you didn't know you can swap your kitchen curtain for a blanket so that it's not just that boring plain window.";
  assert.equal(stays(flat("I bet you didn't know that you can swap the kitchen curtain for a different " + end)), end);
  for (const s of ['If you want to grow on TikTok you need to post every day if you want to grow on Instagram you need to post every single day and that is it.',
    'So the first thing you want to do is open the app and tap on the plus sign and the next thing you want to do is open the app and tap on settings there.']) assert.equal(stays(flat(s)), s);
});
test('the same thing covered twice: it asks which one to keep, and leaves lists and recaps alone', () => {
  const ask = s => { const W = twice(flat(s)), i = W.findIndex(w => w.ask); return i < 0 ? null : [W[i].w, W[W[i].ask[0] + 1].w, W[W[i].ask[1]].w]; };
  assert.deepEqual(ask("Here's a quick one. So to clean up your kitchen open Gmail and search for the word unsubscribe. Select every email and click archive. Then make a label for clients and set a filter so it goes there. Okay so here I am in my kitchen. I'm going to go to the spice rack and type unsubscribe. Then I select all of these emails and hit archive. And now I make a new label and call it clients, and I set up a filter so they go there on their own. Follow me for more."), ['So', 'Okay', 'own.']);
  assert.equal(ask('Today I will show you how to batch ten videos in one hour. First write ten hooks in your notes app. Then set up your light and your phone by a window. Film all ten hooks in a row without stopping. Then change your shirt and film the rest. So to recap, write your hooks, set up your light, film everything in a row, and change your shirt. That is how you batch ten videos.'), null);
  assert.equal(ask('If you want to grow on Instagram you need to post carousels and talk in your stories every day. Your followers want to see your face. If you want to grow on TikTok you need to post short videos and jump on trends every day. New people want to see quick value. Both work, but pick one and stay with it for ninety days.'), null);
});
test('pictures can be resized, turned and cropped, and old drafts look the same', () => {
  const near = (a, b) => a.forEach((x, i) => assert.ok(Math.abs(x - b[i]) < 1e-6, a + ' is not ' + b)), m = { w: 1000, h: 500 }, p = { x: .5, y: .5 };
  near(box(p, m, 1080, 1920), [324, 852, 432, 216]); near(part(p, 1000, 500, 432, 216), [0, 0, 1000, 500]);
  near(box({ ...p, z: 1 }, m, 1080, 1920), [0, 690, 1080, 540]);
  const tall = box({ ...p, z: 1 }, { w: 500, h: 1300 }, 1080, 1920); assert.ok(tall[3] <= 1920.01 && tall[2] < 1080);
  p.c = [0, 0, .5, 1];                                                      // the left half, then turned: it's the top half now
  turn(p); near(p.c, [0, 0, 1, .5]); near(part(p, 1000, 500, 432, 432), [0, 0, 500, 500]);
  turn(p); near(part(p, 1000, 500, 432, 432), [0, 0, 500, 500]); turn(p); near(part(p, 1000, 500, 432, 432), [0, 0, 500, 500]);
  turn(p); near(p.c, [0, 0, .5, 1]); assert.equal(p.r, 0);
  near(pullCrop([0, 0, 1, 1], 2, [-.25, -2]), [0, 0, .75, .08]); near(pullCrop([.2, .2, .5, .5], -1, [.9, -.9]), [.5, 0, .5, .5]);
});
test('the last word before a silence is kept when a faint noise follows it, so a line said twice is seen', async () => {
  const { mark } = await import('../hear.js'), n = 5 * RATE, x = new Float32Array(n);
  for (let i = 0; i < n; i++) { const t = i / RATE; x[i] = (t < 1.2 || t > 1.7 && t < 2.6 || t > 4.2 ? .3 : t > 3.1 && t < 3.3 ? .08 : .0005) * Math.sin(i * .3) * (1 + .3 * Math.sin(i * .01)); }
  const w = (w, s, e) => ({ w, s, e }), words = [w('This', 0, .3), w('is', .3, .5), w('a', .5, .7), w('test.', .7, 1.2), w('This', 1.7, 1.9), w('is', 1.9, 2.1), w('a', 2.1, 2.2), w('test.', 2.2, 4.2), w('Bye.', 4.3, 4.9)];
  assert.deepEqual(mark(C.envelope(x, RATE), [{ words, off: 0 }]).filter(w => !w.off).map(w => w.w), ['This', 'is', 'a', 'test.', 'Bye.']);
});

test('a line someone stopped and started over is cut, and one they finished stays', async () => {
  const flat = async texts => texts.map((_, i) => texts.map((_, k) => +(k === i))), kept = W => W.filter(w => !w.off).map(w => w.w).join(' ');
  const pause = (...lines) => { let t = 0; return lines.flatMap(l => { const W = say(l).map(w => ({ ...w, s: w.s + t, e: w.e + t })); t = W.at(-1).e + .5; return W; }); };
  const ended = open => async pairs => pairs.map(([a]) => open.test(a) ? .001 : .9);
  const drop = pause('Hi there.', 'I always tell people that you need', 'I always tell my clients to post daily.');
  assert.equal(kept(await sayAgain(drop, flat, ended(/you need$/))), 'Hi there. I always tell my clients to post daily.');
  const both = pause('my daughter loves this toy', 'my son loves this toy');
  assert.equal(kept(await sayAgain(both, flat, ended(/^$/))), 'my daughter loves this toy my son loves this toy');
  const on = pause('I was tired', 'and I was ready to quit.');                                              // goes on, so it isn't even asked about
  assert.deepEqual(C.restarts(on), []);
  const far = pause("you're like of course everyone is riding the elevator at work and at home too", "you're riding the elevator.");      // a long line isn't an earlier try of a short one
  assert.deepEqual(C.restarts(far), []);
});

test('how sure the small language model is that a line ends counts full stops and commas', async () => {
  const pieces = [['<pad>', 0], ['<unk>', 0], ['[CLS]', 0], ['[SEP]', 0], ['[MASK]', 0], ['.', -1], [',', -1], ['▁hi', -1], ['▁the', -1], ['re', -2]]; let asked;
  const ort = { Tensor: class { constructor(type, data, dims) { Object.assign(this, { data, dims }); } } }, net = { run: async ({ input_ids: x }) => { asked = [...x.data].map(Number); const V = pieces.length, data = new Float32Array(x.data.length * V).fill(-50), at = asked.indexOf(4) * V; data[at + 5] = data[at + 6] = data[at + 8] = data[at + 9] = 1; return { logits: { data, dims: [1, x.data.length, V] } }; } };
  const [p] = await endings(ort, net, pieces)([['hi there', 'hi']]);
  assert.deepEqual(asked, [2, 7, 8, 9, 4, 7, 5, 3]); assert.ok(Math.abs(p - .5) < 1e-6);
});

test('any word said again right away is cut, unless people say it twice on purpose', () => {
  const kept = s => C.findMistakes(say(s)).filter(w => !w.off).map(w => w.w).join(' ');
  assert.equal(kept('We help you grow your business business, business in a month.'), 'We help you grow your business in a month.');
  assert.equal(kept('I sell on on Canva Canva Canva today.'), 'I sell on Canva today.');
  for (const s of ['This is really really good.', 'I love it. It works for me.', 'In the next twenty twenty six.', 'Bye bye now.']) assert.equal(kept(s), s);
});

test('with music behind the voice, the space after a word that was written down too long is still cut', () => {
  const n = 6 * RATE, x = new Float32Array(n), talk = t => t > .5 && t < 1.4 || t > 3.4 && t < 4.3;
  for (let i = 0; i < n; i++) x[i] = (talk(i / RATE) ? .3 : .09) * Math.sin(i * .3) * (1 + .3 * Math.sin(i * .01));
  const w = (w, s, e) => ({ w, s, e }), words = [w('Grab', .5, .9), w('phone.', .9, 2.4), { ...w('Then', 3.4, 3.8), hush: [2.65, 3.25] }, w('film.', 3.8, 4.3)];
  const cuts = C.allCuts(C.envelope(x, RATE), words, 6);
  assert.ok(cuts.some(([s, e]) => s < 1.7 && s > 1.4 && e > 3.2 && e < 3.4), JSON.stringify(cuts));
});

test('a hand that holds a microphone all along is not pointing, and nobody pointing means their usual spot', () => {
  const mic = { x: .3, y: .6, dx: .93, dy: .37, holds: true }, up = { x: .1, y: .2, dx: -.2, dy: -.98 };
  assert.deepEqual(gestures([mic, mic, up], Array(6).fill(mic), 8), [up]);
  assert.deepEqual(gestures([mic, mic], [], 8), [mic, mic]);                                              // held like that only here: a real gesture
  const at = bestSpot({ w: .4, h: .2, faces: [[.1, .3, .35, .2]], usual: { x: .25, y: .14 } }); assert.ok(at.x < .35 && at.y < .2);
  const face = bestSpot({ w: .4, h: .2, faces: [[.1, .05, .35, .2]], usual: { x: .25, y: .14 } }); assert.ok(face.y > .3 || face.x > .6);      // still never over the face
});
test('talk that is not for the camera goes, and a real line that sounds a bit like it stays', () => {
  const env = { db: new Float32Array(6000).fill(-15), dur: 60 };
  const run = (line, gap, db) => {
    let T = 0; const W = [], e = { ...env, db: env.db.slice() };
    for (const l of ['Here is the first thing you need to know.', 'And this is the second thing to do.', line, 'So here is the third thing to do.', 'Follow along for the rest of it.']) {
      for (const w of l.split(' ')) { W.push({ w, s: T, e: T + .25 }); if (db && l === line) e.db.fill(db, Math.round(T * 100), Math.round(T * 100) + 26); T += .3; } T += gap;
    }
    return asides(e, W).filter(w => w.off === 'aside').map(w => w.w).join(' ');
  };
  for (const l of ['Hold on, I\'m filming.', 'Babe, can you close the door?', 'Where was I?', 'Can you turn that off please?']) assert.equal(run(l, .6), l);
  for (const l of ['No clue.', 'What did you say?', 'That sounded so weird.']) { assert.equal(run(l, 2), l); assert.equal(run(l, .6), ''); }
  for (const l of ['Hold on, because this next one is big.', 'Can you turn that into a caption?', 'Honey, garlic and soy sauce.', 'I had no idea how to sell.', 'I messed up my first launch.', 'What do you actually want?']) assert.equal(run(l, 2), '', l);
  assert.equal(run('The mail is on the table over there', 1, -40), 'The mail is on the table over there');      // someone further from the phone
});
test('where nobody talks is cut, also when it is not quiet there, and a word that was heard there stays', () => {
  const likely = new Float32Array(100).fill(.9); likely.fill(.01, 40, 60);
  const S = stills(likely, 3.2); assert.equal(S.length, 1); assert.ok(S[0][0] > 1.28 && S[0][0] < 1.4 && S[0][1] > 1.75 && S[0][1] < 1.93);
  const e = C.envelope(Float32Array.from({ length: 3.2 * RATE }, (_, i) => .2 * Math.sin(i * .2)), RATE), words = [{ w: 'Hi.', s: .2, e: 1.2 }, { w: 'There.', s: 2, e: 3 }];
  assert.ok(C.allCuts({ ...e, still: S }, words, e.dur).some(c => Math.abs(c[0] - S[0][0]) < .03 && Math.abs(c[1] - S[0][1]) < .03));
  assert.deepEqual(stillIn([{ still: [[1, 2]], off: 0 }, { still: [[0, 1]], off: 5 }]), [[1, 2], [5, 6]]);
  assert.equal(stillIn([{ still: [[1, 2]], off: 0 }, { still: null, off: 5 }]), null);
  const env = { db: new Float32Array(200).fill(-60), dur: 2 }; env.db.fill(-15, 80, 88);
  assert.deepEqual(C.around([[.55, 1.1]], env, [{ w: 'go', s: .1, e: .4 }, { w: 'the', s: .8, e: .9 }, { w: 'end', s: 1.2, e: 1.5 }].map(w => ({ ...w }))).length, 2);
});

test('a picture comes up when they point and say so, just past their finger, and counting or a hand flying by does not pull it', () => {
  let t = 0; const line = text => text.split(' ').map(w => ({ w, s: t, e: (t += .3) - .02 })), say = l => l.flatMap(line), W = say(['I have so many things to tell you today.', 'My first tip is to start with a plan.', 'Look at this one right here.', 'And then you just keep on going with it.']), K = [{ s: 0, e: t, o: 0 }];
  const look = W.find(w => w.w === 'Look').s, face = [.35, .3, .35, .25], up = { x: .15, y: .35, dx: -.3, dy: -.95 };
  const film = f => Array.from({ length: Math.floor(t * 8) }, (_, i) => ({ t: i / 8, faces: [face], hands: [], points: f(i / 8) })), at = (t, a, b) => t >= a && t < b;
  const seen = film(t => at(t, look, look + 1) ? [up] : at(t, 1, 1.1) ? [up] : []), runs = aims(seen, seen.filter((_, i) => i % 8 === 0)); assert.equal(runs.length, 1);
  const [p] = place([{ max: 3 }], W, K, null, runs); assert.ok(Math.abs(p.s - look) < .4, p.s);
  const spot = spotAt(p.s, .4, .2, seen, runs, { x: .75, y: .6 }, p.run); assert.ok(spot.pointed && spot.x < .3 && spot.y < .35, JSON.stringify(spot));
  const low = film(t => at(t, 1, 2.5) ? [{ x: .1, y: .8, dx: -.9, dy: -.4 }] : []), count = aims(low, low.filter((_, i) => i % 8 === 0)); assert.ok(count.every(r => r.low));
  assert.ok(!openings(W, K, count).some(o => o.called));
});
test('"just like this" is when to show it, with a hand hanging down pointing at what is below it', () => {
  let t = 0; const line = text => text.split(' ').map(w => ({ w, s: t, e: (t += .3) - .02 })), W = ['There is one thing that you have to do first.', 'You are going to write them a short note just like this.', 'Then you wait for them to answer you.'].flatMap(line), K = [{ s: 0, e: t, o: 0 }];
  const just = W.find(w => w.w === 'just').s, [p] = place([{ max: 3 }], W, K); assert.ok(p.s > just - 1 && p.s < just, p.s);
  const seen = Array.from({ length: 40 }, (_, i) => ({ t: p.s - 1 + i / 8, faces: [[.2, .15, .35, .25]], hands: [], points: [], downs: [{ x: .74, y: .58, dx: 0, dy: 1 }] }));
  const s = spotAt(p.s, .4, .2, seen, [], null, null, true); assert.ok(s.pointed && s.x > .6 && s.y > .6, JSON.stringify(s)); assert.ok(!spotAt(p.s, .4, .2, seen, []).pointed);
});

test('the piece around a turned hand is cut out straight, and its points land back where they were', () => {
  const w = 200, h = 300, data = new Uint8ClampedArray(w * h * 4); for (let y = 148; y < 153; y++) for (let x = 118; x < 123; x++) data[(y * w + x) * 4] = 255;      // one red dot at 120, 150
  const at = [100, 150, 80, Math.PI / 2], P = piece({ w, h, data }, ...at, 224); let best = 0; for (let i = 0; i < P.length; i += 3) if (P[i] > P[best]) best = i;
  const L = new Float32Array(63); L[0] = (best / 3) % 224; L[1] = Math.floor(best / 3 / 224);
  const [p] = points(L, at, { w, h }); assert.ok(Math.abs(p.x * w - 120) < 4 && Math.abs(p.y * h - 150) < 4, JSON.stringify(p));
  const up = around({ x: 100, y: 150, w: 20, h: 20, turn: 0 }); assert.deepEqual(up, [100, 140, 52, 0]);      // the fingers are above the palm
  const s = half({ w: 4, h: 2, data: Uint8ClampedArray.from({ length: 32 }, (_, i) => i % 4 === 3 ? 255 : (i >> 2) % 4 < 2 ? 200 : 40) }); assert.deepEqual([s.w, s.h, s.data[0], s.data[4]], [2, 1, 200, 40]);
});
