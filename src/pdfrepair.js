// Repairs, as a PDF is read with pdf-lib, a kind of file history that PDF readers forgive but a
// rewritten file can't carry.
//
// An app that edits a PDF in place (an "incremental update") may replace an object by giving it a
// new generation number: e.g. the catalog "2 0" becomes "2 1" when content credentials are added.
// A later app may then still point at "2 0" (here: the file's trailer, /Root 2 0 R). Readers
// look past that, but pdf-lib keeps both copies and the old pointer, and when PlanMark writes the
// file fresh, "2 0" no longer exists in it: the saved file wouldn't open (the save check stops it
// with "Invalid Root reference").
//
// So: where an object number has several generations, the newest is the object (that's what a
// newer generation means); every reference to the older ones is pointed at it, and the old copies go.
import { PDFDocument, PDFRef, PDFDict, PDFArray, PDFNull, PDFName } from '../vendor/pdf-lib.esm.min.js';

export function repairGenerations(doc) {
  const ctx = doc.context;
  const newest = new Map(); // object number → ref with the highest generation
  let dupes = false;
  for (const [ref] of ctx.enumerateIndirectObjects()) {
    const cur = newest.get(ref.objectNumber);
    if (cur) dupes = true;
    if (!cur || ref.generationNumber > cur.generationNumber) newest.set(ref.objectNumber, ref);
  }
  if (!dupes) return doc;
  const map = new Map();
  for (const [ref] of ctx.enumerateIndirectObjects()) {
    const n = newest.get(ref.objectNumber);
    if (n !== ref) map.set(ref, n);
  }
  // Pointers to an older generation are pointed at the newest, walking each object without recursion
  // (a hostile file's deep nesting can't overflow it). Only when the newest is the same kind of object
  // (a dictionary for a dictionary…); if the number was reused for something unrelated, a pointer to
  // the old one points at nothing (as the PDF standard says of a freed object), not at the stranger.
  // (Dictionaries and streams of a different /Type are different kinds: a freed annotation's number
  // reused for a font isn't the same object.)
  const typeOf = (d) => { const t = d.get(PDFName.of('Type')); return t instanceof PDFName ? t.asString() : ''; };
  const kind = (o) => (o instanceof PDFDict ? `dict${typeOf(o)}` : o instanceof PDFArray ? 'array' : o?.dict instanceof PDFDict ? `stream${typeOf(o.dict)}` : typeof o);
  const target = new Map();
  for (const [old, n] of map) target.set(old, kind(ctx.lookup(old)) === kind(ctx.lookup(n)) ? n : PDFNull);
  const swap = (o) => (o instanceof PDFRef ? target.get(o) || o : o);
  const walk = (root) => {
    const stack = [root];
    const seen = new Set();
    while (stack.length) {
      const o = stack.pop();
      if (!o || seen.has(o)) continue;
      seen.add(o);
      if (o instanceof PDFArray) { for (let i = 0; i < o.size(); i++) { const v = swap(o.get(i)); o.set(i, v); if (!(v instanceof PDFRef)) stack.push(v); } }
      else if (o instanceof PDFDict) { for (const [k, v0] of o.entries()) { const v = swap(v0); o.set(k, v); if (!(v instanceof PDFRef)) stack.push(v); } }
      else if (o?.dict instanceof PDFDict) stack.push(o.dict); // streams
    }
  };
  for (const old of target.keys()) ctx.delete(old);
  for (const [, obj] of ctx.enumerateIndirectObjects()) walk(obj);
  const t = ctx.trailerInfo;
  for (const k of ['Root', 'Info', 'Encrypt']) if (t[k] instanceof PDFRef) t[k] = swap(t[k]);
  // The document's catalog is the one the trailer now names (if it is one).
  const cat = ctx.lookup(t.Root);
  if (cat instanceof PDFDict) doc.catalog = cat;
  return doc;
}

// Every PDFDocument.load in PlanMark goes through the repair (patched once, here).
if (!PDFDocument.load.pmRepair) {
  const load = PDFDocument.load.bind(PDFDocument);
  const patched = async (...args) => repairGenerations(await load(...args));
  patched.pmRepair = true;
  PDFDocument.load = patched;
}
