// Finds talk that wasn't meant for the video: to someone else in the room, or to yourself ("where was I?"). No page code in here.
// The meaning model can't tell these from a real line ("What do you actually want?"), so it goes by what people say then, and by the silence around it.
import { norm } from './cuts.js';
import { said } from './again.js';

const LEAD = '(?:(?:hey|no|wait|okay|ok|yeah|yes|so|um|uh|and|oh|oh my gosh|oh my god|ugh|sorry|well|like|hon|honey|babe) )*', whole = list => new RegExp(`^${LEAD}(?:${list.join('|')})(?: (?:babe|honey|hon|please|right now|today|okay|ok|yet|sorry))*$`);
const SOON = '(?:a|one|two|five|ten|a few|a couple)(?: more)? (?:sec|secs|second|seconds|minute|minutes|min|moment)';
// nobody says these to the people watching
const SURE = whole(['hold on', 'hang on', `(?:just )?${SOON}`, `(?:just )?(?:give|gimme) (?:me )?(?:like |just )?${SOON}`, `i'll be (?:right )?(?:there|down|out|back|up)(?: in ${SOON})?`, '(?:i\'m|i am|mommy\'s|mom\'s|daddy\'s) (?:still |just )?(?:in the middle of |trying to )?(?:working|a video|(?:recording|filming|making|record|film|make)(?: (?:a|this|my) (?:video|tiktok|reel))?)',
  '(?:is|am) (?:it|this|that|i) (?:still |even )?(?:recording|rolling|filming)', "(?:shoot |i |i've )*(?:just |totally )?(?:forgot|lost|(?:don't|can't) remember) (?:what i was (?:going (?:to )?say|saying|about to say)|my (?:line|place|train of thought))", 'what (?:was i|am i) (?:even )?(?:saying|going (?:to )?say|supposed to say)', 'where was i', "what(?:'s| is| was) (?:the|my) next (?:line|one|part|sentence)", 'how do i say (?:this|that|it)', '(?:what do|what should) i (?:even )?say(?: next| here)?', 'did i (?:already |just )?say that(?: already)?',
  "i (?:just )?(?:messed|screwed) (?:that|it|this) (?:all )?up", "(?:that|it) (?:didn't|doesn't) make (?:any )?sense", "i can't (?:talk|speak|read|say that|say it)", 'let me (?:look at|check|read|see) my (?:notes|script|phone)', "(?:can|could|will|would) you (?:please )?(?:(?:close|shut) (?:the|that|your|it|my)|come (?:back|here|get)|turn (?:that|it|the \\S+) (?:on|off|down|up)|turn (?:on|off|down) (?:that|the)|grab|hand me|be quiet|stop (?:it|that)|get (?:that|the door|me|him|her|out)|hear me|take (?:him|her|them|the dog)|let the dog|go (?:play|upstairs|downstairs|away))(?: \\S+){0,5}",
  "who's at the door", 'let me (?:just )?(?:start|try|do|read|redo) (?:that |it |this |the whole thing )?(?:again|over|one more time)', '(?:please )?be quiet', 'go to your room', '(?:go )?ask your (?:dad|mom|daddy|mommy|father|mother)', '(?:shut|close) the door', 'stop it', 'starting over', "(?:why )?(?:can't i|i can't) (?:even )?(?:talk|speak|say (?:this|that|it)(?: word)?)", "(?:i |why do i )?(?:just )?(?:keep|kept) (?:messing|screwing) (?:this|that|it) up", "(?:i (?:need|have|want) to|i'm going(?: to)?|i'll) (?:just )?(?:read|do|start|redo) (?:that|this|it)(?: one| part)? (?:again|over)", "i'm on (?:my|the) phone", "(?:is|was) that (?:good|okay|ok|it|the (?:dog|door|baby))", '(?:is my hair|do i look|does my hair look) (?:okay|ok|good|weird)', 'did you (?:feed|lock|let|walk|take out|take the|call) (?:\\S+ ?){0,5}']);
// these could be a real line, so only on their own between long silences
const ALONE = whole(['i have no (?:idea|clue)(?: what (?:to say|i was saying|i\'m saying|i said))?', 'no (?:idea|clue)', "i don't (?:know|remember)(?: what to say)?", 'what', 'huh', "what's next", 'what did you say', 'what are you doing', '(?:no )?not yet', 'i messed up', "(?:that was|(?:that|it) (?:sounded|sounds|came out)) (?:so |really |kind of |a little )?(?:weird|bad|terrible|awful|stupid|dumb|wrong)", "i'm (?:almost|nearly) (?:done|finished)", "i'm coming", "(?:it's|they're|i think it's|i think they're) (?:in|on) the (?:kitchen|counter|table|car|fridge|couch|drawer|bedroom|bathroom|garage)"]);
const NAME = /^(?:hey,? |no,? |yeah,? |okay,? )?(?:babe|honey|hon|sweetie|sweetheart|buddy),? (?:can|could|are|where|what|come|go|stop|i|i'm|not|hold|one|just|the|did|do|is|please|wait|yes|no|give|let|don't)\b|, (?:babe|honey|hon|sweetie|sweetheart|buddy)[.?!]?$/i;
const LONG = 1.2, SHORT = .4;

/** Marks them: off = 'aside'. The person is asked about each one. */
export function asides(env, words) {
  const W = words.map(w => ({ ...w })), L = said(W), end = l => { const w = W[l.to]; return Math.min(w.e, w.s + .9); };
  const loud = l => { const d = [...env.db.subarray(Math.round(W[l.from].s * 100), Math.round(end(l) * 100))].sort((a, b) => b - a); return d.length ? d[d.length >> 2] : -99; };
  const level = L.filter(l => l.t.length > 3).map(loud).sort((a, b) => a - b), usual = level.length > 3 ? level[level.length >> 1] : -99;
  const before = i => i ? W[L[i].from].s - end(L[i - 1]) : 99, after = i => i < L.length - 1 ? before(i + 1) : 99;
  const cut = new Set();
  L.forEach((l, i) => {
    const t = l.t.join(' '), quiet = Math.min(before(i), after(i)); if (l.t.length > 14 || L.length < 3) return;
    const [first, then] = l.text.split(/[,;]\s*/).map(x => x.split(' ').map(norm).join(' ')), broke = then && l.t.length < 11 && first.includes(' ') && SURE.test(first) && !/^(?:because|cause|this|there|here)\b/.test(then);
    if (quiet > SHORT && (SURE.test(t) || broke || l.t.length < 9 && NAME.test(l.text)) || quiet > LONG && (ALONE.test(t) || /^(?:sorry, (?:my|i|that|the|hold|wait|one)|ugh, (?:my|that|hold|wait)|oops,?) /i.test(l.text) && l.t.length < 9)) cut.add(i);
    else if (quiet > SHORT && l.t.length > 1 && loud(l) < usual - 12) cut.add(i);      // someone else, further from the phone
  });
  // the rest of that little talk, up to the silences around it
  for (const i of [...cut]) {
    let a = i, b = i; while (before(a) < LONG) a--; while (after(b) < LONG) b++;
    const n = L.slice(a, b + 1).reduce((n, l, k) => n + (cut.has(a + k) ? 0 : l.t.length), 0); if (n < 9) for (let k = a; k <= b; k++) if (L[k].t.length < 7) cut.add(k);
  }
  for (const i of cut) for (let k = L[i].from; k <= L[i].to; k++) W[k].off ||= 'aside';
  return W;
}
