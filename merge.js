/* =====================================================
   merge.js — keeps two people's edits of the same text
   merge3(base, mine, theirs):
     base    the text both people started from
     mine    my version
     theirs  the version that is saved right now (the other person's edit)
   Each side is described as ONE changed stretch of the text (typing is almost always one stretch).
   - only one side changed:           that side wins
   - the stretches do not overlap:    both changes are kept
   - both insert at the same place:   theirs first, then mine (a new line between them at the start or end of a line)
   - the stretches overlap:           theirs is kept and my new words are added on a new line
   - prefer 'mine' (the title):       when both changed the text, mine stays
   ===================================================== */
const isHigh = (c) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c) => c >= 0xdc00 && c <= 0xdfff;

/* the changed stretch: base[s:e] was replaced by t */
function stretch(base, x) {
  const n = Math.min(base.length, x.length);
  let p = 0;
  while (p < n && base[p] === x[p]) p++;
  if (p > 0 && isHigh(base.charCodeAt(p - 1))) p--; // never cut an emoji in half
  let s = 0;
  while (s < n - p && base[base.length - 1 - s] === x[x.length - 1 - s]) s++;
  if (s > 0 && isLow(base.charCodeAt(base.length - s))) s--;
  return { s: p, e: base.length - s, t: x.slice(p, x.length - s) };
}

export function merge3(base, mine, theirs, opts = {}) {
  base = String(base ?? ''); mine = String(mine ?? ''); theirs = String(theirs ?? '');
  if (mine === theirs) return mine;
  if (mine === base) return theirs;
  if (theirs === base) return mine;
  const a = stretch(base, mine), b = stretch(base, theirs);
  const join = (first, second) => base.slice(0, first.s) + first.t + base.slice(first.e, second.s) + second.t + base.slice(second.e);
  if (opts.prefer === 'mine') return mine; // short text such as a title: two different edits at once, mine stays (the other person sees it on the next refresh)
  const aIns = a.s === a.e, bIns = b.s === b.e;
  if (aIns && bIns && a.s === b.s) { // same spot: theirs, then mine (on its own line when they were added at the start or end of a line)
    const edge = a.s === 0 || base[a.s - 1] === '\n' || a.s === base.length || base[a.s] === '\n';
    const sep = edge && b.t && a.t && !/\s$/.test(b.t) && !/^\s/.test(a.t) ? '\n' : '';
    return base.slice(0, a.s) + b.t + sep + a.t + base.slice(a.s);
  }
  if (a.e <= b.s) return join(a, b);
  if (b.e <= a.s) return join(b, a);
  // the two edits overlap
  if (!a.t || theirs.includes(a.t)) return theirs;
  return theirs + (theirs === '' || theirs.endsWith('\n') ? '' : '\n') + a.t;
}

/* Where the cursor goes after the text under it changed from `old` to `now` */
export function moveCursor(old, now, pos) {
  let p = 0;
  const n = Math.min(old.length, now.length);
  while (p < n && old[p] === now[p]) p++;
  if (pos <= p) return pos;
  return Math.max(0, Math.min(now.length, pos + (now.length - old.length)));
}

/* =====================================================
   Lists of things with an id (checklist steps, photo references)
   mergeList(base, mine, theirs, mergeItem)
     base    the list both people started from
     mine    my version
     theirs  the version that is saved right now
   - a thing only they added or only I added:  kept
   - I removed it:                             removed (even if they changed it)
   - they removed it and I did not change it:  removed
   - they removed it but I changed it:         kept (mine)
   - both changed the same thing:              mergeItem decides (default: mine)
   An empty `base` means "unknown": nothing is ever removed then, so nothing can be lost.
   Order: theirs first, then what only I added.
   ===================================================== */
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export function mergeList(base, mine, theirs, mergeItem) {
  base = Array.isArray(base) ? base : []; mine = Array.isArray(mine) ? mine : []; theirs = Array.isArray(theirs) ? theirs : [];
  const B = new Map(base.map((x) => [x.id, x])), M = new Map(mine.map((x) => [x.id, x])), T = new Map(theirs.map((x) => [x.id, x]));
  const out = [];
  for (const t of theirs) {
    const b = B.get(t.id), m = M.get(t.id);
    if (!b) { out.push(m && !same(m, t) && mergeItem ? mergeItem(undefined, m, t) : t); continue; } // they added it
    if (!m) continue; // I removed it
    out.push(same(m, b) ? t : same(t, b) ? m : mergeItem ? mergeItem(b, m, t) : m);
  }
  for (const m of mine) {
    if (T.has(m.id)) continue;
    const b = B.get(m.id);
    if (!b || !same(m, b)) out.push(m); // I added it, or they removed it but I changed it
  }
  return out;
}
/* photo references { id, cap } */
export const mergePhotoRefs = (base, mine, theirs) => mergeList(base, mine, theirs);
/* checklist steps { id, text, done, photos } */
export function mergeSteps(base, mine, theirs) {
  return mergeList(base, mine, theirs, (b, m, t) => {
    if (!b) return { ...t, text: m.text || t.text, done: !!(m.done || t.done), photos: mergePhotoRefs([], m.photos, t.photos) };
    return {
      ...t,
      text: merge3(b.text, m.text, t.text),
      done: m.done !== b.done ? m.done : t.done,
      photos: mergePhotoRefs(b.photos, m.photos, t.photos),
    };
  });
}
