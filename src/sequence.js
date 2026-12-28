// Numbered shapes, the way Bluebeam Revu's sequences work: a Library tool whose number counts up each
// time it's placed (1, 2, 3… or A1, A2…, A, B, C…, I, II, III…).
//
// The tool keeps its numbering as tool.sequence: { id, st, pre, suf, s, i, pg, re }
//   id   the run's id (every markup placed from the tool carries it)
//   st   style: '1' (1, 2, 3), 'A' (A, B, C), 'a' (a, b, c), 'I' (I, II, III) or 'i' (i, ii, iii)
//   pre  text before the number, suf text after it (A-1, 1A…)
//   s    the number it starts at, i how much it goes up by each time
//   pg   true: it starts again on each page (Revu's Reset Sequence Per Page); false: once per document
//   re   true: when one is deleted, the ones after it close up (Revu's "Renumber when markups are deleted")
//   rid  for a tool from a Revu .btx, Revu's own id of the sequence (kept for export; id is PlanMark's own)
// A markup placed from it carries the same, plus n, its own number, as it.seq. Its text (a text box's
// own, or a numbered symbol's text parts) is the number with its prefix and suffix. So a markup keeps
// its numbering even without the tool (on another computer, or once the tool is gone).

export const SEQ_STYLES = [['1', '1, 2, 3'], ['A', 'A, B, C'], ['a', 'a, b, c'], ['I', 'I, II, III'], ['i', 'i, ii, iii']];
const STYLE_SET = new Set(SEQ_STYLES.map(([k]) => k));

// A sequence's settings, cleaned up (anything missing or odd given its usual value).
export function seqDef(d = {}) {
  // (left empty or missing: its usual value, not 0)
  const int = (v, dflt, min) => { if (v == null || String(v).trim() === '') return dflt; const n = Math.round(+v); return Number.isFinite(n) && n >= min ? n : dflt; };
  return {
    id: String(d.id || `seq-${Math.random().toString(36).slice(2, 10)}`),
    st: STYLE_SET.has(d.st) ? d.st : '1',
    pre: String(d.pre ?? '').slice(0, 20),
    suf: String(d.suf ?? '').slice(0, 20),
    s: int(d.s, 1, 0),
    i: int(d.i, 1, 1),
    pg: !!d.pg,
    re: d.re !== false,
    ...(d.rid ? { rid: String(d.rid) } : {}), // (the run's id in Revu, for a tool from a .btx: written back on export)
  };
}

const ROMAN = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
// The number n written in a style. (Letters and Roman numerals start at 1: a 0 is written as 0.)
export function seqValue(n, st = '1') {
  n = Math.round(+n || 0);
  if (n < 1 || st === '1') return String(n);
  if (st === 'A' || st === 'a') { // A … Z, then AA, AB… (as columns in a spreadsheet)
    let s = '';
    for (let k = n; k > 0; k = Math.floor((k - 1) / 26)) s = String.fromCharCode(65 + ((k - 1) % 26)) + s;
    return st === 'a' ? s.toLowerCase() : s;
  }
  if (n > 3999) return String(n);
  let s = '';
  let k = n;
  for (const [v, r] of ROMAN) while (k >= v) { s += r; k -= v; }
  return st === 'i' ? s.toLowerCase() : s;
}
// What a numbered markup says: its prefix, number and suffix.
export const seqLabel = (q) => `${q.pre || ''}${seqValue(q.n, q.st)}${q.suf || ''}`;

// The number a label says, read back in a style (null if it isn't one): for text changed in another app.
export function seqParse(label, q) {
  let t = String(label ?? '').trim();
  const pre = q.pre || '';
  const suf = q.suf || '';
  if (pre && !t.startsWith(pre)) return null;
  if (suf && !t.endsWith(suf)) return null;
  t = t.slice(pre.length, t.length - suf.length).trim();
  if (/^\d+$/.test(t)) return +t;
  if (q.st === 'A' || q.st === 'a') {
    if (!/^[a-z]+$/i.test(t) || (q.st === 'A' ? t !== t.toUpperCase() : t !== t.toLowerCase())) return null;
    let n = 0;
    for (const ch of t.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
    return n;
  }
  if (q.st === 'I' || q.st === 'i') {
    const up = t.toUpperCase();
    if (!/^[MDCLXVI]+$/.test(up)) return null;
    for (let n = 1; n <= 3999; n++) if (seqValue(n, 'I') === up) return n;
  }
  return null;
}

// The markups that carry text, as main.js and shapes.js know them.
const TEXT_TYPES = new Set(['text', 'callout']);
const isTextPart = (p) => TEXT_TYPES.has(p?.type) || (p?.type === 'cloudplus' && !!p.rect);
// A numbered markup's text that holds the number: a text box's own; for a symbol (a shape with its
// text box, as Revu's numbered shapes are), the text parts marked for it (seqText), or else every
// text part. [] when it has nowhere to put a number.
export function seqTargets(it) {
  if (!it) return [];
  if (isTextPart(it)) return [it];
  if (it.type === 'stamp' && it.kind === 'text') return [it];
  if (it.type !== 'symbol' || !Array.isArray(it.parts)) return [];
  const texts = it.parts.filter(isTextPart);
  const marked = texts.filter((p) => p.seqText);
  return marked.length ? marked : texts;
}
export const canNumber = (it) => seqTargets(it).length > 0;
// Puts a label in as the markup's number (its words' own bold or italic go: it's one run now).
export function setSeqText(it, label) {
  for (const p of seqTargets(it)) { p.text = label; delete p.rich; }
  return it;
}
// The text a numbered markup shows now (its first number-holding part's).
export const seqTextOf = (it) => String(seqTargets(it)[0]?.text ?? '');

// The members of a run (on one page, for a run that starts again on each page), in number order (and
// by their place in the list for the same number).
function members(items, id, page = null) {
  const out = [];
  items.forEach((x, k) => { if (x.seq?.id === id && (page == null || x.page === page)) out.push([x, k]); });
  return out.sort((a, b) => (a[0].seq.n - b[0].seq.n) || (a[0].page - b[0].page) || (a[1] - b[1])).map(([x]) => x);
}
// The number the next one placed gets: one step on from the highest so far (in the document, or on this
// page for a run that starts again on each page), or the start if there are none yet.
export function nextSeqNumber(items, def, page) {
  const d = seqDef(def);
  const list = members(items, d.id, d.pg ? page : null);
  if (!list.length) return d.s;
  return Math.max(...list.map((x) => +x.seq.n || 0)) + d.i;
}
// Gives a markup placed from a tool its number: it.seq and its text. Returns it.
export function numberItem(it, def, items, page = it.page) {
  const d = seqDef(def);
  it.seq = { ...d, n: nextSeqNumber(items, d, page) };
  return setSeqText(it, seqLabel(it.seq));
}
// A tool's markup as it would be placed next (for the Library tile and the .btx: its next number).
export function previewNumbered(item, def, items = [], page = 0) {
  const t = JSON.parse(JSON.stringify(item));
  return numberItem(t, def, items, page);
}

// Numbers a run again from its start, closing gaps and keeping its order (Revu's Renumber): on one page
// (`page`) for a run that starts again on each page, or all of it. A run (or that page of it) with a
// markup that can't be changed (locked: `canChange` says no) is left as it is. Returns how many
// markups changed (their number and text).
export function renumberSeq(items, id, page = null, canChange = () => true) {
  const any = items.find((x) => x.seq?.id === id && canChange(x)) || items.find((x) => x.seq?.id === id); // (its settings: from one that can change)
  if (!any) return 0;
  const pages = !any.seq.pg ? [null] : page != null ? [page] : [...new Set(items.filter((x) => x.seq?.id === id).map((x) => x.page))];
  let changed = 0;
  for (const pg of pages) {
    const list = members(items, id, pg);
    if (list.some((x) => !canChange(x))) continue;
    list.forEach((x, k) => {
      const n = (+x.seq.s || 0) + k * Math.max(1, +x.seq.i || 1);
      const label = seqLabel({ ...x.seq, n });
      if (x.seq.n === n && seqTextOf(x) === label) return;
      x.seq = { ...x.seq, n };
      setSeqText(x, label);
      changed++;
    });
  }
  return changed;
}
// After markups were deleted: the runs that close up on a delete (re) and lost one are numbered again
// (only the page it was on, for a run that starts again on each page). `before`: the markups as they
// were. Returns how many changed.
export function renumberAfterDelete(before, items, canChange = () => true) {
  const now = new Set(items.map((x) => x.id));
  const runs = new Map(); // "id|page" -> [id, page or null]
  for (const x of before) {
    if (x.seq?.re === false || !x.seq?.id || now.has(x.id)) continue;
    const pg = x.seq.pg ? x.page : null;
    runs.set(`${x.seq.id}|${pg}`, [x.seq.id, pg]);
  }
  let changed = 0;
  for (const [id, pg] of runs.values()) changed += renumberSeq(items, id, pg, canChange);
  return changed;
}
// A numbered markup whose text was changed in another app (or typed over): its number follows the text
// when the text is still a number in its style; otherwise the text stays as it is.
export function seqFollowText(it) {
  if (!it?.seq) return false;
  const n = seqParse(seqTextOf(it), it.seq);
  if (n == null || n === it.seq.n) return false;
  it.seq = { ...it.seq, n };
  return true;
}

// ---------- Revu's <Sequence> in a .btx ----------
//
// As Revu 21 writes it: <Enabled>True</Enabled> <Style>Number</Style> <Start>1</Start>
// <Increment>1</Increment> <ResetMode>Document</ResetMode> <Renumber>True</Renumber> <ID>…</ID>.
// Only "Number" has been seen in a real file; other styles are read by their likely words.
export function seqFromRevu(get) {
  const style = String(get('Style') || '');
  const st = /roman/i.test(style) ? (/lower/i.test(style) ? 'i' : 'I') : /letter|alpha|char/i.test(style) ? (/lower/i.test(style) ? 'a' : 'A') : '1';
  return seqDef({
    rid: get('ID') || undefined, // (PlanMark's own id is new: two tools never share a run by sharing Revu's)
    st, pre: get('Prefix') || '', suf: get('Suffix') || '',
    s: get('Start'), i: get('Increment'),
    pg: /page/i.test(get('ResetMode') || ''),
    re: !/false/i.test(get('Renumber') || 'True'),
  });
}
const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// The <Sequence> lines for a tool (indented as Revu writes them). Revu's styles other than numbers aren't
// known by name, so they're written as numbers (Revu then numbers 1, 2, 3); the prefix and suffix as
// <Prefix>/<Suffix>, which Revu ignores if it names them otherwise.
export function seqToRevu(def, revuId) {
  const d = seqDef(def);
  return ['    <Sequence>', '      <Enabled>True</Enabled>', '      <Style>Number</Style>',
    ...(d.pre ? [`      <Prefix>${xmlEsc(d.pre)}</Prefix>`] : []), ...(d.suf ? [`      <Suffix>${xmlEsc(d.suf)}</Suffix>`] : []),
    `      <Start>${d.s}</Start>`, `      <Increment>${d.i}</Increment>`, `      <ResetMode>${d.pg ? 'Page' : 'Document'}</ResetMode>`,
    `      <Renumber>${d.re ? 'True' : 'False'}</Renumber>`, `      <ID>${xmlEsc(revuId)}</ID>`, '    </Sequence>'];
}
