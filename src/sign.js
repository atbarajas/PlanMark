// Digital signatures (PDF "adbe.pkcs7.detached", the kind Acrobat and Bluebeam make and check).
//
// A signature covers the file's bytes as they were when it was signed: the whole file except the
// gap where the signature itself goes (/ByteRange says which bytes). So once a file is signed it is
// never rewritten. Later changes (more markups, another signature) are appended after the end as an
// incremental update, and each signature keeps covering the version it signed.
//
// This module does the PDF side: writing incremental updates, the signature field with its
// appearance, and reading signatures back. The cryptography (CMS signing with a digital ID, and
// checking a signature and its certificate) is done by the host: the Mac app uses the Keychain.
import {
  PDFDocument, PDFName, PDFDict, PDFArray, PDFRef, PDFNumber, PDFHexString, PDFString, StandardFonts, PDFRawStream, decodePDFRawStream, PDFStream, PDFInvalidObject, PDFNull,
} from '../vendor/pdf-lib.esm.min.js';
import { readDoc } from './pdfcache.js';
import { sameViewports } from './pdfio.js';
import { decryptPdf, sealObjects } from './crypt.js';
import { byteRanges } from './reduce.js';

const N = PDFName.of;
const enc = new TextEncoder();
const ascii = (s) => enc.encode(s);
const latin1 = (b) => new TextDecoder('latin1').decode(b);
const CONTENTS_BYTES = 16384; // room for the signature: certificate chain and all
// With a time stamp, the server's note and its own certificates go in too.
export const STAMPED_BYTES = 32768;

const load = (bytes) => PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true });

export const isEncrypted = (doc) => !!doc.context.trailerInfo.Encrypt;

// The file as it is now, read twice: once to compare with, once to change. A password-protected file
// is read decrypted (its objects keep their numbers), and its security settings come back so what's
// appended is encrypted with the file's own key.
async function openTwice(prev, password = '') {
  const first = await load(prev);
  if (!isEncrypted(first)) return [first, await load(prev), null];
  const { bytes: plain, crypt } = await decryptPdf(prev, password);
  return [await load(plain), await load(plain), crypt];
}

// ---------- incremental updates ----------

function objBytes(ref, obj) {
  const head = ascii(`${ref.objectNumber} ${ref.generationNumber} obj\n`);
  const tail = ascii('\nendobj\n');
  const out = new Uint8Array(head.length + obj.sizeInBytes() + tail.length);
  out.set(head, 0);
  obj.copyBytesInto(out, head.length);
  out.set(tail, out.length - tail.length);
  return out;
}
const serialize = (obj) => { const b = new Uint8Array(obj.sizeInBytes()); obj.copyBytesInto(b, 0); return b; };
function indexOfBytes(hay, needle, from = 0) {
  outer: for (let i = from; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}
const sameBytes = (a, b) => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };

// Where the last cross-reference section starts, and whether it's a table or a stream.
// Whether the file's last cross-reference section is where its startxref says (an old or repaired
// PDF can point a few bytes off; adding an update on top of that would make a damaged file).
export function xrefLooksRight(bytes) {
  try {
    const { at } = lastXref(bytes);
    if (!(at > 0 && at < bytes.length)) return false;
    const head = latin1(bytes.subarray(at, Math.min(bytes.length, at + 400)));
    return /^xref\b/.test(head) || (/^\d+\s+\d+\s+obj\b/.test(head) && /\/Type\s*\/XRef\b/.test(head));
  } catch { return false; }
}

function lastXref(bytes) {
  const tail = latin1(bytes.subarray(Math.max(0, bytes.length - 2048)));
  const m = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(tail) || [...tail.matchAll(/startxref\s+(\d+)/g)].pop();
  if (!m) throw new Error('This PDF has no cross-reference table, so changes can\'t be added after its signatures.');
  const at = +m[1];
  const head = latin1(bytes.subarray(at, at + 8)).trimStart();
  // Its /Size: every object number below it is taken (including object and xref streams, which
  // pdf-lib doesn't list), so new objects must be numbered from there. A table's trailer can be far
  // past its start (a big table of a big drawing set), so it's looked for all the way to the end.
  let from = at;
  if (head.startsWith('xref')) {
    const t = indexOfBytes(bytes, ascii('trailer'), at);
    if (t < 0) throw new Error('This PDF\'s cross-reference table has no trailer, so changes can\'t be added after its signatures.');
    from = t;
  }
  const sect = latin1(bytes.subarray(from, Math.min(bytes.length, from + 65536)));
  const size = +(/\/Size\s+(\d+)/.exec(sect)?.[1] || 0);
  return { at, stream: !head.startsWith('xref'), size };
}

// Gives objects that are new in `doc` numbers no earlier revision uses.
function renumberNew(prevDoc, doc, from) {
  const ctx = doc.context;
  const map = new Map();
  let next = Math.max(from, ctx.largestObjectNumber + 1);
  for (const [ref] of ctx.enumerateIndirectObjects()) {
    if (ref.objectNumber < from && !prevDoc.context.lookup(ref)) map.set(ref, PDFRef.of(next++, 0));
  }
  renumber(doc, map);
}
// Gives objects other numbers (map: old ref -> new), everywhere they're named.
function renumber(doc, map) {
  const ctx = doc.context;
  if (!map.size) return;
  const fix = (o) => {
    if (o instanceof PDFRef) return map.get(o) || o;
    if (o instanceof PDFArray) { for (let i = 0; i < o.size(); i++) o.set(i, fix(o.get(i))); return o; }
    if (o instanceof PDFDict) { for (const [k, v] of o.entries()) o.set(k, fix(v)); return o; }
    if (o?.dict instanceof PDFDict) fix(o.dict); // streams
    return o;
  };
  for (const [, obj] of ctx.enumerateIndirectObjects()) fix(obj);
  for (const k of ['Root', 'Info']) if (ctx.trailerInfo[k]) ctx.trailerInfo[k] = fix(ctx.trailerInfo[k]);
  for (const [o, n] of map) { const obj = ctx.lookup(o); ctx.delete(o); ctx.assign(n, obj); }
}

const concat = (parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};

const randomHex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((x) => x.toString(16).padStart(2, '0')).join('');

// A save made from scratch (pdf-lib) "normalizes" every page: its content is wrapped in two new
// streams holding just "q" and "Q", and empty /XObject and /ExtGState entries are added to its
// resources. Drawn the same, but saved after a signature that's a change to every page's content,
// which Acrobat, Bluebeam and Foxit report as the pages being modified after signing (and which a
// certification allowing only markups or form fill-in forbids). Undo exactly that, where it's all
// that changed, so only what really changed (a page's /Annots, say) is added.
function undoPageWraps(prevDoc, doc) {
  const ctx = doc.context;
  const text = (ref) => {
    const st = ref instanceof PDFRef ? ctx.lookup(ref) : null;
    if (!(st instanceof PDFRawStream)) return null;
    try { return new TextDecoder('latin1').decode(decodePDFRawStream(st).decode()).trim(); } catch { return null; }
  };
  const refsOf = (c, context) => {
    const v = c instanceof PDFRef ? context.lookup(c) : c;
    if (v instanceof PDFArray) return v.asArray().map(String);
    return c instanceof PDFRef ? [String(c)] : null;
  };
  let pages;
  try { pages = doc.getPages(); } catch { return; }
  for (const page of pages) {
    const old = prevDoc.context.lookup(page.ref);
    if (!(old instanceof PDFDict)) continue;
    const node = page.node;
    const nc = node.get(N('Contents'));
    const oc = old.get(N('Contents'));
    const arr = nc instanceof PDFRef ? ctx.lookup(nc) : nc;
    const was = oc && refsOf(oc, prevDoc.context);
    if (arr instanceof PDFArray && was && arr.size() === was.length + 2) {
      const items = arr.asArray();
      const [first, last] = [items[0], items[items.length - 1]];
      if (items.slice(1, -1).map(String).join() === was.join() && text(first) === 'q' && text(last) === 'Q') {
        node.set(N('Contents'), oc instanceof PDFRef ? oc : ctx.obj(was.map((r) => items.find((x) => String(x) === r))));
        ctx.delete(first);
        ctx.delete(last);
      }
    }
    const res = node.lookupMaybe(N('Resources'), PDFDict);
    const oldRes = old.lookupMaybe(N('Resources'), PDFDict);
    if (res && oldRes) {
      for (const k of ['XObject', 'ExtGState', 'Font']) {
        const v = res.lookupMaybe(N(k), PDFDict);
        if (v && !v.keys().length && !oldRes.has(N(k))) res.delete(N(k));
      }
    }
  }
}

// Whether an object of one reading of a file (bc) is the same as one of another (pc), by what they hold,
// following references: a save from scratch can give an old number to something new.
// field: whether the object with this number ("12 0 R") is the same one in both whatever it holds.
function comparer(bc, pc, field = () => false) {
  const str = (x) => x instanceof PDFString || x instanceof PDFHexString;
  // (a page or a layer is the same one whatever its details: those aren't written here)
  const fixed = (ref) => {
    const kind = (c) => { const d = c.lookup(ref); return d instanceof PDFDict ? String(d.get(N('Type'))) : ''; };
    return ['/Page', '/Pages', '/OCG'].includes(kind(pc)) && kind(bc) === kind(pc);
  };
  const known = new Set(); // pairs of references found to be the same
  const same = (a, b) => { // (references one after another, not each inside the last: a long list of bookmarks is a chain)
    const todo = [], seen = new Set();
    const eq = (x, y) => {
      if (x instanceof PDFRef && y instanceof PDFRef) {
        const k = `${x} ${y}`;
        if (!known.has(k) && !seen.has(k) && !(String(x) === String(y) && (field(String(y)) || fixed(y)))) { seen.add(k); todo.push([x, y]); }
        return true;
      }
      const [v, w] = [x instanceof PDFRef ? bc.lookup(x) : x, y instanceof PDFRef ? pc.lookup(y) : y];
      if (str(v) && str(w)) return sameBytes(v.asBytes(), w.asBytes());
      if (!v || !w) return !v && !w;
      if (v instanceof PDFDict && w instanceof PDFDict) return v.keys().length === w.keys().length && v.keys().every((k) => w.has(k) && eq(v.get(k), w.get(k)));
      if (v instanceof PDFArray && w instanceof PDFArray) return v.size() === w.size() && v.asArray().every((q, i) => eq(q, w.get(i)));
      if (v.constructor !== w.constructor) return false;
      if (v instanceof PDFRawStream) return sameBytes(v.contents, w.contents) && eq(v.dict, w.dict);
      return v.dict instanceof PDFDict ? sameBytes(serialize(v), serialize(w)) : v.toString() === w.toString();
    };
    if (!eq(a, b)) return false;
    while (todo.length) { const [x, y] = todo.pop(); if (!eq(bc.lookup(x), pc.lookup(y))) return false; }
    for (const k of seen) known.add(k);
    return true;
  };
  return { same, fixed };
}

// A save from scratch leaves PlanMark's markups out of the file and writes them again, so a new object can get
// the number an old one had. Each is given a number of its own here: an old number then means what it meant.
function freeOldNumbers(prevDoc, doc, from) {
  const pc = prevDoc.context, dc = doc.context;
  const { same, fixed } = comparer(dc, pc);
  const seen = new Set(), map = new Map();
  let next = Math.max(from, dc.largestObjectNumber + 1);
  const isBox = (d) => d instanceof PDFDict && String(d.get(N('Subtype'))) === '/Widget';
  let pages;
  try { pages = doc.getPages(); } catch { return; }
  const todo = pages.flatMap((p) => p.node.lookupMaybe(N('Annots'), PDFArray)?.asArray() || []);
  while (todo.length) {
    const v = todo.pop();
    if (v instanceof PDFRef) {
      if (seen.has(v)) continue;
      seen.add(v);
      const obj = dc.lookup(v);
      if (obj === undefined || fixed(v) || isBox(obj)) continue;
      const had = pc.lookup(v) !== undefined;
      if (had && same(v, v)) continue;
      if (had) map.set(v, PDFRef.of(next++, 0));
      todo.push(obj);
    } else if (v instanceof PDFArray) todo.push(...v.asArray());
    else if (v instanceof PDFDict) todo.push(...v.values());
    else if (v?.dict instanceof PDFDict) todo.push(v.dict);
  }
  renumber(doc, map);
}

// A save made from scratch writes every markup out again as new objects, even the ones that didn't
// change. Saved after a signature, Bluebeam and Foxit list each of those as removed and added again.
// So a markup that's the same as one already in the file (same /NM, same contents, same appearance)
// keeps the file's own object: only markups really added, changed or deleted show up as such.
function keepSameMarkups(prevDoc, doc) {
  const pc = prevDoc.context, dc = doc.context;
  const map = new Map(); // new object number → the file's own ref
  // Whether a (new) and b (the file's) are the same, following references; `pairs` collects the new
  // objects matched to the file's, and is kept only if the whole markup matches.
  const whole = (ref) => { const d = dc.lookup(ref); return d instanceof PDFDict && ['/Page', '/Pages', '/OCG', '/Annot'].includes(String(d.get(N('Type')))); };
  let olderMeasure = false, tried = new Set();
  const same = (a, b, pairs, depth = 0) => {
    if (depth > 60) return false;
    if (a instanceof PDFRef || b instanceof PDFRef) {
      if (!(a instanceof PDFRef && b instanceof PDFRef)) return false;
      if (String(a) === String(b) && pc.lookup(b) !== undefined) return true; // (the same object: a page, say)
      const k = a.objectNumber;
      if (tried.has(`${k} ${b}`)) return true; // (being compared, or the same)
      const had = pc.lookup(a) !== undefined && dc.lookup(a) !== undefined; // an object the file has: not new
      if (had && whole(a)) return false; // (another page, layer or markup; a font, say, can be in the file twice)
      tried.add(`${k} ${b}`);
      if (!had && !pairs.has(k) && !map.has(k)) pairs.set(k, b); // (one that two markups share now can be two in the file, when one was written later)
      return same(dc.lookup(a), pc.lookup(b), pairs, depth + 1);
    }
    const str = (x) => x instanceof PDFString || x instanceof PDFHexString;
    if (str(a) && str(b)) return sameBytes(a.asBytes(), b.asBytes()); // (a decrypted file's strings are all written in hex)
    if (!a || !b || a.constructor !== b.constructor) return false;
    if (a instanceof PDFDict) {
      // (a measurement saved before PlanMark wrote how points turn into its unit: nobody changed it)
      const isNew = (k) => olderMeasure && k === N('TargetUnitConversion') && String(a.get(N('Type'))) === '/Measure' && !b.has(k);
      const ka = a.keys().filter((k) => !isNew(k)), kb = b.keys().map(String).sort();
      if (ka.map(String).sort().join() !== kb.join()) return false;
      return ka.every((k) => same(a.get(k), b.get(k), pairs, depth + 1));
    }
    if (a instanceof PDFArray) return a.size() === b.size() && a.asArray().every((v, i) => same(v, b.get(i), pairs, depth + 1));
    if (a instanceof PDFRawStream) return sameBytes(a.contents, b.contents) && same(a.dict, b.dict, pairs, depth + 1);
    return a.toString() === b.toString();
  };
  let pages, oldPages;
  try { pages = doc.getPages(); oldPages = prevDoc.getPages(); } catch { return; }
  pages.forEach((page, pi) => {
    const annots = page.node.lookupMaybe(N('Annots'), PDFArray);
    const oldAnnots = oldPages[pi]?.node.lookupMaybe(N('Annots'), PDFArray);
    if (!annots || !oldAnnots) return;
    const byName = new Map();
    for (const r of oldAnnots.asArray()) {
      const nm = r instanceof PDFRef ? nameOf(pc, r) : null;
      if (nm !== null) byName.set(nm, r);
    }
    for (const r of annots.asArray()) {
      if (!(r instanceof PDFRef) || pc.lookup(r) !== undefined || map.has(r.objectNumber)) continue; // (not new)
      const d = dc.lookup(r);
      const old = byName.get(nameOf(dc, r));
      if (!old) continue;
      const pairs = new Map();
      tried = new Set();
      olderMeasure = String(d.get(N('IT'))) !== '/PolygonVolume'; // (a volume is written again: Bluebeam's legends add it up wrong without it)
      if (same(r, old, pairs)) for (const [k, v] of pairs) map.set(k, v);
    }
  });
  // Every reference to a matched new object now points at the file's own, and the copies go.
  const fix = (o, depth = 0) => {
    if (depth > 200) return o;
    if (o instanceof PDFRef) return map.get(o.objectNumber) || o;
    if (o instanceof PDFArray) { for (let i = 0; i < o.size(); i++) o.set(i, fix(o.get(i), depth + 1)); return o; }
    if (o instanceof PDFDict) { for (const [k, v] of o.entries()) o.set(k, fix(v, depth + 1)); return o; }
    if (o?.dict instanceof PDFDict) fix(o.dict, depth + 1);
    return o;
  };
  if (map.size) {
    for (const n of map.keys()) dc.delete(PDFRef.of(n, 0));
    for (const [, obj] of dc.enumerateIndirectObjects()) fix(obj);
  }
  const here = { lookup: (x) => dc.lookup(x) ?? pc.lookup(x) }; // (a markup kept is only in the file)
  // The page's list keeps the file's order (a save from scratch puts other apps' annotations and the
  // signature fields first): what was there stays where it was, also a markup written again (the same /NM),
  // or it would come out on top of what it was under. What's new goes where it is among PlanMark's markups,
  // mostly at the end. Only where the markups' own order (their stacking) hasn't changed.
  pages.forEach((page, pi) => {
    const annots = page.node.lookupMaybe(N('Annots'), PDFArray);
    const oldAnnots = oldPages[pi]?.node.lookupMaybe(N('Annots'), PDFArray);
    if (!annots || !oldAnnots) return;
    const cur = annots.asArray();
    const was = oldAnnots.asArray().map(String);
    const place = new Map(); // where each annotation now was in the file: its ref then
    const names = (list, c) => {
      const out = new Map();
      for (const x of list) { const nm = nameOf(c, x); if (nm !== null) out.set(nm, out.has(nm) ? null : String(x)); } // (null: a name given twice)
      return out;
    };
    const [then, now] = [names(oldAnnots.asArray(), pc), names(cur, here)];
    for (const x of cur) {
      const nm = nameOf(here, x);
      const old = nm !== null && now.get(nm) ? then.get(nm) : null;
      if (old) place.set(String(x), old);
    }
    const used = new Set(place.values());
    for (const x of cur) { // (no name, or not one of its own: the same object)
      const k = String(x);
      if (!place.has(k) && was.includes(k) && !used.has(k) && nameOf(here, x) === nameOf(pc, x)) { place.set(k, k); used.add(k); }
    }
    // Another app's annotation or a form field: PlanMark left its object alone, so its place says nothing new.
    const mine = (x) => { const d = here.lookup(x); return d instanceof PDFDict && d.has(N('PMData')) && String(d.get(N('Subtype'))) !== '/Widget'; };
    const at = (x) => was.indexOf(place.get(String(x)));
    const stayed = cur.filter((x) => place.has(String(x)));
    const own = stayed.filter(mine).map(at);
    if (own.some((n, i) => i && n < own[i - 1])) return; // (restacked)
    const order = [...stayed].sort((x, y) => at(x) - at(y));
    // Each new one just under the next of PlanMark's that was there already, or at the end.
    cur.forEach((x, i) => {
      if (place.has(String(x))) return;
      const next = cur.slice(i + 1).find((y) => place.has(String(y)) && mine(y));
      if (next) order.splice(order.indexOf(next), 0, x); else order.push(x);
    });
    if (order.map(String).join() !== cur.map(String).join()) order.forEach((x, i) => annots.set(i, x));
  });
}

// A page's scale that nobody changed stays as the file has it. Written again in PlanMark's own way, even only
// with another name, it makes Bluebeam call the signature before it invalid.
function keepSameScales(prevDoc, doc) {
  let pages;
  try { pages = doc.getPages(); } catch { return; }
  const old = new Map(prevDoc.getPages().map((p) => [String(p.ref), p]));
  for (const page of pages) {
    const was = old.get(String(page.ref));
    if (was && sameViewports(was, page)) page.node.set(N('VP'), was.node.get(N('VP')));
  }
}

// A markup that's written again (edited, or brought up to date by itself: an older PDF's volume or legend)
// keeps the number it has in the file. Under a new number Bluebeam lists it as removed and added after the
// signature.
function keepMarkupNumbers(prevDoc, doc) {
  const pc = prevDoc.context, dc = doc.context;
  const map = new Map();
  let pages, oldPages;
  try { pages = doc.getPages(); oldPages = prevDoc.getPages(); } catch { return; }
  // By name; null for one given twice, which can't be told apart.
  const named = (list, c) => {
    const out = new Map();
    for (const p of list) {
      for (const r of p.node.lookupMaybe(N('Annots'), PDFArray)?.asArray() || []) {
        const nm = r instanceof PDFRef ? nameOf(c, r) : null;
        if (nm !== null) out.set(nm, out.has(nm) ? null : r);
      }
    }
    return out;
  };
  const then = named(oldPages, pc);
  for (const [nm, r] of named(pages, { lookup: (x) => dc.lookup(x) ?? pc.lookup(x) })) { // (one kept is only in the file)
    const old = then.get(nm);
    const d = r && dc.lookup(r);
    if (!old || !d || pc.lookup(r) !== undefined || dc.lookup(old) !== undefined) continue;
    if (String(d.get(N('Subtype'))) === String(pc.lookup(old).get(N('Subtype')))) map.set(r, old);
  }
  renumber(doc, map);
}
const nameOf = (ctx, ref) => {
  const d = ctx.lookup(ref);
  const nm = d instanceof PDFDict ? d.lookup(N('NM')) : null;
  return nm instanceof PDFString || nm instanceof PDFHexString ? nm.decodeText() : null;
};

// ---------- what a signature allows ----------

// What the file's signatures allow after them: 1 no changes, 2 form fill-in and signing, 3 markups too,
// or null when none says. (The strictest counts: a certification, or a signature that locks the document.)
// `doc`: those bytes as already read (a big PDF read again all at once would stop the screen for a second).
async function allowedAfter(bytes, password, doc) {
  const sigs = await readSignatures(bytes, password, doc);
  if (sigs.unread) return 1; // (what one of them allows isn't known: nothing is changed)
  const p = sigs.filter((g) => g.signed && g.mdp).map((g) => g.mdp.p);
  return p.length ? Math.min(...p) : null;
}

// Where markups mustn't change: `doc` (read from the file as it is now) gets only what was filled into the
// form in `built`, and anything kept with the document itself (bookmarks, pay items). Every page, markup,
// legend and picture stays the file's own object, in its order, also where PlanMark would write it
// differently today (an older PDF's volumes and legends).
// Objects are compared by what they hold: a save from scratch can give an old number to something new.
// `pages`: the pages themselves were changed too (turned, added, moved, edited), which the password can allow
// while it doesn't allow markups: those changes are written as well, see keepPages. Answers false when a markup
// of another app's went with them, so this can't be done.
// `lists`: false leaves out what's kept with the document itself (a certification for form fill-in allows none of it).
function keepMarkups(prevDoc, doc, built, { pages = false, lists = true } = {}) {
  const pc = prevDoc.context, bc = built.context, ctx = doc.context;
  const { same, fixed } = comparer(bc, pc, (k) => fields.has(k));
  // The form's fields and their boxes in the file, by number.
  const fields = new Set();
  const acro = (d) => d.catalog.lookupMaybe(N('AcroForm'), PDFDict);
  const walk = (list) => {
    for (const r of list?.asArray() || []) {
      if (!(r instanceof PDFRef) || fields.has(String(r))) continue;
      const d = pc.lookup(r);
      if (!(d instanceof PDFDict)) continue;
      fields.add(String(r));
      walk(d.lookupMaybe(N('Kids'), PDFArray));
    }
  };
  walk(acro(prevDoc)?.lookupMaybe(N('Fields'), PDFArray));
  // Something of `built`'s, for `doc`: what the file has already stays the file's, the rest is added.
  const added = new Map(), waiting = [];
  const bring = (v) => { const out = copy(v); while (waiting.length) { const [ref, obj] = waiting.pop(); ctx.assign(ref, copy(obj)); } return out; };
  const copy = (v) => {
    if (v instanceof PDFRef) {
      const k = String(v);
      if (fields.has(k) || (pc.lookup(v) !== undefined && (fixed(v) || same(v, v)))) return v;
      if (added.has(k)) return added.get(k);
      const obj = bc.lookup(v);
      if (obj === undefined) return v;
      const ref = ctx.nextRef();
      added.set(k, ref);
      waiting.push([ref, obj]);
      return ref;
    }
    if (v instanceof PDFArray) return ctx.obj(v.asArray().map(copy));
    if (v instanceof PDFDict) { const d = ctx.obj({}); for (const [k, x] of v.entries()) d.set(k, copy(x)); return d; }
    if (v instanceof PDFRawStream) return PDFRawStream.of(copy(v.dict), v.contents);
    if (v?.dict instanceof PDFDict) { const c = v.clone(ctx); for (const [k, x] of v.dict.entries()) c.dict.set(k, copy(x)); return c; }
    return v;
  };
  if (pages && !keepPages(prevDoc, doc, built, { same, bring, added })) return false;
  // (an object of the same number that's no longer that field is something else; with the pages, its name and place can be changed too)
  const isField = (b, p) => b instanceof PDFDict && !p.has(N('PMData')) && (pages ? ['Subtype', 'FT'] : ['T', 'Parent', 'Subtype', 'FT']).every((k) => same(b.get(N(k)), p.get(N(k))));
  let filled = false;
  for (const k of fields) {
    const [n, g] = k.split(' ').map(Number);
    const ref = PDFRef.of(n, g);
    const [b, p] = [bc.lookup(ref), pc.lookup(ref)];
    if (!isField(b, p)) continue;
    const d = ctx.lookup(ref);
    for (const key of new Set([...b.keys(), ...p.keys()])) {
      if (!pages && ['Kids', 'Parent', 'P', 'Rect'].some((x) => N(x) === key)) continue;
      if (!b.has(key)) { d.delete(key); filled = true; } else if (!p.has(key) || !same(b.get(key), p.get(key))) { d.set(key, bring(b.get(key))); filled = true; }
    }
  }
  const [form, was, now] = [acro(doc), acro(prevDoc), acro(built)];
  if (pages && form && now && !same(now.get(N('Fields')), was.get(N('Fields')))) { form.set(N('Fields'), bring(now.get(N('Fields')))); filled = true; }
  if (filled && form && now) {
    const empty = (v) => v instanceof PDFDict && v.values().every((x) => empty(x instanceof PDFRef ? bc.lookup(x) : x)); // (pdf-lib adds /DR << /Font << >> >>)
    for (const key of now.keys()) {
      if (key === N('Fields') || (!was.has(key) && empty(now.lookup(key)))) continue;
      if (!was.has(key) || !same(now.get(key), was.get(key))) form.set(key, bring(now.get(key)));
    }
    for (const key of was.keys()) if (!now.has(key)) form.delete(key);
  }
  for (const key of lists ? new Set([...built.catalog.keys(), ...prevDoc.catalog.keys()]) : []) {
    if (['Pages', 'Perms'].some((x) => N(x) === key) || (key === N('AcroForm') && !(pages && !form !== !now))) continue;
    if (!built.catalog.has(key)) doc.catalog.delete(key);
    else if (!prevDoc.catalog.has(key) || !same(built.catalog.get(key), prevDoc.catalog.get(key))) doc.catalog.set(key, bring(built.catalog.get(key)));
  }
  // (a layer's own name, and whether it prints or exports, are in the layer itself)
  const layers = lists && built.catalog.lookupMaybe(N('OCProperties'), PDFDict)?.lookupMaybe(N('OCGs'), PDFArray);
  for (const r of layers ? layers.asArray() : []) {
    const [b, p, d] = [bc, pc, ctx].map((c) => c.lookup(r));
    if (!(r instanceof PDFRef) || !fixed(r) || !(d instanceof PDFDict) || same(b, p)) continue;
    for (const k of new Set([...b.keys(), ...p.keys()])) if (!b.has(k)) d.delete(k); else if (!p.has(k) || !same(b.get(k), p.get(k))) d.set(k, bring(b.get(k)));
  }
  return true;
}
// Whether `built` has other work in what's kept with the document itself than the file (not how the Markups List is
// sorted, or what's only there for Bluebeam).
const LISTS = ['PMPayItems', 'PMEstimate', 'PMColumns', 'PMStitch', 'PMPlanChanges', 'PMPins', 'Outlines', 'PageLabels'].map(N);
function newLists(prevDoc, built) {
  const { same } = comparer(built.context, prevDoc.context);
  return LISTS.some((k) => !same(built.catalog.get(k), prevDoc.catalog.get(k)));
}

// For keepMarkups: the pages of `doc` as they are in `built`, each with the markups the file has on it, as they
// are there. (Nobody changed a markup, so none of them moved, or went with a page.)
function keepPages(prevDoc, doc, built, { same, bring, added }) {
  const pc = prevDoc.context, bc = built.context, ctx = doc.context;
  undoPageWraps(prevDoc, built);
  const listOf = (node) => node.lookupMaybe(N('Annots'), PDFArray)?.asArray() || [];
  const isMarkup = (a) => a instanceof PDFDict && (a.has(N('PMData')) || a.has(N('PMReply')) || !['/Widget', '/Link'].includes(String(a.get(N('Subtype')))));
  const was = prevDoc.getPages(), now = built.getPages();
  const had = new Map(was.map((p) => [String(p.ref), p]));
  // A new page gets its number first: its annotations, and bookmarks, name it.
  const refs = now.map((p) => {
    if (had.has(String(p.ref))) return p.ref;
    const ref = ctx.nextRef();
    ctx.assign(ref, ctx.obj({}));
    added.set(String(p.ref), ref);
    return ref;
  });
  const lists = now.map((p) => {
    const old = had.get(String(p.ref));
    const list = listOf(p.node), olds = old ? listOf(old.node) : [];
    const marks = olds.filter((r) => isMarkup(pc.lookup(r)));
    const byName = new Map(marks.map((r) => [nameOf(pc, r), r]));
    const names = new Set(list.map((r) => nameOf(bc, r)));
    for (const r of list) { const o = byName.get(nameOf(bc, r)); if (o instanceof PDFRef && r instanceof PDFRef && nameOf(bc, r) !== null) added.set(String(r), o); }
    // Another app's that's no longer there (flattened into the page, say), or one on a page brought in.
    const middle = (d, c) => { const q = d.lookup(N('Rect'), PDFArray).asArray().map((v) => c.lookup(v).asNumber()); return [(q[0] + q[2]) / 2, (q[1] + q[3]) / 2]; };
    const there = (r) => {
      const a = pc.lookup(r), nm = nameOf(pc, r), kind = String(a.get(N('Subtype')));
      if (nm !== null && names.has(nm)) return true;
      return list.some((x) => {
        const b = bc.lookup(x);
        if (!(b instanceof PDFDict) || String(b.get(N('Subtype'))) !== kind) return false;
        const [m, n] = [middle(a, pc), middle(b, bc)]; // (one PlanMark has made its own gets a name, and can get a little more room)
        return String(x) === String(r) || Math.hypot(m[0] - n[0], m[1] - n[1]) < 3;
      });
    };
    const gone = old ? marks.some((r) => { const a = pc.lookup(r); return !a.has(N('PMData')) && !a.has(N('PMReply')) && String(a.get(N('Subtype'))) !== '/Popup' && !there(r); })
      : list.some((r) => isMarkup(bc.lookup(r)));
    return gone ? null : { olds, marks, list };
  });
  const lost = was.filter((p) => !now.some((x) => String(x.ref) === String(p.ref)));
  if (lists.includes(null) || lost.some((p) => listOf(p.node).some((r) => { const a = pc.lookup(r); return isMarkup(a) && String(a.get(N('Subtype'))) !== '/Popup'; }))) return false;
  const moved = was.length !== now.length || now.some((p, i) => String(p.ref) !== String(was[i].ref));
  now.forEach((p, i) => {
    const node = ctx.lookup(refs[i]);
    const old = had.get(String(p.ref))?.node;
    for (const key of new Set([...p.node.keys(), ...(old?.keys() || [])])) {
      if (['Annots', 'Parent'].some((x) => N(x) === key) || (old && key === N('VP'))) continue; // (a scale is a markup of PlanMark's)
      if (!p.node.has(key)) node.delete(key);
      else if (!old?.has(key) || !same(p.node.get(key), old.get(key))) node.set(key, bring(p.node.get(key)));
    }
    const { olds, marks, list } = lists[i];
    const rest = list.filter((r) => !isMarkup(bc.lookup(r)));
    const stays = (r) => rest.find((x) => String(x) === String(r));
    const out = [...olds.filter((r) => marks.includes(r) || stays(r)), ...rest.filter((r) => !olds.some((x) => String(x) === String(r))).map(bring)];
    if (out.map(String).join() !== olds.map(String).join()) node.set(N('Annots'), ctx.obj(out));
    if (!moved) return;
    for (const key of ['Resources', 'MediaBox', 'CropBox', 'Rotate']) { if (node.has(N(key))) continue; const v = old ? inherited(node, key) : inherited(p.node, key); if (v) node.set(N(key), old ? v : bring(v)); }
  });
  if (moved) {
    const root = doc.catalog.get(N('Pages'));
    refs.forEach((ref) => ctx.lookup(ref).set(N('Parent'), root));
    ctx.lookup(root).set(N('Kids'), ctx.obj(refs));
    ctx.lookup(root).set(N('Count'), PDFNumber.of(refs.length));
  }
  return true;
}

// Appends to `prev` (the file as it is now) every object of `doc` that's new or different from
// `prevDoc` (prev, freshly loaded), so the result reads exactly as `doc` while prev's bytes stay intact.
export function incrementalUpdate(prev, prevDoc, doc, crypt = null, { ifAny = false } = {}) { // (ifAny: with nothing changed, the same bytes)
  const { at: prevXref, stream, size: prevSize } = lastXref(prev);
  undoPageWraps(prevDoc, doc);
  keepSameScales(prevDoc, doc);
  freeOldNumbers(prevDoc, doc, Math.max(prevSize, prevDoc.context.largestObjectNumber + 1));
  keepSameMarkups(prevDoc, doc);
  keepMarkupNumbers(prevDoc, doc);
  renumberNew(prevDoc, doc, Math.max(prevSize, prevDoc.context.largestObjectNumber + 1));
  const changed = [];
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    const old = prevDoc.context.lookup(ref);
    if (old && old.constructor === obj.constructor && sameBytes(serialize(old), serialize(obj))) continue;
    changed.push([ref, obj]);
  }
  if (ifAny && !changed.length) return prev;
  return writeUpdate(prev, prevDoc, doc, crypt ? sealObjects(crypt, changed) : changed, prevXref, stream, prevSize, crypt);
}

// Appends just these objects ([ref, obj] pairs, each replacing the object with that number) to the
// file `doc` was read from, as an incremental update: a quick change (say a page's turn) without
// writing out the whole file again. `doc` itself isn't changed.
export function appendObjects(prev, doc, changed) {
  const { at, stream, size } = lastXref(prev);
  return writeUpdate(prev, doc, doc, [...changed], at, stream, size);
}

function writeUpdate(prev, prevDoc, doc, changed, prevXref, stream, prevSize, crypt = null) {
  changed.sort((a, b) => a[0].objectNumber - b[0].objectNumber);
  const parts = [prev[prev.length - 1] === 0x0a ? new Uint8Array(0) : ascii('\n')];
  let offset = prev.length + parts[0].length;
  const offsets = [];
  for (const [ref, obj] of changed) {
    const b = objBytes(ref, obj);
    offsets.push([ref.objectNumber, ref.generationNumber, offset]);
    parts.push(b);
    offset += b.length;
  }
  const size = Math.max(doc.context.largestObjectNumber + 1, prevDoc.context.largestObjectNumber + 1, prevSize);
  const t = doc.context.trailerInfo;
  const id0 = t.ID instanceof PDFArray ? t.ID.get(0).toString() : `<${randomHex(16)}>`;
  // An encrypted file's update names the same security settings (the same object, or the same
  // dictionary written out again when the file kept it in its trailer).
  const encEntry = crypt ? ` /Encrypt ${crypt.encRef ? String(crypt.encRef) : crypt.encDict.toString()}` : '';
  const extra = `/Root ${t.Root}${t.Info ? ` /Info ${t.Info}` : ''}${encEntry} /ID [${id0} <${randomHex(16)}>] /Prev ${prevXref}`;
  const xrefAt = offset;
  if (stream) {
    // The file uses a cross-reference stream: the update must use one too.
    const self = size;
    offsets.push([self, 0, xrefAt]);
    const rows = offsets.sort((a, b) => a[0] - b[0]);
    const data = new Uint8Array(rows.length * 7);
    rows.forEach(([, gen, off], i) => {
      const o = i * 7;
      data[o] = 1;
      data[o + 1] = (off >>> 24) & 255; data[o + 2] = (off >>> 16) & 255; data[o + 3] = (off >>> 8) & 255; data[o + 4] = off & 255;
      data[o + 5] = (gen >> 8) & 255; data[o + 6] = gen & 255;
    });
    const index = rows.map(([n]) => `${n} 1`).join(' ');
    parts.push(ascii(`${self} 0 obj\n<< /Type /XRef /Size ${self + 1} /W [1 4 2] /Index [${index}] /Length ${data.length} ${extra} >>\nstream\n`), data,
      ascii(`\nendstream\nendobj\nstartxref\n${xrefAt}\n%%EOF\n`));
  } else {
    let table = 'xref\n';
    for (let i = 0; i < offsets.length;) { // runs of consecutive object numbers
      let j = i;
      while (j + 1 < offsets.length && offsets[j + 1][0] === offsets[j][0] + 1) j++;
      table += `${offsets[i][0]} ${j - i + 1}\n`;
      for (let k = i; k <= j; k++) table += `${String(offsets[k][2]).padStart(10, '0')} ${String(offsets[k][1]).padStart(5, '0')} n\r\n`;
      i = j + 1;
    }
    parts.push(ascii(`${table}trailer\n<< /Size ${size} ${extra} >>\nstartxref\n${xrefAt}\n%%EOF\n`));
  }
  return concat([prev, ...parts]);
}

// Saving a signed file: `built` is the whole document as it should now read (made from scratch, as
// for any save); only its differences are appended to `prev`.
// A password-protected file (`password`: the one it was opened with) gets its changes encrypted.
//
// What its signatures and its password allow is kept to here, whoever asks: the stricter of
// the two. Where one doesn't allow markups (certified for form fill-in or for no changes, or a password that
// allows only form fill-in), only the form and what's kept with the document itself are written (keepMarkups).
// After a signature that doesn't allow markups, only the form: pay items or bookmarks would break it too.
// `markups`: whether the person changed any. true there is refused (an error), and so are new ones when
// it isn't said. `breaks`: write them even so (a separate copy the person agreed to, or a recovery copy).
// `lists`: whether the person changed what's kept with the document itself. Refused after such a signature, as markups are.
// `pages`: its pages were changed: written too where the password allows that, with the markups left as they were.
export async function appendChanges(prev, built, password = '', { markups, lists, breaks = false, pages = false } = {}) {
  const [[prevDoc, again, crypt], doc] = await Promise.all([openTwice(prev, password), load(built)]);
  const p = await allowedAfter(prev, password, prevDoc);
  const locked = p !== null && p < 3;
  const may = crypt && !crypt.owner ? crypt.perms : null; // (opened with the password for reading: what its author allows)
  const noMarkups = locked || (may && !may.annotate);
  if (!noMarkups || (markups && breaks)) return incrementalUpdate(prev, prevDoc, doc, crypt);
  const no = (what) => new Error(locked
    ? `This PDF's signature allows ${p === 1 ? 'no changes' : 'only form fill-in and signing'}, so ${what} can't be saved into it: that would break the signature.`
    : `This PDF's security settings don't allow ${what}. To save them, enter the permissions password (click the padlock at the top).`);
  if (markups || (markups === undefined && !breaks && newMarkups(prevDoc, doc))) throw no('markup changes');
  if (locked && !breaks && (lists || (lists === undefined && newLists(prevDoc, doc)))) throw no('changes to its bookmarks, columns or pay items');
  if (!keepMarkups(prevDoc, again, doc, { pages: pages && !locked && may.modify, lists: !locked || (breaks && lists !== false) })) {
    if (breaks) return incrementalUpdate(prev, prevDoc, doc, crypt);
    throw no('markup changes');
  }
  const out = incrementalUpdate(prev, prevDoc, again, crypt, { ifAny: true });
  if (!breaks && out !== prev) {
    // (changing its pages and content, and filling in its form, are allowed each by itself)
    if (p === 1 || (may && !may.forms && (locked || !may.modify))) throw no('changes');
    if (may && !may.forms && formFilled(prevDoc, again)) throw no('form fill-in');
  }
  return out;
}
// The same for a PDF whose password doesn't allow markups (not signed, so written whole): `prev` with only what
// was filled into the form in `built`, and its changed `pages`. Answers it decrypted, to be protected again.
export async function withMarkupsKept(prev, built, password = '', { pages = false, breaks = false } = {}) {
  const [[prevDoc, again], doc] = await Promise.all([openTwice(prev, password), load(built)]);
  if (!keepMarkups(prevDoc, again, doc, { pages })) {
    if (breaks) return built; // (a recovery copy)
    throw new Error("This PDF's security settings don't allow markup changes. To save them, enter the permissions password (click the padlock at the top).");
  }
  if (pages) dropUnused(again);
  return again.save();
}
// What nothing in the file uses any more (a deleted page, say) doesn't stay in it.
function dropUnused(doc) {
  const ctx = doc.context;
  const used = new Set(), todo = Object.values(ctx.trailerInfo).filter(Boolean);
  while (todo.length) {
    const v = todo.pop();
    if (v instanceof PDFRef) {
      if (used.has(String(v))) continue;
      used.add(String(v));
      todo.push(ctx.lookup(v));
    } else if (v instanceof PDFArray) todo.push(...v.asArray());
    else if (v instanceof PDFDict) todo.push(...v.values());
    else if (v?.dict instanceof PDFDict) todo.push(v.dict);
  }
  for (const [ref] of ctx.enumerateIndirectObjects()) if (!used.has(String(ref))) ctx.delete(ref);
}
// Whether a form field the file has says something else in `doc` (read from the same file, then changed).
function formFilled(prevDoc, doc) {
  const { same } = comparer(doc.context, prevDoc.context);
  return prevDoc.context.enumerateIndirectObjects().some(([ref, was]) => {
    if (!(was instanceof PDFDict) || !(inherited(was, 'FT') instanceof PDFName)) return false;
    const now = doc.context.lookup(ref);
    return now instanceof PDFDict && ['V', 'AS', 'I', 'RV'].some((k) => !same(now.get(N(k)), was.get(N(k))));
  });
}
// Whether `doc` has a markup of PlanMark's that the file doesn't.
function newMarkups(prevDoc, doc) {
  const names = (d) => new Set(d.getPages().flatMap((pg) => (pg.node.lookupMaybe(N('Annots'), PDFArray)?.asArray() || [])
    .filter((r) => { const a = d.context.lookup(r); return a instanceof PDFDict && a.has(N('PMData')); }).map((r) => nameOf(d.context, r)).filter((n) => n !== null)));
  const had = names(prevDoc);
  return [...names(doc)].some((n) => !had.has(n));
}

// ---------- reading signatures ----------

const inherited = (d, key) => {
  for (let n = d, k = 0; n && k < 20; n = n.lookupMaybe(N('Parent'), PDFDict), k++) if (n.has(N(key))) return n.lookup(N(key));
  return undefined;
};
const text = (v) => (v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : '');
const fieldName = (d) => {
  const names = [];
  for (let n = d, k = 0; n && k < 20; n = n.lookupMaybe(N('Parent'), PDFDict), k++) { const t = text(n.lookup(N('T'))); if (t) names.unshift(t); }
  return names.join('.');
};
// "D:20261029143000-05'00'" -> ISO
function isoDate(s) {
  const m = /D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?([Zz+-])?(\d{2})?'?(\d{2})?/.exec(s || '');
  if (!m) return null;
  const off = m[7] === '+' || m[7] === '-' ? (m[7] === '-' ? -1 : 1) * ((+m[8] || 0) * 60 + (+m[9] || 0)) : 0;
  const t = Date.UTC(+m[1], (+m[2] || 1) - 1, +m[3] || 1, +m[4] || 0, +m[5] || 0, +m[6] || 0) - off * 60000;
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

// The DER signature without the zero padding after it.
// (An indefinite-length BER signature, as some tools write, is kept whole: zeros can't be told
// from its own end-of-contents marks without reading it all.)
function derLength(b) {
  if (b.length < 2 || b[0] !== 0x30) return b.length;
  const l = b[1];
  if (l < 0x80) return Math.min(b.length, 2 + l);
  if (l === 0x80) return b.length;
  const n = l & 0x7f;
  if (n > 6 || 2 + n > b.length) return b.length;
  let len = 0;
  for (let i = 0; i < n; i++) len = len * 256 + b[2 + i];
  return Math.min(b.length, 2 + n + len);
}

// Every signature field: [{ name, page, rect, signed, byteRange, cms, signedBytes, revisionEnd,
// coversWhole, wellFormed, reason, location, signer, time, certify }].
// `password`: a password-protected file's (its signatures' names, reasons and dates are encrypted).
// `read`: the file as already read, and decrypted (only looked at here).
// Its `unread` is true when the file has a signature that isn't among them: one that can't be shown or
// checked, and that saving over the file would break.
export async function readSignatures(bytes, password = '', read = null) {
  // Looking for signatures must never stop a file opening: what it can't read is left out.
  const out = [];
  let odd = false;
  const known = new Set(); // the signatures in `out`, as they are in the document
  let hidden = null; // (finds one the document uses that isn't among them)
  let rights = 0; // (usage rights, from Adobe Reader's forms, are signed too, but sign nothing anyone made)
  try { ({ hidden, rights } = await readSignaturesIn(bytes, password, read, out, known, () => { odd = true; })); } catch { odd = true; }
  // Every signature says which bytes it covers. More of those than were found: one that was cleared, which can
  // stay in the file unused, or one that's still in use, or something that couldn't be read to tell.
  if (byteRanges(bytes) - rights > [...known].filter((v) => v.has(N('ByteRange'))).length && (odd || hidden())) out.unread = true;
  return out;
}
async function readSignaturesIn(bytes, password, read, out, known, odd) {
  let doc = read || await readDoc(bytes);
  let encrypted = !read && isEncrypted(doc);
  // An encrypted file is read from a decrypted copy: its catalog and pages may sit in encrypted
  // object streams (as in Caltrans' Standard Specifications), and its signatures' names, reasons
  // and dates are encrypted. Offsets and signature values still come from the bytes on disk
  // (decrypting leaves a signature's /Contents alone, and keeps object numbers). Without the right
  // password, what can be walked as it is still is (names and dates left blank).
  if (encrypted) {
    const plain = await decryptPdf(bytes, password).then((r) => r.bytes, () => null);
    if (plain) {
      doc = await PDFDocument.load(plain, { updateMetadata: false, ignoreEncryption: true });
      encrypted = false;
    } else doc.getPages(); // (throws, so none found, if its structure is encrypted too)
  }
  const seen = new Set();
  const perms = doc.catalog.lookupMaybe(N('Perms'), PDFDict);
  const docMdp = perms?.get(N('DocMDP'));
  const add = (w, pi) => {
    const num = (x, d) => doc.context.lookup(x)?.asNumber?.() ?? d; // numbers can be indirect
    const rect = w.lookupMaybe(N('Rect'), PDFArray)?.asArray().map((n) => num(n, 0)) || [0, 0, 0, 0];
    const vRef = (() => { for (let n = w, k = 0; n && k < 20; n = n.lookupMaybe(N('Parent'), PDFDict), k++) if (n.has(N('V'))) return n.get(N('V')); return null; })();
    const v = vRef ? doc.context.lookup(vRef) : null;
    // Locked: the field is read-only (Ff bit 1) or its box is marked ReadOnly/Locked (as Acrobat's
    // Fill & Sign leaves a form after it writes a signature into the page).
    const ff = inherited(w, 'Ff')?.asNumber?.() ?? 0;
    const f = w.lookup(N('F'))?.asNumber?.() ?? 0;
    const base = { name: fieldName(w) || `Signature ${out.length + 1}`, page: pi, rect, signed: false, locked: !!(ff & 1) || !!(f & 192) };
    if (!(v instanceof PDFDict)) { if (v && v !== PDFNull) odd(); out.push(base); return; }
    const br = v.lookupMaybe(N('ByteRange'), PDFArray)?.asArray().map((n) => num(n, -1)) || [];
    const cv = v.lookup(N('Contents'));
    const cvBytes = cv instanceof PDFHexString ? cv.asBytes() : cv instanceof PDFString ? cv.asBytes() : new Uint8Array(0);
    // The gap the signature leaves out must be its /Contents and nothing else: one hex string,
    // only hex digits and spaces inside, the same bytes as /Contents. (A gap stretched over other
    // objects would leave them unsigned.) The signature checked is the one in the gap.
    const shape = br.length === 4 && br.every(Number.isInteger) && br[0] === 0 && br[1] > 0 && br[2] > br[1] && br[3] >= 0 && br[2] + br[3] <= bytes.length
      && bytes[br[1]] === 0x3c && bytes[br[2] - 1] === 0x3e;
    let raw = new Uint8Array(0);
    let gapOk = false;
    if (shape) {
      const inner = latin1(bytes.subarray(br[1] + 1, br[2] - 1));
      if (/^[0-9a-fA-F\s]*$/.test(inner)) {
        const h = inner.replace(/\s+/g, '');
        const hx = h.length % 2 ? `${h}0` : h;
        const gap = new Uint8Array(hx.length / 2);
        for (let k = 0; k < gap.length; k++) gap[k] = parseInt(hx.substr(k * 2, 2), 16);
        gapOk = sameBytes(gap, cvBytes);
        raw = gap;
      }
    }
    if (!gapOk) raw = cvBytes;
    raw = raw.subarray(0, derLength(raw));
    const wellFormed = shape && gapOk;
    const revisionEnd = wellFormed ? br[2] + br[3] : 0;
    let rest = bytes.length;
    while (rest > revisionEnd && [0x0a, 0x0d, 0x20, 0x00].includes(bytes[rest - 1])) rest--;
    const certify = !!docMdp && String(docMdp) === String(vRef);
    // What the signature allows afterwards (its /Reference transforms, or the field's /Lock):
    // P 1 = no changes, 2 = form fill-in and signing, 3 = those and markups.
    let mdp = null;
    const refs = v.lookupMaybe(N('Reference'), PDFArray);
    for (let k = 0; k < (refs?.size() || 0); k++) {
      const r = refs.lookupMaybe(k, PDFDict);
      const how = String(r?.get(N('TransformMethod')) || '').slice(1);
      const tp = r?.lookupMaybe(N('TransformParams'), PDFDict);
      const pv = tp?.lookup(N('P'))?.asNumber?.();
      if (how === 'DocMDP' && certify) mdp = { kind: 'certify', p: [1, 2, 3].includes(pv) ? pv : 2 };
      else if (how === 'FieldMDP' && [1, 2, 3].includes(pv) && !mdp) mdp = { kind: 'lock', p: pv };
    }
    if (certify && !mdp) mdp = { kind: 'certify', p: 2 };
    const lockDict = (() => { for (let n = w, k = 0; n && k < 20; n = n.lookupMaybe(N('Parent'), PDFDict), k++) { const l = n.lookupMaybe(N('Lock'), PDFDict); if (l) return l; } return null; })();
    const lp = lockDict?.lookup(N('P'))?.asNumber?.();
    if (!mdp && [1, 2, 3].includes(lp)) mdp = { kind: 'lock', p: lp };
    known.add(v);
    out.push({
      ...base, signed: true, byteRange: br, cms: raw, wellFormed, revisionEnd, coversWhole: wellFormed && rest <= revisionEnd,
      signedBytes: wellFormed ? concat([bytes.subarray(0, br[1]), bytes.subarray(br[2], br[2] + br[3])]) : null,
      reason: encrypted ? '' : text(v.lookup(N('Reason'))), location: encrypted ? '' : text(v.lookup(N('Location'))),
      signer: encrypted ? '' : text(v.lookup(N('Name'))), contact: encrypted ? '' : text(v.lookup(N('ContactInfo'))), time: encrypted ? null : isoDate(text(v.lookup(N('M')))),
      subFilter: String(v.get(N('SubFilter')) || '').slice(1), certify, mdp,
      docTimestamp: String(v.get(N('SubFilter')) || '') === '/ETSI.RFC3161',
    });
  };
  doc.getPages().forEach((page, pi) => {
    let annots;
    try { annots = page.node.lookupMaybe(N('Annots'), PDFArray); } catch { odd(); }
    for (let i = 0; i < (annots?.size() || 0); i++) try { // (one thing that can't be read doesn't hide the signatures beside it)
      const w = annots.lookupMaybe(i, PDFDict);
      if (!w || String(w.get(N('Subtype'))) !== '/Widget' || String(inherited(w, 'FT')) !== '/Sig') continue;
      const key = String(annots.get(i));
      if (seen.has(key)) continue;
      seen.add(key);
      add(w, pi);
    } catch { odd(); }
  });
  // Signatures on no page: a field in the form's list with no box anywhere (shown as an invisible one is).
  const fields = (list, type, deep) => {
    for (let i = 0; i < (list?.size() || 0); i++) try {
      const f = list.lookupMaybe(i, PDFDict);
      if (!f || seen.has(f)) continue;
      seen.add(f);
      const ft = f.has(N('FT')) ? String(f.lookup(N('FT'))) : type;
      if (deep < 50) fields(f.lookupMaybe(N('Kids'), PDFArray), ft, deep + 1);
      const v = ft === '/Sig' && f.lookup(N('V'));
      if (v && !(v instanceof PDFDict)) { if (v !== PDFNull) odd(); } else if (v && !known.has(v)) add(f, 0);
    } catch { odd(); }
  };
  try { fields(doc.catalog.lookupMaybe(N('AcroForm'), PDFDict)?.lookupMaybe(N('Fields'), PDFArray), '', 0); } catch { odd(); }
  const usage = ['UR', 'UR3'].map((k) => perms?.lookup(N(k))).filter((d) => d instanceof PDFDict && !known.has(d));
  return { rights: new Set(usage).size, hidden: () => usesSignature(doc, new Set([...known, ...usage])) };
}
// Whether the document uses a signature that isn't one of these (or something that can't be read, which could be one).
function usesSignature(doc, known) {
  const seen = new Set(known);
  const todo = [doc.catalog];
  while (todo.length) {
    let o = todo.pop();
    if (o instanceof PDFRef) o = doc.context.lookup(o);
    if (!o || seen.has(o)) continue;
    if (o instanceof PDFInvalidObject) return true;
    const d = o instanceof PDFStream ? o.dict : o;
    if (d instanceof PDFDict) {
      if (d.has(N('ByteRange')) && d.has(N('Contents'))) return true;
      seen.add(o);
      for (const [, v] of d.entries()) if (v instanceof PDFRef || v instanceof PDFDict || v instanceof PDFArray) todo.push(v);
    } else if (d instanceof PDFArray) {
      seen.add(o);
      for (const v of d.asArray()) if (v instanceof PDFRef || v instanceof PDFDict || v instanceof PDFArray) todo.push(v);
    }
  }
  return false;
}

// ---------- signing ----------

const pad2 = (n) => String(n).padStart(2, '0');
export function pdfDate(d = new Date()) {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  return `D:${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}${sign}${pad2(Math.floor(Math.abs(off) / 60))}'${pad2(Math.abs(off) % 60)}'`;
}

const BR_PLACEHOLDER = 9999999999;

// Adds a signature field (box `rect` on page `page`, in PDF points) with its appearance and an empty
// signature, ready for `fillSignature`. `look`: { lines: [...text], image: { bytes, kind } | null }.
// Returns { bytes, toSign } where toSign is what the digital ID has to sign.
// `lock`: 'none' (others can keep working on it), 'lock' (no changes after this signature), or
// 'certify1' / 'certify2' / 'certify3' (the first signature only: certify, allowing no changes /
// form fill-in and signing / those and markups), as in Acrobat and Revu.
// `reserve`: bytes kept for the signature (STAMPED_BYTES when a time stamp will be added).
// `format`: 'pades' (ETSI.CAdES.detached, the signature built by src/cms.js) or 'pkcs7'
// (adbe.pkcs7.detached, built by the app). `contact`: how to reach the signer (/ContactInfo).
// `invisible`: a signature not shown on the page (as Acrobat's and Open PDF Studio's invisible ones).
// `password`: a password-protected file's (the signature is added encrypted, as Acrobat does).
export async function prepareSignature(prev, { page, rect, field = null, name, reason, location, contact, look, lock = 'none', date = new Date(), reserve = CONTENTS_BYTES, format = 'pkcs7', invisible = false, password = '' }) {
  const [prevDoc, doc, crypt] = await openTwice(prev, password);
  const ctx = doc.context;
  const pageObj = doc.getPages()[page];
  if (!pageObj) throw new Error('That page doesn\'t exist.');
  // Signing into an existing, empty signature field: use its widget and box.
  let target = null;
  if (field) {
    const annots = pageObj.node.lookupMaybe(N('Annots'), PDFArray);
    for (let i = 0; i < (annots?.size() || 0) && !target; i++) {
      const w = annots.lookupMaybe(i, PDFDict);
      if (w && String(inherited(w, 'FT')) === '/Sig' && fieldName(w) === field && !inherited(w, 'V')) target = w;
    }
    if (!target) throw new Error(`The signature field “${field}” is already signed or no longer there.`);
    rect = target.lookup(N('Rect'), PDFArray).asArray().map((v) => ctx.lookup(v)?.asNumber?.() ?? 0);
    invisible = false; // (the field's own box)
  }
  if (invisible) rect = [0, 0, 0, 0];
  const [x0, y0, x1, y1] = [Math.min(rect[0], rect[2]), Math.min(rect[1], rect[3]), Math.max(rect[0], rect[2]), Math.max(rect[1], rect[3])];
  const rot = ((pageObj.getRotation().angle % 360) + 360) % 360;
  const sideways = rot % 180 !== 0;
  const W = sideways ? y1 - y0 : x1 - x0; // the box as it's seen on screen
  const H = sideways ? x1 - x0 : y1 - y0;

  // Appearance: the image (a seal or handwritten signature) on the left, the text on the right.
  const font = invisible ? null : await doc.embedFont(StandardFonts.Helvetica);
  let img = null;
  if (look?.image?.bytes && !invisible) {
    try { img = look.image.kind === 'jpg' ? await doc.embedJpg(look.image.bytes) : await doc.embedPng(look.image.bytes); } catch { img = null; }
  }
  await doc.flush();
  const pad = Math.min(4, H * 0.06);
  let ops = 'q\n';
  let tx = pad;
  const lines = invisible ? [] : (look?.lines || []).filter(Boolean);
  if (img) {
    const boxW = lines.length ? W * 0.42 : W - 2 * pad;
    const s = Math.min(boxW / img.width, (H - 2 * pad) / img.height);
    const iw = img.width * s, ih = img.height * s;
    ops += `q ${iw.toFixed(3)} 0 0 ${ih.toFixed(3)} ${(pad + (boxW - iw) / 2).toFixed(3)} ${((H - ih) / 2).toFixed(3)} cm /Im1 Do Q\n`;
    tx = pad + boxW + pad * 2;
  }
  if (lines.length) {
    const tw = W - tx - pad;
    const widest = Math.max(...lines.map((l) => font.widthOfTextAtSize(l, 1)));
    let size = Math.min(tw / widest, (H - 2 * pad) / (lines.length * 1.2), 16);
    size = Math.max(size, 3);
    const lead = size * 1.2;
    let y = (H + lines.length * lead) / 2 - size;
    ops += `0 g BT /F1 ${size.toFixed(3)} Tf\n`;
    lines.forEach((l) => {
      ops += `1 0 0 1 ${tx.toFixed(3)} ${y.toFixed(3)} Tm ${font.encodeText(l).toString()} Tj\n`;
      y -= lead;
    });
    ops += 'ET\n';
  }
  ops += 'Q\n';
  const a = (rot * Math.PI) / 180;
  const matrix = [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0].map((v) => Math.round(v));
  const resources = font ? { Font: { F1: font.ref } } : {};
  if (img) resources.XObject = { Im1: img.ref };
  const ap = ctx.register(ctx.stream(ops, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, W, H], Matrix: matrix, Resources: resources }));

  const sig = ctx.obj({
    Type: 'Sig', Filter: 'Adobe.PPKLite', SubFilter: format === 'pades' ? 'ETSI.CAdES.detached' : 'adbe.pkcs7.detached',
    ByteRange: [0, BR_PLACEHOLDER, BR_PLACEHOLDER, BR_PLACEHOLDER],
    Contents: PDFHexString.of('0'.repeat(reserve * 2)),
    M: PDFString.of(pdfDate(date)),
    Prop_Build: { App: { Name: 'PlanMark' } },
  });
  if (name) sig.set(N('Name'), PDFHexString.fromText(name));
  if (reason) sig.set(N('Reason'), PDFHexString.fromText(reason));
  if (location) sig.set(N('Location'), PDFHexString.fromText(location));
  if (contact) sig.set(N('ContactInfo'), PDFHexString.fromText(contact));
  const sigRef = ctx.register(sig);
  const certP = { certify1: 1, certify2: 2, certify3: 3 }[lock];
  if (certP) {
    if ((await readSignatures(prev, password)).some((g) => g.signed)) throw new Error('Only the first signature can certify a document. This one already has a signature.');
    sig.set(N('Reference'), ctx.obj([{ Type: 'SigRef', TransformMethod: 'DocMDP', TransformParams: { Type: 'TransformParams', P: certP, V: '1.2' } }]));
    const perms = doc.catalog.lookupMaybe(N('Perms'), PDFDict);
    if (perms) perms.set(N('DocMDP'), sigRef); else doc.catalog.set(N('Perms'), ctx.obj({ DocMDP: sigRef }));
  } else if (lock === 'lock') {
    sig.set(N('Reference'), ctx.obj([{ Type: 'SigRef', TransformMethod: 'FieldMDP', TransformParams: { Type: 'TransformParams', Action: 'All', P: 1, V: '1.2' } }]));
  }
  const lockOf = () => ctx.obj({ Type: 'SigFieldLock', Action: 'All', P: 1 });

  if (target) {
    const holder = target.has(N('T')) ? target : target.lookupMaybe(N('Parent'), PDFDict) || target;
    holder.set(N('V'), sigRef);
    if (lock === 'lock') holder.set(N('Lock'), lockOf());
    target.set(N('AP'), ctx.obj({ N: ap }));
    if (!target.has(N('P'))) target.set(N('P'), pageObj.ref);
    const acro0 = doc.catalog.lookupMaybe(N('AcroForm'), PDFDict);
    acro0?.set(N('SigFlags'), PDFNumber.of(3));
    return finishPrepare(prev, prevDoc, doc, reserve, crypt);
  }

  // The field (and its widget, merged into one dictionary, as Acrobat does).
  let acroRef = doc.catalog.get(N('AcroForm'));
  let acro = doc.catalog.lookupMaybe(N('AcroForm'), PDFDict);
  if (!acro) { acro = ctx.obj({ Fields: [] }); acroRef = ctx.register(acro); doc.catalog.set(N('AcroForm'), acroRef); }
  let fields = acro.lookupMaybe(N('Fields'), PDFArray);
  if (!fields) { fields = ctx.obj([]); acro.set(N('Fields'), fields); }
  const taken = new Set((await readSignatures(prev, password)).map((s) => s.name));
  let n = 1;
  while (taken.has(`Signature${n}`)) n++;
  const widget = ctx.register(ctx.obj({
    Type: 'Annot', Subtype: 'Widget', FT: 'Sig', T: PDFHexString.fromText(`Signature${n}`), V: sigRef,
    Rect: [x0, y0, x1, y1], F: 132, P: pageObj.ref, AP: { N: ap },
  }));
  if (lock === 'lock') ctx.lookup(widget).set(N('Lock'), lockOf());
  fields.push(widget);
  acro.set(N('SigFlags'), PDFNumber.of(3)); // has signatures; append-only
  addAnnot(doc, pageObj, widget);
  return finishPrepare(prev, prevDoc, doc, reserve, crypt);
}

// A document time stamp (as Acrobat's Add Timestamp and PDF Studio's Timestamp make): an invisible
// signature field on the first page whose signature is a time stamp server's token over the file,
// no one's digital ID. Returns what prepareSignature does; the token goes in with fillSignature.
export async function prepareDocTimestamp(prev, { password = '' } = {}) {
  const [prevDoc, doc, crypt] = await openTwice(prev, password);
  const ctx = doc.context;
  const pageObj = doc.getPages()[0];
  if (!pageObj) throw new Error('The PDF has no pages.');
  const sigRef = ctx.register(ctx.obj({
    Type: 'DocTimeStamp', Filter: 'Adobe.PPKLite', SubFilter: 'ETSI.RFC3161',
    ByteRange: [0, BR_PLACEHOLDER, BR_PLACEHOLDER, BR_PLACEHOLDER],
    Contents: PDFHexString.of('0'.repeat(STAMPED_BYTES * 2)),
  }));
  let acro = doc.catalog.lookupMaybe(N('AcroForm'), PDFDict);
  if (!acro) { acro = ctx.obj({ Fields: [] }); doc.catalog.set(N('AcroForm'), ctx.register(acro)); }
  let fields = acro.lookupMaybe(N('Fields'), PDFArray);
  if (!fields) { fields = ctx.obj([]); acro.set(N('Fields'), fields); }
  const taken = new Set((await readSignatures(prev, password)).map((s) => s.name));
  let n = 1;
  while (taken.has(`Timestamp${n}`)) n++;
  const ap = ctx.register(ctx.stream('', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 0, 0] }));
  const widget = ctx.register(ctx.obj({
    Type: 'Annot', Subtype: 'Widget', FT: 'Sig', T: PDFHexString.fromText(`Timestamp${n}`), V: sigRef,
    Rect: [0, 0, 0, 0], F: 132, P: pageObj.ref, AP: { N: ap },
  }));
  fields.push(widget);
  acro.set(N('SigFlags'), PDFNumber.of(3));
  addAnnot(doc, pageObj, widget);
  return finishPrepare(prev, prevDoc, doc, STAMPED_BYTES, crypt);
}

// Adds an annotation to a page's /Annots without touching anything else on the page. (pdf-lib's own
// addAnnot first "normalizes" the page, wrapping its content in new q/Q streams: a change to the
// page's content in the new revision, which Acrobat and others count as the page being modified
// after the earlier signatures, and which a certification allowing only form fill-in and signing
// forbids.)
function addAnnot(doc, pageObj, ref) {
  const annots = pageObj.node.lookupMaybe(N('Annots'), PDFArray);
  if (annots) annots.push(ref);
  else pageObj.node.set(N('Annots'), doc.context.obj([ref]));
}

function finishPrepare(prev, prevDoc, doc, reserve = CONTENTS_BYTES, crypt = null) {
  const bytes = incrementalUpdate(prev, prevDoc, doc, crypt);
  // Find the placeholders and fill in the real byte range.
  const s = latin1(bytes);
  const brText = `/ByteRange [ 0 ${BR_PLACEHOLDER} ${BR_PLACEHOLDER} ${BR_PLACEHOLDER} ]`;
  const brAt = s.lastIndexOf(brText);
  const hole = `<${'0'.repeat(reserve * 2)}>`;
  const cAt = s.indexOf(hole, brAt);
  if (brAt < 0 || cAt < 0) throw new Error('Couldn\'t prepare the signature.');
  const cEnd = cAt + hole.length;
  const range = [0, cAt, cEnd, bytes.length - cEnd];
  const brNew = `/ByteRange [${range.join(' ')}]`.padEnd(brText.length, ' ');
  bytes.set(ascii(brNew), brAt);
  return { bytes, contentsAt: cAt + 1, reserve, toSign: concat([bytes.subarray(0, cAt), bytes.subarray(cEnd)]) };
}

// Puts the CMS signature (DER bytes) into the prepared file.
export function fillSignature(prepared, cms) {
  if (cms.length > (prepared.reserve || CONTENTS_BYTES)) throw new Error('The signature is too large for the space reserved in the file.');
  const hex = [...cms].map((x) => x.toString(16).padStart(2, '0')).join('');
  const out = prepared.bytes.slice();
  out.set(ascii(hex), prepared.contentsAt);
  return out;
}

// The file as it was when a signature was made.
export const signedVersion = (bytes, sig) => bytes.slice(0, sig.revisionEnd);
