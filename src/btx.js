// Bluebeam Revu's own settings files, brought into PlanMark:
//   .btx  a tool set (Revu's Tool Chest) → a Tool Library set
//   .blx  a line style set               → line types (Line types… dialog)
//
// Both are XML. In a .btx each tool is a <ToolChestItem>: its <Name>, its <Type> (Revu's class name,
// e.g. Bluebeam.PDF.Annotations.AnnotationSquare), its <Mode> (properties: draw with this look;
// drawing: place a copy), and its <Raw>, the tool's PDF annotation dictionary, zlib-compressed and
// written as hex, as in a .bax markup file. A tool can have <Child> items (markups Revu places with it
// as a group) and <Resources> (appearances and pictures, named in the dictionary as /BBObjPtr_<id>).
// Revu may store a <Title> or <Name> compressed the same way.
//
// PlanMark reads a tool by putting its dictionary on a page of a scratch PDF, as a markup from
// another app, and taking it the way it takes any other app's markups (src/pdfio.js takeForeign): so
// a Revu tool comes in with the same colors, widths, line styles, fonts and measurement settings as
// a markup drawn with it. A tool's dictionary usually has no shape (it's a look, not a markup), so
// one is made up for it first.
//
// Format notes from redcolumn's .btx and .blx readers (packages/markup/src/toolchest.ts and
// lineSet.ts), Copyright 2026 Colby Gallagher and the redcolumn contributors, Apache License 2.0
// (https://github.com/ColbyGallagher/redcolumn). Written anew for PlanMark.
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFObjectParser } from '../vendor/pdf-lib.esm.min.js';
import { unpack, injectBax } from './bax.js';
import { listForeign, takeForeign, lineTypeFromSpec, importPdf, collapseSymbols } from './pdfio.js';
import { symbolFromPieces } from './shapes.js';
import { seqFromRevu, seqDef, seqParse } from './sequence.js';

const N = PDFName.of;
const latin1 = (b) => { let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return s; };
const utf8OrLatin1 = (b) => { try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { return latin1(b); } };
const kids = (e, tag) => [...(e?.children || [])].filter((c) => c.tagName === tag);
const kid = (e, tag) => kids(e, tag)[0] || null;
const textOf = (e, tag) => kid(e, tag)?.textContent.trim() || '';

function parseXml(xml, rootTag, what) {
  const doc = new DOMParser().parseFromString(String(xml).replace(/^﻿/, ''), 'application/xml');
  const root = doc.documentElement;
  if (!root || doc.querySelector('parsererror') || root.tagName !== rootTag) throw new Error(`This isn't a Bluebeam ${what}.`);
  return root;
}

// <Raw>: hex (sometimes base64) of zlib data, or now and then the dictionary as it is. Data that won't
// unpack is nothing (that tool is listed as unreadable); a file that unpacks to far too much still stops.
async function rawBytes(s, budget) {
  try { return await rawBytesOf(s, budget); } catch (err) {
    if (/far more than it should/.test(String(err?.message || err))) throw err;
    return new Uint8Array();
  }
}
async function rawBytesOf(s, budget) {
  const t = String(s || '').trim();
  if (!t) return new Uint8Array();
  if (t.startsWith('<<')) return new TextEncoder().encode(t);
  const flat = t.replace(/\s/g, '');
  if (/^[0-9a-f]+$/i.test(flat) && flat.length % 2 === 0) return unpack(flat, budget);
  let b;
  try { b = Uint8Array.from(atob(flat), (c) => c.charCodeAt(0)); } catch { return new Uint8Array(); }
  return b[0] === 0x78 ? unpack([...b].map((x) => x.toString(16).padStart(2, '0')).join(''), budget) : b;
}
// A <Title> or <Name>, which Revu may store compressed.
export async function plainText(s, budget) {
  const t = String(s || '').trim();
  if (!/^78[0-9a-f]+$/i.test(t) || t.length % 2) return t;
  try { return utf8OrLatin1(await unpack(t, budget)).trim() || t; } catch { return t; }
}

// Revu names tools it made with a 16-letter id (QRGOYETREOFCJYJO), and a markup copied into a set
// "CopyItem": the subject says more than either.
const REVU_ID = /^[A-Z]{16}$/;
// A short fingerprint of some text (FNV-1a), for ids that differ when the text does.
const hash = (str) => { let h = 0x811c9dc5; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(36); };

// ---------- .btx tool sets ----------

// The file as { title, tools: [{ name, revuType, mode, raw, x, y, children, resources, sequence }] }.
// A tool's <Sequence> (Revu's numbered tools: 1, 2, 3… on each copy placed) as sequence.js keeps one.
export async function parseBtx(xml, fallbackTitle = 'Revu tools') {
  const root = parseXml(xml, 'BluebeamRevuToolSet', 'tool set (.btx)');
  const budget = { used: 0 };
  const title = (await plainText(textOf(root, 'Title'), budget)) || fallbackTitle;
  const tools = [];
  for (const e of kids(root, 'ToolChestItem')) {
    const resources = new Map();
    for (const r of kids(e, 'Resources')) {
      const id = await plainText(textOf(r, 'ID'), budget);
      if (id) resources.set(id, await rawBytes(textOf(r, 'Data') || textOf(r, 'Raw'), budget));
    }
    const children = [];
    for (const c of kids(e, 'Child')) children.push({ revuType: textOf(c, 'Type'), raw: await rawBytes(textOf(c, 'Raw'), budget), x: +textOf(c, 'X') || 0, y: +textOf(c, 'Y') || 0 });
    const seq = kid(e, 'Sequence');
    tools.push({
      name: await plainText(textOf(e, 'Name'), budget),
      revuType: textOf(e, 'Type'),
      mode: textOf(e, 'Mode').toLowerCase(), // properties | drawing | ''
      raw: await rawBytes(textOf(e, 'Raw'), budget),
      x: +textOf(e, 'X') || 0, y: +textOf(e, 'Y') || 0,
      children, resources,
      ...(seq && /true/i.test(textOf(seq, 'Enabled')) ? { sequence: seqFromRevu((tag) => textOf(seq, tag)) } : {}),
      ...(kid(e, 'Action') && /true/i.test(textOf(kid(e, 'Action'), 'Enabled')) && textOf(kid(e, 'Action'), 'URI') ? { link: textOf(kid(e, 'Action'), 'URI') } : {}),
    });
  }
  if (!tools.length) throw new Error('This tool set has no tools in it.');
  return { title, tools };
}

// A made-up shape, in the middle of a Letter page, for a tool whose dictionary has none (most have
// none: a Revu tool is a look). One already there is kept.
const BOX = [246, 356, 366, 436];
const ptsOfBox = ([x0, y0, x1, y1]) => [x0, y0, x1, y0, x1, y1, x0, y1];
function giveShape(d) {
  const sub = d.lookupMaybe(N('Subtype'), PDFName)?.decodeText() || '';
  const has = (k) => d.lookupMaybe(N(k), PDFArray)?.size() > 0;
  const nums = (a) => d.context.obj(a);
  const rect = has('Rect') ? d.lookup(N('Rect'), PDFArray).asArray().map((v) => d.context.lookup(v)?.asNumber?.() ?? 0) : null;
  const box = rect && Math.abs(rect[2] - rect[0]) > 2 && Math.abs(rect[3] - rect[1]) > 2 ? [Math.min(rect[0], rect[2]), Math.min(rect[1], rect[3]), Math.max(rect[0], rect[2]), Math.max(rect[1], rect[3])] : BOX;
  const [x0, y0, x1, y1] = box;
  const ym = (y0 + y1) / 2;
  if (sub === 'Line' && !has('L')) d.set(N('L'), nums([x0, ym, x1, ym]));
  if ((sub === 'Polygon' || sub === 'PolyLine') && !has('Vertices')) {
    const it = d.lookupMaybe(N('IT'), PDFName)?.decodeText() || '';
    d.set(N('Vertices'), nums(sub === 'Polygon' || /Cloud/.test(it) ? ptsOfBox(box) : [x0, y0, (x0 + x1) / 2, y1, x1, y0]));
  }
  if (sub === 'Ink' && !has('InkList')) d.set(N('InkList'), d.context.obj([nums([x0, y0, (x0 + x1) / 2, y1, x1, y0])]));
  if (['Highlight', 'Underline', 'StrikeOut', 'Squiggly'].includes(sub) && !has('QuadPoints')) d.set(N('QuadPoints'), nums([x0, y1, x1, y1, x0, ym, x1, ym]));
  let outer = box;
  // A callout's leader: down and to the left of the box, as Revu draws a new one.
  if (sub === 'FreeText' && /Callout/.test(d.lookupMaybe(N('IT'), PDFName)?.decodeText() || '') && !has('CL')) {
    d.set(N('CL'), nums([x0 - 60, y0 - 40, x0 - 20, ym, x0, ym]));
    outer = [x0 - 60, y0 - 40, x1, y1];
    d.set(N('RD'), nums([60, 40, 0, 0])); // (left, bottom, right, top: as PlanMark reads and writes it, and Bluebeam with it)
  }
  if (!has('Rect') || box === BOX || outer !== box) d.set(N('Rect'), nums(outer));
  return sub;
}

// A tool's parts as Revu lays them out: each part's /Rect starts at 0, 0, and its <X>/<Y> say where it
// sits, Revu putting a point (x, y) of a part at (x - minX - X, y - minY - Y) from where it's placed
// (minX/minY its /Rect corner; see exportBtx in bax.js). Moves a part's dictionary there.
const SHIFTED = ['Rect', 'Vertices', 'L', 'CL', 'QuadPoints'];
function shiftDict(d, X, Y) {
  const nums = (k) => d.lookupMaybe(N(k), PDFArray)?.asArray().map((v) => d.context.lookup(v)?.asNumber?.() ?? 0);
  const r = nums('Rect');
  if (!r || r.length < 4) return;
  const dx = -Math.min(r[0], r[2]) - X;
  const dy = -Math.min(r[1], r[3]) - Y;
  if (!dx && !dy) return;
  const mv = (a) => a.map((v, k) => v + (k % 2 ? dy : dx));
  for (const k of SHIFTED) { const a = nums(k); if (a) d.set(N(k), d.context.obj(mv(a))); }
  const ink = d.lookupMaybe(N('InkList'), PDFArray);
  if (ink) d.set(N('InkList'), d.context.obj(ink.asArray().map((v) => mv(d.context.lookup(v).asArray().map((q) => d.context.lookup(q)?.asNumber?.() ?? 0)))));
}

// The tools of a parsed .btx as PlanMark markups, one per tool: { tools: [{ name, mode, item, cloudPlus }],
// skipped: [{ name, why }] }. Each item is on page `i` of a scratch PDF (tool i), in PDF points.
export async function btxMarkups(btx) {
  const scratch = await PDFDocument.create();
  for (let i = 0; i < btx.tools.length; i++) scratch.addPage([612, 792]);
  const parse = (bytes) => PDFObjectParser.forBytes(bytes, scratch.context).parseObject();
  const resources = new Map();
  const skipped = [];
  const pages = [];
  const info = [];
  btx.tools.forEach((t, i) => {
    for (const [k, v] of t.resources) resources.set(k, v);
    let d = null;
    try { d = t.raw.length ? parse(t.raw) : null; } catch { d = null; }
    const shown = (sub) => (t.name && !REVU_ID.test(t.name) && t.name !== 'CopyItem' ? t.name : '') || (d instanceof PDFDict ? (d.lookup(N('Subj'))?.decodeText?.() || '') : '') || sub || `Tool ${i + 1}`;
    if (!(d instanceof PDFDict)) { info.push(null); skipped.push({ name: shown(''), why: 'its settings couldn\'t be read' }); return; }
    const sub = giveShape(d);
    const it = d.lookupMaybe(N('IT'), PDFName)?.decodeText() || '';
    const itex = d.lookupMaybe(N('ITEx'), PDFName)?.decodeText() || '';
    const cloudPlus = sub === 'Polygon' && /Cloud/.test(it) && (itex === 'PolyText' || t.children.some((c) => /FreeText/.test(c.revuType)));
    // Its own copy of the bytes, with the shape added (as text: what a .bax holds).
    const bytes = new Uint8Array(d.sizeInBytes());
    d.copyBytesInto(bytes, 0);
    // (a set PlanMark wrote: a symbol of your own is its lead and the other parts as <Child> items,
    // put back as the group they were saved as, so it's read as the one symbol again)
    const ours = d.has(N('PMData'));
    // (Revu ties a tool's parts by <Child> alone, so the link back to the lead is put in here)
    const leadNm = ours ? d.lookup(N('NM'))?.decodeText?.() || '' : '';
    const linked = (raw) => {
      if (!leadNm) return raw;
      let cd = null;
      try { cd = parse(raw); } catch { cd = null; }
      if (!(cd instanceof PDFDict) || cd.has(N('IRT'))) return raw;
      cd.set(N('IRT'), N(leadNm));
      cd.set(N('RT'), N('Group'));
      const out = new Uint8Array(cd.sizeInBytes());
      cd.copyBytesInto(out, 0);
      return out;
    };
    // A Revu tool of several markups (a numbered shape: the shape and its text box; any group): its
    // parts come in too, each moved to where Revu places it and tied to the first as a group, so the
    // tool becomes one symbol (as a group of PlanMark's own saved for Revu does).
    const group = !ours && !cloudPlus && t.children.length > 0;
    let lead = bytes;
    const theirs = [];
    if (group) {
      shiftDict(d, t.x, t.y);
      lead = new Uint8Array(d.sizeInBytes());
      d.copyBytesInto(lead, 0);
      t.children.forEach((c, k) => {
        let cd = null;
        try { cd = parse(c.raw); } catch { cd = null; }
        if (!(cd instanceof PDFDict)) return;
        shiftDict(cd, c.x, c.y);
        for (const key of ['TempIRT', 'TempRT', 'TempNameID', 'GroupNesting']) cd.delete(N(key));
        cd.set(N('IRT'), N(`btx-${i}`));
        cd.set(N('RT'), N('Group'));
        const out = new Uint8Array(cd.sizeInBytes());
        cd.copyBytesInto(out, 0);
        theirs.push({ raw: out, id: `btx-${i}-${k}`, popup: null, replies: [], statuses: [], children: [] });
      });
    }
    const kids = ours ? t.children.map((c) => ({ raw: linked(c.raw), id: '', popup: null, replies: [], statuses: [], children: [] })) : theirs;
    pages.push({ index: i, label: '', markups: [{ raw: lead, id: ours ? '' : `btx-${i}`, popup: null, replies: [], statuses: [], children: kids }] });
    info.push({ name: shown(sub), sub, cloudPlus, ours, group: group && theirs.length > 0 });
  });
  const blank = await scratch.save();
  const inj = await injectBax(blank, { pages, resources }, []);
  const refs = (await listForeign(inj.bytes)).flat().map((f) => f.ref);
  const { items } = refs.length ? await takeForeign(inj.bytes, refs) : { items: [] };
  // A set PlanMark wrote (Export for Bluebeam Revu): its tools carry PlanMark's own description of
  // the markup too, read as PlanMark reads its own PDFs, so they come back exactly as they were.
  // (listForeign leaves PlanMark's own annotations out, so those pages have nothing from takeForeign:
  // each is read whole here, a symbol from its lead and parts together)
  const ourPages = new Set(info.flatMap((inf, i) => (inf?.ours ? [i] : [])));
  if (ourPages.size) {
    const own = await importPdf(inj.bytes, () => '#e03131').catch(() => null);
    for (let k = items.length - 1; k >= 0; k--) if (ourPages.has(items[k].page)) items.splice(k, 1);
    if (own) items.push(...collapseSymbols(own.items, () => 0).filter((m) => ourPages.has(m.page)));
  }
  const tools = [];
  btx.tools.forEach((t, i) => {
    const inf = info[i];
    if (!inf) return;
    const made = items.filter((m) => m.page === i);
    if (!made.length) { skipped.push({ name: inf.name, why: KIND_WHY[inf.sub] || `PlanMark has no tool like it yet (${t.revuType.replace(/^.*\.Annotation/, '') || inf.sub || 'unknown'})` }); return; }
    let item = made[0];
    // A tool of several markups: one symbol of them all, placed as one (a group in Revu again when saved).
    if (inf.group && made.length > 1) {
      const sym = symbolFromPieces(made, 0, { subject: inf.name });
      if (sym) item = sym;
    }
    // A numbered tool: the text that holds its number (Revu's text box with a 1 in it) is marked so.
    let sequence = t.sequence || null;
    if (item.seqTool) { sequence = seqDef(item.seqTool); delete item.seqTool; } // (a numbered tool PlanMark wrote: its own settings)
    delete item.seq;
    // (one PlanMark wrote keeps its own marks; else the text that reads as a number in its style, a 1 or
    // an A1; if none does, every text part holds it)
    if (sequence && item.type === 'symbol' && !(item.parts || []).some((p) => p.seqText)) {
      for (const p of item.parts || []) if ((p.type === 'text' || p.type === 'callout') && String(p.text || '').trim() && seqParse(p.text, sequence) != null) p.seqText = true;
    }
    // Bluebeam's Cloud+ (a cloud and its note) is PlanMark's Cloud Callout: the cloud's look, and a
    // note box beside it (its fill white, the clouds' fill their own).
    if (inf.cloudPlus && item.type === 'cloud') {
      const { fill, fillOpacity, fillPattern, hatchSpec, blend, ...rest } = item;
      const ys = item.pts.map((p) => p[1]);
      const x1 = Math.max(...item.pts.map((p) => p[0]));
      const y1 = Math.max(...ys);
      item = { ...rest, type: 'cloudplus', text: '', leaders: [], fontSize: 10, fill: '#ffffff', fillOpacity: 1, rect: [x1 + 20, y1 + 10, x1 + 170, y1 + 30],
        ...(fill ? { cloudFill: fill, cloudFillOpacity: fillOpacity ?? 1 } : {}), ...(fillPattern ? { cloudFillPattern: fillPattern, ...(hatchSpec ? { cloudHatchSpec: hatchSpec } : {}) } : {}), ...(blend ? { cloudBlend: blend } : {}) };
    }
    // Revu's Mode: "drawing" places a copy; "properties" (the usual) draws new markups in its look.
    // (a numbered tool is always placed: each click is the next number)
    tools.push({ name: inf.name, mode: t.mode === 'drawing' || sequence ? 'place' : 'draw', item, cloudPlus: inf.cloudPlus, group: inf.group && item.type !== 'symbol', ...(sequence ? { sequence } : {}), ...(t.link ? { link: t.link } : {}) });
  });
  return { tools, skipped };
}
const KIND_WHY = {
  Stamp: 'stamps from a Revu tool set aren\'t brought in yet (import the stamp\'s PDF under Stamps instead)',
  FileAttachment: 'file attachments aren\'t brought in', Sound: 'sound notes aren\'t brought in',
  Text: 'sticky notes aren\'t brought in yet', Caret: 'carets aren\'t brought in',
};

// ---------- .blx line style sets ----------

// One <Component> as it sits in a PDF's /LineStyle: a dash is its length, a space minus its length,
// letters [text, font, size, bold, italic, upright], a symbol [left, right, scale, fill, type, x, y, …]
// (type 0 starts the outline, 1 a straight piece, 2 a curve point).
function component(c) {
  const a = (k) => c.getAttribute(k);
  const num = (v, d = 0) => (Number.isFinite(+v) && v !== null && v !== '' ? +v : d);
  const on = (v) => /^true$/i.test(String(v || '').trim());
  switch (a('Type')) {
    case 'Dash': return num(a('Width')) > 0 ? num(a('Width')) : null;
    case 'Space': return num(a('Width')) > 0 ? -num(a('Width')) : null;
    case 'Text': {
      const f = (t) => textOf(c, t);
      return [a('Text') || '', f('Font') || 'Helvetica', num(f('Size'), 6), on(f('Bold')), on(f('Italic')), f('Upright') === '' ? true : on(f('Upright'))];
    }
    case 'Vector': {
      const out = [num(a('Left')), num(a('Right')), num(a('Scale'), 1), on(a('Fill'))];
      for (const p of kids(c, 'Point')) out.push(p.getAttribute('Type') === 'Start' ? 0 : p.getAttribute('Type') === 'Curve' ? 2 : 1, num(p.getAttribute('X')), num(p.getAttribute('Y')));
      return out.length > 4 ? out : null;
    }
    default: return null;
  }
}

// The file as { title, types: [PlanMark line types], skipped: [{ name, why }] }. Each line type keeps
// Bluebeam's own description (bb), so markups drawn with it are saved with the same Revu line style.
// Revu's dots have no form in that description that PlanMark knows, so a line style with dots is
// drawn and saved as PlanMark's own (dots and all). A line with no pieces is a solid line. Lines side by
// side (Revu's double lines: walls, roads, ducts…) are all drawn, each at its offset.
export async function parseBlx(xml, fallbackTitle = 'Revu line styles') {
  const root = parseXml(xml, 'BluebeamRevuLineStyleSet', 'line style set (.blx)');
  const title = (await plainText(textOf(root, 'Title'))) || fallbackTitle;
  const types = [];
  const skipped = [];
  for (const s of kids(root, 'LineStyle')) {
    const name = (s.getAttribute('Name') || '').trim();
    if (!name) { skipped.push({ name: '(no name)', why: 'it has no name' }); continue; }
    const scales = s.getAttribute('ScaleWithLineWidth');
    const flag = scales === null ? true : /^true$/i.test(scales);
    const lines = kids(s, 'Line');
    if (!lines.length) { skipped.push({ name, why: 'it has no lines in it' }); continue; }
    const comps = (l) => kids(l, 'Component');
    const hasDots = lines.some((l) => comps(l).some((c) => c.getAttribute('Type') === 'Dot'));
    const bb = [flag, ...lines.map((l) => [+l.getAttribute('Offset') || 0, ...comps(l).map(component).filter((x) => x !== null)])];
    let t;
    if (!hasDots) {
      t = lineTypeFromSpec(bb.map((l, i) => (i && l.length === 1 ? [l[0], 1] : l)), name, 1)?.linePattern; // (drawn solid where a line has no pieces)
      if (t) t.bb = bb;
    }
    else {
      // Piece by piece, line by line, each dot a dot.
      const all = lines.map((l) => {
        const els = [];
        for (const c of comps(l)) {
          if (c.getAttribute('Type') === 'Dot') { els.push({ k: 'dot', size: 1.5 }); continue; }
          const one = component(c);
          if (one !== null) els.push(...(lineTypeFromSpec([flag, [0, one]], name, 1)?.linePattern.els || []));
        }
        if (!comps(l).length) els.push({ k: 'dash', len: 1 }); // (a line with no pieces is solid)
        return { offset: -l.getAttribute('Offset') || 0, els }; // (Bluebeam's is to the line's right)
      }).filter((l) => l.els.length);
      if (all.length) {
        const [first, ...more] = all;
        t = { id: `bb-dots-${hash(JSON.stringify([name, all.length === 1 && !first.offset ? first.els : all]))}`, name, els: first.els, ...(first.offset ? { offset: first.offset } : {}), ...(more.length ? { more } : {}) };
      }
    }
    if (!t) { skipped.push({ name, why: 'nothing in it can be drawn yet' }); continue; }
    const unknown = lines.flatMap(comps).map((c) => c.getAttribute('Type')).filter((k) => !['Dash', 'Space', 'Text', 'Vector', 'Dot'].includes(k));
    if (unknown.length) skipped.push({ name, why: `drawn without its ${[...new Set(unknown)].join(', ')} pieces`, partial: true });
    types.push({ ...t, group: undefined });
  }
  if (!types.length && !skipped.length) throw new Error('This line style set has no line styles in it.');
  return { title, types, skipped };
}
