// Bluebeam page tags: the sheet name, number and revision a Bluebeam set shows for a page.
//
// Bluebeam keeps these inside each sheet's PDF, on the page itself, as
//   /BSITags [ << /Type /Tag /ID /SheetNumber /TagType /Text /Value (C-101) >> … ]
// and reads them from there when it opens a set (the copy in the .bex isn't what it goes by).
// So a set made or changed in PlanMark writes them into the PDFs too, the same way, as a small
// update added to the end of the file (nothing else in the file is touched, signatures stay valid).
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFString, PDFHexString, PDFNumber } from '../vendor/pdf-lib.esm.min.js';
import { incrementalUpdate, isEncrypted } from './sign.js';

const N = PDFName.of;
const load = (bytes) => PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true });
const text = (v) => (v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : v instanceof PDFNumber ? String(v.asNumber()) : v instanceof PDFName ? v.decodeText() : '');

// Bluebeam's revision is a number ("00" is saved as 0); anything else ("A", "1A") stays text.
export function bsiRevision(rev) {
  const r = String(rev ?? '').trim();
  return /^\d{1,9}$/.test(r) ? String(parseInt(r, 10)) : r;
}

// The tags as { SheetNumber, SheetName, RevisionNumber, … } for each page (empty for a page with none).
export function readBsiTagsFrom(doc) {
  return doc.getPages().map((p) => {
    const out = {};
    const arr = p.node.lookupMaybe(N('BSITags'), PDFArray);
    if (!arr) return out;
    for (let i = 0; i < arr.size(); i++) {
      const t = arr.lookupMaybe(i, PDFDict);
      const id = t && text(t.get(N('ID')));
      if (id) out[id] = text(t.lookup(N('Value')));
    }
    return out;
  });
}

export async function readBsiTags(bytes) {
  try { return readBsiTagsFrom(await load(bytes)); } catch { return []; }
}

const TYPES = { RevisionNumber: 'Number' };
const ORDER = ['SheetName', 'SheetNumber', 'RevisionNumber'];

// What a page's tags should be, cleaned up the way Bluebeam keeps them (empty ones left out).
export function bsiWanted(tags) {
  const out = {};
  for (const [k, v] of Object.entries(tags || {})) {
    const val = k === 'RevisionNumber' ? bsiRevision(v) : String(v ?? '').trim();
    if (val !== '') out[k] = val;
  }
  return out;
}

// Plain (…) text the way Bluebeam writes it; accents or other alphabets as Unicode.
const pdfText = (s) => (/^[\x20-\x7e]*$/.test(s) ? PDFString.of(s.replace(/[\\()]/g, (c) => `\\${c}`)) : PDFHexString.fromText(s));

const same = (a, b) => {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
};

// Writes the tags (pageIndex → tags) into the PDF. Tags Bluebeam keeps that PlanMark doesn't set
// (custom ones) are kept as they are. Returns the new bytes, or null when nothing needed changing
// (or the file is password-protected).
export async function writeBsiTags(bytes, wanted) {
  const prevDoc = await load(bytes);
  if (isEncrypted(prevDoc)) return null;
  const have = readBsiTagsFrom(prevDoc);
  const todo = [...wanted.entries()].filter(([i, tags]) => {
    if (i < 0 || i >= have.length) return false;
    const mine = bsiWanted(tags);
    const cur = Object.fromEntries(Object.entries(have[i]).filter(([k]) => k in mine || ORDER.includes(k)));
    return !same(mine, cur);
  });
  if (!todo.length) return null;
  const doc = await load(bytes);
  const pages = doc.getPages();
  for (const [i, tags] of todo) {
    const node = pages[i].node;
    const mine = bsiWanted(tags);
    const old = node.lookupMaybe(N('BSITags'), PDFArray);
    // Custom tags (ones PlanMark doesn't fill in) stay.
    const keep = [];
    if (old) for (let k = 0; k < old.size(); k++) {
      const t = old.lookupMaybe(k, PDFDict);
      const id = t && text(t.get(N('ID')));
      if (id && !(id in mine) && !ORDER.includes(id)) keep.push(old.get(k));
    }
    const ids = [...ORDER.filter((k) => k in mine), ...Object.keys(mine).filter((k) => !ORDER.includes(k))];
    const made = ids.map((id) => doc.context.register(doc.context.obj({
      Type: 'Tag', ID: id, TagType: TYPES[id] || 'Text', Value: pdfText(mine[id]),
    })));
    node.set(N('BSITags'), doc.context.register(doc.context.obj([...made, ...keep])));
  }
  return incrementalUpdate(bytes, prevDoc, doc);
}
