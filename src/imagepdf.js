// Opening PNG, JPEG and TIFF files: each image becomes a one-page PDF (a TIFF, a page for each of
// its pages: tiff.js), so every tool works on it.
//
// Page size comes from the resolution stored in the image (scans record 200–600 dpi, so a scanned
// plan keeps its real paper size and scales stay true). Photos and screenshots usually say 72 or
// 96 dpi, or nothing, which would make a phone photo a 4-foot page; those are fitted to 11" instead.
// JPEG rotation from the camera (EXIF orientation, all eight) is applied so photos come in upright. (TIFFs keep
// any resolution they state, as tiff.js explains: a TIFF's is set by the scanner.)
import { PDFDocument, degrees, pushGraphicsState, popGraphicsState, concatTransformationMatrix, drawObject } from '../vendor/pdf-lib.esm.min.js';
import { isTiff, tiffToPdf, tiffFirstPage, TiffError } from './tiff.js';

export const IMAGE_EXT = /\.(png|jpe?g|tiff?)$/i;
export const isImageFile = (name = '', bytes = null) => IMAGE_EXT.test(name) || (!!bytes && !!imageKind(bytes));

function imageKind(b) {
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (b[0] === 0xff && b[1] === 0xd8) return 'jpg';
  if (isTiff(b)) return 'tif';
  return null;
}

const MIN_REAL_DPI = 100; // below this the stored resolution is a screen/camera default, not a scan
const FIT_LONG_SIDE = 11 * 72; // points
const MAX_SIDE = 200 * 72; // the PDF page-size limit

// (`opts.redraw` takes the fallback below even when pdf-lib could embed the image: for the tests.)
export async function imageToPdf(bytes, opts = {}) {
  const kind = imageKind(bytes);
  if (!kind) throw new Error('This isn\'t a PNG, JPEG or TIFF image.');
  if (kind === 'tif') {
    try { return await tiffToPdf(bytes); } catch (err) {
      if (!(err instanceof TiffError) || !err.unsupported) throw err; // (damaged: not opened half-drawn)
      return tiffFromBrowser(bytes, err);
    }
  }
  // How the camera says to show it: mirrored (left to right) first, then turned clockwise.
  const { mirror, turn } = kind === 'jpg' ? exifTransform(bytes) : { mirror: false, turn: 0 };
  if (kind === 'jpg') bytes = clearExifOrientation(bytes); // (PlanMark does the turning, below)
  const doc = await PDFDocument.create();
  let img;
  try {
    if (opts.redraw) throw new Error('redraw');
    img = kind === 'png' ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
  } catch {
    img = await doc.embedPng(await redrawAsPng(bytes)); // e.g. 16-bit or CMYK images pdf-lib can't take as-is
  }
  const sideways = turn === 90 || turn === 270;
  const pxW = sideways ? img.height : img.width;
  const pxH = sideways ? img.width : img.height;
  const dpi = (kind === 'png' ? pngDpi(bytes) : jpegDpi(bytes)) || 0;
  let scale = dpi >= MIN_REAL_DPI ? 72 / dpi : FIT_LONG_SIDE / Math.max(pxW, pxH);
  scale = Math.min(scale, MAX_SIDE / Math.max(pxW, pxH));
  const w = pxW * scale, h = pxH * scale;
  const page = doc.addPage([w, h]);
  // Where a point of the stored picture lands on the page: (u, d) are fractions of its width from the
  // left and of its height from the top; the page's y runs up.
  const place = (u, d) => {
    if (mirror) u = 1 - u;
    const [x, y] = { 0: [u, d], 90: [1 - d, u], 180: [1 - u, 1 - d], 270: [d, 1 - u] }[turn];
    return [x * w, (1 - y) * h];
  };
  // A PDF image fills the unit square, its top row at the top: three corners give the matrix.
  const [o, ox, oy] = [place(0, 1), place(1, 1), place(0, 0)];
  page.pushOperators(
    pushGraphicsState(),
    concatTransformationMatrix(ox[0] - o[0], ox[1] - o[1], oy[0] - o[0], oy[1] - o[1], o[0], o[1]),
    drawObject(page.node.newXObject('Image', img.ref)),
    popGraphicsState(),
  );
  return doc.save();
}

// A kind of TIFF PlanMark doesn't read itself: the Mac's own reader (Safari's) may. Only for a
// one-page TIFF (it gives the first page alone, and a set missing pages would look complete), at the
// page's own size from the TIFF's resolution; otherwise PlanMark's message stands.
async function tiffFromBrowser(bytes, err) {
  let first;
  try { first = tiffFirstPage(bytes); } catch { throw err; }
  if (first.count !== 1) throw err;
  let bmp;
  try { bmp = await createImageBitmap(new Blob([bytes], { type: 'image/tiff' }), { imageOrientation: 'none' }); } catch { throw err; }
  // the same picture (the reader may have turned it upright already: then the page isn't turned)
  const upright = bmp.width === first.H && bmp.height === first.W && first.W !== first.H && (first.turn === 90 || first.turn === 270);
  if (!upright && !(bmp.width === first.W && bmp.height === first.H)) throw err;
  const c = document.createElement('canvas');
  c.width = bmp.width;
  c.height = bmp.height;
  const x = c.getContext('2d');
  x.fillStyle = '#fff'; // (transparency onto white, as PlanMark's own reading does)
  x.fillRect(0, 0, c.width, c.height);
  x.drawImage(bmp, 0, 0);
  const png = new Uint8Array(await (await new Promise((ok) => c.toBlob(ok, 'image/png'))).arrayBuffer());
  const doc = await PDFDocument.create();
  const img = await doc.embedPng(png);
  const [w, h] = upright ? [first.h, first.w] : [first.w, first.h];
  const page = doc.addPage([w, h]);
  // (a mirrored orientation: the picture drawn flipped)
  const m = upright ? null : first.mirror;
  page.drawImage(img, { x: m === 'h' ? w : 0, y: m === 'v' ? h : 0, width: m === 'h' ? -w : w, height: m === 'v' ? -h : h });
  if (!upright && first.turn) page.setRotation(degrees(first.turn));
  return doc.save();
}

// Falls back on the browser's own decoder.
async function redrawAsPng(bytes) {
  const bmp = await createImageBitmap(new Blob([bytes]));
  const c = document.createElement('canvas');
  c.width = bmp.width;
  c.height = bmp.height;
  c.getContext('2d').drawImage(bmp, 0, 0);
  const blob = await new Promise((ok) => c.toBlob(ok, 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}

// PNG pHYs chunk: pixels per metre (unit 1).
function pngDpi(b) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let p = 8; p + 8 <= b.length;) {
    const len = dv.getUint32(p);
    const type = String.fromCharCode(b[p + 4], b[p + 5], b[p + 6], b[p + 7]);
    if (type === 'pHYs' && len >= 9) return b[p + 16] === 1 ? dv.getUint32(p + 8) * 0.0254 : 0;
    if (type === 'IDAT' || type === 'IEND') return 0;
    p += 12 + len;
  }
  return 0;
}

// JFIF APP0 density, else the EXIF XResolution.
function jpegDpi(b) {
  let dpi = 0;
  eachJpegSegment(b, (marker, p, len) => {
    if (marker === 0xe0 && str(b, p, 5) === 'JFIF\0') {
      const units = b[p + 7], x = (b[p + 8] << 8) | b[p + 9];
      if (units === 1) dpi = x; else if (units === 2) dpi = x * 2.54;
      return !!dpi;
    }
    if (marker === 0xe1 && str(b, p, 6) === 'Exif\0\0') {
      const r = readExif(b, p + 6, len - 6);
      if (r.xres) { dpi = r.unit === 3 ? r.xres * 2.54 : r.xres; return true; }
    }
    return false;
  });
  return dpi;
}

// EXIF orientation 1–8 as a mirror (left to right, done first) and a clockwise turn: 2 mirrored; 3 turned
// 180°; 4 mirrored and 180° (upside down); 5 mirrored and 270°; 6 turned 90°; 7 mirrored and 90°; 8 270°.
const ORIENT = { 2: [true, 0], 3: [false, 180], 4: [true, 180], 5: [true, 270], 6: [false, 90], 7: [true, 90], 8: [false, 270] };
function exifTransform(b) {
  let o = 1;
  eachJpegSegment(b, (marker, p, len) => {
    if (marker !== 0xe1 || str(b, p, 6) !== 'Exif\0\0') return false;
    o = readExif(b, p + 6, len - 6).orientation;
    return true;
  });
  const [mirror, turn] = ORIENT[o] || [false, 0];
  return { mirror, turn };
}

// The JPEG as it goes into the PDF, with its EXIF orientation set to 1 ("as stored"): PlanMark itself turns
// and mirrors it upright on the page (above), so a reader that also obeyed the tag would do it twice. A PDF
// reader shouldn't (the PDF standard has no such tag), but some do: PDF.js, wherever the browser's own JPEG
// decoder (ImageDecoder) is used, as in a Chromium without window.chrome; and the fallback below,
// createImageBitmap, obeys it by default. The rest of the EXIF is kept; the original isn't changed.
function clearExifOrientation(b) {
  let out = b;
  eachJpegSegment(b, (marker, p, len) => {
    if (marker !== 0xe1 || str(b, p, 6) !== 'Exif\0\0') return false;
    const at = readExif(b, p + 6, len - 6).orientationAt;
    if (at !== undefined) {
      out = b.slice();
      const v = p + 6 + at, le = b[p + 6] === 0x49;
      out[v] = le ? 1 : 0; out[v + 1] = le ? 0 : 1;
    }
    return true;
  });
  return out;
}

const str = (b, p, n) => String.fromCharCode(...b.subarray(p, p + n));

// Calls fn(marker, dataStart, dataLength) for each header segment until it returns true.
function eachJpegSegment(b, fn) {
  for (let p = 2; p + 4 <= b.length;) {
    if (b[p] !== 0xff) return;
    const marker = b[p + 1];
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { p += 2; continue; }
    if (marker === 0xda || marker === 0xd9) return; // image data starts
    const len = (b[p + 2] << 8) | b[p + 3];
    if (fn(marker, p + 4, len - 2)) return;
    p += 2 + len;
  }
}

// The few tags we need from the first EXIF directory (IFD0).
function readExif(b, start, len) {
  const out = {};
  if (len < 8) return out;
  const dv = new DataView(b.buffer, b.byteOffset + start, Math.min(len, b.length - start));
  const le = dv.getUint16(0) === 0x4949;
  const u16 = (o) => dv.getUint16(o, le), u32 = (o) => dv.getUint32(o, le);
  try {
    const ifd = u32(4);
    const n = u16(ifd);
    for (let i = 0; i < n; i++) {
      const e = ifd + 2 + i * 12;
      const tag = u16(e);
      if (tag === 0x0112) { out.orientation = u16(e + 8); if (e + 10 <= dv.byteLength) out.orientationAt = e + 8; }
      else if (tag === 0x0128) out.unit = u16(e + 8);
      else if (tag === 0x011a) { const o = u32(e + 8); const d = u32(o + 4); out.xres = d ? u32(o) / d : 0; }
    }
  } catch { /* truncated EXIF: use what was read */ }
  return out;
}
