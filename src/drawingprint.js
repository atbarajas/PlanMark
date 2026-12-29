// A short print of each page's drawing: what it draws (its content, and the pictures and forms that uses),
// not the markups on it. For a live session, to tell a PDF whose sheets were put in another order, or whose
// drawing was changed, in another program. The bytes are taken as they're stored, so a program that packs
// them anew gives other prints for the same drawing: a print that differs is a reason to ask, no more.
import { PDFName, PDFDict, PDFRef, PDFArray, PDFRawStream, decodePDFRawStream } from '../vendor/pdf-lib.esm.min.js';
import { readDoc } from './pdfcache.js';

const hex = (b) => [...new Uint8Array(b)].slice(0, 12).map((x) => x.toString(16).padStart(2, '0')).join('');

// Saving markups puts a "q" before a page's content and a "Q" after it, in pieces of their own: they draw nothing.
function wrapper(s) {
  if (!(s instanceof PDFRawStream) || s.getContents().length > 40) return false;
  try { return /^[qQ\s]*$/.test(String.fromCharCode(...decodePDFRawStream(s).decode())); } catch { return false; }
}

export async function drawingPrints(bytes) {
  const doc = await readDoc(bytes);
  const ctx = doc.context;
  const known = new Map(); // ref → its print (sheets share title blocks, logos…)
  const sha = async (data) => hex(await crypto.subtle.digest('SHA-256', data));
  const stream = async (x, depth) => {
    const s = ctx.lookup(x);
    if (!s?.getContents) return '';
    if (x instanceof PDFRef && known.has(x)) return known.get(x);
    if (x instanceof PDFRef) known.set(x, ''); // (one that draws itself)
    const out = `${await sha(s.getContents())}${depth < 5 ? await drawn(s.dict?.lookup(PDFName.of('Resources')), depth + 1) : ''}`;
    if (x instanceof PDFRef) known.set(x, out);
    return out;
  };
  const drawn = async (res, depth) => {
    const xo = res instanceof PDFDict ? res.lookup(PDFName.of('XObject')) : null;
    if (!(xo instanceof PDFDict)) return '';
    const all = [];
    for (const [, v] of xo.entries()) all.push(await stream(v, depth));
    return all.sort().join('');
  };
  const out = [];
  for (const page of doc.getPages()) {
    const c = page.node.get(PDFName.of('Contents'));
    const list = ctx.lookup(c);
    const parts = [];
    for (const x of list instanceof PDFArray ? list.asArray() : c ? [c] : []) if (!wrapper(ctx.lookup(x))) parts.push(await stream(x, 0));
    out.push(await sha(new TextEncoder().encode(`${parts.join(' ')}|${await drawn(page.node.Resources(), 0)}`)));
  }
  return out;
}

// How this PDF's sheets (now) differ from the session's (was): null when they don't; { moved: the same
// sheets in another order } or { pages: which ones differ, from 0 }.
export function printsDiffer(was, now) {
  if (!Array.isArray(was) || !was.length) return null;
  const pages = now.map((p, i) => (p === was[i] ? -1 : i)).filter((i) => i >= 0);
  if (!pages.length && was.length === now.length) return null;
  return { moved: [...was].sort().join() === [...now].sort().join(), pages };
}
