// Page-level edits on the PDF bytes. Each returns new bytes; the caller remaps markups.
import { PDFDocument, PDFName, PDFArray, PDFDict, PDFNumber, StandardFonts, degrees } from '../vendor/pdf-lib.esm.min.js';
import { appendObjects, isEncrypted, xrefLooksRight } from './sign.js';
import '../vendor/fontkit.umd.min.js'; // self-contained build; defines self.fontkit
import { axes } from './geometry.js';
import { readDoc } from './pdfcache.js';
import { markLayers, settleLayers, pageUnit } from './pdfio.js'; // pages copied from another PDF keep its layers on or off
import { isSigned, mentionsSignature } from './reduce.js';

const load = (bytes) => PDFDocument.load(bytes, { updateMetadata: false });

export async function rotatePage(bytes, index, delta) {
  return rotatePages(bytes, [index], delta);
}

// Turning pages only changes each page's own small entry, so just those entries are added to the
// end of the file (an incremental update) instead of writing a whole drawing set out again, which
// took seconds on big sets. Password-protected files, or anything unexpected, take the long way.
async function quickRotate(bytes, indices, delta) {
  if (!xrefLooksRight(bytes)) return null; // a file whose index is off gets saved whole (and clean) instead
  const doc = await readDoc(bytes); // usually already read when the file opened
  if (isEncrypted(doc)) return null;
  const pages = doc.getPages();
  const changed = [];
  for (const i of new Set(indices)) {
    const page = pages[i];
    if (!page?.ref) return null;
    const node = page.node.clone(); // the shared copy stays as the file was
    node.set(PDFName.of('Rotate'), PDFNumber.of((((page.getRotation().angle + delta) % 360) + 360) % 360));
    changed.push([page.ref, node]);
  }
  return appendObjects(bytes, doc, changed);
}

// order[newIndex] = oldIndex
// A page can take its size, turn and fonts from the group of pages it sits in: written onto the page
// itself first, so they stay when the group goes (pdf-lib drops page groups left empty).
function pinInherited(page) {
  for (const k of ['MediaBox', 'CropBox', 'Rotate', 'Resources']) {
    const key = PDFName.of(k);
    if (page.node.has(key)) continue;
    const v = page.node.getInheritableAttribute(key);
    if (v) page.node.set(key, v);
  }
}
export async function reorderPages(bytes, order) {
  const doc = await load(bytes);
  const pages = doc.getPages();
  pages.forEach(pinInherited);
  for (let i = pages.length - 1; i >= 0; i--) doc.removePage(i);
  order.forEach((old, i) => doc.insertPage(i, pages[old]));
  return doc.save();
}

// Several pages at once (one load and save, so it's one quick step).
export async function rotatePages(bytes, indices, delta) {
  const quick = await quickRotate(bytes, indices, delta).catch(() => null);
  if (quick) return quick;
  const doc = await load(bytes);
  for (const i of indices) {
    const page = doc.getPage(i);
    page.setRotation(degrees((((page.getRotation().angle + delta) % 360) + 360) % 360));
  }
  return doc.save();
}

// A new PDF holding copies of the given pages, in that order (for Copy Page).
export async function extractPages(bytes, indices) {
  const src = await load(bytes);
  const doc = await PDFDocument.create();
  const layers = markLayers(src);
  const copied = await doc.copyPages(src, indices);
  copied.forEach((p) => doc.addPage(p));
  settleLayers(doc, [layers]);
  return doc.save();
}

export async function deletePages(bytes, indices) {
  const doc = await load(bytes);
  for (const i of [...indices].sort((a, b) => b - a)) doc.removePage(i);
  return doc.save();
}

export async function deletePage(bytes, index) {
  const doc = await load(bytes);
  doc.removePage(index);
  return doc.save();
}

// Inserts a blank page at `at` the same size as the page it follows.
// size: [width, height] in points, or null for the size of the page it follows.
export async function insertBlank(bytes, at, size = null, count = 1) {
  const doc = await load(bytes);
  let wh = size;
  if (!wh) {
    const ref = doc.getPage(Math.max(0, Math.min(at - 1, doc.getPageCount() - 1)));
    const { width, height } = ref.getSize();
    wh = [width, height];
  }
  for (let k = 0; k < count; k++) doc.insertPage(at + k, wh);
  return doc.save();
}

const norm = (r) => (((r % 360) + 360) % 360);

// Sets every page box to one rectangle (so the page shows exactly that).
function setBoxes(page, x, y, w, h) {
  page.setMediaBox(x, y, w, h);
  page.setCropBox(x, y, w, h);
  for (const k of ['TrimBox', 'BleedBox', 'ArtBox']) page.node.delete(PDFName.of(k));
}

// Gives pages a new size, given as it's shown (width × height on screen, in points: 1/72 inch on paper,
// whatever units the page counts in itself).
//  mode 'scale': the drawing (and its annotations) is scaled to fit, keeping its proportions, centred.
//  mode 'canvas': the drawing keeps its size; the sheet grows or shrinks around it, pinned at
//                 `anchor` = [ax, ay] (0 = left/bottom, 0.5 = centre, 1 = right/top, as displayed).
// Returns the new bytes and, per page index, the scale applied (for moving markups to match).
export async function resizePages(bytes, indices, { width: wPt, height: hPt, mode = 'scale', anchor = [0.5, 0.5] }) {
  const doc = await load(bytes);
  const scales = {};
  for (const i of indices) {
    const page = doc.getPage(i);
    const unit = pageUnit(page); // (its boxes and drawing are in its own units, /UserUnit, which stay)
    const width = wPt / unit;
    const height = hPt / unit;
    const rot = norm(page.getRotation().angle);
    const box = page.getCropBox(); // the visible area
    const W = rot % 180 ? height : width; // page-space size
    const H = rot % 180 ? width : height;
    let s = 1;
    let cx = box.x + box.width / 2;
    let cy = box.y + box.height / 2;
    if (mode === 'scale') {
      s = Math.min(W / box.width, H / box.height);
      page.scaleContent(s, s);
      page.scaleAnnotations(s, s);
      cx *= s;
      cy *= s;
    } else {
      const { U, V } = axes(rot);
      const wd = rot % 180 ? box.height : box.width; // old size as displayed
      const hd = rot % 180 ? box.width : box.height;
      const shx = (anchor[0] - 0.5) * (wd - width);
      const shy = (anchor[1] - 0.5) * (hd - height);
      cx += U[0] * shx + V[0] * shy;
      cy += U[1] * shx + V[1] * shy;
    }
    setBoxes(page, cx - W / 2, cy - H / 2, W, H);
    scales[i] = s;
  }
  return { bytes: await doc.save(), scales };
}

// PlanMark's own pieces of a page's content (crop outline, header & footer, watermark: each noted on
// the page so it can be taken out again) sit at the start and end of /Contents. Tools that rewrite the
// drawing (Erase, Move, Recolor, Flatten layers) work on what's between and put these back around it,
// so Uncrop and removing the header or watermark still work afterwards.
// Returns { pre: [refs], mid: [refs or one stream], post: [refs] }, or null if there are none or
// they aren't only at the ends.
export const OWNED_KEYS = ['PlanMarkCrop', 'PMHeaderFooter', 'PMWatermark'];
export function splitOwned(node) {
  const owned = new Set();
  for (const k of OWNED_KEYS) { const a = node.lookup(PDFName.of(k)); if (a instanceof PDFArray) a.asArray().forEach((r) => owned.add(String(r))); }
  if (!owned.size) return null;
  const contents = node.lookup(PDFName.of('Contents'));
  if (!(contents instanceof PDFArray)) return null;
  const refs = contents.asArray();
  let a0 = 0;
  while (a0 < refs.length && owned.has(String(refs[a0]))) a0++;
  let a1 = refs.length;
  while (a1 > a0 && owned.has(String(refs[a1 - 1]))) a1--;
  const mid = refs.slice(a0, a1);
  if (!mid.length || mid.some((r) => owned.has(String(r)))) return null;
  return { pre: refs.slice(0, a0), mid, post: refs.slice(a1) };
}

// Crops pages to a rectangle (PDF points, same for every page given), or removes the crop (null).
// poly (optional): crop to an outline. The page is cropped to the box around it and its drawing
// clipped to the outline; the clip's two wrapper streams are noted in /PlanMarkCrop so Uncrop can
// take them out again.
const CROP_KEY = PDFName.of('PlanMarkCrop');
function removeCropClip(doc, page) {
  const mark = page.node.lookup(CROP_KEY);
  if (!(mark instanceof PDFArray)) return;
  const refs = new Set(mark.asArray().map(String));
  const contents = page.node.lookup(PDFName.of('Contents'));
  if (contents instanceof PDFArray) {
    const keep = contents.asArray().filter((r) => !refs.has(String(r)));
    page.node.set(PDFName.of('Contents'), doc.context.obj(keep));
  }
  page.node.delete(CROP_KEY);
}
export async function cropPages(bytes, indices, rect, poly = null) {
  const doc = await load(bytes);
  for (const i of indices) {
    const page = doc.getPage(i);
    const mb = page.getMediaBox();
    removeCropClip(doc, page); // a new crop (or Uncrop) replaces an outline crop
    if (!rect) { page.setCropBox(mb.x, mb.y, mb.width, mb.height); continue; }
    if (poly?.length >= 3) {
      const path = poly.map(([x, y], k) => `${+x.toFixed(3)} ${+y.toFixed(3)} ${k ? 'l' : 'm'}`).join(' ') + ' h';
      const pre = doc.context.register(doc.context.stream(`q ${path} W n\n`));
      const post = doc.context.register(doc.context.stream('\nQ\n'));
      const contents = page.node.lookup(PDFName.of('Contents'));
      const old = contents instanceof PDFArray ? contents.asArray() : contents ? [page.node.get(PDFName.of('Contents'))] : [];
      page.node.set(PDFName.of('Contents'), doc.context.obj([pre, ...old, post]));
      page.node.set(CROP_KEY, doc.context.obj([pre, post]));
    }
    const x0 = Math.max(mb.x, Math.min(rect[0], rect[2]));
    const y0 = Math.max(mb.y, Math.min(rect[1], rect[3]));
    const x1 = Math.min(mb.x + mb.width, Math.max(rect[0], rect[2]));
    const y1 = Math.min(mb.y + mb.height, Math.max(rect[1], rect[3]));
    if (x1 - x0 > 1 && y1 - y0 > 1) page.setCropBox(x0, y0, x1 - x0, y1 - y0);
  }
  return doc.save();
}

// A crop box as distances from each edge of the sheet, [left, bottom, right, top] in points, so the
// same trim (e.g. the title block off) can be reused on other sheets and sets (crop presets).
export async function cropMargins(bytes, index, rect) {
  const doc = await readDoc(bytes); // only read: the copy already in memory
  const mb = doc.getPage(index).getMediaBox();
  const [x0, x1] = [Math.min(rect[0], rect[2]), Math.max(rect[0], rect[2])];
  const [y0, y1] = [Math.min(rect[1], rect[3]), Math.max(rect[1], rect[3])];
  return [x0 - mb.x, y0 - mb.y, mb.x + mb.width - x1, mb.y + mb.height - y1].map((v) => Math.max(0, +v.toFixed(2)));
}

// Crops pages by margins from cropMargins. A page too small for them is left as it is.
export async function cropPagesByMargins(bytes, indices, [l, b, r, t]) {
  const doc = await load(bytes);
  let skipped = 0;
  for (const i of indices) {
    const page = doc.getPage(i);
    const mb = page.getMediaBox();
    const w = mb.width - l - r;
    const h = mb.height - b - t;
    if (w > 1 && h > 1) page.setCropBox(mb.x + l, mb.y + b, w, h); else skipped++;
  }
  return { bytes: await doc.save(), skipped };
}

// Inserts every page of `otherBytes` at `at`. Returns the new bytes and the page count added.
export async function pageCount(bytes) {
  return (await load(bytes)).getPageCount();
}

// indices: which of the other PDF's pages to insert, in that order (all of them if left out).
export async function insertFrom(bytes, at, otherBytes, indices = null) {
  const doc = await load(bytes);
  const src = await load(otherBytes);
  const layers = markLayers(src);
  const copied = await doc.copyPages(src, indices || src.getPageIndices());
  copied.forEach((p, i) => doc.insertPage(at + i, p));
  settleLayers(doc, [layers]);
  return { bytes: await doc.save(), count: copied.length };
}

// Print to an existing PDF: the printed pages go before ('start') or after ('end') the file's own.
// Its bookmarks, links and markups stay as they are. If it names its pages (sheet numbers), the
// names stay on its own pages and the added pages are numbered by position. A signed file is refused:
// it's written out again whole, which breaks every signature in it.
const SIGNED_TARGET = 'It\'s digitally signed, and adding pages would break its signature, so nothing was changed. Print to a new PDF file instead.';
export async function addPagesTo(targetBytes, newBytes, where = 'end') {
  let doc;
  try { doc = await load(targetBytes); } catch (err) {
    if (mentionsSignature(targetBytes)) throw new Error(SIGNED_TARGET);
    if (/encrypt/i.test(err?.message || '')) throw new Error('That PDF has a password or security settings. Open it in PlanMark and remove them first, or pick another file.');
    throw err;
  }
  if (isSigned(doc)) throw new Error(SIGNED_TARGET);
  const src = await load(newBytes);
  const layers = markLayers(src);
  const before = doc.getPageCount();
  const at = where === 'start' ? 0 : before;
  const copied = await doc.copyPages(src, src.getPageIndices());
  copied.forEach((p, i) => doc.insertPage(at + i, p));
  const n = copied.length;
  const labels = doc.catalog.lookup(PDFName.of('PageLabels'));
  const nums = labels instanceof PDFDict ? labels.lookup(PDFName.of('Nums')) : null;
  if (nums instanceof PDFArray) {
    const ctx = doc.context;
    const pairs = [];
    for (let i = 0; i + 1 < nums.size(); i += 2) pairs.push([nums.lookup(i).asNumber(), nums.get(i + 1)]);
    const plain = (start) => ctx.obj({ S: PDFName.of('D'), St: start });
    const out = where === 'start'
      ? [[0, plain(1)], ...pairs.map(([k, v]) => [k + n, v])]
      : [...pairs, [before, plain(before + 1)]];
    labels.set(PDFName.of('Nums'), ctx.obj(out.flat()));
  }
  settleLayers(doc, [layers]);
  return { bytes: await doc.save({ useObjectStreams: true }), count: n, total: before + n };
}

// ---------- headers & footers ----------
//
// Text written into the page itself (like Bluebeam's and Acrobat's), at six spots: left, centre and
// right of the header and of the footer, placed as the page is shown (rotation included). Each page
// remembers which content streams PlanMark added (/PMHeaderFooter), so they can be replaced or
// removed later without touching the drawing.

const HF_KEY = PDFName.of('PMHeaderFooter');
const HF_FONTS = { helvetica: StandardFonts.Helvetica, 'helvetica-bold': StandardFonts.HelveticaBold, times: StandardFonts.TimesRoman, courier: StandardFonts.Courier };

function removeHF(doc, page) {
  const ours = page.node.lookup(HF_KEY);
  if (!(ours instanceof PDFArray)) return false;
  const drop = new Set(ours.asArray().map(String));
  const contents = page.node.lookup(PDFName.of('Contents'));
  if (contents instanceof PDFArray) {
    const keep = contents.asArray().filter((r) => !drop.has(String(r)));
    page.node.set(PDFName.of('Contents'), doc.context.obj(keep));
  }
  page.node.delete(HF_KEY);
  return true;
}

// Removes PlanMark's headers & footers from the given pages.
export async function removeHeaderFooter(bytes, indices) {
  const doc = await load(bytes);
  for (const i of indices) removeHF(doc, doc.getPage(i));
  return doc.save();
}

// slots: { hl, hc, hr, fl, fc, fr } text per page: textFor(slot, pageIndex) → string.
// opts: { font, fontBytes (an installed font's file, else a standard font), size, color: [r, g, b]
// 0..1, top, bottom, side } (margins in points).
export async function applyHeaderFooter(bytes, indices, textFor, opts) {
  const doc = await load(bytes);
  // An installed font (fontBytes, one .ttf/.otf) is embedded with just the letters used.
  let font;
  if (opts.fontBytes) {
    doc.registerFontkit(self.fontkit);
    font = await doc.embedFont(opts.fontBytes, { subset: true });
  } else font = await doc.embedFont(HF_FONTS[opts.font] || StandardFonts.Helvetica);
  const glyphs = opts.fontBytes ? font.embedder?.font : null; // fontkit's font, for an installed one
  const has = (ch) => {
    if (glyphs) return ch === ' ' || glyphs.hasGlyphForCodePoint(ch.codePointAt(0));
    try { font.encodeText(ch); return true; } catch { return false; }
  };
  const safe = (t) => [...t].map((ch) => (has(ch) ? ch : '?')).join('');
  const fs = opts.size;
  const [r, g, b] = opts.color;
  for (const i of indices) {
    const page = doc.getPage(i);
    removeHF(doc, page);
    const box = page.getCropBox();
    const rot = (((page.getRotation().angle % 360) + 360) % 360);
    const side = rot % 180 !== 0;
    const W = side ? box.height : box.width;
    const H = side ? box.width : box.height;
    // Shown position (u right, v up, from the shown bottom-left) → page space, and text direction.
    const toPage = (u, v) => {
      if (rot === 90) return [box.x + box.width - v, box.y + u];
      if (rot === 180) return [box.x + box.width - u, box.y + box.height - v];
      if (rot === 270) return [box.x + v, box.y + box.height - u];
      return [box.x + u, box.y + v];
    };
    const [c, sn] = [[1, 0], [0, 1], [-1, 0], [0, -1]][rot / 90];
    let ops = '';
    for (const slot of ['hl', 'hc', 'hr', 'fl', 'fc', 'fr']) {
      const text = safe(String(textFor(slot, i) || '').replace(/\s+/g, ' ').trim());
      if (!text) continue;
      const w = font.widthOfTextAtSize(text, fs);
      const u = slot[1] === 'l' ? opts.side : slot[1] === 'c' ? (W - w) / 2 : W - opts.side - w;
      const v = slot[0] === 'h' ? H - opts.top - fs * 0.75 : opts.bottom;
      const [x, y] = toPage(u, v);
      ops += `BT /PMHF ${fs} Tf ${c} ${sn} ${-sn} ${c} ${x.toFixed(2)} ${y.toFixed(2)} Tm ${font.encodeText(text).toString()} Tj ET\n`;
    }
    if (!ops) continue;
    // The drawing's own content is wrapped in q … Q so nothing it leaves behind shifts the text.
    const pre = doc.context.register(doc.context.stream('q\n'));
    const post = doc.context.register(doc.context.flateStream(
      `Q\n/Artifact <</Type /Pagination>> BDC\nq ${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg\n${ops}Q\nEMC\n`));
    const contents = page.node.lookup(PDFName.of('Contents'));
    const old = contents instanceof PDFArray ? contents.asArray() : contents ? [page.node.get(PDFName.of('Contents'))] : [];
    page.node.set(PDFName.of('Contents'), doc.context.obj([pre, ...old, post]));
    let res = doc.context.lookupMaybe(page.node.getInheritableAttribute(PDFName.of('Resources')), PDFDict);
    res = res ? res.clone(doc.context) : doc.context.obj({}); // a page of its own, if it was inherited
    page.node.set(PDFName.of('Resources'), res);
    const fonts = doc.context.lookupMaybe(res.get(PDFName.of('Font')), PDFDict)?.clone(doc.context) || doc.context.obj({});
    res.set(PDFName.of('Font'), fonts);
    fonts.set(PDFName.of('PMHF'), font.ref);
    page.node.set(HF_KEY, doc.context.obj([pre, post]));
  }
  return doc.save();
}

// ---------- watermark ----------
// Big see-through letters corner to corner across each page as it's shown ("PRELIMINARY – NOT FOR
// CONSTRUCTION"), written into the page (so it prints and shows everywhere). Like the header and
// footer, each page remembers the streams PlanMark added (/PMWatermark), so adding it again replaces
// it, and it can be removed.
const WM_KEY = PDFName.of('PMWatermark');
function removeWM(doc, page) {
  const ours = page.node.lookup(WM_KEY);
  if (!(ours instanceof PDFArray)) return false;
  const drop = new Set(ours.asArray().map(String));
  const contents = page.node.lookup(PDFName.of('Contents'));
  if (contents instanceof PDFArray) page.node.set(PDFName.of('Contents'), doc.context.obj(contents.asArray().filter((r) => !drop.has(String(r)))));
  page.node.delete(WM_KEY);
  return true;
}
export async function removeWatermark(bytes, indices) {
  const doc = await load(bytes);
  for (const i of indices) removeWM(doc, doc.getPage(i));
  return doc.save();
}
// opts: { text, color: [r, g, b] 0..1, opacity 0..1, outline (letters drawn as outlines) }
export async function applyWatermark(bytes, indices, opts) {
  const doc = await load(bytes);
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  const text = [...String(opts.text || '').replace(/\s+/g, ' ').trim()].map((ch) => { try { font.encodeText(ch); return ch; } catch { return '?'; } }).join('');
  if (!text) return doc.save();
  const [r, g, b] = opts.color || [0.85, 0.1, 0.1];
  const op = Math.max(0.05, Math.min(1, opts.opacity ?? 0.25));
  for (const i of indices) {
    const page = doc.getPage(i);
    removeWM(doc, page);
    const box = page.getCropBox();
    const rot = (((page.getRotation().angle % 360) + 360) % 360);
    const side = rot % 180 !== 0;
    const W = side ? box.height : box.width;
    const H = side ? box.width : box.height;
    // Corner to corner (bottom left to top right as shown), as large as fits with a margin.
    const a = Math.atan2(H, W);
    const w1 = font.widthOfTextAtSize(text, 1);
    const fs = Math.min((Math.hypot(W, H) * 0.8) / w1, Math.min(W, H) * 0.25);
    const tw = w1 * fs;
    // Shown frame (u right, v up from the shown bottom left) to page space.
    const toPage = (u, v) => {
      if (rot === 90) return [box.x + box.width - v, box.y + u];
      if (rot === 180) return [box.x + box.width - u, box.y + box.height - v];
      if (rot === 270) return [box.x + v, box.y + box.height - u];
      return [box.x + u, box.y + v];
    };
    const ang = a + (rot * Math.PI) / 180; // shown angle, turned into page space
    const [c, s] = [Math.cos(ang), Math.sin(ang)];
    // Start so the text's middle is the page's middle.
    const [cx, cy] = [W / 2, H / 2];
    const [u0, v0] = [cx - (Math.cos(a) * tw) / 2 + (Math.sin(a) * fs * 0.35), cy - (Math.sin(a) * tw) / 2 - (Math.cos(a) * fs * 0.35)];
    const [x, y] = toPage(u0, v0);
    const gs = doc.context.obj({ Type: 'ExtGState', ca: op, CA: op });
    const ops = `q /PMWMgs gs ${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg ${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} RG ${opts.outline ? `${Math.max(1, fs / 40).toFixed(2)} w 1 Tr` : '0 Tr'} BT /PMWM ${fs.toFixed(2)} Tf ${c.toFixed(5)} ${s.toFixed(5)} ${(-s).toFixed(5)} ${c.toFixed(5)} ${x.toFixed(2)} ${y.toFixed(2)} Tm ${font.encodeText(text).toString()} Tj ET Q\n`;
    const pre = doc.context.register(doc.context.stream('q\n'));
    const post = doc.context.register(doc.context.flateStream(`Q\n/Artifact <</Type /Pagination /Subtype /Watermark>> BDC\n${ops}EMC\n`));
    const contents = page.node.lookup(PDFName.of('Contents'));
    const old = contents instanceof PDFArray ? contents.asArray() : contents ? [page.node.get(PDFName.of('Contents'))] : [];
    page.node.set(PDFName.of('Contents'), doc.context.obj([pre, ...old, post]));
    let res = doc.context.lookupMaybe(page.node.getInheritableAttribute(PDFName.of('Resources')), PDFDict);
    res = res ? res.clone(doc.context) : doc.context.obj({});
    page.node.set(PDFName.of('Resources'), res);
    const fonts = doc.context.lookupMaybe(res.get(PDFName.of('Font')), PDFDict)?.clone(doc.context) || doc.context.obj({});
    res.set(PDFName.of('Font'), fonts);
    fonts.set(PDFName.of('PMWM'), font.ref);
    const gss = doc.context.lookupMaybe(res.get(PDFName.of('ExtGState')), PDFDict)?.clone(doc.context) || doc.context.obj({});
    res.set(PDFName.of('ExtGState'), gss);
    gss.set(PDFName.of('PMWMgs'), doc.context.register(gs));
    page.node.set(WM_KEY, doc.context.obj([pre, post]));
  }
  return doc.save();
}
