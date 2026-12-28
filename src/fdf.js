// Markups as an FDF file: just the markups of a PDF, without the drawing, as Bluebeam Revu
// (Markups › Export / Import), Foxit (Comment › Import / Export) and Acrobat swap them.
//
// An FDF file is PDF syntax with no pages: a catalog whose /FDF dictionary lists the annotations,
// each with the number of the /Page it belongs to (from 0). The annotation dictionaries are the same
// ones a PDF holds, with their appearance streams, so another app draws each markup as PlanMark
// does. A reply or group member names the markup it belongs to by that markup's /NM (a text
// string, as the PDF standard asks for FDF); pop-ups point at their markup by reference.
//
// Exporting lifts the annotations out of the PDF PlanMark saves (markups written in, PlanMark's own
// data /PMData included, so PlanMark reads its own markups back whole). Importing adds the file's
// markups to the PDF's pages as annotations, as a PDF marked up in that app would have them; then
// they're read like any PDF's markups (PlanMark's come back whole, other apps' become PlanMark
// markups where they can).
//
// The idea and layout follow redcolumn's FDF reader and writer (packages/markup/src/fdf.ts),
// Copyright 2026 Colby Gallagher and the redcolumn contributors, Apache License 2.0
// (https://github.com/ColbyGallagher/redcolumn). Written again for PlanMark in plain JavaScript.
import {
  PDFDocument, PDFParser, PDFName, PDFDict, PDFArray, PDFStream, PDFRawStream, PDFRef, PDFNull, PDFNumber, PDFString, PDFHexString,
  decodePDFRawStream,
} from '../vendor/pdf-lib.esm.min.js';
import { disarm, MARKUP_SUBTYPES } from './bax.js';

const N = (k) => PDFName.of(k);
const textOf = (o) => (o instanceof PDFString || o instanceof PDFHexString ? o.decodeText() : null);
const nameOf = (d, k) => d.lookupMaybe(N(k), PDFName)?.decodeText();
const textKey = (d, k) => textOf(d.lookup(N(k))); // (a string kept as its own object is followed)
// A text string as plain PDF text when it can be (what other apps write), UTF-16 otherwise.
const pdfText = (s) => (/^[\x20-\x7e]*$/.test(s) ? PDFString.of(s.replace(/[\\()]/g, '\\$&')) : PDFHexString.fromText(s));
const NOT_MARKUP = new Set(['Link', 'Widget']); // links and form fields have their own ways across
const FILE_MAX = 256 << 20;

// ---- reading an FDF file ----

// The PDF an FDF file names: /F (a string, or a file specification with /UF for names beyond plain
// text), or /UF beside it.
const fileNameOf = (fdf) => {
  const f = fdf.lookup(N('F'));
  if (f instanceof PDFDict) return textOf(f.lookup(N('UF'))) ?? textOf(f.lookup(N('F'))) ?? '';
  return textOf(fdf.lookup(N('UF'))) ?? textOf(f) ?? '';
};

// The file's annotations ({ page, ref, d }), the PDF it names (/F), and PlanMark's stored pictures
// (stamp artwork, photos) its markups use, as importPdf gives them. count: everything but pop-ups.
export async function parseFdf(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (b.length > FILE_MAX) throw new Error('This markup file is far bigger than one should be, so it wasn\'t read.');
  // (it may start with a few stray bytes, as PDFs sometimes do)
  const head = String.fromCharCode(...b.subarray(0, 1024));
  const at = head.indexOf('%FDF-');
  if (at < 0) throw new Error('This isn\'t an FDF markup file (it doesn\'t start with %FDF).');
  // The PDF reader reads FDF as it is, given a PDF header in place of the FDF one.
  const patched = b.slice(at);
  patched.set([0x50, 0x44, 0x46], 1);
  const ctx = await PDFParser.forBytesWithOptions(patched, Infinity, false).parseDocument();
  const root = ctx.lookupMaybe(ctx.trailerInfo.Root, PDFDict);
  const fdf = root?.lookupMaybe(N('FDF'), PDFDict);
  if (!fdf) throw new Error('This isn\'t an FDF markup file (it has no /FDF dictionary).');
  const annots = [];
  const list = fdf.lookupMaybe(N('Annots'), PDFArray);
  for (let i = 0; i < (list?.size() || 0); i++) {
    const ref = list.get(i);
    const d = list.lookupMaybe(i, PDFDict);
    if (!d) continue;
    const page = d.lookupMaybe(N('Page'), PDFNumber)?.asNumber();
    annots.push({ page: Number.isInteger(page) && page >= 0 ? page : 0, ref: ref instanceof PDFRef ? ref : null, d });
  }
  const assets = [];
  const stored = root.lookupMaybe(N('PMAssets'), PDFDict);
  for (const [key, ref] of stored ? stored.entries() : []) {
    try {
      const st = ctx.lookup(ref);
      if (!(st instanceof PDFRawStream)) continue;
      assets.push({ id: key.decodeText(), kind: nameOf(st.dict, 'PMKind') || textKey(st.dict, 'PMKind') || '', name: textKey(st.dict, 'PMName') || '', bytes: decodePDFRawStream(st).decode() });
    } catch { /* a damaged one is left out */ }
  }
  return { ctx, annots, fileName: fileNameOf(fdf), assets, count: annots.filter((a) => nameOf(a.d, 'Subtype') !== 'Popup').length };
}

// Adds an FDF file's markups to the PDF's pages as annotations, on the page with the same number.
// A markup already on its page (the same /NM) is left out, but new replies to it in the file still
// go onto it; so do replies to markups that are in the PDF and not in the file. Importing a file
// twice adds nothing. Only markup kinds come in (no form fields, media, attachments), and actions
// that could run or reach out when the PDF opens are taken out, as for .bax files.
// Returns the new PDF, the added markups' references (strings, as listForeign gives them), the
// pictures PlanMark's markups in it use, and counts (replies: those added to markups already here).
export async function injectFdf(pdfBytes, fdfBytes) {
  const src = await parseFdf(fdfBytes);
  const doc = await PDFDocument.load(pdfBytes, { updateMetadata: false, ignoreEncryption: true });
  const ctx = doc.context;
  const pages = doc.getPages();
  const out = { refs: [], added: 0, planmark: 0, replies: 0, loose: [], already: 0, offPage: 0, leftOut: 0, assets: src.assets, fileName: src.fileName };

  // What each annotation belongs to: a reply or group member its /IRT (by /NM, as FDF asks, or by
  // reference, as some apps write it), a pop-up its /Parent. A name only counts on its own page.
  const byNm = new Map();
  const byRef = new Map();
  for (const a of src.annots) {
    const nm = textKey(a.d, 'NM');
    if (nm && !byNm.has(`${a.page}:${nm}`)) byNm.set(`${a.page}:${nm}`, a);
    if (a.ref) byRef.set(String(a.ref), a);
  }
  const isPopup = (a) => nameOf(a.d, 'Subtype') === 'Popup';
  const belongs = (a) => a.d.has(N('IRT')) || isPopup(a);
  // { owner } (in the file), { name } (an /IRT name nothing in the file has), or {} (none).
  const upOf = (a) => {
    const raw = a.d.get(N('IRT')) ?? (isPopup(a) ? a.d.get(N('Parent')) : undefined);
    if (raw instanceof PDFRef) {
      if (byRef.has(String(raw))) return { owner: byRef.get(String(raw)) };
      const s = textOf(src.ctx.lookup(raw));
      if (s === null) return {};
      return byNm.has(`${a.page}:${s}`) ? { owner: byNm.get(`${a.page}:${s}`) } : { name: s };
    }
    const s = isPopup(a) && !a.d.has(N('IRT')) ? null : textOf(raw);
    if (s === null) return {};
    return byNm.has(`${a.page}:${s}`) ? { owner: byNm.get(`${a.page}:${s}`) } : { name: s };
  };
  // Owners before what belongs to them: by how far each is from the top (a loop counts as far).
  const depth = new Map();
  const depthOf = (a) => {
    if (depth.has(a)) return depth.get(a);
    depth.set(a, 999);
    const up = belongs(a) ? upOf(a).owner : null;
    const n = up ? Math.min(999, depthOf(up) + 1) : belongs(a) ? 1 : 0;
    depth.set(a, n);
    return n;
  };
  const order = [...src.annots].sort((x, y) => depthOf(x) - depthOf(y));

  // Objects from the file get new numbers in the PDF, each copied once (appearances, scales and
  // pictures are often shared). Pages and the file's catalog are never reached.
  const copied = new Map();
  const copy = (o, depth = 0) => {
    if (depth > 64) return PDFNull; // nested deeper than any markup is: cut off
    if (o instanceof PDFRef) {
      const k = String(o);
      if (copied.has(k)) return copied.get(k);
      const target = src.ctx.lookup(o);
      if (target === undefined || (target instanceof PDFDict && ['Page', 'Pages', 'Catalog'].includes(nameOf(target, 'Type')))) { copied.set(k, PDFNull); return PDFNull; }
      const ref = ctx.nextRef();
      copied.set(k, ref); // (before it's copied: a chain that loops back finds it)
      ctx.assign(ref, copy(target, depth + 1));
      return ref;
    }
    if (o instanceof PDFStream) {
      const s = o.clone(ctx);
      for (const [k, v] of s.dict.entries()) s.dict.set(k, copy(v, depth + 1));
      return s;
    }
    if (o instanceof PDFDict) {
      const d = o.clone(ctx);
      // An action kept as its own object is checked like one written in place.
      const act = d.get(N('A'));
      if (act instanceof PDFRef) { const t = src.ctx.lookup(act); if (t instanceof PDFDict) d.set(N('A'), t.clone(src.ctx)); else d.delete(N('A')); } // (read in the file's own terms; copied below)
      disarm(d);
      for (const [k, v] of d.entries()) d.set(k, copy(v, depth + 1));
      return d;
    }
    if (o instanceof PDFArray) {
      const arr = o.clone(ctx);
      for (let i = 0; i < arr.size(); i++) arr.set(i, copy(arr.get(i), depth + 1));
      return arr;
    }
    return o;
  };

  const have = pages.map((page) => {
    const m = new Map();
    for (const r of page.node.Annots()?.asArray() || []) { const d = r instanceof PDFRef ? ctx.lookup(r) : r; const nm = r instanceof PDFRef && d instanceof PDFDict && textKey(d, 'NM'); if (nm && !m.has(nm)) m.set(nm, r); } // (one written in place can't be pointed at)
    return m;
  });
  // Each file annotation: { ref, d, page, made } once it's in the PDF (made: added now), or null if left out.
  const at = new Map();
  for (const a of order) {
    const sub = nameOf(a.d, 'Subtype') || '';
    const top = !belongs(a);
    let target = null; // what it belongs to, in the PDF
    let pi = a.page;
    if (!top) {
      const up = upOf(a);
      if (up.owner) { target = at.get(up.owner)?.ref ? at.get(up.owner) : null; if (target) pi = target.page; } else if (up.name) {
        const r = have[a.page]?.get(up.name);
        if (r) target = { ref: r, d: ctx.lookup(r), page: a.page, made: false };
      }
      // A reply or status to a markup by a name the PDF doesn't have: it may be one of PlanMark's own
      // (PlanMark names its markups by their ids), which the caller can find.
      // (and replies to such a reply: on the same markup). Not a note grouped with it.
      const to = up.name || (up.owner && at.get(up.owner)?.loose);
      if (!target && to && sub === 'Text' && nameOf(a.d, 'RT') !== 'Group') {
        out.loose.push({ to, page: a.page, id: textKey(a.d, 'NM') || '', author: textKey(a.d, 'T') || '', date: textKey(a.d, 'M') || textKey(a.d, 'CreationDate') || '',
          text: textKey(a.d, 'Contents') || '', state: textKey(a.d, 'State') || nameOf(a.d, 'State') || '', model: textKey(a.d, 'StateModel') || nameOf(a.d, 'StateModel') || '' });
        at.set(a, { loose: to });
        continue;
      }
      if (!target) { at.set(a, null); continue; } // belongs to nothing that's here (or that came in)
      // A pop-up for a markup that was already in the PDF: it keeps its own (or gets this one, linked).
      if (isPopup(a) && !target.made && target.d.has(N('Popup'))) { at.set(a, null); continue; }
    }
    if (!(pi < pages.length)) { if (top) out.offPage++; at.set(a, null); continue; }
    if (!MARKUP_SUBTYPES.has(sub) || NOT_MARKUP.has(sub)) { if (top) out.leftOut++; at.set(a, null); continue; }
    const nm = textKey(a.d, 'NM');
    const there = nm ? have[pi].get(nm) : null;
    if (there) { // already in the PDF (from an earlier import): what's new under it still comes in
      if (top) out.already++;
      at.set(a, { ref: there, d: ctx.lookup(there), page: pi, made: false });
      continue;
    }
    const page = pages[pi];
    // The annotation itself, without what only makes sense in the file (its page number, the other
    // file's page, its links to other annotations: set again here, by reference as in a PDF).
    const d = a.d.clone(src.ctx);
    for (const k of ['Page', 'P', 'StructParent', 'IRT', 'Parent', 'Popup']) d.delete(N(k));
    const made = copy(d);
    if (!(made instanceof PDFDict)) { at.set(a, null); continue; }
    const ref = ctx.nextRef();
    made.set(N('P'), page.ref);
    if (target && isPopup(a)) {
      made.set(N('Parent'), target.ref);
      target.d.set(N('Popup'), ref);
    } else if (target) made.set(N('IRT'), target.ref);
    ctx.assign(ref, made);
    page.node.addAnnot(ref);
    if (nm) have[pi].set(nm, ref);
    // (under: it's in a thread on a markup that was already in the PDF)
    const under = !!target && (!target.made || target.under);
    at.set(a, { ref, d: made, page: pi, made: true, under });
    if (top) {
      out.refs.push(String(ref));
      out.added++;
      if (made.has(N('PMData'))) out.planmark++;
    } else if (under && !isPopup(a)) out.replies++;
  }
  out.bytes = await doc.save({ useObjectStreams: false });
  return out;
}

// ---- writing an FDF file ----

const latin1 = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);

// The markups of a PDF (as PlanMark saves it, markups written in) as an FDF file: every annotation
// but links and form fields, each with its page number, with everything it uses (appearances,
// fonts, scales, pop-ups). Each has an /NM (a PlanMark markup's is its id, so the same markup has
// the same name every export, and an app importing it again knows it), and replies and group
// members name their markup by it. `fileName` is the PDF the markups belong to.
export async function exportFdf(pdfBytes, { fileName = '' } = {}) {
  const doc = await PDFDocument.load(pdfBytes, { updateMetadata: false, ignoreEncryption: true });
  const ctx = doc.context;
  const annots = [];
  doc.getPages().forEach((page, pi) => {
    for (const ref of page.node.Annots()?.asArray() || []) {
      const d = ref instanceof PDFRef ? ctx.lookupMaybe(ref, PDFDict) : null;
      if (!d || NOT_MARKUP.has(nameOf(d, 'Subtype'))) continue;
      annots.push({ ref, d, page: pi });
    }
  });
  const ours = new Set(annots.map((a) => String(a.ref)));
  // Names: a PlanMark markup's id; a part of one (a leader, a count's marker, a reply) its
  // markup's name and a number; anything else keeps its own, or gets one.
  const used = new Set(annots.map((a) => textKey(a.d, 'NM')).filter(Boolean));
  const named = new Map();
  const unique = (base) => { let n = base; for (let k = 2; used.has(n); k++) n = `${base}-${k}`; used.add(n); return n; };
  const nameFor = (a, depth = 0) => {
    const k = String(a.ref);
    if (named.has(k)) return named.get(k);
    let nm = textKey(a.d, 'NM');
    if (!nm) {
      let id = null;
      try { id = JSON.parse(textKey(a.d, 'PMData') || 'null')?.id; } catch { /* not ours */ }
      const up = a.d.get(N('IRT')) || a.d.get(N('Parent'));
      const owner = depth < 32 && up instanceof PDFRef ? annots.find((x) => String(x.ref) === String(up)) : null;
      nm = unique(typeof id === 'string' && id ? id : owner ? `${nameFor(owner, depth + 1)}-1` : `PM${a.ref.objectNumber}`);
      a.d.set(N('NM'), pdfText(nm));
    }
    named.set(k, nm);
    return nm;
  };
  for (const a of annots) nameFor(a);
  for (const a of annots) {
    const d = a.d;
    d.set(N('Page'), PDFNumber.of(a.page));
    d.delete(N('P'));
    d.delete(N('StructParent'));
    const irt = d.get(N('IRT'));
    if (irt instanceof PDFRef) {
      if (ours.has(String(irt))) d.set(N('IRT'), pdfText(named.get(String(irt))));
      else d.delete(N('IRT'));
    }
    const pop = d.get(N('Popup'));
    if (pop instanceof PDFRef && !ours.has(String(pop))) d.delete(N('Popup'));
    const par = d.get(N('Parent'));
    if (par instanceof PDFRef && !ours.has(String(par))) d.delete(N('Parent'));
  }

  // The pictures PlanMark's markups use (stamp artwork, photos), for PlanMark to read them back.
  const pmText = annots.map((a) => textKey(a.d, 'PMData') || '').join('\n');
  const assets = ctx.obj({});
  const stored = doc.catalog.lookupMaybe(N('PMAssets'), PDFDict);
  for (const [key, ref] of stored ? stored.entries() : []) if (pmText.includes(`"${key.decodeText()}"`)) assets.set(key, ref);

  // Everything the annotations reach, under its own number.
  const reach = new Map();
  const visit = (o, depth = 0) => {
    if (depth > 200) return;
    if (o instanceof PDFRef) {
      if (reach.has(String(o))) return;
      const target = ctx.lookup(o);
      if (target === undefined) return; // (points at nothing: written as null)
      if (target instanceof PDFDict && ['Page', 'Pages', 'Catalog'].includes(nameOf(target, 'Type'))) return;
      reach.set(String(o), o);
      visit(target, depth + 1);
    } else if (o instanceof PDFArray) for (const x of o.asArray()) visit(x, depth + 1);
    else if (o instanceof PDFStream) visit(o.dict, depth + 1);
    else if (o instanceof PDFDict) for (const [, v] of o.entries()) visit(v, depth + 1);
  };
  for (const a of annots) visit(a.ref);
  visit(assets);

  const root = ctx.nextRef();
  const fdf = ctx.obj({ Annots: annots.map((a) => a.ref) });
  // The PDF, as a path in PDF form (/Users/… or /C/Users/…, as Acrobat writes it) when PlanMark
  // knows where it is: Foxit and Acrobat open it when the FDF is opened by itself. A name beyond
  // plain text goes in /UF too, with /F spelled in plain letters.
  if (fileName) {
    const p = String(fileName).replace(/\\/g, '/').replace(/^([A-Za-z]):\//, '/$1/');
    const plain = /^[\x20-\x7e]*$/.test(p);
    fdf.set(N('F'), plain ? pdfText(p) : ctx.obj({ Type: 'Filespec', F: pdfText(p.normalize('NFKD').replace(/[^\x20-\x7e]/g, '_')), UF: PDFHexString.fromText(p) }));
  }
  const catalog = ctx.obj({ FDF: fdf });
  if (assets.keys().length) catalog.set(N('PMAssets'), assets);
  const chunks = [latin1('%FDF-1.2\n%\xe2\xe3\xcf\xd3\n')];
  const write = (ref, obj) => {
    const body = new Uint8Array(obj.sizeInBytes());
    obj.copyBytesInto(body, 0);
    chunks.push(latin1(`${ref.objectNumber} ${ref.generationNumber} obj\n`), body, latin1('\nendobj\n'));
  };
  for (const ref of [...reach.values()].sort((x, y) => x.objectNumber - y.objectNumber)) {
    const o = ctx.lookup(ref);
    if (o !== undefined) write(ref, dropDangling(o, reach));
  }
  write(root, dropDangling(catalog, reach));
  chunks.push(latin1(`trailer\n<</Root ${root.objectNumber} 0 R>>\n%%EOF\n`));
  const bytes = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) { bytes.set(c, at); at += c.length; }
  return { bytes, count: annots.filter((a) => !a.d.has(N('IRT')) && nameOf(a.d, 'Subtype') !== 'Popup').length };
}

// References to objects that aren't in the file (pages, the document's catalog) become null.
function dropDangling(o, reach, depth = 0) {
  if (depth > 200) return o;
  const fix = (v) => (v instanceof PDFRef && !reach.has(String(v)) ? PDFNull : v);
  if (o instanceof PDFStream) { dropDangling(o.dict, reach, depth + 1); return o; }
  if (o instanceof PDFDict) { for (const [k, v] of o.entries()) { o.set(k, fix(v)); if (!(v instanceof PDFRef)) dropDangling(v, reach, depth + 1); } return o; }
  if (o instanceof PDFArray) { for (let i = 0; i < o.size(); i++) { const v = o.get(i); o.set(i, fix(v)); if (!(v instanceof PDFRef)) dropDangling(v, reach, depth + 1); } return o; }
  return o;
}
