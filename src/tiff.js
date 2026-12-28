// Opening TIFF files (scans, plotter output, fax): each page of the TIFF becomes a page of a new PDF,
// at its scanned size, so a scanned sheet keeps its scale.
//
// Black-and-white scans (CCITT Group 3 and 4 fax compression) and JPEG-compressed ones go into the PDF
// as they are: PDF has the same compressions, so nothing is decoded or recompressed, a big G4 plan
// sheet stays small, and nothing is lost. Everything else (LZW, ZIP/Deflate, PackBits or none) is read
// here and stored with Flate. Each strip or tile is its own picture on the page, so files of any
// strip layout go in without being put back together.
//
// Read: baseline and extended TIFF, Intel (II) or Motorola (MM) byte order, several pages, strips or
// tiles; black & white, gray, palette, RGB and CMYK, 1 to 16 bits a sample (unsigned), an alpha
// channel put onto white; the LZW / Deflate horizontal predictor; FillOrder 2; all eight orientations.
// Not read (said so): BigTIFF, the old JPEG compression (6), JBIG and other rare ones, signed or
// floating-point samples, and YCbCr or Lab other than in JPEG.
//
// Nothing is guessed: a page whose picture data is missing, cut short or doesn't decode to its full
// size isn't opened (a plan with a blank band in it would look complete). Fax and JPEG data go to the
// PDF reader as they are, so their insides are checked by it, not here (JPEG's own size is checked).
import { PDFDocument, PDFName, PDFHexString, degrees } from '../vendor/pdf-lib.esm.min.js';

// (BigTIFF too, 43 for 42, so that opening one says what it is rather than "not an image".)
export const isTiff = (b) => !!b && b.length > 8 && ((b[0] === 0x49 && b[1] === 0x49 && (b[2] === 0x2a || b[2] === 0x2b) && b[3] === 0) || (b[0] === 0x4d && b[1] === 0x4d && b[2] === 0 && (b[3] === 0x2a || b[3] === 0x2b)));

const FIT_LONG_SIDE = 11 * 72; // a page with no physical size: fitted to 11", as photos are
const MAX_SIDE = 200 * 72; // the PDF page-size limit
const MAX_PAGES = 2000;
const MAX_PX = 1 << 18; // pixels a side (262,144: a 200" sheet at 1,200 dpi is 240,000)
const MAX_WORK = 768 * 1024 * 1024; // bytes reading one strip or tile may hold at once (memory)
const MAX_TOTAL = 1536 * 1024 * 1024; // bytes the file, the PDF's pictures and the PDF saved may hold

const COMPRESSION = { 1: 'none', 2: 'CCITT modified Huffman', 3: 'CCITT Group 3 fax', 4: 'CCITT Group 4 fax', 5: 'LZW', 6: 'old-style JPEG', 7: 'JPEG', 8: 'ZIP (Deflate)', 32946: 'ZIP (Deflate)', 32773: 'PackBits', 34661: 'JBIG', 34712: 'JPEG 2000', 34887: 'LERC', 50000: 'Zstandard', 34925: 'LZMA', 50001: 'WebP' };

// kind: 'unsupported' (a kind of TIFF PlanMark doesn't read: another reader may), 'limit' (too big to
// read safely: no other reader is tried either) or 'damaged'.
export class TiffError extends Error {
  constructor(msg, kind = 'damaged') { super(msg); this.kind = kind; }
  get unsupported() { return this.kind === 'unsupported'; }
}
const nope = (msg) => { throw new TiffError(msg, 'unsupported'); };
const bad = (msg) => { throw new TiffError(msg, 'damaged'); };
const tooBig = (msg) => { throw new TiffError(msg, 'limit'); };
const MISSING = 'Part of this TIFF\'s picture is missing or damaged, so it isn\'t opened (it would show with part of the drawing blank). Open it in the program that made it and save it again, or as a PDF.';

// ---- reading the file's structure ----

function reader(b) {
  const le = b[0] === 0x49;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const u16 = (o) => dv.getUint16(o, le);
  const u32 = (o) => dv.getUint32(o, le);
  return { le, dv, u16, u32 };
}

const TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 13: 4 };
// Tags that say what the picture is and where: one of these damaged and the page isn't read. (Others,
// a damaged description or date, say, are left out.)
const VITAL = new Set([254, 256, 257, 258, 259, 262, 266, 273, 274, 277, 278, 279, 282, 283, 284, 292, 296, 317, 320, 322, 323, 324, 325, 338, 339, 347]);

function readIfd(b, r, at) {
  if (at + 2 > b.length) bad('The TIFF file is cut short.');
  const n = r.u16(at);
  const tags = new Map();
  for (let i = 0; i < n; i++) {
    const e = at + 2 + i * 12;
    if (e + 12 > b.length) bad('The TIFF file is cut short.');
    const tag = r.u16(e);
    const type = r.u16(e + 2);
    const count = r.u32(e + 4);
    const size = TYPE_SIZE[type];
    const len = (size || 0) * count;
    const off = len <= 4 ? e + 8 : r.u32(e + 8);
    if (!size || !count || off + len > b.length) {
      if (VITAL.has(tag)) bad('A page of this TIFF is damaged (part of its description is missing or unreadable).');
      continue; // (another tag: left out)
    }
    const vals = [];
    if (type === 2 || type === 7 || type === 1 || type === 6) { tags.set(tag, b.subarray(off, off + len)); continue; }
    for (let k = 0; k < count; k++) {
      const o = off + k * size;
      if (type === 3) vals.push(r.u16(o));
      else if (type === 8) vals.push(r.dv.getInt16(o, r.le));
      else if (type === 4 || type === 13) vals.push(r.u32(o));
      else if (type === 9) vals.push(r.dv.getInt32(o, r.le));
      else if (type === 5) vals.push(r.u32(o) / (r.u32(o + 4) || 1));
      else if (type === 10) vals.push(r.dv.getInt32(o, r.le) / (r.dv.getInt32(o + 4, r.le) || 1));
      else if (type === 11) vals.push(r.dv.getFloat32(o, r.le));
      else if (type === 12) vals.push(r.dv.getFloat64(o, r.le));
    }
    tags.set(tag, vals);
  }
  // (where the next page is: missing means the file stops short, maybe before more pages)
  if (at + 2 + n * 12 + 4 > b.length) bad('The TIFF file is cut short.');
  const next = r.u32(at + 2 + n * 12);
  if (next && (next < 8 || next + 2 > b.length)) bad('The TIFF file is cut short (it points past its end for another page).');
  return { tags, next };
}

// Every page (full-resolution image) in the file, in order: thumbnails and reduced copies left out.
function pagesOf(b) {
  if (!isTiff(b)) nope('This isn\'t a TIFF file.');
  if (b[2] === 0x2b || b[3] === 0x2b) nope('This is a BigTIFF file, which PlanMark can\'t read yet. Save it as a PDF, or as an ordinary TIFF.');
  const r = reader(b);
  const pages = [];
  const seen = new Set();
  let at = r.u32(4);
  while (at) {
    if (seen.has(at)) bad('This TIFF file is damaged (its list of pages goes round in a circle), so PlanMark can\'t tell it has all of them.');
    if (pages.length >= MAX_PAGES) tooBig(`This TIFF has more than ${MAX_PAGES} pages, more than PlanMark opens at once. Split it into smaller files.`);
    seen.add(at);
    const { tags, next } = readIfd(b, r, at);
    const kind = tags.get(254)?.[0] || 0; // NewSubfileType: 1 = a reduced copy
    if (!(kind & 1)) pages.push(tags);
    at = next;
  }
  if (!pages.length) bad('This TIFF file has no pages in it.');
  return { r, pages };
}

// ---- decompressing ----
// Each decodes to at most `most` bytes: more than that is damage (null), and the caller checks the
// length it gets is one the piece may have. (Long ones let the window breathe now and then.)

// TIFF LZW (MSB-first codes, 9 to 12 bits, widened one code early), with tables, not arrays: a big
// colour scan has millions of codes.
async function lzw(src, most) {
  const out = new Uint8Array(most);
  const prefix = new Int16Array(4096);
  const suffix = new Uint8Array(4096);
  const first = new Uint8Array(4096);
  const len = new Uint16Array(4096);
  for (let i = 0; i < 256; i++) { prefix[i] = -1; suffix[i] = i; first[i] = i; len[i] = 1; }
  let next = 258; let width = 9; let prev = -1; let n = 0;
  let pos = 0; let buf = 0; let have = 0; // bits read ahead, at most 20 of them
  let count = 0;
  for (;;) {
    while (have < width && pos < src.length) { buf = ((buf << 8) | src[pos++]) & 0xffffff; have += 8; }
    if (have < width) break; // (the data ends without its end code: what it gave)
    const code = (buf >>> (have - width)) & ((1 << width) - 1);
    have -= width;
    if (code === 257) break;
    if (code === 256) { next = 258; width = 9; prev = -1; continue; }
    if (prev < 0) { if (code > 255) return null; } else {
      const known = code < next;
      if (!known && code !== next) return null; // (a code that can't be there)
      // the new entry: the previous code's bytes and the first byte of this one (of itself, if it's
      // the very code being made)
      if (next < 4096) {
        prefix[next] = prev; suffix[next] = known ? first[code] : first[prev];
        first[next] = first[prev]; len[next] = len[prev] + 1; next++;
      }
    }
    // the code's bytes, at out[n…]
    const L = len[code];
    if (n + L > out.length) return null; // (more than the piece holds)
    let c = code;
    for (let k = L - 1; k >= 0; k--) { out[n + k] = suffix[c]; c = prefix[c]; }
    n += L;
    prev = code;
    if (next + 1 >= (1 << width) && width < 12) width++;
    if ((++count & 0xffff) === 0) await breathe();
  }
  return out.subarray(0, n);
}

async function packBits(src, most) {
  const out = new Uint8Array(most);
  let i = 0; let n = 0; let count = 0;
  while (i < src.length) {
    const c = (src[i++] << 24) >> 24;
    if (c >= 0) {
      if (i + c + 1 > src.length || n + c + 1 > most) return null;
      out.set(src.subarray(i, i + c + 1), n); i += c + 1; n += c + 1;
    } else if (c !== -128) {
      if (i >= src.length || n + 1 - c > most) return null;
      out.fill(src[i++], n, n + 1 - c); n += 1 - c;
    }
    if ((++count & 0xffff) === 0) await breathe();
  }
  return out.subarray(0, n);
}

// ZIP data: read to its end, so its checksum is checked (damaged data can still decode to enough
// bytes); reading stops past `most`, so a hostile stream can't fill memory.
async function inflate(src, most) {
  const out = new Uint8Array(most);
  let n = 0;
  const rd = new Blob([src]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  try {
    for (;;) {
      const { done, value } = await rd.read();
      if (done) return out.subarray(0, n);
      if (n + value.length > most) break;
      out.set(value, n);
      n += value.length;
    }
  } catch { /* damaged */ }
  rd.cancel().catch(() => {});
  return null;
}

async function deflate(d) {
  const s = new Blob([d]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

function reverseBits(d) {
  const out = new Uint8Array(d.length);
  for (let i = 0; i < d.length; i++) {
    let v = d[i];
    v = ((v & 0xf0) >> 4) | ((v & 0x0f) << 4);
    v = ((v & 0xcc) >> 2) | ((v & 0x33) << 2);
    v = ((v & 0xaa) >> 1) | ((v & 0x55) << 1);
    out[i] = v;
  }
  return out;
}

// A JPEG's own size and number of colours (its SOF marker), or null.
function jpegSize(d) {
  for (let i = 2; i + 9 < d.length;) {
    if (d[i] !== 0xff) { i++; continue; }
    const m = d[i + 1];
    if (m === 0xff) { i++; continue; }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
    const L = (d[i + 2] << 8) | d[i + 3];
    if ((m >= 0xc0 && m <= 0xcf) && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: (d[i + 5] << 8) | d[i + 6], w: (d[i + 7] << 8) | d[i + 8], n: d[i + 9] };
    if (m === 0xda) return null;
    i += 2 + L;
  }
  return null;
}

// (a big page reads for a while: the window gets a moment now and then)
let lastBreath = 0;
const breathe = async () => {
  if (typeof performance === 'undefined' || performance.now() - lastBreath < 50) return;
  await new Promise((ok) => setTimeout(ok, 0));
  lastBreath = performance.now();
};

// ---- one page ----

async function pageImages(b, r, t, budget) {
  const g = (k, d) => (t.has(k) ? t.get(k)[0] : d);
  const W = g(256, 0);
  const H = g(257, 0);
  if (!(W > 0 && H > 0)) bad('A page of this TIFF has no size.');
  if (W > MAX_PX || H > MAX_PX) tooBig(`A page of this TIFF is ${W} × ${H} pixels, larger than PlanMark opens.`);
  const comp = g(259, 1);
  const photo = g(262, comp === 2 || comp === 3 || comp === 4 ? 0 : 1);
  const spp = g(277, 1);
  const bpsAll = t.get(258) || [1];
  const bps = bpsAll[0];
  const planar = g(284, 1);
  const fill = g(266, 1);
  const predictor = g(317, 1);
  const extras = [...(t.get(338) || [])];
  const extra = extras.length;
  const formats = t.get(339) || [1];
  const compName = COMPRESSION[comp] || `type ${comp}`;
  const can = [1, 2, 3, 4, 5, 7, 8, 32946, 32773];
  if (!can.includes(comp)) nope(`This TIFF uses ${compName} compression, which PlanMark can't read yet. Save it as a PDF, or as a TIFF with LZW, ZIP, CCITT Group 4 or JPEG compression.`);
  if (formats.some((f) => f !== formats[0])) nope('This TIFF mixes kinds of samples, which PlanMark can\'t read.');
  if (formats[0] === 3) nope('This TIFF has floating-point samples (elevation or scientific data), which PlanMark can\'t show.');
  if (formats[0] === 2) nope('This TIFF has signed samples (elevation or scientific data), which PlanMark can\'t show.');
  if (formats[0] !== 1 && formats[0] !== 4) nope('This TIFF has a kind of sample PlanMark can\'t read.');
  if (bpsAll.some((x) => x !== bps) || ![1, 2, 4, 8, 16].includes(bps)) nope(`This TIFF has ${bpsAll.join('/')} bits a sample, which PlanMark can't read.`);
  if (spp < 1 || extra >= spp) bad('This TIFF says it has no colour samples.');
  if (bpsAll.length !== 1 && bpsAll.length !== spp) bad('This TIFF\'s bits-a-sample list doesn\'t match its samples.');

  // Strips or tiles: each a piece of the page at (x, y), w × h pixels.
  const tiled = t.has(322);
  const pw = tiled ? g(322, 0) : W;
  const ph = tiled ? g(323, 0) : Math.min(g(278, H), H);
  const offs = t.get(tiled ? 324 : 273);
  const lens = t.get(tiled ? 325 : 279);
  if (!offs || !(pw > 0 && ph > 0)) bad(MISSING);
  const across = tiled ? Math.ceil(W / pw) : 1;
  const down = Math.ceil(H / ph);
  const perPlane = across * down;
  const pieceAt = (i) => {
    const k = i % perPlane;
    const x = (k % across) * pw;
    const y = Math.floor(k / across) * ph;
    // (a strip at the bottom is only as tall as what's left; a tile keeps its size, trimmed by the clip)
    return { x, y, w: pw, h: tiled ? ph : Math.min(ph, H - y) };
  };
  // exactly as many pieces as the page has, each with its byte count (only uncompressed ones can be
  // measured without one)
  const checkCount = (need) => {
    if (offs.length !== need) bad(MISSING);
    if (lens ? lens.length !== need : comp !== 1) bad(MISSING);
  };
  // piece i's bytes, all inside the file (after its header); `size` for an uncompressed one with no
  // byte count
  const bytesOf = (i, size) => {
    const o = offs[i];
    const len = lens ? lens[i] : size;
    if (!(len > 0) || o < 8 || o + len > b.length) bad(MISSING);
    return b.subarray(o, o + len);
  };
  // What the PDF will hold: with the file and the PDF saved at the end, within MAX_TOTAL.
  const overTotal = () => tooBig(`This TIFF makes a PDF too big for PlanMark to build safely (over ${Math.round(MAX_TOTAL / 1048576)} MB with the file). Split it, or save it as a PDF in the program that made it.`);
  const hold = (n) => { budget.held += n; if (b.length + 2 * budget.held > MAX_TOTAL) overTotal(); };

  // The colours.
  let cs;
  let decode = null;
  let white = 'max'; // the sample value of white (for putting an alpha channel onto white)
  const colorSamples = spp - extra;
  if (photo === 0 || photo === 1) {
    if (colorSamples !== 1) bad('This black-and-white or gray TIFF has more than one sample a pixel.');
    cs = 'DeviceGray';
    if (photo === 0 && comp !== 2 && comp !== 3 && comp !== 4) { decode = [1, 0]; white = 0; } // white is zero
  } else if (photo === 2) {
    if (colorSamples !== 3) bad('This RGB TIFF doesn\'t have three colour samples.');
    cs = 'DeviceRGB';
  } else if (photo === 3) {
    const map = t.get(320);
    if (colorSamples !== 1) bad('This palette TIFF has more than one sample a pixel.');
    if (bps > 8) nope('This palette TIFF has more than 256 colours, which a PDF can\'t hold. Save it as RGB.');
    if (extra) nope('This palette TIFF has transparency, which PlanMark can\'t read. Save it as RGB.');
    const n = 1 << bps;
    if (!map || map.length !== 3 * n) bad('This palette TIFF\'s palette is missing or the wrong size.');
    const pal = new Uint8Array(n * 3);
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) pal[i * 3 + c] = map[c * n + i] >> 8;
    cs = ['Indexed', 'DeviceRGB', n - 1, PDFHexString.of([...pal].map((v) => v.toString(16).padStart(2, '0')).join(''))];
  } else if (photo === 5 && g(332, 1) === 1) {
    if (colorSamples !== 4 || comp === 7) nope('PlanMark can\'t read this kind of CMYK TIFF.');
    cs = 'DeviceCMYK';
    white = 0;
  } else if (photo === 6 && comp === 7) {
    cs = 'DeviceRGB'; // (JPEG: the decoder turns YCbCr into RGB)
  } else nope('This TIFF\'s colours are in a form PlanMark can\'t read (YCbCr or Lab outside JPEG, say). Save it as RGB.');

  const pieces = [];
  // Fax: each piece as it is, with what the PDF reader needs to know to decode it.
  if (comp === 2 || comp === 3 || comp === 4) {
    if (bps !== 1 || spp !== 1) bad('This fax-compressed TIFF isn\'t black and white.');
    const t4 = g(292, 0);
    if (comp === 3 && (t4 & 2)) nope('This fax TIFF is stored uncompressed in a way PlanMark can\'t read.');
    checkCount(perPlane);
    for (let i = 0; i < perPlane; i++) {
      const p = pieceAt(i);
      let data = bytesOf(i);
      if (fill === 2) data = reverseBits(data);
      // The code's "white" runs are the data's 0 bits, which the reader gives back as white: right for
      // the usual WhiteIsZero; a BlackIsZero fax image is drawn inverted back. A strip ends after its
      // rows (TIFF strips needn't carry the end-of-page code): EndOfBlock false, with Rows. Group 3's
      // end-of-line codes may or may not be there; the reader takes either.
      const parms = { K: comp === 4 ? -1 : comp === 3 && (t4 & 1) ? 1 : 0, Columns: p.w, Rows: p.h, EndOfBlock: false };
      // Modified Huffman rows start on a byte. (G3's "fill bits before EOL" needs nothing: the reader
      // skips 0 bits before an EOL, and its EncodedByteAlign means something else.)
      if (comp === 2) parms.EncodedByteAlign = true;
      hold(data.length);
      await breathe();
      pieces.push({ ...p, dict: { Width: p.w, Height: p.h, ColorSpace: 'DeviceGray', BitsPerComponent: 1, Filter: 'CCITTFaxDecode', DecodeParms: parms, ...(photo === 1 ? { Decode: [1, 0] } : {}) }, data });
    }
    return { W, H, pieces };
  }
  // JPEG: each piece as it is, the file's shared tables put in front of it.
  if (comp === 7) {
    if (planar !== 1 || extra) nope('PlanMark can\'t read this kind of JPEG-compressed TIFF.');
    if (bps !== 8) nope('This JPEG-compressed TIFF has 12-bit samples, which PlanMark can\'t read.');
    checkCount(perPlane);
    const tables = t.get(347);
    for (let i = 0; i < perPlane; i++) {
      const p = pieceAt(i);
      let data = bytesOf(i);
      if (tables && tables.length > 4) {
        // the tables' SOI … (no EOI), then the piece after its SOI
        const head = tables[tables.length - 2] === 0xff && tables[tables.length - 1] === 0xd9 ? tables.subarray(0, tables.length - 2) : tables;
        const body = data[0] === 0xff && data[1] === 0xd8 ? data.subarray(2) : data;
        const joined = new Uint8Array(head.length + body.length);
        joined.set(head); joined.set(body, head.length);
        data = joined;
      }
      // Its own size: at least the piece's (some programs code a last strip at full height: it's
      // drawn at that height and the page's edge trims it).
      const sz = jpegSize(data);
      if (!sz || sz.w < p.w || sz.h < p.h || sz.n !== (cs === 'DeviceGray' ? 1 : 3)) bad(MISSING);
      const dict = { Width: sz.w, Height: sz.h, ColorSpace: cs, BitsPerComponent: 8, Filter: 'DCTDecode' };
      if (photo === 2) dict.DecodeParms = { ColorTransform: 0 }; // (RGB as stored, not YCbCr)
      hold(data.length);
      await breathe();
      pieces.push({ ...p, w: sz.w, h: sz.h, dict, data });
    }
    return { W, H, pieces };
  }
  // The rest: each piece read here, then stored with Flate.
  if (predictor !== 1 && predictor !== 2) nope('This TIFF uses a floating-point predictor, which PlanMark can\'t read.');
  if (predictor === 2 && bps < 8) nope('This TIFF uses a predictor on fewer than 8 bits a sample, which PlanMark can\'t read.');
  const planes = planar === 2 ? spp : 1;
  const sppPiece = planar === 2 ? 1 : spp;
  const rowBytes = (w) => Math.ceil((w * sppPiece * bps) / 8);
  checkCount(perPlane * planes);
  // An alpha channel (whichever extra sample it is) goes onto white: a plan page is white.
  const ai = extras.findIndex((v) => v === 1 || v === 2);
  const alpha = ai >= 0 ? extras[ai] : 0; // 1 premultiplied, 2 not
  const alphaAt = colorSamples + ai; // (its sample number)
  if ((alpha || extra) && bps < 8) nope('This TIFF has transparency or extra samples on fewer than 8 bits a sample, which PlanMark can\'t read.');
  const B = bps / 8;
  const mix = planes > 1 || extra > 0; // (put together into a new buffer)
  for (let k = 0; k < perPlane; k++) {
    const p = pieceAt(k);
    const want = rowBytes(p.w) * p.h;
    // The only other length a piece may decode to: a last strip coded at full strip height.
    const most = tiled ? want : rowBytes(p.w) * ph;
    const pxSize = p.w * p.h * colorSamples * Math.max(B, 1);
    // What reading it holds at once: each plane's buffer, a working copy, the pixels put together,
    // and their compressed copy (no bigger, near enough).
    const work = planes * most + most + (mix ? pxSize : 0) + pxSize;
    if (work > MAX_WORK) tooBig(`This TIFF's picture is stored in pieces too big to read safely (${Math.round(work / 1048576)} MB of memory each). Save it with strips or tiles, as most programs do, or as a PDF.`);
    if (b.length + 2 * budget.held + work > MAX_TOTAL) overTotal();
    // one piece of every plane (planar 2: one sample each), read and undone
    const parts = [];
    for (let pl = 0; pl < planes; pl++) {
      const i = pl * perPlane + k;
      let src = bytesOf(i, want);
      // FillOrder 2: the bits of each byte as stored are reversed, before decompressing (as libtiff).
      if (fill === 2) src = reverseBits(src);
      let raw;
      if (comp === 1) raw = src;
      else if (comp === 5) raw = await lzw(src, most);
      else if (comp === 32773) raw = await packBits(src, most);
      else raw = await inflate(src, most);
      if (!raw || (raw.length !== want && raw.length !== most)) bad(MISSING);
      raw = raw.subarray(0, want);
      // (changed in place: copied first only if it's still the file's own bytes)
      if ((bps === 16 && r.le) || predictor === 2) { if (comp === 1 && fill !== 2) raw = raw.slice(); }
      if (bps === 16 && r.le) for (let j = 0; j + 1 < raw.length; j += 2) { const a = raw[j]; raw[j] = raw[j + 1]; raw[j + 1] = a; }
      if (predictor === 2) {
        const rb = rowBytes(p.w);
        const step = sppPiece;
        for (let y = 0; y < p.h; y++) {
          const o = y * rb;
          if (bps === 8) for (let j = step; j < rb; j++) raw[o + j] = (raw[o + j] + raw[o + j - step]) & 255;
          else for (let j = step * 2; j + 1 < rb; j += 2) { // (16 bits, big-endian by now)
            const v = ((raw[o + j] << 8) | raw[o + j + 1]) + ((raw[o + j - step * 2] << 8) | raw[o + j - step * 2 + 1]);
            raw[o + j] = (v >> 8) & 255; raw[o + j + 1] = v & 255;
          }
          if ((y & 255) === 255) await breathe();
        }
      }
      parts.push(raw);
    }
    // Together, and without the extra samples (an alpha channel put onto white first).
    let px;
    if (mix) {
      const count = p.w * p.h;
      const at = (q, c) => (planes > 1 ? (B === 1 ? parts[c][q] : (parts[c][q * 2] << 8) | parts[c][q * 2 + 1])
        : (B === 1 ? parts[0][q * spp + c] : (parts[0][(q * spp + c) * 2] << 8) | parts[0][(q * spp + c) * 2 + 1]));
      const max = B === 1 ? 255 : 65535;
      const wv = white === 0 ? 0 : max;
      px = new Uint8Array(count * colorSamples * B);
      for (let q = 0; q < count; q++) {
        const a = alpha ? at(q, alphaAt) : max;
        for (let c = 0; c < colorSamples; c++) {
          let v = at(q, c);
          if (alpha && a < max) {
            // unassociated: v·a + white·(1 − a); associated (premultiplied): v + white·(1 − a)
            v = alpha === 2 ? Math.round((v * a + wv * (max - a)) / max) : Math.min(max, Math.round(v + (wv * (max - a)) / max));
          }
          if (B === 1) px[q * colorSamples + c] = v;
          else { px[(q * colorSamples + c) * 2] = v >> 8; px[(q * colorSamples + c) * 2 + 1] = v & 255; }
        }
        if ((q & 0x3ffff) === 0x3ffff) await breathe();
      }
    } else px = parts[0];
    const dict = { Width: p.w, Height: p.h, ColorSpace: cs, BitsPerComponent: bps, Filter: 'FlateDecode' };
    if (decode) dict.Decode = decode;
    const data = await deflate(px);
    hold(data.length);
    pieces.push({ ...p, dict, data });
    await breathe();
  }
  return { W, H, pieces };
}

// A page's size in points from its resolution: an inch or centimetre resolution is the scanned size,
// whatever it is (and across and down can differ); none, or one with no unit, fits it to 11" with
// its pixels' shape kept. Past the PDF limit (200") it's made smaller to fit, shape kept.
export function pageSizeOf(t, W, H) {
  const unit = t.get(296)?.[0] ?? 2;
  const xr = t.get(282)?.[0] || 0;
  const yr = t.get(283)?.[0] || xr;
  let sx; let sy;
  if ((unit === 2 || unit === 3) && xr > 0 && yr > 0) {
    const k = unit === 3 ? 2.54 : 1;
    sx = 72 / (xr * k); sy = 72 / (yr * k);
  } else {
    const shape = xr > 0 && yr > 0 ? xr / yr : 1; // a pixel's height over its width
    const f = FIT_LONG_SIDE / Math.max(W, H * shape);
    sx = f; sy = f * shape;
  }
  const big = Math.max(W * sx, H * sy) / MAX_SIDE;
  if (big > 1) { sx /= big; sy /= big; }
  return { sx, sy, w: W * sx, h: H * sy };
}

// What a page's Orientation tag asks: a mirror (of the picture on the page) and a turn (of the page).
// 2 and 4 mirror; 5 is 4 then a quarter turn, 7 is 2 then one; 3, 6 and 8 only turn.
const ORIENT = { 1: [null, 0], 2: ['h', 0], 3: [null, 180], 4: ['v', 0], 5: ['v', 90], 6: [null, 90], 7: ['h', 90], 8: [null, 270] };

// The first page's size and turn, for drawing it from another reader's picture.
export function tiffFirstPage(bytes) {
  const { pages } = pagesOf(bytes);
  const t = pages[0];
  const W = t.get(256)?.[0] || 0; const H = t.get(257)?.[0] || 0;
  const [mirror, turn] = ORIENT[t.get(274)?.[0]] || ORIENT[1];
  return { count: pages.length, W, H, ...pageSizeOf(t, W, H), mirror, turn };
}

// The TIFF as a PDF (bytes): a page each.
export async function tiffToPdf(bytes) {
  const { r, pages } = pagesOf(bytes);
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  lastBreath = typeof performance === 'undefined' ? 0 : performance.now();
  const budget = { held: 0 }; // bytes of picture data the PDF holds so far
  for (const [pi, t] of pages.entries()) {
    let page;
    try { page = await pageImages(bytes, r, t, budget); } catch (e) {
      if (e instanceof TiffError && pages.length > 1) throw new TiffError(`Page ${pi + 1} of this TIFF: ${e.message}`, e.kind);
      throw e;
    }
    const { W, H, pieces } = page;
    const { sx, sy, w: pw, h: ph } = pageSizeOf(t, W, H);
    const pg = doc.addPage([pw, ph]);
    const xobj = {};
    const [mirror, turn] = ORIENT[t.get(274)?.[0]] || ORIENT[1];
    const flip = mirror === 'h' ? `-1 0 0 1 ${pw.toFixed(4)} 0 cm ` : mirror === 'v' ? `1 0 0 -1 0 ${ph.toFixed(4)} cm ` : '';
    const ops = [`q ${flip}0 0 ${pw.toFixed(4)} ${ph.toFixed(4)} re W n`]; // (tiles past the edge trimmed)
    pieces.forEach((pc, i) => {
      const ref = ctx.register(ctx.stream(pc.data, { Type: 'XObject', Subtype: 'Image', ...pc.dict, Length: pc.data.length }));
      xobj[`Im${i}`] = ref;
      const x = pc.x * sx; const y = ph - (pc.y + pc.h) * sy;
      ops.push(`q ${(pc.w * sx).toFixed(4)} 0 0 ${(pc.h * sy).toFixed(4)} ${x.toFixed(4)} ${y.toFixed(4)} cm /Im${i} Do Q`);
    });
    ops.push('Q');
    const content = ctx.register(ctx.stream(new TextEncoder().encode(ops.join('\n'))));
    pg.node.set(PDFName.of('Resources'), ctx.obj({ XObject: xobj }));
    pg.node.set(PDFName.of('Contents'), content);
    if (turn) pg.setRotation(degrees(turn));
    await breathe();
  }
  return doc.save({ useObjectStreams: false });
}
