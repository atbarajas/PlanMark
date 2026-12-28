// Spell check for markup text, from the page's side: asks the dictionary (spellworker.js) about
// words and remembers the answers, so the red underlines can be drawn right away while typing.
//
// Words the user adds ("Add to Dictionary") are kept in PlanMark's settings on this computer (the
// caller passes them in and saves them); "Ignore" lasts until PlanMark is closed. Nothing about
// spelling is saved in the PDF, so Bluebeam and Foxit see the same markups as before.
import { wordsIn } from './spellcore.js';

export { wordsIn };

let worker = null;
let failed = false;
let nextId = 1;
const waiting = new Map();
const verdicts = new Map(); // word -> true (fine) / false (not in the dictionary)
const ignored = new Set();
let ownWords = [];

function call(op, data = {}) {
  if (failed) return Promise.reject(new Error('spell check is off'));
  if (!worker) {
    try {
      worker = new Worker(new URL('./spellworker.js', import.meta.url), { type: 'module' });
    } catch (err) {
      failed = true;
      console.warn('PlanMark: spell check could not start', err);
      return Promise.reject(err);
    }
    worker.onmessage = ({ data: m }) => {
      const w = waiting.get(m.id);
      if (!w) return;
      waiting.delete(m.id);
      if (m.error) w.reject(new Error(m.error)); else w.resolve(m.result);
    };
    worker.onerror = (e) => {
      failed = true;
      console.warn('PlanMark: spell check stopped', e.message || e);
      for (const w of waiting.values()) w.reject(new Error('spell check stopped'));
      waiting.clear();
    };
    const first = nextId++;
    waiting.set(first, { resolve() {}, reject() {} });
    worker.postMessage({ id: first, op: 'init', words: ownWords });
  }
  return new Promise((resolve, reject) => {
    const id = nextId++;
    waiting.set(id, { resolve, reject });
    worker.postMessage({ id, op, ...data });
  });
}

// The user's own words (from settings). Starts the dictionary loading in the background.
export function setOwnWords(words) {
  ownWords = [...words];
  if (worker) for (const w of ownWords) call('add', { word: w }).catch(() => {});
  else call('check', { words: [] }).catch(() => {});
}

// Whether `word` is known to be misspelled (false while it hasn't been looked up yet).
export const isMisspelled = (word) => verdicts.get(word) === false && !ignored.has(word);
// Whether every word has been looked up.
export const allKnown = (words) => words.every((w) => verdicts.has(w));

// Looks up the words not looked up yet. Resolves once they're known (quietly does nothing if the
// dictionary couldn't load).
export async function lookUp(words) {
  const todo = [...new Set(words)].filter((w) => !verdicts.has(w));
  if (!todo.length) return;
  try {
    const bad = new Set(await call('check', { words: todo }));
    for (const w of todo) verdicts.set(w, !bad.has(w));
  } catch { /* off: nothing is underlined */ }
}

export async function suggestionsFor(word) {
  try { return await call('suggest', { word }); } catch { return []; }
}

export function addWord(word) {
  verdicts.clear(); // (its other spellings, Zorbix and ZORBIX: looked up again)
  call('add', { word }).catch(() => {});
}
export function removeWord(word) {
  verdicts.clear(); // (its other spellings: looked up again)
  call('remove', { word }).catch(() => {});
}
export function ignoreWord(word) { ignored.add(word); }

export const spellAvailable = () => !failed;
