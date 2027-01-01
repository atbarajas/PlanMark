// Excel link: a takeoff workbook that stays tied to its PDF, both ways.
//
// PlanMark writes the measurements into an .xlsx (a "Takeoff" sheet, one row per markup, and a
// "Totals" sheet that adds them up with live formulas). Some columns are the person's to change in
// Excel (Subject, Label, Depth, Layer, Status, Assigned to, Comment and their own markup columns);
// when the workbook is saved in Excel, PlanMark reads it and puts those changes on the markups.
// When the markups change in PlanMark, the workbook is written again, keeping everything that isn't
// PlanMark's: other sheets, columns to the right of PlanMark's, formatting, filters, row order (a
// sort done in Excel stays: each markup keeps its row, new ones go at the end).
//
// A hidden sheet ("PlanMark link") keeps what PlanMark last wrote in the editable columns, so a
// change made in Excel can be told from a value that's just not been updated yet.
//
// Only the parts of the workbook that are PlanMark's are rewritten: its three sheets' cells
// (sheetData), the styles it needs (added to the workbook's own), and the calculation chain (dropped,
// so Excel works the formulas out again on opening). Everything else is copied as it was.

import { unzip, zipStore, makeXlsx, colName } from './xlsx.js';

const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
export const TAKEOFF = 'Takeoff';
export const TOTALS = 'Totals';
export const LINK = 'PlanMark link';
const HEAD_ROW = 2; // (0-based) the column headings; the markups start on the row after
const FIRST = HEAD_ROW + 1;
const LINK_VERSION = 1;

// PlanMark's own columns, always first and always in this order (Totals' formulas point at D, F, G).
// type: how a value is compared and written. edit: can be changed in Excel.
export const FIXED_COLUMNS = [
  { k: 'id', n: 'ID', type: 'text' },
  { k: 'page', n: 'Page', type: 'text' },
  { k: 'type', n: 'Type', type: 'text' },
  { k: 'subject', n: 'Subject', type: 'text', edit: true },
  { k: 'label', n: 'Label', type: 'text', edit: true },
  { k: 'qty', n: 'Quantity', type: 'number' },
  { k: 'unit', n: 'Unit', type: 'text' },
  { k: 'perim', n: 'Perimeter', type: 'number' },
  { k: 'perimUnit', n: 'Perimeter unit', type: 'text' },
  { k: 'depth', n: 'Depth', type: 'text', edit: true },
  { k: 'layer', n: 'Layer', type: 'text', edit: true },
  { k: 'status', n: 'Status', type: 'text', edit: true },
  { k: 'assignee', n: 'Assigned to', type: 'text', edit: true },
  { k: 'comment', n: 'Comment', type: 'text', edit: true },
];
const WIDTHS = { id: 12, page: 8, type: 12, subject: 24, label: 20, qty: 12, unit: 7, perim: 11, perimUnit: 9, depth: 9, layer: 14, status: 12, assignee: 14, comment: 40 };

// ---- values ----

// Excel's day count to yyyy-mm-dd (1900 system, or 1904 for a workbook set to it, as older Mac
// Excel ones are). The time of day is dropped, not rounded into the next day.
function serialDate(n, d1904 = false) {
  const d = new Date((d1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30)) + Math.floor(n) * 86400000);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
}

// A cell's value the way two of them are compared: what's typed in Excel and what PlanMark wrote
// can differ in form (12.50 / 12.5, TRUE / Yes, a date Excel turned into a day count).
export function norm(type, v, d1904 = false) {
  if (v == null) return '';
  let s = String(v).replace(/\r\n?/g, '\n').trim();
  if (s === '') return '';
  if (type === 'number' || type === 'formula') {
    const n = Number(s.replace(/,/g, ''));
    return Number.isFinite(n) ? String(+n.toPrecision(12)) : s;
  }
  if (type === 'yesno') return /^(yes|y|true|1|x|✓|✔)$/i.test(s) ? 'Yes' : '';
  if (type === 'date') {
    if (/^\d+(\.\d+)?$/.test(s)) return +s > 60 ? serialDate(+s, d1904) : s;
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
    if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
    // (a date written out, 12/10/2026 or Dec 10 2026: read as a local date)
    const t = /[a-z/]/i.test(s) ? Date.parse(s) : NaN;
    if (Number.isFinite(t)) { const d = new Date(t); s = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
    return s;
  }
  return s;
}

// ---- reading a workbook ----

const parseXml = (bytes) => {
  const d = new DOMParser().parseFromString(new TextDecoder().decode(bytes), 'application/xml');
  if (d.getElementsByTagName('parsererror').length) throw new Error('The workbook is damaged, so PlanMark couldn\'t read it.');
  return d;
};
const kids = (el, name) => [...el.childNodes].filter((n) => n.nodeType === 1 && n.localName === name);
const kid = (el, name) => kids(el, name)[0] || null;

// Every entry of the zip, unpacked: Map(name → bytes), in the zip's order.
async function unpack(bytes) {
  const z = unzip(bytes);
  const files = new Map();
  for (const name of z.names) {
    const b = await z.get(name);
    if (!b) throw new Error('The workbook is stored in a way PlanMark can\'t update.');
    files.set(name, b);
  }
  return files;
}

// The workbook's sheets by name: [{ name, path, el (its <sheet> in workbook.xml) }].
function sheetsOf(files) {
  if (!files.has('xl/workbook.xml')) throw new Error('This isn\'t an Excel workbook (.xlsx).');
  const wb = parseXml(files.get('xl/workbook.xml'));
  const relsBytes = files.get('xl/_rels/workbook.xml.rels');
  const rels = relsBytes ? parseXml(relsBytes) : null;
  const target = new Map();
  for (const r of rels ? [...rels.getElementsByTagName('Relationship')] : []) target.set(r.getAttribute('Id'), r.getAttribute('Target') || '');
  const sheetsEl = wb.getElementsByTagNameNS(NS, 'sheets')[0];
  const list = sheetsEl ? kids(sheetsEl, 'sheet') : [];
  return {
    wb,
    rels,
    sheets: list.map((el) => {
      const t = target.get(el.getAttributeNS(REL_NS, 'id') || el.getAttribute('r:id')) || '';
      const path = t.startsWith('/') ? t.slice(1) : `xl/${t}`.replace(/\/[^/]+\/\.\.\//g, '/');
      return { name: el.getAttribute('name') || '', path, el };
    }),
  };
}

// The workbook counts dates from 1904 (Excel's "Use 1904 date system").
const is1904 = (wb) => /^(1|true)$/i.test(wb.getElementsByTagNameNS(NS, 'workbookPr')[0]?.getAttribute('date1904') || '');

function sharedStrings(files) {
  const b = files.get('xl/sharedStrings.xml');
  if (!b) return [];
  return [...parseXml(b).getElementsByTagNameNS(NS, 'si')].map((si) => [...si.getElementsByTagNameNS(NS, 't')].map((t) => t.textContent).join(''));
}

const colIndex = (ref) => {
  const m = /^([A-Z]{1,3})\d+$/i.exec(ref || '');
  return m ? [...m[1].toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1 : -1;
};

// A sheet's rows: Map(row index → { el, cells: Map(col index → <c>) }).
function sheetRows(doc) {
  const data = doc.getElementsByTagNameNS(NS, 'sheetData')[0];
  const rows = new Map();
  let next = 0;
  for (const row of data ? kids(data, 'row') : []) {
    const ra = row.getAttribute('r');
    const r = ra && /^\d+$/.test(ra) ? +ra - 1 : next;
    next = r + 1;
    const cells = new Map();
    let nc = 0;
    for (const c of kids(row, 'c')) {
      const ci = c.getAttribute('r') ? colIndex(c.getAttribute('r')) : nc;
      nc = ci + 1;
      if (ci >= 0) cells.set(ci, c);
    }
    rows.set(r, { el: row, cells });
  }
  return rows;
}

function cellText(c, strings) {
  if (!c) return '';
  const t = c.getAttribute('t');
  if (t === 'inlineStr') return [...c.getElementsByTagNameNS(NS, 't')].map((x) => x.textContent).join('');
  const v = kid(c, 'v')?.textContent ?? '';
  if (t === 's') return strings[+v] ?? '';
  if (t === 'b') return v === '1' ? 'TRUE' : 'FALSE';
  return v;
}

// The link sheet: { pdf, layout: [{ k, n } | null…], base: Map(id → { k: value }) }.
function readLinkSheet(rows, strings) {
  const at = (r, c) => cellText(rows.get(r)?.cells.get(c), strings);
  const out = { pdf: '', layout: null, base: new Map(), version: 0, totals: {} };
  for (const [r] of [...rows].sort((a, b) => a[0] - b[0])) {
    const key = at(r, 0);
    const val = at(r, 1);
    if (key === 'pdf') out.pdf = val;
    else if (key === 'version') out.version = +val || 0;
    else if (key === 'layout') { try { out.layout = JSON.parse(val); } catch { out.layout = null; } }
    else if (key === 'totals') { try { const o = JSON.parse(val); if (o && typeof o === 'object') out.totals = o; } catch { /* rows found again by their subject and unit */ } }
    else if (key === 'base') { try { const o = JSON.parse(val); if (o && typeof o.id === 'string') out.base.set(o.id, o.v || {}); } catch { /* a damaged row: that markup's edits aren't told apart */ } }
  }
  return out;
}

// What a linked workbook holds: the Takeoff rows by ID ({ k: text }, by the headings PlanMark
// wrote), what PlanMark last wrote, and its column layout. problem: why it can't be used, else null.
export async function readLinked(bytes) {
  let files;
  try { files = await unpack(bytes); } catch (err) { return { problem: err.message || String(err) }; }
  let book;
  try { book = sheetsOf(files); } catch (err) { return { problem: err.message || String(err) }; }
  const strings = sharedStrings(files);
  const find = (name) => book.sheets.find((s) => s.name === name);
  const linkSh = find(LINK);
  if (!linkSh || !files.has(linkSh.path)) return { problem: 'This workbook wasn\'t made by PlanMark\'s Excel link (its hidden "PlanMark link" sheet is missing).' };
  const link = readLinkSheet(sheetRows(parseXml(files.get(linkSh.path))), strings);
  if (!Array.isArray(link.layout)) return { problem: 'The workbook\'s hidden "PlanMark link" sheet was changed, so PlanMark can\'t tell your edits from its own.' };
  const tk = find(TAKEOFF);
  if (!tk || !files.has(tk.path)) return { problem: `The workbook has no "${TAKEOFF}" sheet any more (renamed or deleted in Excel?). Name it ${TAKEOFF} again, or link a new workbook.` };
  const rows = sheetRows(parseXml(files.get(tk.path)));
  // Columns found by their headings, so reading works even if columns were moved in Excel.
  const head = rows.get(HEAD_ROW);
  const byName = new Map();
  for (const [ci, c] of head?.cells || []) {
    const n = cellText(c, strings).trim().toLowerCase();
    if (n && !byName.has(n)) byName.set(n, ci);
  }
  const where = new Map();
  for (const l of link.layout) if (l && byName.has(String(l.n).trim().toLowerCase())) where.set(l.k, byName.get(String(l.n).trim().toLowerCase()));
  if (!where.has('id')) return { problem: `The "${TAKEOFF}" sheet's ID heading is gone, so PlanMark can't match its rows to markups.` };
  const out = new Map();
  for (const [r, row] of rows) {
    if (r < FIRST) continue;
    const id = cellText(row.cells.get(where.get('id')), strings).trim();
    if (!id || out.has(id)) continue;
    const vals = {};
    for (const [k, ci] of where) vals[k] = cellText(row.cells.get(ci), strings);
    out.set(id, vals);
  }
  return { problem: null, rows: out, base: link.base, layout: link.layout, pdf: link.pdf, d1904: is1904(book.wb) };
}

// The changes made in Excel: [{ id, k, value }] for each editable column whose cell differs from
// what PlanMark last wrote there (value as norm() gives it). columns: PlanMark's columns now
// ({ k, type, edit }).
// taken: { id: { k: value } } already taken from Excel while PlanMark couldn't write the workbook
// (Excel had it open): those count as what PlanMark wrote, so they aren't taken again (over an
// Undo, say) when the workbook is read again before PlanMark has written it.
export function excelEdits(read, columns, taken = {}) {
  const out = [];
  if (!read || read.problem) return out;
  for (const [id, vals] of read.rows) {
    const b0 = read.base.get(id);
    if (!b0) continue; // a row PlanMark never wrote (or a markup deleted here): nothing to compare
    const base = { ...b0, ...(taken[id] || {}) };
    for (const c of columns) {
      if (!c.edit || !(c.k in vals) || !(c.k in base)) continue;
      const v = norm(c.type, vals[c.k], read.d1904);
      if (v !== norm(c.type, base[c.k])) out.push({ id, k: c.k, value: v });
    }
  }
  return out;
}

// ---- styles PlanMark's cells need, found in (or added to) the workbook's own ----

const LOOKS = {
  t: { b: true, sz: '14' },
  note: { i: true, color: 'FF5C6B7A' },
  h: { b: true, fill: 'FFE8EEF6', bottom: 'thin' },
  hEdit: { b: true, fill: 'FFFFE8A3', bottom: 'thin' },
  qty: { fmt: '#,##0.##' },
  qtyB: { fmt: '#,##0.##', b: true },
  edit: { fill: 'FFFFF8DC' },
  gone: { i: true, color: 'FF8A99AD' },
};

function styleFinder(doc) {
  const ss = doc.documentElement;
  const sect = (name, before) => {
    let el = kid(ss, name);
    if (!el) {
      el = doc.createElementNS(NS, name);
      const after = before.map((b) => kid(ss, b)).find(Boolean);
      ss.insertBefore(el, after || null);
    }
    return el;
  };
  const ORDER = ['numFmts', 'fonts', 'fills', 'borders', 'cellStyleXfs', 'cellXfs', 'cellStyles', 'dxfs', 'tableStyles', 'colors', 'extLst'];
  const later = (name) => ORDER.slice(ORDER.indexOf(name) + 1);
  const fonts = sect('fonts', later('fonts'));
  const fills = sect('fills', later('fills'));
  const borders = sect('borders', later('borders'));
  const xfs = sect('cellXfs', later('cellXfs'));
  if (!kids(fonts, 'font').length) fonts.appendChild(doc.createElementNS(NS, 'font'));
  // (fills 0 and 1 are reserved by Excel: none and gray125)
  while (kids(fills, 'fill').length < 2) {
    const f = doc.createElementNS(NS, 'fill');
    const p = doc.createElementNS(NS, 'patternFill');
    p.setAttribute('patternType', kids(fills, 'fill').length ? 'gray125' : 'none');
    f.appendChild(p);
    fills.appendChild(f);
  }
  if (!kids(borders, 'border').length) borders.appendChild(doc.createElementNS(NS, 'border'));
  if (!kids(xfs, 'xf').length) { const x = doc.createElementNS(NS, 'xf'); ['numFmtId', 'fontId', 'fillId', 'borderId', 'xfId'].forEach((a) => x.setAttribute(a, '0')); xfs.appendChild(x); }
  const fmtCode = new Map([[0, 'General']]);
  for (const f of kids(kid(ss, 'numFmts') || doc.createElement('x'), 'numFmt')) fmtCode.set(+f.getAttribute('numFmtId'), f.getAttribute('formatCode'));
  const fontSig = (f) => (f ? `${kid(f, 'b') ? 'b' : ''}${kid(f, 'i') ? 'i' : ''}|${kid(f, 'sz')?.getAttribute('val') || ''}|${kid(f, 'color')?.getAttribute('rgb') || ''}` : '');
  const fillSig = (f) => { const p = f && kid(f, 'patternFill'); return p && p.getAttribute('patternType') === 'solid' ? kid(p, 'fgColor')?.getAttribute('rgb') || '' : ''; };
  const borderSig = (b) => (b && kid(b, 'bottom')?.getAttribute('style')) || '';
  const sigOf = (x) => {
    const n = (a) => +(x.getAttribute(a) || 0);
    const fl = kids(fills, 'fill')[n('fillId')];
    return [fmtCode.get(n('numFmtId')) ?? `#${n('numFmtId')}`, fontSig(kids(fonts, 'font')[n('fontId')]), fillSig(fl), borderSig(kids(borders, 'border')[n('borderId')])].join('~');
  };
  const want = (L) => [L.fmt || 'General', `${L.b ? 'b' : ''}${L.i ? 'i' : ''}|${L.sz || ''}|${L.color || ''}`, L.fill || '', L.bottom || ''];
  const found = new Map();
  const count = (el, name) => el.setAttribute('count', String(kids(el, name).length));
  return (name) => {
    if (found.has(name)) return found.get(name);
    const L = LOOKS[name];
    const target = want(L);
    // A font matching the look: only bold/italic/size/color are compared, so the workbook's own
    // font (Calibri, Aptos…) is used where the look doesn't care.
    const base = sigOf(kids(xfs, 'xf')[0]).split('~')[1].split('|');
    const fontWant = `${L.b ? 'b' : ''}${L.i ? 'i' : ''}|${L.sz || base[1]}|${L.color || ''}`;
    target[1] = fontWant;
    const all = kids(xfs, 'xf');
    let idx = all.findIndex((x) => sigOf(x) === target.join('~'));
    if (idx < 0) {
      const x = doc.createElementNS(NS, 'xf');
      // number format
      let fmtId = 0;
      if (L.fmt) {
        fmtId = [...fmtCode].find(([, c]) => c === L.fmt)?.[0] ?? -1;
        if (fmtId < 0) {
          const nf = sect('numFmts', later('numFmts'));
          fmtId = Math.max(163, ...[...fmtCode.keys()]) + 1;
          const e = doc.createElementNS(NS, 'numFmt');
          e.setAttribute('numFmtId', String(fmtId));
          e.setAttribute('formatCode', L.fmt);
          nf.appendChild(e);
          count(nf, 'numFmt');
          fmtCode.set(fmtId, L.fmt);
        }
      }
      // font: the workbook's first font, with the look's changes
      let fontId = kids(fonts, 'font').findIndex((f) => fontSig(f) === fontWant);
      if (fontId < 0) {
        const f = kids(fonts, 'font')[0].cloneNode(true);
        for (const t of ['b', 'i', 'color']) kids(f, t).forEach((e) => e.remove());
        const add = (tag, attrs) => { const e = doc.createElementNS(NS, tag); Object.entries(attrs).forEach(([a, v]) => e.setAttribute(a, v)); f.insertBefore(e, f.firstChild); return e; };
        if (L.color) { const e = doc.createElementNS(NS, 'color'); e.setAttribute('rgb', L.color); const sz = kid(f, 'sz'); f.insertBefore(e, sz ? sz.nextSibling : null); }
        if (L.sz) { const sz = kid(f, 'sz') || add('sz', {}); sz.setAttribute('val', L.sz); }
        if (L.i) add('i', {});
        if (L.b) add('b', {});
        fonts.appendChild(f);
        count(fonts, 'font');
        fontId = kids(fonts, 'font').length - 1;
      }
      let fillId = 0;
      if (L.fill) {
        fillId = kids(fills, 'fill').findIndex((f) => fillSig(f) === L.fill);
        if (fillId < 0) {
          const f = doc.createElementNS(NS, 'fill');
          const p = doc.createElementNS(NS, 'patternFill');
          p.setAttribute('patternType', 'solid');
          const fg = doc.createElementNS(NS, 'fgColor'); fg.setAttribute('rgb', L.fill);
          const bg = doc.createElementNS(NS, 'bgColor'); bg.setAttribute('indexed', '64');
          p.append(fg, bg);
          f.appendChild(p);
          fills.appendChild(f);
          count(fills, 'fill');
          fillId = kids(fills, 'fill').length - 1;
        }
      }
      let borderId = 0;
      if (L.bottom) {
        borderId = kids(borders, 'border').findIndex((b) => borderSig(b) === L.bottom && !['left', 'right', 'top'].some((s) => kid(b, s)?.getAttribute('style')));
        if (borderId < 0) {
          const b = doc.createElementNS(NS, 'border');
          for (const s of ['left', 'right', 'top', 'bottom', 'diagonal']) {
            const e = doc.createElementNS(NS, s);
            if (s === 'bottom') { e.setAttribute('style', L.bottom); const c = doc.createElementNS(NS, 'color'); c.setAttribute('rgb', 'FF8A99AD'); e.appendChild(c); }
            b.appendChild(e);
          }
          borders.appendChild(b);
          count(borders, 'border');
          borderId = kids(borders, 'border').length - 1;
        }
      }
      x.setAttribute('numFmtId', String(fmtId));
      x.setAttribute('fontId', String(fontId));
      x.setAttribute('fillId', String(fillId));
      x.setAttribute('borderId', String(borderId));
      x.setAttribute('xfId', '0');
      if (fmtId) x.setAttribute('applyNumberFormat', '1');
      x.setAttribute('applyFont', '1');
      if (fillId) x.setAttribute('applyFill', '1');
      if (borderId) x.setAttribute('applyBorder', '1');
      xfs.appendChild(x);
      count(xfs, 'xf');
      idx = kids(xfs, 'xf').length - 1;
    }
    found.set(name, idx);
    return idx;
  };
}

// ---- writing ----

// Puts rows into a sheet's XML, keeping every cell that isn't PlanMark's. put: Map(row index →
// Map(col index → cell spec)); a spec is { v, f, s } (s: a LOOKS name), or null to empty that
// cell. Cells PlanMark owns but doesn't name in put are left as they are.
function writeCells(doc, put, style) {
  const data = doc.getElementsByTagNameNS(NS, 'sheetData')[0] || doc.documentElement.appendChild(doc.createElementNS(NS, 'sheetData'));
  const rows = sheetRows(doc);
  for (const [r, cells] of put) {
    let row = rows.get(r);
    if (!row) {
      const el = doc.createElementNS(NS, 'row');
      row = { el, cells: new Map() };
      rows.set(r, row);
    }
    for (const [ci, spec] of cells) {
      const old = row.cells.get(ci);
      if (spec == null || ((spec.v == null || spec.v === '') && !spec.f && !spec.s)) {
        // emptied: a cell the person formatted keeps its look
        if (old) {
          if (old.getAttribute('s')) { [...old.childNodes].forEach((n) => n.remove()); old.removeAttribute('t'); row.cells.set(ci, old); } else row.cells.delete(ci);
        }
        continue;
      }
      const c = doc.createElementNS(NS, 'c');
      c.setAttribute('r', ''); // (first, as Excel writes it: set below)
      // A cell the person formatted (money, color…) keeps their look; a new one gets PlanMark's.
      const s = old?.getAttribute('s') && !spec.force ? old.getAttribute('s') : spec.s ? String(style(spec.s)) : null;
      if (s && s !== '0') c.setAttribute('s', s);
      if (spec.f) {
        const f = doc.createElementNS(NS, 'f');
        f.textContent = spec.f;
        c.appendChild(f);
      } else if (typeof spec.v === 'number' && Number.isFinite(spec.v)) {
        const v = doc.createElementNS(NS, 'v');
        v.textContent = String(spec.v);
        c.appendChild(v);
      } else if (spec.v != null && spec.v !== '') {
        c.setAttribute('t', 'inlineStr');
        const is = doc.createElementNS(NS, 'is');
        const t = doc.createElementNS(NS, 't');
        t.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
        t.textContent = String(spec.v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
        is.appendChild(t);
        c.appendChild(is);
      }
      row.cells.set(ci, c);
    }
  }
  // Rows rebuilt in order, each with its cells in column order and their references.
  [...data.childNodes].forEach((n) => n.remove());
  for (const r of [...rows.keys()].sort((a, b) => a - b)) {
    const row = rows.get(r);
    if (!row.cells.size && ![...row.el.attributes].some((a) => !['r', 'spans'].includes(a.name))) continue;
    row.el.setAttribute('r', String(r + 1));
    row.el.removeAttribute('spans');
    [...row.el.childNodes].forEach((n) => n.remove());
    for (const ci of [...row.cells.keys()].sort((a, b) => a - b)) {
      const c = row.cells.get(ci);
      c.setAttribute('r', `${colName(ci)}${r + 1}`);
      row.el.appendChild(c);
    }
    data.appendChild(row.el);
  }
  // (the used range is worked out again by Excel)
  for (const d of doc.getElementsByTagNameNS(NS, 'dimension')) d.remove();
}

function setWidths(doc, widths) {
  if (doc.getElementsByTagNameNS(NS, 'cols').length) return; // the person's widths stay
  const ws = doc.documentElement;
  const cols = doc.createElementNS(NS, 'cols');
  widths.forEach((w, i) => {
    if (!w) return;
    const c = doc.createElementNS(NS, 'col');
    c.setAttribute('min', String(i + 1)); c.setAttribute('max', String(i + 1));
    c.setAttribute('width', String(w)); c.setAttribute('customWidth', '1');
    cols.appendChild(c);
  });
  ws.insertBefore(cols, doc.getElementsByTagNameNS(NS, 'sheetData')[0]);
}

const xml = (doc) => {
  const s = new XMLSerializer().serializeToString(doc);
  return new TextEncoder().encode(s.startsWith('<?xml') ? s : `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${s}`);
};

// The workbook with PlanMark's takeoff in it. old: the linked workbook as it is now (null: a new
// one). data: { pdf (the PDF's name), columns: [{ k, n, type, edit }] (fixed first, then the
// markup columns), rows: [{ id, cells: { k: value }, old (on a superseded sheet: not in Totals) }] }.
// Returns { bytes, left: [names of columns left out] } or { problem }.
export async function writeLinked(old, data) {
  const fresh = !old;
  if (fresh) {
    old = makeXlsx([
      { name: TAKEOFF, rows: [], freeze: FIRST },
      { name: TOTALS, rows: [], freeze: FIRST },
      { name: LINK, rows: [] },
    ]);
  }
  let files;
  let book;
  try { files = await unpack(old); book = sheetsOf(files); } catch (err) { return { problem: err.message || String(err) }; }
  const strings = sharedStrings(files);
  const sheet = (name) => book.sheets.find((s) => s.name === name);
  const tk = sheet(TAKEOFF);
  const tt = sheet(TOTALS);
  const lk = sheet(LINK);
  if (!lk || !files.has(lk.path)) return { problem: 'This workbook wasn\'t made by PlanMark\'s Excel link (its hidden "PlanMark link" sheet is missing).' };
  if (!tk || !files.has(tk.path)) return { problem: `The workbook has no "${TAKEOFF}" sheet any more (renamed or deleted in Excel?). Name it ${TAKEOFF} again, or link a new workbook.` };
  const linkDoc = parseXml(files.get(lk.path));
  const link = readLinkSheet(sheetRows(linkDoc), strings);
  const tkDoc = parseXml(files.get(tk.path));
  const tkRows = sheetRows(tkDoc);
  const text = (rows, r, c) => cellText(rows.get(r)?.cells.get(c), strings);

  // Where each of PlanMark's columns goes: where it went last time; a column since removed leaves
  // its place empty (and the person's cells there alone); a new one goes after the rest, unless
  // the person has their own cells there already.
  const prior = fresh ? [] : link.layout;
  if (!Array.isArray(prior)) return { problem: 'The workbook\'s hidden "PlanMark link" sheet was changed, so PlanMark can\'t tell your edits from its own.' };
  // Columns moved in Excel (one put in before PlanMark's, or headings changed): writing by place
  // would land in the wrong columns, so nothing is written.
  for (const [ci, l] of prior.entries()) {
    if (l && text(tkRows, HEAD_ROW, ci).trim().toLowerCase() !== String(l.n).trim().toLowerCase()) {
      return { problem: `The "${TAKEOFF}" sheet's columns were moved or renamed in Excel ("${l.n}" isn't in column ${colName(ci)} any more), so PlanMark didn't update it. Put PlanMark's columns back as they were (Undo in Excel), or link a new workbook. Your own columns go to the right of PlanMark's.` };
    }
  }
  const want = new Map(data.columns.map((c) => [c.k, c]));
  const layout = prior.map((l) => (l && want.has(l.k) ? { k: l.k, n: want.get(l.k).n } : null));
  const placed = new Set(layout.filter(Boolean).map((l) => l.k));
  // (a formula counts even when it shows nothing, or Excel kept no value for it)
  const userCellIn = (ci) => [...tkRows].some(([, row]) => row.cells.has(ci) && (cellText(row.cells.get(ci), strings) !== '' || !!kid(row.cells.get(ci), 'f')));
  const left = [];
  for (const c of data.columns) {
    if (placed.has(c.k)) continue;
    const ci = layout.length;
    if (!fresh && userCellIn(ci)) { left.push(c.n); continue; }
    layout.push({ k: c.k, n: c.n });
    placed.add(c.k);
  }
  // A heading renamed in PlanMark (a markup column's name) is updated.
  const colOf = new Map(layout.map((l, i) => [l?.k, i]).filter(([k]) => k));
  const idCol = colOf.get('id');

  // Rows: each markup keeps the row it's on (the person may have sorted them); new ones go after
  // the last row PlanMark's columns use. A markup deleted here keeps its row, marked as deleted.
  // A row PlanMark never wrote (the person's own: a total, an item added by hand) is left alone.
  const rowOf = new Map();
  let lastUsed = HEAD_ROW;
  for (const [r, row] of tkRows) {
    if (r < FIRST) continue;
    if ([...colOf.values()].some((ci) => row.cells.has(ci))) lastUsed = Math.max(lastUsed, r);
    const id = text(tkRows, r, idCol).trim();
    if (id && !rowOf.has(id)) rowOf.set(id, r);
  }
  const put = new Map();
  const cellsAt = (r) => { if (!put.has(r)) put.set(r, new Map()); return put.get(r); };
  // Title, a line on what can be changed, headings.
  cellsAt(0).set(0, { v: `Takeoff: ${data.pdf}`, s: 't' });
  cellsAt(1).set(0, { v: 'Yellow columns can be changed here: save the workbook and PlanMark picks them up. The rest come from the drawing. Add your own columns to the right, or your own sheets.', s: 'note' });
  for (const l of layout) if (l) cellsAt(HEAD_ROW).set(colOf.get(l.k), { v: l.n, s: want.get(l.k).edit ? 'hEdit' : 'h', force: true });
  const base = {};
  const seen = new Set();
  for (const m of data.rows) {
    let r = rowOf.get(m.id);
    if (r == null) { r = ++lastUsed; rowOf.set(m.id, r); }
    seen.add(m.id);
    const at = cellsAt(r);
    const b = {};
    for (const l of layout) {
      if (!l) continue;
      const c = want.get(l.k);
      let v = m.cells[l.k];
      if (v == null) v = '';
      const num = (c.type === 'number' || c.type === 'formula') && v !== '' && Number.isFinite(+v);
      at.set(colOf.get(l.k), { v: num ? +v : v, s: num ? 'qty' : c.edit ? 'edit' : null });
      if (c.edit) b[l.k] = norm(c.type, v);
    }
    base[m.id] = b;
  }
  for (const [id, r] of rowOf) {
    if (seen.has(id) || !link.base.has(id)) continue;
    const at = cellsAt(r);
    for (const l of layout) if (l) at.set(colOf.get(l.k), l.k === 'id' ? { v: id, s: 'gone' } : l.k === 'type' ? { v: 'Deleted in PlanMark', s: 'gone' } : null);
  }
  const stylesBytes = files.get('xl/styles.xml');
  const stylesDoc = stylesBytes ? parseXml(stylesBytes) : null;
  const style = stylesDoc ? styleFinder(stylesDoc) : () => 0;
  writeCells(tkDoc, put, style);
  setWidths(tkDoc, layout.map((l) => (l ? WIDTHS[l.k] || 14 : 0)));
  files.set(tk.path, xml(tkDoc));

  let totalsOwned = fresh ? {} : link.totals;
  // Totals: one row per subject and unit, added up with formulas from the Takeoff sheet, so they
  // follow edits made in Excel too. Rows stay where they are (the person's formulas may point at them).
  if (tt && files.has(tt.path) && colOf.has('subject') && colOf.has('qty') && colOf.has('unit')) {
    const ttDoc = parseXml(files.get(tt.path));
    const ttRows = sheetRows(ttDoc);
    // Only rows PlanMark made are its own (the link sheet lists them: subject and unit → row); a
    // row the person added (a grand total, a note) is left alone. One of PlanMark's rows moved by a
    // sort is found again by its subject and unit.
    const keyRow = new Map();
    let last = HEAD_ROW;
    for (const [r, row] of ttRows) if (r >= FIRST && row.cells.size) last = Math.max(last, r);
    const keyAt = (r) => `${text(ttRows, r, 0)}\u0001${text(ttRows, r, 1)}`;
    const claimed = new Set();
    for (const [k, r0] of Object.entries(fresh ? {} : link.totals)) {
      let r = Number.isInteger(r0) && r0 >= FIRST && keyAt(r0) === k && !claimed.has(r0) ? r0 : -1;
      if (r < 0 && k !== '\u0001') r = [...ttRows.keys()].find((x) => x >= FIRST && !claimed.has(x) && keyAt(x) === k) ?? -1;
      if (r < 0) continue;
      keyRow.set(k, r);
      claimed.add(r);
    }
    const tput = new Map();
    const tAt = (r) => { if (!tput.has(r)) tput.set(r, new Map()); return tput.get(r); };
    tAt(0).set(0, { v: `Totals: ${data.pdf}`, s: 't' });
    tAt(1).set(0, { v: `Added up from the Takeoff sheet, by subject and unit. Point your own formulas here, or at the Takeoff sheet.${data.rows.some((m) => m.old) ? ' Rows whose unit says (superseded) are on old sheets, and aren\'t added.' : ''}`, s: 'note' });
    ['Subject', 'Unit', 'Quantity', 'Markups'].forEach((n, i) => tAt(HEAD_ROW).set(i, { v: n, s: 'h', force: true }));
    const L = (k) => `${colName(colOf.get(k))}:$${colName(colOf.get(k))}`;
    const [S, Q, U] = [L('subject'), L('qty'), L('unit')];
    // Excel's SUMIFS takes Pipe and PIPE for the same, so they're one row here. A row PlanMark made for
    // another spelling before stays where it is, at zero: the same pipe isn't added up in both. The total
    // stays on the row that has it (its Quantity is a formula), also after a sort puts the zero first.
    const fold = (k) => k.toLowerCase();
    const main = new Map(); // folded key -> the key its total is on
    const spare = new Set();
    const live = (r) => (ttRows.get(r)?.cells.get(2)?.getElementsByTagNameNS(NS, 'f').length ? 0 : 1);
    for (const [k] of [...keyRow].sort((a, b) => live(a[1]) - live(b[1]) || a[1] - b[1])) if (main.has(fold(k))) spare.add(k); else main.set(fold(k), k);
    const keys = [];
    for (const m of data.rows) {
      if (m.old || m.cells.qty === '' || m.cells.qty == null) continue;
      const k = `${m.cells.subject ?? ''}\u0001${m.cells.unit ?? ''}`;
      if (!keys.some((x) => fold(x) === fold(k))) keys.push(k);
    }
    keys.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    for (const k of keys) {
      const was = main.get(fold(k));
      if (was === undefined) keyRow.set(k, ++last);
      else if (was !== k && !spare.has(k)) { const at = keyRow.get(was); keyRow.delete(was); keyRow.set(k, at); } // (only spelled another way now)
    }
    // (* ? ~ and a first < > = mean something else in what SUMIFS looks for)
    const plain = (v, c) => (/[*?~]|^[<>=]/.test(v) ? `"="&SUBSTITUTE(SUBSTITUTE(SUBSTITUTE(${c},"~","~~"),"*","~*"),"?","~?")` : c);
    const q = `'${TAKEOFF}'!$`;
    for (const [k, r] of keyRow) {
      const [subj, unit] = k.split('\u0001');
      const a = plain(subj, `$A${r + 1}`); const b = `$B${r + 1}`;
      const at = tAt(r);
      at.set(0, { v: subj });
      at.set(1, { v: unit });
      if (spare.has(k)) { at.set(2, { v: 0, s: 'qty' }); at.set(3, { v: 0 }); continue; }
      at.set(2, { f: `SUMIFS(${q}${Q},${q}${S},${a},${q}${U},${b})`, s: 'qty' });
      at.set(3, { f: `COUNTIFS(${q}${S},${a},${q}${U},${b})` });
    }
    totalsOwned = Object.fromEntries(keyRow);
    writeCells(ttDoc, tput, style);
    setWidths(ttDoc, [28, 8, 14, 10]);
    files.set(tt.path, xml(ttDoc));
  }

  // The link sheet: what PlanMark wrote in the editable columns, to tell the person's edits by.
  {
    const lput = new Map();
    const L = (r, a, b) => lput.set(r, new Map([[0, { v: a }], [1, { v: b }]]));
    const rows = sheetRows(linkDoc);
    for (const r of rows.keys()) lput.set(r, new Map([[0, null], [1, null]]));
    L(0, 'PlanMark link', 'PlanMark keeps this sheet to tell your changes from its own. Leave it as it is.');
    L(1, 'version', LINK_VERSION);
    L(2, 'pdf', data.pdf);
    L(3, 'layout', JSON.stringify(layout));
    L(4, 'totals', JSON.stringify(totalsOwned));
    let r = 5;
    for (const [id, v] of Object.entries(base)) L(r++, 'base', JSON.stringify({ id, v }));
    writeCells(linkDoc, lput, style);
    files.set(lk.path, xml(linkDoc));
  }
  if (stylesDoc) files.set('xl/styles.xml', xml(stylesDoc));

  // The workbook: the link sheet hidden; formulas worked out again when it opens; the calculation
  // chain dropped (it lists formula cells, which PlanMark changed); shared strings' total count left
  // out (PlanMark's cells don't use them, so the old count would be wrong).
  lk.el.setAttribute('state', 'hidden');
  let calc = book.wb.getElementsByTagNameNS(NS, 'calcPr')[0];
  if (!calc) {
    calc = book.wb.createElementNS(NS, 'calcPr');
    const after = ['oleSize', 'customWorkbookViews', 'pivotCaches', 'smartTagPr', 'smartTagTypes', 'webPublishing', 'fileRecoveryPr', 'webPublishObjects', 'extLst']
      .map((n) => book.wb.getElementsByTagNameNS(NS, n)[0]).find(Boolean);
    book.wb.documentElement.insertBefore(calc, after || null);
  }
  calc.setAttribute('fullCalcOnLoad', '1');
  // The first sheet the person sees is a visible one (Excel refuses a workbook whose active tab is hidden).
  const view = book.wb.getElementsByTagNameNS(NS, 'workbookView')[0];
  const vis = book.sheets.map((s, i) => [s, i]).filter(([s]) => s.el.getAttribute('state') !== 'hidden' && s.el.getAttribute('state') !== 'veryHidden');
  if (view && vis.length) {
    const act = +(view.getAttribute('activeTab') || 0);
    if (!vis.some(([, i]) => i === act)) view.setAttribute('activeTab', String(vis[0][1]));
    const first = +(view.getAttribute('firstSheet') || 0);
    if (!vis.some(([, i]) => i === first)) view.setAttribute('firstSheet', String(vis[0][1]));
  }
  files.set('xl/workbook.xml', xml(book.wb));
  if (files.has('xl/calcChain.xml')) {
    files.delete('xl/calcChain.xml');
    if (book.rels) {
      for (const r of [...book.rels.getElementsByTagName('Relationship')]) if (/calcChain$/.test(r.getAttribute('Type') || '')) r.remove();
      files.set('xl/_rels/workbook.xml.rels', xml(book.rels));
    }
    const ct = files.get('[Content_Types].xml');
    if (ct) {
      const d = parseXml(ct);
      for (const o of [...d.getElementsByTagName('Override')]) if (/calcChain\.xml$/i.test(o.getAttribute('PartName') || '')) o.remove();
      files.set('[Content_Types].xml', xml(d));
    }
  }
  const sst = files.get('xl/sharedStrings.xml');
  if (sst) {
    const d = parseXml(sst);
    if (d.documentElement.hasAttribute('count')) { d.documentElement.removeAttribute('count'); files.set('xl/sharedStrings.xml', xml(d)); }
  }
  return { bytes: zipStore([...files]), left };
}
