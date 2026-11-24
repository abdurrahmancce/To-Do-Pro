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
