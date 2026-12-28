// Spell check's word rules: which words in a piece of text are checked, which spellings are fine,
// what to suggest, and how a word is changed inside styled text. No dictionary loading here (see
// spellworker.js), so this can be tested by itself.
//
// The dictionary is the standard American English Hunspell list (SCOWL, vendor/dict), read by nspell
// (vendor/nspell.esm.min.js), plus PlanMark's construction words (spellwords.js) and the user's own.
// It's PlanMark's own, not the Mac's or Windows': both apps check the same way, and the document-wide
// Check Spelling can read every markup's words, which the system's checker can't.

import { ABBREVIATIONS, CONSTRUCTION_WORDS } from './spellwords.js';

const LETTER = /[\p{L}\p{M}]/u;
const WORDISH = /[\p{L}\p{M}\p{N}'’]/u;
// Touching one of these, a word is part of something else (a file path, "and/or", an email, #4, x=3).
const JOINERS = new Set(['/', '\\', '@', '_', '#', '&', '=', '+', '<', '>', '|', '~', '^', '*', '%', '$']);
// These join only when there's more on the other side ("www.planmark.com", "N:1"), not at a sentence's end.
const SOFT_JOINERS = new Set(['.', ':']);

// The words in `text` that spell check looks at: [{ w, i, j }] (w = text.slice(i, j)). Left alone:
// single letters, anything with a digit in it (W12x26, 2nd, #4), web and file addresses, words with
// capitals inside them (PlanMark, iPhone; an abbreviation's plural like "RFIs" is still checked).
export function wordsIn(text) {
  const s = String(text ?? '');
  const out = [];
  let i = 0;
  while (i < s.length) {
    if (!WORDISH.test(s[i])) { i++; continue; }
    let j = i;
    while (j < s.length && WORDISH.test(s[j])) j++;
    let a = i, b = j;
    while (a < b && /['’]/.test(s[a])) a++;
    while (b > a && /['’]/.test(s[b - 1])) b--;
    const w = s.slice(a, b);
    const before = s[i - 1], after = s[j];
    const joined = (c, beyond) => c !== undefined && (JOINERS.has(c) || (SOFT_JOINERS.has(c) && beyond !== undefined && WORDISH.test(beyond)));
    const skip = w.length < 2 || /\p{N}/u.test(w) || !LETTER.test(w[0])
      || joined(before, s[i - 2]) || joined(after, s[j + 1])
      || (/\p{Ll}/u.test(w) && /\p{Lu}/u.test(w.slice(1)) && !/^\p{Lu}{2,}['’]?s$/u.test(w));
    if (!skip) out.push({ w, i: a, j: b });
    i = j;
  }
  return out;
}

const curly = (w) => w.replace(/’/g, "'");

// A checker over a loaded nspell dictionary: ok(word), suggest(word), add(word), remove(word).
export function makeChecker(sp) {
  const builtIn = new Set([...ABBREVIATIONS, ...CONSTRUCTION_WORDS]);
  for (const w of builtIn) sp.add(w);
  const has = (w) => sp.correct(w);
  function ok(word) {
    const w = curly(word);
    if (has(w)) return true;
    // An abbreviation's plural or possessive: RFIs, RFI's, CMUs.
    const m = /^(\p{Lu}{2,})(?:'?s)$/u.exec(w);
    if (m && has(m[1])) return true;
    return false;
  }
  function suggest(word) {
    const w = curly(word);
    let list = [];
    try { list = sp.suggest(w); } catch { list = []; }
    return rankSuggestions(w, list).slice(0, 6);
  }
  return {
    ok,
    suggest,
    add: (w) => sp.add(curly(w)),
    remove: (w) => { if (!builtIn.has(curly(w))) sp.remove(curly(w)); },
  };
}

// Letters apart: inserts, deletions, changes, and two letters swapped (teh -> the) count 1 each.
export function editDistance(a, b) {
  a = a.toLowerCase(); b = b.toLowerCase();
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

// The likeliest fixes first: fewest letters apart, then the same letters swapped around, then the same first letter, then the same length;
// written the way the word was (VERIFIY -> VERIFY, Teh -> The). Duplicates dropped.
export function rankSuggestions(word, list) {
  const caps = word.length > 1 && word === word.toUpperCase() && word !== word.toLowerCase();
  const cap1 = !caps && word[0] && word[0] === word[0].toUpperCase() && word[0] !== word[0].toLowerCase();
  const shaped = (s) => {
    if (caps) return s.toUpperCase();
    if (cap1) return s[0].toUpperCase() + s.slice(1);
    return s;
  };
  const seen = new Set();
  const scored = [];
  list.forEach((s, k) => {
    const out = shaped(s);
    if (seen.has(out) || out === word) return;
    seen.add(out);
    scored.push({
      out, k,
      d: editDistance(word, s),
      // The same letters in another order (teh -> the) is the commonest slip.
      swap: [...s.toLowerCase()].sort().join('') === [...word.toLowerCase()].sort().join('') ? 0 : 1,
      first: s[0]?.toLowerCase() === word[0]?.toLowerCase() ? 0 : 1,
      len: Math.abs(s.length - word.length),
      // A proper noun offered for a lower-case word goes after the plain words.
      proper: !caps && !cap1 && s[0] !== s[0].toLowerCase() ? 1 : 0,
    });
  });
  scored.sort((x, y) => x.d - y.d || x.swap - y.swap || x.proper - y.proper || x.first - y.first || x.len - y.len || x.k - y.k);
  return scored.map((x) => x.out);
}

// Styled text ({ t, b, i, u } runs) with the letters from i to j changed to `text`; the new letters
// take the look of the first letter they replace.
export function replaceInRuns(runs, i, j, text) {
  const out = [];
  let at = 0;
  let placed = false;
  for (const r of runs) {
    const a = at, b = at + r.t.length;
    at = b;
    if (b <= i || a >= j) {
      if (!placed && a >= j && a === i) { out.push({ ...r, t: text }); placed = true; } // (nothing replaced: put in front)
      out.push({ ...r });
      continue;
    }
    const keepBefore = r.t.slice(0, Math.max(0, i - a));
    const keepAfter = r.t.slice(Math.max(0, j - a));
    out.push({ ...r, t: keepBefore + (placed ? '' : text) + keepAfter });
    placed = true;
  }
  if (!placed) {
    const last = out[out.length - 1];
    if (last) last.t += text; else out.push({ t: text, b: false, i: false, u: false });
  }
  return out.filter((r) => r.t);
}
