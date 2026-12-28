// AutoCAD line type files (.lin), brought into PlanMark as line types (Line types… dialog).
//
// A .lin file is plain text. Each line type is two lines:
//   *GAS_LINE,Gas line ----GAS----GAS----
//   A,.5,-.2,["GAS",STANDARD,S=.1,R=0.0,X=-0.1,Y=-.05],-.25
// The first gives its name (and a description); the second its pattern: a number above 0 is a dash
// that long, below 0 a space, 0 a dot; ["text",style,S=size,…] puts letters in the line and
// [SHAPE,file.shx,S=size,…] a symbol from a compiled AutoCAD shape file. Lines starting ;; are notes.
//
// Lengths are drawing units at a line type scale of 1: inches in AutoCAD's acad.lin, millimetres in
// acadiso.lin. PlanMark takes them as that size on paper (a file whose lengths run past 3 is taken
// as millimetres). Letters and symbols take the spaces around them, as AutoCAD leaves room for them.
// The shapes in AutoCAD's own ltypeshp.shx (the ones its standard line types use) are drawn as the
// nearest PlanMark piece; a shape from another .shx file can't be read (they're compiled), so it's
// left as a space and listed.
import { textWidth } from './fonts.js';

const PT_PER_IN = 72;
const PT_PER_MM = 72 / 25.4;
const LT_PAD = 2; // shapes.js: space either side of letters
const hash = (str) => { let h = 0x811c9dc5; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(36); };
const r2 = (n) => Math.round(n * 100) / 100;

// The pattern's parts, split at commas outside [ ] and " ".
function splitParts(s) {
  const out = [];
  let cur = '';
  let depth = 0;
  let q = false;
  for (const ch of s) {
    if (ch === '"') q = !q;
    else if (!q && ch === '[') depth++;
    else if (!q && ch === ']') depth = Math.max(0, depth - 1);
    if (ch === ',' && !q && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
// A [ … ] part: { text } or { shape, file }, with its settings (S size, X Y shift, R/A turn).
function complexPart(p) {
  const inner = p.replace(/^\[|\]$/g, '');
  const bits = splitParts(inner);
  const head = bits[0] || '';
  const set = {};
  for (const b of bits.slice(2)) { const m = /^([a-z])\s*=\s*([-+]?[\d.]+)/i.exec(b); if (m) set[m[1].toUpperCase()] = +m[2]; }
  const size = Number.isFinite(set.S) && set.S > 0 ? set.S : null;
  if (/^".*"$/.test(head)) return { text: head.slice(1, -1), size };
  return { shape: head.toUpperCase(), file: (bits[1] || '').trim(), size };
}

// A circle (or square) as a PlanMark symbol, centred on the line, r points across.
const K = 0.5523;
const circle = (r) => ({ k: 'vector', left: r, right: r, scale: 1, fill: false, path: [['M', r, 0], ['C', r, K * r, K * r, r, 0, r], ['C', -K * r, r, -r, K * r, -r, 0], ['C', -r, -K * r, -K * r, -r, 0, -r], ['C', K * r, -r, r, -K * r, r, 0]] });
const square = (r) => ({ k: 'vector', left: r, right: r, scale: 1, fill: false, path: [['M', -r, -r], ['L', r, -r], ['L', r, r], ['L', -r, r], ['L', -r, -r]] });
// The shapes of AutoCAD's ltypeshp.shx, as PlanMark pieces. len: the room the shape has on the line.
const SHAPES = {
  TRACK1: (s) => ({ k: 'tick', size: r2(s * 0.5), side: 'both' }),
  ZIG: (s, len) => ({ k: 'zigzag', len: r2(Math.max(len, s * 2)), size: r2(s * 0.5) }),
  CIRC1: (s) => circle(r2(s)),
  BOX: (s) => square(r2(s)),
};

function width(e) {
  switch (e.k) {
    case 'text': { let w; try { w = textWidth(e.s, e.size); } catch { w = NaN; } return (Number.isFinite(w) ? w : e.s.length * e.size * 0.6) + 2 * (e.pad ?? LT_PAD); }
    case 'tick': return 0;
    case 'zigzag': return e.len;
    case 'vector': return e.left + e.right;
    case 'dot': return e.size + 2;
    default: return 0;
  }
}

// One pattern as PlanMark pieces. u: points per drawing unit. missing: shape names left out.
function patternEls(parts, u, missing) {
  // First: each part as a length (dash +, space -) or a piece.
  const toks = [];
  for (const p of parts) {
    if (p.startsWith('[')) {
      const c = complexPart(p);
      const s = (c.size ?? 0.1) * u;
      if ('text' in c) { if (c.text) toks.push({ e: { k: 'text', s: c.text, size: r2(s / 0.72) } }); continue; }
      const make = /ltypeshp/i.test(c.file) || !c.file ? SHAPES[c.shape] : null;
      if (make) toks.push({ e: make(s, 0), shape: c.shape, s });
      else { missing.add(c.shape || '?'); toks.push({ e: null }); }
      continue;
    }
    const n = parseFloat(p);
    if (!Number.isFinite(n)) continue;
    if (n === 0) toks.push({ e: { k: 'dot', size: 1.5 } });
    else toks.push({ len: n * u });
  }
  // Then each piece takes the spaces beside it (half of a space it shares with another piece), as
  // AutoCAD draws letters and symbols in the space left for them.
  const isPiece = (t) => !!t && t.len === undefined;
  const pieceSides = (j) => (isPiece(toks[j - 1]) ? 1 : 0) + (isPiece(toks[j + 1]) ? 1 : 0);
  const share = (j) => { const g = toks[j]; return g && g.len < 0 ? -g.len / pieceSides(j) : 0; };
  const els = [];
  toks.forEach((t, i) => {
    if (!isPiece(t)) {
      if (t.len > 0) els.push({ k: 'dash', len: r2(t.len) });
      else if (!pieceSides(i)) els.push({ k: 'gap', len: r2(-t.len) }); // (a space beside a piece is the piece's room)
      return;
    }
    const room = share(i - 1) + share(i + 1);
    let e = t.e;
    if (t.shape === 'ZIG') e = SHAPES.ZIG(t.s, room);
    if (!e) { if (room > 0.01) els.push({ k: 'gap', len: r2(room) }); return; }
    const pad = (room - width(e)) / 2;
    if (pad > 0.01) els.push({ k: 'gap', len: r2(pad) });
    els.push(e);
    if (pad > 0.01) els.push({ k: 'gap', len: r2(pad) });
  });
  return els;
}

// The file as { title, types: [PlanMark line types], skipped: [{ name, why }] }, as parseBlx gives.
export function parseLin(text, fallbackTitle = 'AutoCAD line types') {
  const rows = String(text || '').replace(/^﻿/, '').split(/\r\n|\r|\n/);
  const defs = [];
  let cur = null;
  for (const raw of rows) {
    const row = raw.trim();
    if (!row || row.startsWith(';;')) continue;
    if (row.startsWith('*')) {
      const i = row.indexOf(',');
      cur = { name: (i < 0 ? row.slice(1) : row.slice(1, i)).trim(), desc: i < 0 ? '' : row.slice(i + 1).trim(), pattern: null };
      defs.push(cur);
      continue;
    }
    if (cur && cur.pattern === null && /^a\s*,/i.test(row)) cur.pattern = splitParts(row.replace(/^a\s*,/i, ''));
    else if (cur && cur.pattern && !/^[*;]/.test(row)) cur.pattern.push(...splitParts(row.replace(/^,/, ''))); // (a pattern carried onto the next row)
  }
  if (!defs.length) throw new Error("This isn't an AutoCAD line type file (.lin): it has no line types in it.");
  // Inches or millimetres: millimetre files have lengths well past what an inch file uses.
  const lens = defs.flatMap((d) => (d.pattern || []).filter((p) => !p.startsWith('[')).map((p) => Math.abs(parseFloat(p))).filter(Number.isFinite));
  const metric = /iso|metric|\bmm\b/i.test(fallbackTitle) || Math.max(0, ...lens) > 3;
  const u = metric ? PT_PER_MM : PT_PER_IN;
  const types = [];
  const skipped = [];
  for (const d of defs) {
    const name = d.name.replace(/_/g, ' ').trim();
    if (!name) { skipped.push({ name: '(no name)', why: 'it has no name' }); continue; }
    if (!d.pattern) { skipped.push({ name, why: 'it has no pattern' }); continue; }
    const missing = new Set();
    const els = patternEls(d.pattern, u, missing);
    if (!els.length) { skipped.push({ name, why: 'nothing in it can be drawn' }); continue; }
    if (els.every((e) => e.k === 'gap')) { skipped.push({ name, why: 'it is all spaces' }); continue; }
    if (missing.size) skipped.push({ name, why: `drawn without its ${[...missing].join(', ')} symbol${missing.size > 1 ? 's' : ''} (AutoCAD shape files can't be read)`, partial: true });
    types.push({ id: `lin-${hash(JSON.stringify([d.name, d.pattern, metric]))}`, name, els });
  }
  if (!types.length && !skipped.length) throw new Error('This line type file has no line types in it.');
  return { title: fallbackTitle, types, skipped };
}
