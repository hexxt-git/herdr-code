// Fuzzy matching for every search: Quick Open (⌘P), the palette (⌘⇧P), spaces and tabs (⌘K) and code
// search (⌃⌥F). Identical copies live in hexxt-files, hexxt-palette and hexxt-picker: mods can't import each
// other's files.
//
// The query is split into words, and each word matches on its own, anywhere in the text (so word order
// doesn't matter). A word matches strictly when its letters appear in order (`ordjs` → orders.js), scored
// up for word starts, runs, an early start and (for paths) the file name. A word of 4+ letters with no
// strict match may still match with typos: one edit, or two from 8 letters, where an edit is a wrong,
// missing, extra or swapped letter. A typo match scores like a tight match less 20 per edit, so it beats
// letters scattered across a long name but loses to a clean match.
//
//   const q = prepare("refnd test");          // once per query
//   const m = fuzzyMatch(q, "src/refunds.test.js", { nameAt: 4 });   // { score, positions, typo } | null

// A word's letters as a 32-bit mask (a-z, 0-9 folded in), for a quick "could this even match" check.
function maskOf(s) {
  let m = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 97 && c <= 122) m |= 1 << (c - 97);
    else if (c >= 48 && c <= 57) m |= 1 << (26 + ((c - 48) % 6));
  }
  return m;
}
function bits(m) {
  let n = 0;
  for (; m; m &= m - 1) n++;
  return n;
}

export function prepare(query, { typos = true } = {}) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    .map(w => ({ w, mask: maskOf(w), letters: [...w].map(maskOf), k: !typos || w.length < 4 ? 0 : w.length < 8 ? 1 : 2 }));
  return { words, empty: !words.length };
}

// More than k of the word's letters (counting repeats) absent from the text: no k-edit match is possible.
function hopeless(word, textMask) {
  let missing = 0;
  for (const bit of word.letters) if (bit && !(bit & textMask) && ++missing > word.k) return true;
  return false;
}

// A boundary: the text's start, after a separator, or a lower→upper case change (camelCase).
function wordStart(text, i) {
  if (i === 0) return true;
  const before = text[i - 1], ch = text[i];
  if (" /\\_-.:()[]{}<>,;'\"`=".includes(before)) return true;
  return before === before.toLowerCase() && ch !== ch.toLowerCase();
}

// The word's letters in order from `from`, preferring to continue a run or land on a word start.
function strict(w, lower, text, from) {
  const positions = [];
  let score = 0, prev = -2, at = from;
  for (let c = 0; c < w.length; c++) {
    const ch = w[c];
    let found = -1;
    for (let i = lower.indexOf(ch, at); i >= 0; i = lower.indexOf(ch, i + 1)) {
      if (found < 0) found = i;
      if (i === prev + 1 || wordStart(text, i)) { found = i; break; }
    }
    if (found < 0) return null;
    score += 1;
    if (found === prev + 1) score += 6;
    if (wordStart(text, found)) score += 8;
    if (found === from) score += 4;
    // Letters far apart are a weaker match: scattered over a long name, weaker than a close typo.
    if (prev >= 0) score -= Math.min(found - prev - 1, 8) * 1.5;
    positions.push(found);
    prev = found;
    at = found + 1;
  }
  // The word typed out whole (`useState` in `useState,`, not `useStartExam`), more so when it ends a word.
  if (prev - positions[0] === w.length - 1) {
    const next = text[prev + 1];
    score += 10 + (next === undefined || !/[a-z0-9]/.test(next) ? 6 : 0);
  }
  return { score, positions };
}

// The fewest edits (substitute, insert, delete, swap neighbours) turning `w` into some stretch of `lower`,
// if ≤ k: { dist, start, end }. Ukkonen's cutoff keeps each column to the rows that can still be ≤ k.
// Typed arrays and plain comparisons: this runs per candidate, and QuickJS is slow at Math.min and
// destructuring swaps.
function approx(w, lower, k) {
  const m = w.length, n = lower.length;
  if (n < m - k) return null;
  let prev2 = new Int32Array(m + 1), prev = new Int32Array(m + 1), cur = new Int32Array(m + 1);
  for (let i = 0; i <= m; i++) { prev[i] = i; prev2[i] = i; }
  let bestDist = k + 1, bestEnd = -1, last = k + 1 < m ? k + 1 : m;
  for (let j = 1; j <= n; j++) {
    const ch = lower.charCodeAt(j - 1), chPrev = j > 1 ? lower.charCodeAt(j - 2) : -1;
    cur[0] = 0;
    for (let i = 1; i <= last; i++) {
      const wi = w.charCodeAt(i - 1);
      let v = prev[i - 1] + (wi === ch ? 0 : 1);
      if (prev[i] + 1 < v) v = prev[i] + 1;
      if (cur[i - 1] + 1 < v) v = cur[i - 1] + 1;
      if (i > 1 && wi === chPrev && w.charCodeAt(i - 2) === ch && prev2[i - 2] + 1 < v) v = prev2[i - 2] + 1;
      cur[i] = v;
    }
    for (let i = last + 1; i <= m; i++) cur[i] = k + 1;
    if (last === m && cur[m] < bestDist) {
      bestDist = cur[m];
      bestEnd = j - 1;
      if (bestDist === 0) break;
    }
    while (last > 0 && cur[last] > k) last--;
    if (last < m) last++;
    const spare = prev2;
    prev2 = prev; prev = cur; cur = spare;
  }
  if (bestEnd < 0) return null;
  return { dist: bestDist, start: bestEnd - m + 1 > 0 ? bestEnd - m + 1 : 0, end: bestEnd };
}

// One word against the text: the strict match (in the name first when nameAt > 0), else a typo match.
// typoMask: the letters of where typos are looked for (the name in a path), to skip hopeless texts cheaply.
function matchWord(word, lower, text, nameAt, typoMask, typos) {
  const inName = nameAt > 0 ? strict(word.w, lower, text, nameAt) : null;
  const whole = strict(word.w, lower, text, 0);
  if (inName || whole) {
    if (!inName || (whole && inName.score + 40 < whole.score)) return whole;
    // The name starting with the word, more so when the word is the whole name before its extension.
    const end = nameAt + word.w.length;
    const exact = lower.length === end || (lower[end] === "." && lower.indexOf(".", end + 1) < 0);
    const named = lower.startsWith(word.w, nameAt) ? (exact ? 20 : 10) : 0;
    return { ...inName, score: inName.score + 40 + named };
  }
  if (!typos || !word.k || bits(word.mask & ~typoMask) > word.k || hopeless(word, typoMask)) return null;
  // In a path, typos are only looked for in the file name: that's where they are, and it's 4× less work.
  const inNameHit = nameAt > 0 ? approx(word.w, lower.slice(nameAt), word.k) : null;
  const hit = inNameHit ? { ...inNameHit, start: inNameHit.start + nameAt, end: inNameHit.end + nameAt } : nameAt > 0 ? null : approx(word.w, lower, word.k);
  if (!hit) return null;
  const positions = [];
  for (let i = hit.start; i <= hit.end; i++) positions.push(i);
  // Scored like the same word matched as one run, less 20 per edit: a close typo beats letters scattered
  // across a long name, and loses to a clean match.
  const n = word.w.length;
  const score = n * 7 - 6 + (wordStart(text, hit.start) ? 8 : 0) + (inNameHit ? 40 + (hit.start === nameAt ? 10 : 0) : 0) - 20 * hit.dist;
  return { score, positions, typo: true };
}

// The match of a prepared query in `text`, or null. Options: nameAt (where a path's file name starts),
// typos (false: strict only), and for speed the precomputed lower (text.toLowerCase()), mask (its letters)
// and nameMask (the letters from nameAt on).
export function fuzzyMatch(q, text, { nameAt = 0, typos = true, lower, mask, nameMask } = {}) {
  if (q.empty) return { score: 0, positions: [], typo: false };
  lower ??= text.toLowerCase();
  const textMask = mask ?? maskOf(lower);
  const typoMask = nameAt > 0 ? nameMask ?? maskOf(lower.slice(nameAt)) : textMask;
  let score = 0, typo = false, order = 0, last = -1, end = -10;
  const positions = [];
  for (const word of q.words) {
    // Strict needs every letter of the word somewhere in the text.
    if ((word.mask & ~textMask) && !(typos && word.k)) return null;
    const m = matchWord(word, lower, text, nameAt, typoMask, typos);
    if (!m) return null;
    score += m.score;
    typo ||= Boolean(m.typo);
    if (m.positions[0] > last) order++;
    // Right after the previous word (`thread actions` → `threadActions`, `export default`).
    if (m.positions[0] > end && m.positions[0] - end <= 2) score += 10;
    last = m.positions[0] ?? last;
    end = m.positions[m.positions.length - 1] ?? end;
    for (const p of m.positions) positions.push(p);
  }
  // Words in the query's order score a little higher; shorter texts win ties.
  score += (order === q.words.length ? 3 : 0) - text.length * 0.05;
  positions.sort((a, b) => a - b);
  return { score, positions: [...new Set(positions)], typo };
}

// Matches `q` against each item's text (via `textOf`), best first, at most `limit`. Options: nameAtOf
// (text → where its name starts) and cache (from cacheFor, for a list searched many times).
export function rank(q, items, textOf, { limit = 60, nameAtOf = () => 0, cache } = {}) {
  const out = [];
  for (let i = 0; i < items.length; i++) {
    const text = textOf(items[i]);
    const m = fuzzyMatch(q, text, { nameAt: nameAtOf(text), lower: cache?.lower[i], mask: cache?.mask[i], nameMask: cache?.nameMask[i] });
    if (m) out.push({ item: items[i], ...m });
  }
  out.sort((a, b) => b.score - a.score || textOf(a.item).length - textOf(b.item).length);
  return out.slice(0, limit);
}

// Lowercased texts and their letters, computed once for a list that's searched many times.
export function cacheFor(texts, nameAtOf = () => 0) {
  const lower = texts.map(t => t.toLowerCase());
  return { lower, mask: lower.map(maskOf), nameMask: lower.map((l, i) => maskOf(l.slice(nameAtOf(texts[i])))) };
}

// ripgrep patterns, for lists too long to score here (QuickJS scores a few thousand items a second at
// best): ripgrep narrows natively, then fuzzyMatch ranks what's left.
const META = "\\.+*?()|[]{}^$#&-~";
const esc = c => (META.includes(c) ? `\\${c}` : c);
// The word's letters in order: `gap` is what may come between them (a regex, "" for none; any by default).
export function inOrder(w, gap = ".*") {
  return [...w].map(esc).join(gap);
}
// The word with one edit: a wrong, missing, extra or swapped letter. A superset of approx's k = 1.
export function oneEdit(w) {
  const c = [...w], alts = new Set();
  for (let i = 0; i < c.length; i++) {
    alts.add([...c.slice(0, i).map(esc), ".", ...c.slice(i + 1).map(esc)].join(""));
    alts.add([...c.slice(0, i), ...c.slice(i + 1)].map(esc).join(""));
    if (i + 1 < c.length) alts.add([...c.slice(0, i), c[i + 1], c[i], ...c.slice(i + 2)].map(esc).join(""));
  }
  for (let i = 0; i <= c.length; i++) alts.add([...c.slice(0, i).map(esc), ".", ...c.slice(i).map(esc)].join(""));
  return [...alts].join("|");
}
