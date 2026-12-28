// Text search over each page's text layer (real PDF text, including invisible OCR text).
// Every text run gets a quad in PDF space, so hits can be highlighted on any rotation.

// [{ s, quad: [bl, br, tr, tl] }] for one PDF.js page.
export async function pageTextItems(pdfPage) {
  const { items } = await pdfPage.getTextContent();
  const out = [];
  for (const it of items) {
    if (!it.str) { if (it.hasEOL && out.length) out[out.length - 1].eol = true; continue; }
    const [a, b, c, d, e, f] = it.transform;
    const sx = Math.hypot(a, b) || 1;
    const sy = Math.hypot(c, d) || 1;
    const u = [a / sx, b / sx];              // reading direction
    const v = [c / sy, d / sy];              // "up"
    const h = it.height || sy;
    const w = it.width || 0;
    const bl = [e - v[0] * h * 0.2, f - v[1] * h * 0.2];
    const q = (along, up) => [bl[0] + u[0] * along + v[0] * up, bl[1] + u[1] * along + v[1] * up];
    out.push({ s: it.str, quad: [q(0, 0), q(w, 0), q(w, h * 1.05), q(0, h * 1.05)], eol: it.hasEOL });
  }
  return out;
}

export const subQuad = (quad, t0, t1) => {
  const [bl, br, tr, tl] = quad;
  const lerp = (p, q, t) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
  return [lerp(bl, br, t0), lerp(bl, br, t1), lerp(tl, tr, t1), lerp(tl, tr, t0)];
};

// Fraction of a run's width taken by its first i characters (Helvetica metrics are close to most
// drawing fonts; much better than assuming equal-width characters).
let measureCtx = null;
export function widthFrac(str, i) {
  if (i <= 0) return 0;
  if (i >= str.length) return 1;
  measureCtx ||= document.createElement('canvas').getContext('2d');
  measureCtx.font = '100px Helvetica, Arial, sans-serif';
  const full = measureCtx.measureText(str).width;
  return full ? measureCtx.measureText(str.slice(0, i)).width / full : i / str.length;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Dashes and hyphens of every kind (en dash, non-breaking hyphen, minus, soft hyphen…) read as "-",
// so "21-2.02F" finds a heading typeset with a non-breaking hyphen. One character for one, so places
// in the text stay put.
const DASHES = /[\u2010-\u2015\u2212\u00ad\ufe58\ufe63\uff0d]/g;
export const plainDashes = (s) => String(s ?? '').replace(DASHES, '-');

// Whether run b carries on right where run a ends, on the same line (a PDF often splits a word or a
// number into runs where the font, size or spacing changes: "21-2.02" + "F"). Those join with no space.
function touching(a, b) {
  if (!a.quad || !b.quad) return false;
  const [bl, br, , tl] = a.quad;
  const h = Math.hypot(tl[0] - bl[0], tl[1] - bl[1]) || 1;
  const [nbl, , , ntl] = b.quad;
  const hb = Math.hypot(ntl[0] - nbl[0], ntl[1] - nbl[1]) || 1;
  if (Math.abs(hb - h) > h * 0.6) return false; // (very different sizes: not one word)
  return Math.hypot(nbl[0] - br[0], nbl[1] - br[1]) < h * 0.18;
}

// The runs joined into one string, remembering where each run starts: a space between runs, except
// where one carries straight on from the last.
function joinRuns(items) {
  let text = '';
  const starts = [];
  items.forEach((it, i) => {
    starts.push(text.length);
    text += plainDashes(it.s);
    const next = items[i + 1];
    text += it.eol || (!/\s$/.test(it.s) && !(next && touching(it, next))) ? ' ' : '';
  });
  return { text, starts };
}

// Quads covering characters [from, to) of the joined text.
function quadsFor(items, starts, from, to) {
  const quads = [];
  items.forEach((it, i) => {
    const s0 = starts[i];
    const s1 = s0 + it.s.length;
    if (s1 <= from || s0 >= to) return;
    const len = it.s.length;
    quads.push(subQuad(it.quad, widthFrac(it.s, Math.max(0, from - s0)), widthFrac(it.s, Math.min(len, to - s0))));
  });
  return quads;
}

// Every match of a global regex over one page's text: [{ m (the match), quads, text (all of it) }].
export function matchItems(items, re) {
  const { text, starts } = joinRuns(items);
  const out = [];
  for (const m of text.matchAll(re)) {
    const quads = quadsFor(items, starts, m.index, m.index + m[0].length);
    if (quads.length) out.push({ m, quads, text });
  }
  return out;
}

// Finds `query` in one page's items. Returns [{ quads, context }].
export function searchItems(items, query, { matchCase = false, wholeWord = false } = {}) {
  const q = plainDashes(query).trim();
  if (!q) return [];
  const pattern = escapeRe(q).replace(/\s+/g, '\\s+');
  const re = new RegExp(wholeWord ? `(?<![\\w])${pattern}(?![\\w])` : pattern, matchCase ? 'g' : 'gi');
  return matchItems(items, re).map(({ m, quads, text }) => {
    const from = m.index;
    const to = from + m[0].length;
    const ctxFrom = Math.max(0, from - 30);
    const ctxTo = Math.min(text.length, to + 30);
    return {
      quads,
      context: { before: `${ctxFrom > 0 ? '…' : ''}${text.slice(ctxFrom, from)}`, match: text.slice(from, to), after: `${text.slice(to, ctxTo)}${ctxTo < text.length ? '…' : ''}` },
    };
  });
}

// A match in a plain string (a markup's text, a form field, a file name, a PDF property): the first
// one, with a little text either side, or null.
export function searchText(str, query, { matchCase = false, wholeWord = false } = {}) {
  const q = plainDashes(query).trim();
  const text = plainDashes(str);
  if (!q || !text) return null;
  const pattern = escapeRe(q).replace(/\s+/g, '\\s+');
  const m = new RegExp(wholeWord ? `(?<![\\w])${pattern}(?![\\w])` : pattern, matchCase ? '' : 'i').exec(text);
  if (!m) return null;
  const from = m.index;
  const to = from + m[0].length;
  const a = Math.max(0, from - 30);
  const b = Math.min(text.length, to + 30);
  return { before: `${a > 0 ? '…' : ''}${text.slice(a, from)}`, match: text.slice(from, to), after: `${text.slice(to, b)}${b < text.length ? '…' : ''}` };
}

// The pattern a search looks for (the same rules as searchItems / searchText), as a global regex.
export function searchRegex(query, { matchCase = false, wholeWord = false } = {}) {
  const q = plainDashes(query).trim();
  if (!q) return null;
  const pattern = escapeRe(q).replace(/\s+/g, '\\s+').replace(/-/g, '[-\\u2010-\\u2015\\u2212\\u00ad\\ufe58\\ufe63\\uff0d]'); // (any dash in the text)
  return new RegExp(wholeWord ? `(?<![\\w])${pattern}(?![\\w])` : pattern, matchCase ? 'g' : 'gi');
}

// Find and replace in a plain string: every match of `query` becomes `withText` (taken as it is:
// no $1 or $& codes). Returns { text, n } (n: how many were replaced).
export function findReplaceText(str, query, withText, opts = {}) {
  const re = searchRegex(query, opts);
  const text = String(str ?? '');
  if (!re || !text) return { text, n: 0 };
  let n = 0;
  const out = text.replace(re, () => { n++; return String(withText ?? ''); });
  return { text: out, n };
}

// The same over styled runs ({ t, ... }, a text box's bold / italic words): the new words take the
// look of the letter where the match starts. Returns { runs, n }.
export function findReplaceRuns(runs, query, withText, opts = {}) {
  runs = (runs || []).filter((r) => r && typeof r.t === 'string');
  const re = searchRegex(query, opts);
  const text = runs.map((r) => r.t).join('');
  if (!re || !text) return { runs, n: 0 };
  const at = []; // the run of each letter
  runs.forEach((r, k) => { for (let i = 0; i < r.t.length; i++) at.push(k); });
  const out = [];
  const put = (t, k) => { if (!t) return; const last = out[out.length - 1]; if (last && last.k === k) last.t += t; else out.push({ ...runs[k], t, k }); };
  let pos = 0;
  let n = 0;
  for (const m of text.matchAll(re)) {
    for (let i = pos; i < m.index; i++) put(text[i], at[i]);
    put(String(withText ?? ''), at[m.index]);
    pos = m.index + m[0].length;
    n++;
  }
  for (let i = pos; i < text.length; i++) put(text[i], at[i]);
  return { runs: out.map(({ k, ...r }) => r), n };
}
