/* Unit tests for merge.js (two people editing the same text).  Run:  node tests/merge-unit.js */
import { merge3, moveCursor, mergeList, mergeSteps, mergePhotoRefs } from '../merge.js';

let pass = 0, fail = 0;
const eq = (name, got, want) => {
  if (got === want) pass++;
  else { fail++; console.log('FAIL', name, '\n  got :', JSON.stringify(got), '\n  want:', JSON.stringify(want)); }
};
const ok = (name, v, info = '') => { if (v) pass++; else { fail++; console.log('FAIL', name, info); } };

/* ---- the basics ---- */
eq('same text', merge3('a', 'b', 'b'), 'b');
eq('only I changed', merge3('hello', 'hello world', 'hello'), 'hello world');
eq('only they changed', merge3('hello', 'hello', 'hello there'), 'hello there');
eq('nothing changed', merge3('x', 'x', 'x'), 'x');
eq('missing values are empty text', merge3(undefined, null, 'new'), 'new');

/* ---- different places: both changes stay ---- */
eq('start and end', merge3('one two three', 'ONE two three', 'one two THREE'), 'ONE two THREE');
eq('they edit first, I edit later', merge3('abc def', 'abc def!', 'ABC def'), 'ABC def!');
eq('my deletion and their insertion', merge3('a b c', 'a c', 'a b c d'), 'a c d');

/* ---- same place ---- */
eq('both add words to the end of a line', merge3('Todo', 'Todo mine', 'Todo theirs'), 'Todo theirs mine');
eq('both add a new line at the end', merge3('1.a\n2.b', '1.a\n2.b\n3.me', '1.a\n2.b\n3.they'), '1.a\n2.b\n3.they\n3.me');
eq('same insert twice', merge3('x', 'x!', 'x!'), 'x!');

/* ---- overlapping edits: theirs stays, my new words are kept on a new line ---- */
const o = merge3('the quick brown fox', 'the slow brown fox', 'the fast brown fox');
ok('overlap keeps theirs', o.startsWith('the fast brown fox'), o);
ok('overlap keeps my words', o.includes('slow'), o);
eq('overlap where they already have my words', merge3('a b', 'a X', 'a X'), 'a X');
eq('I deleted what they changed', merge3('keep this part', 'keep part', 'keep THAT part'), 'keep THAT part');

/* ---- titles: mine stays ---- */
eq('title, both changed', merge3('Plan', 'Plan A', 'Plan B', { prefer: 'mine' }), 'Plan A');
eq('title, only they changed', merge3('Plan', 'Plan', 'Plan B', { prefer: 'mine' }), 'Plan B');

/* ---- emoji and Bangla are never cut in half ---- */
eq('emoji start/end', merge3('x 😀 y', 'X 😀 y', 'x 😀 Y'), 'X 😀 Y');
eq('emoji changed by one side', merge3('a😀b', 'a😎b', 'a😀bc'), 'a😎bc');
eq('Bangla text', merge3('সব (200)\nবাংলা', 'সব (200) ঠিক\nবাংলা', 'সব (200)\nবাংলা\nEnglish'), 'সব (200) ঠিক\nবাংলা\nEnglish');
for (const s of [merge3('😀😀', '😀x😀', '😀😀y'), merge3('a😀', 'b😀', 'a😎')]) ok('no lone surrogate', !/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(s), JSON.stringify(s));

/* ---- cursor ---- */
eq('cursor before the change stays', moveCursor('hello world', 'hello big world', 3), 3);
eq('cursor after the change moves', moveCursor('hello world', 'hello big world', 11), 15);
eq('cursor never leaves the text', moveCursor('abcdef', 'ab', 6), 2);

/* ---- random: no crash, nobody's new words disappear when the edits do not overlap, same answer twice ---- */
let seed = 7; const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
const words = ['alpha', 'beta', 'gamma', 'সব', 'বাংলা', '😀', 'line\n', ' ', 'x', '1.'];
const rtext = (n) => Array.from({ length: n }, () => words[Math.floor(rnd() * words.length)]).join('');
const edit = (b) => { const s = Math.floor(rnd() * (b.length + 1)), e = Math.min(b.length, s + Math.floor(rnd() * 6)); return { t: b.slice(0, s) + rtext(Math.floor(rnd() * 3)) + b.slice(e), s, e }; };
let crashes = 0, lost = 0, unstable = 0, n = 3000;
for (let i = 0; i < n; i++) {
  const base = rtext(2 + Math.floor(rnd() * 12)), a = edit(base), b = edit(base);
  try {
    const r = merge3(base, a.t, b.t), r2 = merge3(base, a.t, b.t);
    if (r !== r2) unstable++;
    // when I only inserted words (no deletion) and the other side did not change the text, my words must be there
    if (b.t === base && a.t !== base && r !== a.t) lost++;
    if (a.t === base && r !== b.t) lost++;
    if (a.t === b.t && r !== a.t) lost++;
  } catch { crashes++; }
}
ok(`random: ${n} cases, no crash`, crashes === 0, String(crashes));
ok('random: always the same answer', unstable === 0, String(unstable));
ok('random: one-sided edits are never lost', lost === 0, String(lost));


/* ---- checklist steps and photos (two people or two devices) ---- */
const st = (id, text, done = false, photos = []) => ({ id, text, done, photos });
const ids = (l) => l.map((x) => x.id).join(',');
{
  const base = [st('a', 'one'), st('b', 'two')];
  eq('steps: both add a step', ids(mergeSteps(base, [...base, st('m', 'mine')], [...base, st('t', 'theirs')])), 'a,b,t,m');
  eq('steps: only they add a step', ids(mergeSteps(base, base, [...base, st('t', 'theirs')])), 'a,b,t');
  eq('steps: only I add a step', ids(mergeSteps(base, [...base, st('m', 'mine')], base)), 'a,b,m');
  eq('steps: I delete one, they add one', ids(mergeSteps(base, [base[0]], [...base, st('t', 'theirs')])), 'a,t');
  eq('steps: they delete one I did not touch', ids(mergeSteps(base, base, [base[0]])), 'a');
  eq('steps: they delete one I changed (mine stays)', ids(mergeSteps(base, [base[0], st('b', 'two changed')], [base[0]])), 'a,b');
  eq('steps: I tick, they edit the text', JSON.stringify(mergeSteps(base, [st('a', 'one', true), base[1]], [st('a', 'one!'), base[1]])[0]), JSON.stringify(st('a', 'one!', true)));
  eq('steps: both edit different words of one step', mergeSteps([st('a', 'red green blue')], [st('a', 'RED green blue')], [st('a', 'red green BLUE')])[0].text, 'RED green BLUE');
  eq('steps: unknown base never loses anything', ids(mergeSteps([], [st('m', 'mine')], [st('t', 'theirs')])), 't,m');
  eq('steps: unknown base keeps a step they have', ids(mergeSteps([], [], base)), 'a,b');
  eq('steps: a step added on both sides with one id stays once', ids(mergeSteps([], [st('x', 'same')], [st('x', 'same')])), 'x');
  const withPic = (id, text, pics) => st(id, text, false, pics.map((p) => ({ id: p, cap: '' })));
  const r = mergeSteps([withPic('a', 'one', [])], [withPic('a', 'one', ['p1'])], [withPic('a', 'one', ['p2'])]);
  eq('steps: both add a photo to the same step', r[0].photos.map((x) => x.id).join(','), 'p2,p1');
  eq('photos: both add a photo', mergePhotoRefs([{ id: 'p0', cap: '' }], [{ id: 'p0', cap: '' }, { id: 'p1', cap: '' }], [{ id: 'p0', cap: '' }, { id: 'p2', cap: '' }]).map((x) => x.id).join(','), 'p0,p2,p1');
  eq('photos: I remove one, they add one', mergePhotoRefs([{ id: 'p0', cap: '' }], [], [{ id: 'p0', cap: '' }, { id: 'p2', cap: '' }]).map((x) => x.id).join(','), 'p2');
  eq('photos: I change a caption, they add one', JSON.stringify(mergePhotoRefs([{ id: 'p0', cap: '' }], [{ id: 'p0', cap: 'hi' }], [{ id: 'p0', cap: '' }, { id: 'p2', cap: '' }])), JSON.stringify([{ id: 'p0', cap: 'hi' }, { id: 'p2', cap: '' }]));
  eq('list: not arrays are treated as empty', mergeList(null, undefined, [{ id: 'z' }]).length, 1);
  // nothing that exists on one side only is ever lost when the base is unknown
  let lostItems = 0;
  for (let i = 0; i < 400; i++) {
    const a = Array.from({ length: i % 5 }, (_, k) => st('a' + k, 'x' + k)), b = Array.from({ length: (i * 3) % 4 }, (_, k) => st('b' + k, 'y' + k));
    const m = mergeSteps([], a, b); if (m.length !== a.length + b.length) lostItems++;
  }
  ok('steps: unknown base, 400 random pairs, nothing lost', lostItems === 0, String(lostItems));
}

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
