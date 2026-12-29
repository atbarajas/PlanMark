// A short print of each page's drawing, not the markups on it: its content, everything that uses (pictures,
// forms and where they're put, fonts, patterns…), its size and turn. For a live session, to tell a PDF
// whose sheets were put in another order, or whose drawing was changed, in another program. The bytes are
// taken as they're stored, so a program that packs them anew gives other prints for the same drawing: a
// print that differs is a reason to ask, no more.
import { PDFName, PDFDict, PDFRef, PDFArray, PDFNumber, PDFString, PDFHexString, PDFRawStream, decodePDFRawStream } from '../vendor/pdf-lib.esm.min.js';
import { readDoc } from './pdfcache.js';

const hex = (b) => [...new Uint8Array(b)].slice(0, 12).map((x) => x.toString(16).padStart(2, '0')).join('');
const sha = async (data) => hex(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? new TextEncoder().encode(data) : data));

// What an object says that draws nothing (or only how it's stored).
const SKIP = new Set(['Length', 'Parent', 'P', 'StructParent', 'StructParents', 'Metadata', 'PieceInfo', 'LastModified', 'OC', 'Type', 'ProcSet', 'Properties'].map((k) => `/${k}`));

// Saving markups puts a "q" before a page's content and a "Q" after it, in pieces of their own: they draw nothing.
function wrapper(s) {
  if (!(s instanceof PDFRawStream) || s.getContents().length > 40) return false;
  try { return /^[qQ\s]*$/.test(String.fromCharCode(...decodePDFRawStream(s).decode())); } catch { return false; }
}

export async function drawingPrints(bytes) {
  const doc = await readDoc(bytes);
  const ctx = doc.context;
  const known = new Map(); // ref → its print (sheets share title blocks, logos, fonts…)
  const print = async (x) => {
    if (x instanceof PDFRef) {
      if (known.has(x)) return known.get(x);
      known.set(x, 'itself'); // (one that uses itself)
      const p = await sha(await print(ctx.lookup(x)));
      known.set(x, p);
      return p;
    }
    if (x instanceof PDFArray) { const all = []; for (const v of x.asArray()) all.push(await print(v)); return `[${all.join(' ')}]`; }
    if (x instanceof PDFDict) return entries(x);
    if (x?.getContents) return `${await entries(x.dict)}${await sha(x.getContents())}`;
    if (x instanceof PDFNumber) return String(x.asNumber());
    if (x instanceof PDFString || x instanceof PDFHexString) return `(${x.asBytes().join()})`;
    return String(x);
  };
  // (an empty list of fonts, say, is the same as none: saving adds those)
  const entries = async (dict) => {
    const all = [];
    for (const [k, v] of dict.entries()) if (!SKIP.has(String(k))) { const p = await print(v); if (p !== '<<>>' && !(v instanceof PDFRef && p === await none())) all.push(`${k} ${p}`); }
    return `<<${all.sort().join(' ')}>>`;
  };
  let empty = null;
  const none = async () => (empty ??= await sha('<<>>'));
  const out = [];
  for (const page of doc.getPages()) {
    const c = page.node.get(PDFName.of('Contents'));
    const list = ctx.lookup(c);
    const parts = [];
    for (const x of list instanceof PDFArray ? list.asArray() : c ? [c] : []) if (!wrapper(ctx.lookup(x))) parts.push(await print(x instanceof PDFRef ? x : ctx.lookup(x)));
    const res = page.node.Resources();
    const box = [page.getMediaBox(), page.getCropBox()].map((b) => [b.x, b.y, b.width, b.height].join());
    const turn = ((page.getRotation().angle % 360) + 360) % 360;
    const unit = page.node.lookup(PDFName.of('UserUnit'));
    out.push(await sha([...box, turn, unit instanceof PDFNumber ? unit.asNumber() : 1, parts.join(' '), res ? await entries(res) : '<<>>'].join('|')));
  }
  return out;
}

// One print for them all, in order ('' when there are none).
export const printOf = async (prints) => (prints?.length ? sha(prints.join()) : '');

// How this PDF's sheets (now) differ from the session's (was): null when they don't; { moved: the same
// sheets in another order } or { pages: which ones differ, from 0 }.
export function printsDiffer(was, now) {
  if (!Array.isArray(was) || !was.length) return null;
  const pages = now.map((p, i) => (p === was[i] ? -1 : i)).filter((i) => i >= 0);
  if (!pages.length && was.length === now.length) return null;
  return { moved: [...was].sort().join() === [...now].sort().join(), pages };
}
