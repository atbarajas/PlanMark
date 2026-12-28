// Spell check's dictionary, loaded and searched away from the page (a worker), so typing never waits
// on it. Messages: { id, op: 'init', words } (the user's own words), 'check' { words } -> the ones not
// known, 'suggest' { word } -> fixes, 'add' / 'remove' { word }. Answers { id, result } or { id, error }.
import nspell from '../vendor/nspell.esm.min.js';
import { makeChecker } from './spellcore.js';

let checker = null;
const loading = (async () => {
  const read = async (f) => {
    const r = await fetch(new URL(`../vendor/dict/${f}`, import.meta.url));
    if (!r.ok) throw new Error(`couldn't read the dictionary (${f})`);
    return r.text();
  };
  const [aff, dic] = await Promise.all([read('en_US.aff'), read('en_US.dic')]);
  checker = makeChecker(nspell(aff, dic));
})();

self.onmessage = async ({ data }) => {
  const { id, op } = data;
  try {
    await loading;
    let result = null;
    if (op === 'init') for (const w of data.words || []) checker.add(w);
    else if (op === 'check') result = (data.words || []).filter((w) => !checker.ok(w));
    else if (op === 'suggest') result = checker.suggest(data.word);
    else if (op === 'add') checker.add(data.word);
    else if (op === 'remove') checker.remove(data.word);
    self.postMessage({ id, result });
  } catch (err) {
    self.postMessage({ id, error: String(err?.message || err) });
  }
};
