// Markup files (.bax) exported from another PDF markup app: Markups › Export Markups there.
//
// An XML document: <Document> holds a <Page Index="n"> for each page with markups (its <Label>,
// <Width>, <Height>), and in each an <Annotation> per markup. Each one's <Raw> is the markup itself:
// its PDF annotation dictionary as text, zlib-compressed and written as hex. Replies (<Replies>/<Reply>),
// status changes (<StatusHistory>/<Status>), the pop-up note (<Popup>) and the members of a group
// (<GroupChildren>/<Child>) sit inside their markup, in the same form. A dictionary names another
// markup by its /NM (e.g. /IRT/ABCDEF for a reply), and any other object (appearance streams,
// measurement scales, pictures) as /BBObjPtr_<id>, stored once under <GlobalResources>.
//
// Importing adds the markups to the PDF as annotations, the way they'd be in a PDF marked up in that
// app; PlanMark then reads them like any other app's markups (the common kinds become PlanMark
// markups, measurements keep their scale).
import { inflateCapped } from './xlsx.js';
import { seqToRevu } from './sequence.js';
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFStream, PDFRef, PDFNull, PDFString, PDFHexString, PDFObjectParser } from '../vendor/pdf-lib.esm.min.js';

function fromHex(hex) {
  const s = hex.replace(/[^0-9a-fA-F]/g, '');
  const out = new Uint8Array(s.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16);
  return out;
}
// Each piece unpacked with a ceiling, and the whole file with one too: a small file that unpacks to
// gigabytes (a "zip bomb") is refused.
const PIECE_MAX = 32 << 20;
const FILE_MAX = 256 << 20;
// (budget: how much this file has unpacked so far, its own, so two files read at once don't mix.)
async function inflate(bytes, budget) {
  const room = FILE_MAX - budget.used;
  if (room <= 0) throw new Error('This markup file unpacks to far more than it should, so it wasn\'t read.');
  const out = await inflateCapped(bytes, 'deflate', Math.min(PIECE_MAX, room));
  budget.used += out.length;
  return out;
}
const latin1 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return s; };
// <Raw> and resource ids: zlib data as hex (starts 78…), or occasionally left uncompressed.
export async function unpack(hex, budget = { used: 0 }) {
  const b = fromHex(hex);
  if (!b.length) return b;
  return b[0] === 0x78 ? inflate(b, budget) : b;
}

const kids = (e, tag) => [...e.children].filter((c) => c.tagName === tag);
const kid = (e, tag) => kids(e, tag)[0] || null;
const textOf = (e, tag) => kid(e, tag)?.textContent.trim() || '';

// The file as pages of markups (each with its raw dictionary bytes) and the shared objects.
export async function parseBax(xml) {
  const budget = { used: 0 };
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const root = doc.documentElement;
  if (!root || root.tagName !== 'Document' || doc.querySelector('parsererror')) throw new Error('This isn\'t a markup file (.bax) PlanMark can read.');
  // One at a time (not all at once), and nested no deeper than a markup file ever is.
  const markup = async (e, depth = 0) => {
    if (depth > 32) throw new Error('This markup file nests its markups too deeply to read.');
    const list = async (outer, inner) => { const box = kid(e, outer); const out = []; if (box) for (const k of kids(box, inner)) out.push(await markup(k, depth + 1)); return out; };
    const popup = kid(e, 'Popup');
    return {
      raw: await unpack(textOf(e, 'Raw'), budget),
      id: textOf(e, 'ID'),
      popup: popup ? await markup(popup, depth + 1) : null,
      replies: await list('Replies', 'Reply'),
      statuses: await list('StatusHistory', 'Status'),
      children: await list('GroupChildren', 'Child'),
    };
  };
  const pages = [];
  for (const p of kids(root, 'Page')) {
    const markups = [];
    for (const a of kids(p, 'Annotation')) markups.push(await markup(a));
    pages.push({ index: Number(p.getAttribute('Index') || 0), label: textOf(p, 'Label'), markups });
  }
  const resources = new Map();
  for (const r of kids(kid(root, 'GlobalResources') || root, 'Resource')) {
    resources.set(latin1(await unpack(textOf(r, 'ID'), budget)), await unpack(textOf(r, 'Raw'), budget));
  }
  return { pages, resources, count: pages.reduce((n, p) => n + p.markups.length, 0) };
}

const nmOf = (d) => d.lookupMaybe(PDFName.of('NM'), PDFString, PDFHexString)?.decodeText();

// The kinds of markup a markup file may bring in (not file attachments: a markup file could carry a
// program, or a pointer to a file on a network share, into the PDF that way).
export const MARKUP_SUBTYPES = new Set(['Text', 'FreeText', 'Line', 'Square', 'Circle', 'Polygon', 'PolyLine', 'Highlight', 'Underline', 'Squiggly',
  'StrikeOut', 'Stamp', 'Caret', 'Ink', 'Popup', 'Redact', 'Link']);
// Takes out of a dictionary from a markup file any action that could run or reach out when the PDF
// is opened: additional actions always, and an /A that isn't a jump within the PDF or a web/mail link.
export function disarm(d) {
  for (const k of ['AA', 'JS', 'JavaScript', 'OpenAction']) d.delete(PDFName.of(k));
  const a = d.get(PDFName.of('A'));
  if (a instanceof PDFDict) {
    const s = a.lookupMaybe(PDFName.of('S'), PDFName)?.decodeText?.();
    const uri = a.lookupMaybe(PDFName.of('URI'), PDFString, PDFHexString)?.decodeText?.() || '';
    const ok = s === 'GoTo' || (s === 'URI' && /^(https?:|mailto:)/i.test(uri.trim()));
    if (!ok) d.delete(PDFName.of('A'));
    else a.delete(PDFName.of('Next')); // no chained actions after it
  } else if (a) d.delete(PDFName.of('A'));
}

// Adds the file's markups to the PDF's pages as annotations. Pages are matched by number, or by
// label (C-101…) when the page with that number has another label. Markups already in the PDF (the
// same id) are left out, so importing a file twice doesn't double them.
// Returns the new PDF, the added markups' references (strings, as listForeign gives them), and counts.
export async function injectBax(pdfBytes, bax, labels = []) {
  const doc = await PDFDocument.load(pdfBytes, { updateMetadata: false, ignoreEncryption: true });
  const ctx = doc.context;
  const pages = doc.getPages();
  const parse = (bytes) => PDFObjectParser.forBytes(bytes, ctx).parseObject();

  const pointers = new Map(); // shared objects, added once each, when first used
  const pointer = (id, depth) => {
    if (pointers.has(id)) return pointers.get(id);
    const bytes = bax.resources.get(id);
    if (!bytes) return PDFNull;
    const ref = ctx.nextRef();
    pointers.set(id, ref); // (set before it's read: a chain that loops back finds it)
    let o;
    try { o = parse(bytes); } catch {
      // Doesn't parse: it's nothing, for this and every later pointer to it (none is left dangling).
      ctx.assign(ref, PDFNull);
      pointers.set(id, PDFNull);
      return PDFNull;
    }
    ctx.assign(ref, resolve(o, null, undefined, depth + 1));
    return ref;
  };
  // /BBObjPtr_ names become references to the shared objects; /IRT and /Parent names, the markup with
  // that id. Actions that could run or reach out when someone opens the PDF (JavaScript, launching a
  // program, opening another file or a form submission) are taken out on the way in.
  const resolve = (o, byNm, key, depth = 0) => {
    if (depth > 64) return PDFNull; // nested deeper than any markup is: cut off
    if (o instanceof PDFName) {
      const n = o.decodeText();
      if (n.startsWith('BBObjPtr_')) return pointer(n.slice(9), depth);
      if ((key === 'IRT' || key === 'Parent') && byNm) return byNm(n) || o;
      return o;
    }
    if (o instanceof PDFStream) { resolve(o.dict, byNm, undefined, depth + 1); return o; }
    if (o instanceof PDFDict) {
      disarm(o);
      for (const [k, v] of o.entries()) o.set(k, resolve(v, byNm, k.decodeText(), depth + 1));
      return o;
    }
    if (o instanceof PDFArray) { for (let i = 0; i < o.size(); i++) o.set(i, resolve(o.get(i), byNm, key, depth + 1)); return o; }
    return o;
  };

  const out = { refs: [], added: 0, already: 0, offPage: 0, unreadable: 0 };
  for (const p of bax.pages) {
    let at = p.index;
    if (p.label && labels[at] && labels[at] !== p.label) { const j = labels.indexOf(p.label); if (j >= 0) at = j; }
    if (!(at >= 0 && at < pages.length)) { out.offPage += p.markups.length; continue; }
    const page = pages[at];
    const have = new Set();
    for (const r of page.node.Annots()?.asArray() || []) { const d = r instanceof PDFRef ? ctx.lookup(r) : r; const nm = d instanceof PDFDict && nmOf(d); if (nm) have.add(nm); }
    const byId = new Map();
    const made = [];
    const add = (m, top) => {
      let d;
      try { d = parse(m.raw); } catch { d = null; }
      // Markups only: not form fields, media or 3D, which can carry things that run.
      if (d instanceof PDFDict && !MARKUP_SUBTYPES.has(d.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText?.() || '')) d = null;
      if (!(d instanceof PDFDict)) { if (top) out.unreadable++; return null; }
      const ref = ctx.nextRef();
      const id = m.id || nmOf(d);
      if (id) byId.set(id, ref);
      d.delete(PDFName.of('BSIColumnData')); // custom column values: their columns may not exist here
      d.delete(PDFName.of('Popup'));
      d.set(PDFName.of('P'), page.ref);
      if (id && !nmOf(d)) d.set(PDFName.of('NM'), PDFString.of(id));
      ctx.assign(ref, d);
      page.node.addAnnot(ref);
      made.push(d);
      return { ref, d };
    };
    const walk = (m) => {
      const id = m.id;
      if (id && have.has(id)) { out.already++; return; }
      const a = add(m, true);
      if (!a) return;
      out.refs.push(String(a.ref));
      out.added++;
      m.children.forEach(walk);
      const replies = (list) => { for (const r of list) { add(r, false); replies(r.replies); } };
      replies(m.replies);
      m.statuses.forEach((s) => add(s, false));
      if (m.popup) {
        const pop = add(m.popup, false);
        if (pop) { pop.d.set(PDFName.of('Parent'), a.ref); a.d.set(PDFName.of('Popup'), pop.ref); }
      }
    };
    p.markups.forEach(walk);
    // References last: a reply may come before the markup it answers.
    for (const d of made) resolve(d, (nm) => byId.get(nm));
  }
  out.bytes = await doc.save({ useObjectStreams: false });
  return out;
}

// ---- writing a .bax file ----
//
// Adapted from redcolumn's BAX writer (packages/markup/src/bax.ts), Copyright 2026 Colby Gallagher and
// the redcolumn contributors, Apache License 2.0 (https://github.com/ColbyGallagher/redcolumn). Changed
// for PlanMark: plain JavaScript, no custom columns, written from the PDF PlanMark saves.
//
// The same layout as reading: every markup on every page, with its replies, status changes, pop-up
// and group members inside it, its dictionary as zlib-compressed hex, other markups named by /NM and
// everything else (appearances, scales, pictures) under GlobalResources as /BBObjPtr_<id>.
async function deflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const fromLatin1 = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);
const newBaxId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => String.fromCharCode(65 + (n % 26))).join('');
const nameKey = (d, k) => d.lookupMaybe(PDFName.of(k), PDFName)?.decodeText();
const textKey = (d, k) => d.lookupMaybe(PDFName.of(k), PDFString, PDFHexString)?.decodeText();
const DROPPED = new Set(['P', 'Popup', 'Parent']); // nesting says these

// The class the other app files each kind under (its subtype's, mostly).
function typeInternal(d) {
  const sub = nameKey(d, 'Subtype') || 'Unknown';
  const it = nameKey(d, 'IT') || '';
  let cls = sub;
  if (sub === 'Polygon') cls = it === 'PolygonCount' ? 'MeasureCount' : it === 'PolygonRadius' ? 'MeasureRadius' : /Dimension|Volume/.test(it) ? 'MeasureArea' : 'Polygon';
  else if (sub === 'PolyLine') cls = it === 'PolyLineAngle' ? 'MeasureAngle' : /Dimension/.test(it) ? 'MeasurePolylength' : 'Polyline';
  else if (sub === 'Circle') cls = it === 'CircleDimension' ? 'MeasureDiameter' : 'Circle';
  else if (sub === 'Square') cls = d.has(PDFName.of('Image')) ? 'BBImage' : 'Square';
  else if (sub === 'Stamp') cls = 'BRXStamp';
  return `Bluebeam.PDF.Annotations.Annotation${cls}`;
}
function colourOf(d) {
  const c = d.lookupMaybe(PDFName.of('C'), PDFArray)?.asArray().map((x) => (typeof x.asNumber === 'function' ? x.asNumber() : 0));
  if (!c?.length) return 'Transparent';
  const rgb = c.length === 1 ? [c[0], c[0], c[0]] : c.length === 4 ? [0, 1, 2].map((i) => (1 - c[i]) * (1 - c[3])) : c.slice(0, 3);
  return `#${rgb.map((x) => Math.round(Math.max(0, Math.min(1, x)) * 255).toString(16).padStart(2, '0').toUpperCase()).join('')}`;
}
// D:20261122093000-08'00' -> 2026-11-22T17:30:00.0000000Z
function isoDate(s) {
  const m = /^D?:?(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?([Zz+-])?(\d{2})?'?(\d{2})?/.exec(String(s || ''));
  if (!m) return null;
  let t = Date.UTC(+m[1], (+m[2] || 1) - 1, +m[3] || 1, +m[4] || 0, +m[5] || 0, +m[6] || 0);
  if (m[7] === '+' || m[7] === '-') t -= (m[7] === '+' ? 1 : -1) * ((+m[8] || 0) * 60 + (+m[9] || 0)) * 60000;
  return Number.isFinite(t) ? new Date(t).toISOString().replace(/\.(\d{3})Z$/, '.$10000Z') : null;
}
const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// A markup's dictionary as a <Raw>: written out as PDF text, zlib-compressed, as hex. Other markups
// are named by their /NM (nms: annotation ref -> /NM); any other object it points to is put in
// `resources` once (object ref -> { id, raw }) and named /BBObjPtr_<id>.
function rawWriter(ctx, nms, resources) {
  const write = (o, out, top, key, depth = 0) => {
    if (depth > 200) { out.push('null'); return; } // nested deeper than any markup is: cut off
    if (o instanceof PDFRef) {
      const nm = nms.get(String(o));
      if (nm !== undefined) { out.push(PDFName.of(nm).toString()); return; } // escaped (#20 for a space…): a valid PDF name
      let r = resources.get(String(o));
      if (!r) {
        r = { id: newBaxId(), raw: null };
        resources.set(String(o), r);
        const inner = [];
        write(ctx.lookup(o) ?? PDFNull, inner, false, undefined, depth + 1);
        r.raw = join(inner);
      }
      out.push(`/BBObjPtr_${r.id}`);
      return;
    }
    if (o instanceof PDFStream) {
      const contents = o.getContents();
      o.dict.set(PDFName.of('Length'), ctx.obj(contents.length));
      write(o.dict, out, false, undefined, depth + 1);
      out.push('\nstream\r\n', contents, '\r\nendstream');
      return;
    }
    if (o instanceof PDFDict) {
      out.push('<<');
      for (const [k, v] of o.entries()) {
        const name = k.decodeText();
        if (top && DROPPED.has(name)) continue;
        out.push(k.toString());
        if (!(v instanceof PDFName || v instanceof PDFDict || v instanceof PDFArray || v instanceof PDFString || v instanceof PDFHexString || v instanceof PDFRef)) out.push(' ');
        write(v, out, false, name, depth + 1);
      }
      out.push('>>');
      return;
    }
    if (o instanceof PDFArray) {
      out.push('[');
      o.asArray().forEach((v, i) => {
        if (i && !(v instanceof PDFName || v instanceof PDFDict || v instanceof PDFArray || v instanceof PDFString || v instanceof PDFHexString)) out.push(' ');
        write(v, out, false, key, depth + 1);
      });
      out.push(']');
      return;
    }
    out.push(o.toString());
  };
  const join = (list) => {
    const chunks = list.map((p) => (typeof p === 'string' ? fromLatin1(p) : p));
    const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
    let at = 0;
    for (const c of chunks) { out.set(c, at); at += c.length; }
    return out;
  };
  const rawOf = async (d) => { const out = []; write(d, out, true); return toHex(await deflate(join(out))); };
  return rawOf;
}

// The markups of a PDF (as PlanMark saves it, markups written in) as a .bax file's text.
export async function exportBax(pdfBytes, { pageLabels = [] } = {}) {
  const doc = await PDFDocument.load(pdfBytes, { updateMetadata: false, ignoreEncryption: true });
  const ctx = doc.context;
  const pages = doc.getPages();
  const nms = new Map(); // annotation ref -> its /NM
  for (const page of pages) {
    for (const ref of page.node.Annots()?.asArray() || []) {
      if (!(ref instanceof PDFRef)) continue;
      const d = ctx.lookup(ref);
      if (!(d instanceof PDFDict)) continue;
      let nm = textKey(d, 'NM');
      if (!nm) d.set(PDFName.of('NM'), PDFString.of((nm = newBaxId())));
      nms.set(String(ref), nm);
    }
  }
  const resources = new Map(); // object ref -> { id, raw }
  const rawOf = rawWriter(ctx, nms, resources);

  const xml = ['<?xml version="1.0" encoding="utf-8"?>', '<Document Version="1">'];
  let count = 0;
  for (const [pi, page] of pages.entries()) {
    const label = pageLabels[pi] || String(pi + 1);
    const entries = (page.node.Annots()?.asArray() || []).map((ref, index) => ({ ref, d: ctx.lookup(ref), index })).filter((e) => e.d instanceof PDFDict);
    const byRef = new Map(entries.map((e) => [String(e.ref), e]));
    const parentOf = (d, k) => { const r = d.get(PDFName.of(k)); return r instanceof PDFRef ? byRef.get(String(r)) : undefined; };
    const kids = new Map();
    const slot = (e) => { if (!kids.has(e)) kids.set(e, { replies: [], statuses: [], children: [], popup: null }); return kids.get(e); };
    const top = [];
    for (const e of entries) {
      const sub = nameKey(e.d, 'Subtype');
      if (sub === 'Link' || sub === 'Widget') continue;
      if (sub === 'Popup') { const owner = parentOf(e.d, 'Parent'); if (owner) slot(owner).popup = e; continue; }
      const parent = parentOf(e.d, 'IRT');
      if (!parent) { top.push(e); continue; }
      let root = parent;
      for (let n = 0; n < 32; n++) { const up = parentOf(root.d, 'IRT'); if (!up || nameKey(root.d, 'RT') === 'Group') break; root = up; }
      if (nameKey(e.d, 'RT') === 'Group') slot(parent).children.push(e);
      else if (e.d.has(PDFName.of('StateModel'))) slot(root).statuses.push(e);
      else slot(root).replies.push(e);
    }
    const element = async (tag, e, depth, parentNm) => {
      const d = e.d;
      const pad = '  '.repeat(depth);
      const lines = [`${pad}<${tag}>`];
      const add = (t, v) => lines.push(v ? `${pad}  <${t}>${xmlEsc(v)}</${t}>` : `${pad}  <${t} />`);
      add('Page', label);
      add('Contents', textKey(d, 'Contents')?.replace(/\r\n?/g, '\n'));
      add('ModDate', isoDate(textKey(d, 'M')) || isoDate(textKey(d, 'CreationDate')));
      add('Color', colourOf(d));
      add('Type', nameKey(d, 'Subtype'));
      add('ID', nms.get(String(e.ref)));
      add('TypeInternal', typeInternal(d));
      add('Raw', await rawOf(d));
      add('Index', String(e.index));
      lines.push(`${pad}  <Custom />`);
      if (tag !== 'Popup') {
        add('Subject', textKey(d, 'Subj'));
        add('CreationDate', isoDate(textKey(d, 'CreationDate')) || isoDate(textKey(d, 'M')));
        add('Author', textKey(d, 'T'));
      }
      if (parentNm) add('Parent', parentNm);
      if (tag === 'Status') add('State', textKey(d, 'State'));
      const k = kids.get(e);
      const nm = nms.get(String(e.ref));
      if (k?.popup) lines.push(await element('Popup', k.popup, depth + 1));
      for (const [box, inner, list] of [['GroupChildren', 'Child', k?.children], ['Replies', 'Reply', k?.replies], ['StatusHistory', 'Status', k?.statuses]]) {
        if (!list?.length) continue;
        lines.push(`${pad}  <${box}>`);
        for (const c of list) lines.push(await element(inner, c, depth + 2, nm));
        lines.push(`${pad}  </${box}>`);
      }
      lines.push(`${pad}</${tag}>`);
      return lines.join('\r\n');
    };
    if (!top.length) continue;
    const { width, height } = page.getSize();
    xml.push(`  <Page Index="${pi}">`, `    <Label>${xmlEsc(label)}</Label>`, `    <Width>${Math.round(width * 1e4) / 1e4}</Width>`, `    <Height>${Math.round(height * 1e4) / 1e4}</Height>`);
    for (const e of top) { xml.push(await element('Annotation', e, 2)); count++; }
    xml.push('  </Page>');
  }
  if (resources.size) {
    xml.push('  <GlobalResources>');
    for (const r of resources.values()) xml.push('    <Resource>', `      <ID>${toHex(await deflate(fromLatin1(r.id)))}</ID>`, `      <Raw>${toHex(await deflate(r.raw))}</Raw>`, '    </Resource>');
    xml.push('  </GlobalResources>');
  }
  xml.push('</Document>');
  return { text: `﻿${xml.join('\r\n')}`, count };
}

// ---- writing a Bluebeam tool set (.btx) ----
//
// Laid out the way Revu writes one, as in redcolumn's .btx writer (packages/markup/src/revuWrite.ts,
// Copyright 2026 Colby Gallagher and the redcolumn contributors, Apache License 2.0): a byte order
// mark, CRLF lines, the <Title> as hex of zlib-compressed text, and per tool a <ToolChestItem> with
// its <Resources> (the objects its dictionary points to, /BBObjPtr_<id>), <Name>, <Type> (Revu's
// class), <Raw> (its dictionary, as in a .bax), <X>, <Y>, <Index> and <Mode> (properties: draw new
// markups in its look; drawing: place a copy). A group's other markups (a symbol of your own) are its
// <Child> items. Written from a PDF PlanMark saved with tool i's markup on page i.
//
// tools: [{ name, mode: 'draw' | 'place', sequence? }], one per page of pdfBytes. Returns the file's text and the
// names of tools that had nothing on their page (left out).
// Text as Revu stores a set's <Title>: hex of zlib-compressed text.
export const packRevuText = async (s) => toHex(await deflate(new TextEncoder().encode(String(s))));

export async function exportBtx(pdfBytes, title, tools) {
  const doc = await PDFDocument.load(pdfBytes, { updateMetadata: false, ignoreEncryption: true });
  const ctx = doc.context;
  const pages = doc.getPages();
  const packed = async (s) => toHex(await deflate(typeof s === 'string' ? new TextEncoder().encode(s) : s));
  const out = ['<?xml version="1.0" encoding="utf-8"?>', '<BluebeamRevuToolSet Version="1">', `  <Title>${await packed(title)}</Title>`];
  const skipped = [];
  let index = 0;
  for (const [i, tool] of tools.entries()) {
    const refs = (pages[i]?.node.Annots()?.asArray() || []).filter((r) => r instanceof PDFRef && ctx.lookup(r) instanceof PDFDict);
    const ds = refs.map((ref) => ({ ref, d: ctx.lookup(ref) })).filter(({ d }) => !['Popup', 'Link', 'Widget'].includes(nameKey(d, 'Subtype')));
    if (!ds.length) { skipped.push(tool.name); continue; }
    // The group's lead first (the one the others point to with /IRT … /RT /Group), its members after.
    const isMember = ({ d }) => nameKey(d, 'RT') === 'Group' && d.get(PDFName.of('IRT')) instanceof PDFRef;
    const lead = ds.find((e) => !isMember(e)) || ds[0];
    const members = ds.filter((e) => e !== lead);
    const nms = new Map();
    for (const { ref, d } of ds) {
      let nm = textKey(d, 'NM');
      if (!nm) d.set(PDFName.of('NM'), PDFString.of((nm = newBaxId())));
      nms.set(String(ref), nm);
    }
    const resources = new Map();
    const rawOf = rawWriter(ctx, nms, resources);
    // (a tool's markup isn't anywhere yet: no time stamps, author, measured value or record of how
    // it was saved to carry; a measurement takes the scale of the page it's drawn on in Revu)
    const raw = async (d) => {
      for (const k of ['M', 'CreationDate', 'T', 'Popup', 'PMSig']) d.delete(PDFName.of(k));
      if (d.has(PDFName.of('Measure')) || /Dimension|Count|Angle|Radius|Volume/.test(nameKey(d, 'IT') || '')) d.delete(PDFName.of('Contents'));
      return rawOf(d);
    };
    // Revu ties a tool's parts by <Child>, not /IRT: a part's /IRT /RT /GroupNesting (as saved in a
    // PDF) would make Revu drop it. Each part sits by its <X>/<Y>: Revu puts a point (x, y) of a part at
    // (x - minX - X, y - minY - Y) from where it's placed, minX/minY being the part's /Rect corner.
    const corner = ({ d }) => {
      const r = d.lookupMaybe(PDFName.of('Rect'), PDFArray)?.asArray().map((x) => (typeof x.asNumber === 'function' ? x.asNumber() : 0)) || [0, 0, 0, 0];
      return [Math.min(r[0], r[2]), Math.min(r[1], r[3])];
    };
    const corners = new Map(ds.map((e) => [e, corner(e)]));
    const left = Math.min(...[...corners.values()].map((c) => c[0]));
    const bottom = Math.min(...[...corners.values()].map((c) => c[1]));
    const num = (v) => Math.round(v * 1000) / 1000 || 0;
    const at = (e) => { const [x, y] = corners.get(e); return { x: num(left - x), y: num(bottom - y) }; };
    for (const { d } of ds) for (const k of ['IRT', 'RT', 'GroupNesting']) d.delete(PDFName.of(k));
    const own = await raw(lead.d);
    const kids = [];
    for (const m of members) kids.push({ type: typeInternal(m.d), raw: await raw(m.d), ...at(m) });
    out.push('  <ToolChestItem Version="1">');
    for (const r of resources.values()) out.push('    <Resources>', `      <ID>${toHex(await deflate(fromLatin1(r.id)))}</ID>`, `      <Data>${toHex(await deflate(r.raw))}</Data>`, '    </Resources>');
    out.push(`    <Name>${xmlEsc(tool.name)}</Name>`, `    <Type>${xmlEsc(typeInternal(lead.d))}</Type>`, `    <Raw>${own}</Raw>`, `    <X>${at(lead).x}</X>`, `    <Y>${at(lead).y}</Y>`, `    <Index>${index++}</Index>`);
    for (const c of kids) out.push('    <Child>', `      <Type>${xmlEsc(c.type)}</Type>`, `      <Raw>${c.raw}</Raw>`, `      <X>${c.x}</X>`, `      <Y>${c.y}</Y>`, `      <Index>${index++}</Index>`, '    </Child>');
    out.push(`    <Mode>${tool.mode === 'draw' ? 'properties' : 'drawing'}</Mode>`);
    // A numbered tool (Revu's sequence): Revu numbers each copy placed, as PlanMark does.
    if (tool.sequence) out.push(...seqToRevu(tool.sequence, /^[A-Z]{16}$/.test(tool.sequence.rid || '') ? tool.sequence.rid : newBaxId()));
    out.push('  </ToolChestItem>');
  }
  out.push('</BluebeamRevuToolSet>');
  return { text: `﻿${out.join('\r\n')}\r\n`, skipped };
}
