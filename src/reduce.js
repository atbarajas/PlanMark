// Reduce file size: makes a PDF smaller without changing how it looks (apart from the images, if asked).
//
// 1. Images bigger than they need to be are scaled down to the chosen resolution, at the size they're
//    shown on the page (a 6000-pixel photo shown 3 inches wide is 2000 dpi; at 150 dpi it needs 450
//    pixels), and saved as JPEG. Only plain color and gray images are touched; masks and unusual
//    color spaces are left alone, and an image is only replaced when the new one is smaller.
// 2. Black-and-white scans (opts.bw: lossy, only when the person ticks it for this run): a gray or
//    color scan that looks like black linework on white paper becomes a crisp 1-bit image at its own
//    resolution, compressed the fax way (CCITT Group 4), as Bluebeam and Acrobat do. Faint marks
//    can be lost; scans that are clearly in color or gray are skipped (see inkThreshold).
// 3. 1-bit images saved with general-purpose compression are recompressed as Group 4: the very same
//    pixels, smaller.
// 4. Streams saved without compression (content, fonts) are compressed.
// 5. Identical copies of the same font, image or drawing (common in combined plan sets) are kept once.
// 6. Things nothing uses any more, page thumbnails and private app data (PieceInfo) are removed.
// 7. Saved with compressed object streams.
//
// Markups (annotations), layers, measurements, bookmarks and form fields are kept as they are. Images
// also used somewhere their size isn't known (a markup's look, a pattern) aren't made coarser. A
// digitally signed PDF is refused (rewriting it would break the signature).
import {
  PDFDocument, PDFName, PDFDict, PDFArray, PDFRef, PDFStream, PDFRawStream, PDFNumber,
} from '../vendor/pdf-lib.esm.min.js';
import { tokenize, mul, decodeStream } from './textedit.js';
import { encodeG4 } from './ccitt.js';

const N = PDFName.of;
const nameOf = (o) => (o instanceof PDFName ? o.asString().slice(1) : null);
const filters = (s) => {
  const f = s.dict.lookup(N('Filter'));
  if (f instanceof PDFName) return [nameOf(f)];
  if (f instanceof PDFArray) return f.asArray().map((x) => nameOf(s.dict.context.lookup(x)));
  return [];
};

const GENERAL = ['FlateDecode', 'Fl', 'LZWDecode', 'LZW', 'ASCII85Decode', 'A85', 'ASCIIHexDecode', 'AHx', 'RunLengthDecode', 'RL'];
const num = (d, k, dflt) => d?.lookupMaybe?.(N(k), PDFNumber)?.asNumber() ?? dflt;

// Undoes a PNG or TIFF predictor (pdf-lib's decoders leave it in). Returns null for one it can't.
export function unpredict(data, { predictor, colors = 1, bpc = 8, columns = 1 }) {
  if (!predictor || predictor === 1) return data;
  const rowBytes = Math.ceil((colors * bpc * columns) / 8);
  const bpp = Math.max(1, Math.ceil((colors * bpc) / 8));
  if (predictor === 2) {
    if (bpc !== 8) return null;
    const out = data.slice();
    for (let r = 0; r + rowBytes <= out.length; r += rowBytes) for (let i = bpp; i < rowBytes; i++) out[r + i] = (out[r + i] + out[r + i - bpp]) & 255;
    return out;
  }
  if (predictor < 10) return null;
  if (data.length % (rowBytes + 1)) return null; // (not whole rows: not what it says it is)
  const rows = data.length / (rowBytes + 1);
  const out = new Uint8Array(rows * rowBytes);
  for (let r = 0; r < rows; r++) {
    const type = data[r * (rowBytes + 1)];
    const src = r * (rowBytes + 1) + 1; const o = r * rowBytes; const up = o - rowBytes;
    for (let i = 0; i < rowBytes; i++) {
      const raw = data[src + i];
      const a = i >= bpp ? out[o + i - bpp] : 0;
      const b = r ? out[up + i] : 0;
      const c = r && i >= bpp ? out[up + i - bpp] : 0;
      let v;
      if (type === 0) v = raw;
      else if (type === 1) v = raw + a;
      else if (type === 2) v = raw + b;
      else if (type === 3) v = raw + ((a + b) >> 1);
      else if (type === 4) { const pa = Math.abs(b - c); const pb = Math.abs(a - c); const pc = Math.abs(a + b - 2 * c); v = raw + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); } else return null;
      out[o + i] = v & 255;
    }
  }
  return out;
}

// An image's samples with every filter undone, or null if PlanMark can't be sure of them: a filter
// that isn't a general-purpose one, a predictor anywhere but on the last filter (it would have to be
// undone between two filters), a predictor that doesn't match the image, or not exactly as many
// bytes as the image needs. `want`: { len, colors, bpc, columns } of the image.
function samplesOf(s, want) {
  const f = filters(s);
  if (f.some((x) => !GENERAL.includes(x))) return null;
  let raw;
  try { raw = decodeStream(s); } catch { return null; }
  const ctx = s.dict.context;
  const parms = ctx.lookup(s.dict.get(N('DecodeParms')));
  const list = parms instanceof PDFArray ? parms.asArray().map((p) => ctx.lookup(p)) : [parms];
  if (!(parms instanceof PDFArray) && f.length > 1 && parms instanceof PDFDict) return null; // (whose is it?)
  const pred = list.map((p, i) => ({ i, p })).filter(({ p }) => p instanceof PDFDict && num(p, 'Predictor', 1) > 1);
  let out = raw;
  if (pred.length > 1) return null;
  if (pred.length === 1) {
    const { i, p } = pred[0];
    if (i !== f.length - 1 || !['FlateDecode', 'Fl', 'LZWDecode', 'LZW'].includes(f[i])) return null;
    const P = { predictor: num(p, 'Predictor', 1), colors: num(p, 'Colors', 1), bpc: num(p, 'BitsPerComponent', 8), columns: num(p, 'Columns', 1) };
    if (P.colors !== want.colors || P.bpc !== want.bpc || P.columns !== want.columns) return null;
    out = unpredict(raw, P);
  }
  return out && out.length === want.len ? out : null;
}

// The largest size (in points, times the page's UserUnit) each image is shown at in the pages'
// content: Map ref string -> { w, h }. Plus `shared`: images that may also be drawn somewhere this
// doesn't follow (a markup's look, a pattern, another drawing), at a size that isn't known: those
// mustn't be made coarser, so they're left alone.
//
// "Somewhere else" is found link by link: every reference to the image, and to everything it was
// reached through (each drawing (form), resource list and XObject list kept as its own object), must
// be one of the very links followed here (a page's /Resources, a list's /XObject, the name a Do
// draws). Any other link, even from a page or list that was followed (a soft mask's /G in an
// ExtGState, a pattern, a markup's look sharing the page's resources, a name nobody draws), makes
// the image shared.
export function imagePlacements(doc) {
  const ctx = doc.context;
  const shown = new Map();
  const via = new Map(); // image -> every object it was reached through
  const links = new Map(); // the links followed: dictionary -> its keys followed
  const follow = (dict, key) => { if (!links.has(dict)) links.set(dict, new Set()); links.get(dict).add(N(key).asString()); }; // (as the file spells it: #xx escapes included)
  const keyOf = (v) => (v instanceof PDFRef ? v.toString() : null);
  const walk = (bytes, res, resRef, ctm, depth, seen, chain) => {
    if (depth > 12 || !res) return;
    const xo = res.lookupMaybe(N('XObject'), PDFDict);
    const here = [...chain, resRef, keyOf(res.get(N('XObject')))].filter(Boolean);
    follow(res, 'XObject');
    let stack = [];
    let m = ctm;
    const ops = [];
    for (const tk of tokenize(bytes)) {
      if (tk.t !== 'op') { ops.push(tk); continue; }
      if (tk.v === 'q') stack.push(m);
      else if (tk.v === 'Q') m = stack.pop() || ctm;
      else if (tk.v === 'cm') {
        const n = ops.slice(-6).map((t) => t.v);
        if (n.length === 6 && n.every((v) => typeof v === 'number')) m = mul(m, n);
      } else if (tk.v === 'Do' && xo) {
        const nm = ops[ops.length - 1];
        const ref = nm?.t === 'name' ? xo.get(N(nm.v)) : null;
        const obj = ref && ctx.lookup(ref);
        if (ref) follow(xo, nm.v);
        if (obj instanceof PDFStream) {
          const sub = nameOf(obj.dict.lookup(N('Subtype')));
          if (sub === 'Image' && ref instanceof PDFRef) {
            const w = Math.hypot(m[0], m[1]); const h = Math.hypot(m[2], m[3]);
            const k = ref.toString();
            const was = shown.get(k) || { w: 0, h: 0 };
            shown.set(k, { w: Math.max(was.w, w), h: Math.max(was.h, h) });
            if (!via.has(k)) via.set(k, new Set());
            for (const c of here) via.get(k).add(c);
          } else if (sub === 'Form' && !seen.has(obj)) {
            const fm = obj.dict.lookupMaybe(N('Matrix'), PDFArray)?.asArray().map((v) => v.asNumber?.() ?? 0);
            const own = obj.dict.lookupMaybe(N('Resources'), PDFDict);
            if (own) follow(obj.dict, 'Resources');
            const within = keyOf(ref) ? [...here, keyOf(ref)] : here;
            try { walk(decodeStream(obj), own || res, own ? keyOf(obj.dict.get(N('Resources'))) : null, fm?.length === 6 ? mul(m, fm) : m, depth + 1, new Set([...seen, obj]), within); } catch { /* skip */ }
          }
        }
      }
      ops.length = 0;
    }
  };
  const pageRefs = new Set();
  for (const page of doc.getPages()) {
    pageRefs.add(keyOf(page.ref));
    // The page tree above it (resources can be inherited from there).
    let node = page.node; let holder = null;
    for (let i = 0; node && i < 64; i++) {
      if (!holder && node.get(N('Resources'))) holder = node;
      const parent = node.get(N('Parent'));
      node = parent ? ctx.lookup(parent) : null;
    }
    let bytes;
    try {
      const c = page.node.Contents();
      const parts = c instanceof PDFArray ? c.asArray().map((r) => ctx.lookup(r)) : [c];
      bytes = parts.filter(Boolean).map((s) => decodeStream(s));
    } catch { continue; }
    const all = new Uint8Array(bytes.reduce((n, b) => n + b.length + 1, 0));
    let o = 0;
    for (const b of bytes) { all.set(b, o); o += b.length; all[o++] = 10; }
    const u = num(page.node, 'UserUnit', 1) || 1;
    if (holder) follow(holder, 'Resources'); // (only once its content is being walked: a page that can't be read doesn't count)
    walk(all, page.node.Resources(), keyOf(holder?.get(N('Resources'))), [u, 0, 0, u, 0, 0], 0, new Set(), []);
  }
  // Every reference anywhere, marked when it isn't one of the links followed.
  const other = new Set();
  const visit = (o) => {
    if (o instanceof PDFDict) {
      const keys = links.get(o);
      for (const [k, v] of o.entries()) {
        if (v instanceof PDFRef) { if (!keys?.has(k.asString())) other.add(v.toString()); } else visit(v);
      }
    } else if (o instanceof PDFArray) {
      for (const v of o.asArray()) { if (v instanceof PDFRef) other.add(v.toString()); else visit(v); }
    } else if (o instanceof PDFStream) visit(o.dict);
  };
  // (Only objects still in use count: pdf-lib's page loading copies a page's resource list and leaves
  // the old one behind, and leftovers are removed at the end anyway.)
  const live = reachable(doc);
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) if (live.has(ref.toString())) visit(obj);
  const onlyFollowed = (k) => !other.has(k);
  const shared = new Set();
  for (const k of shown.keys()) {
    if (!onlyFollowed(k) || [...via.get(k)].some((c) => !pageRefs.has(c) && !onlyFollowed(c))) shared.add(k);
  }
  return { shown, shared };
}

// RGBA pixels of a plain image, or null if it isn't one PlanMark can safely redo.
async function pixelsOf(s) {
  const d = s.dict;
  const ctx = d.context;
  if (d.get(N('ImageMask')) || d.get(N('Mask')) || d.get(N('Decode'))) return null;
  const bpc = d.lookupMaybe(N('BitsPerComponent'), PDFNumber)?.asNumber();
  const w = d.lookupMaybe(N('Width'), PDFNumber)?.asNumber();
  const h = d.lookupMaybe(N('Height'), PDFNumber)?.asNumber();
  const cs = ctx.lookup(d.get(N('ColorSpace')));
  // Plain gray or RGB (named, or an ICC profile with 1 or 3 components), or a palette of either.
  const baseOf = (c) => {
    if (nameOf(c) === 'DeviceRGB' || nameOf(c) === 'RGB') return 3;
    if (nameOf(c) === 'DeviceGray' || nameOf(c) === 'G') return 1;
    if (c instanceof PDFArray && nameOf(ctx.lookup(c.get(0))) === 'ICCBased') {
      const n = ctx.lookup(c.get(1))?.dict?.lookupMaybe(N('N'), PDFNumber)?.asNumber();
      return n === 1 || n === 3 ? n : null;
    }
    return null;
  };
  let comps = baseOf(cs);
  let palette = null;
  if (!comps && cs instanceof PDFArray && ['Indexed', 'I'].includes(nameOf(ctx.lookup(cs.get(0))))) {
    const pc = baseOf(ctx.lookup(cs.get(1)));
    const lk = ctx.lookup(cs.get(3));
    let table = null;
    if (lk instanceof PDFStream) table = decodeStream(lk);
    else if (lk?.asBytes) table = lk.asBytes();
    else if (lk?.decodeText) table = Uint8Array.from(lk.asString(), (ch) => ch.charCodeAt(0) & 255);
    if (pc && table) { palette = { pc, table }; comps = 1; }
  }
  if (!comps || bpc !== 8 || !w || !h) return null;
  const f = filters(s);
  if (!palette && f.length === 1 && f[0] === 'DCTDecode') {
    const blob = new Blob([s instanceof PDFRawStream ? s.contents : s.getContents()], { type: 'image/jpeg' });
    const bmp = await createImageBitmap(blob);
    if (bmp.width !== w || bmp.height !== h) { bmp.close(); return null; }
    return { bmp, w, h, gray: comps === 1 };
  }
  const raw = samplesOf(s, { len: w * h * comps, colors: comps, bpc: 8, columns: w });
  if (!raw) return null;
  const rgba = new Uint8ClampedArray(w * h * 4);
  if (palette) {
    const { pc, table } = palette;
    for (let i = 0; i < w * h; i++) {
      const k = raw[i] * pc;
      const r = table[k] ?? 0;
      rgba[i * 4] = r; rgba[i * 4 + 1] = pc === 3 ? table[k + 1] ?? 0 : r; rgba[i * 4 + 2] = pc === 3 ? table[k + 2] ?? 0 : r; rgba[i * 4 + 3] = 255;
    }
  } else {
    for (let i = 0, j = 0; i < w * h; i++, j += comps) {
      const r = raw[j];
      rgba[i * 4] = r; rgba[i * 4 + 1] = comps === 3 ? raw[j + 1] : r; rgba[i * 4 + 2] = comps === 3 ? raw[j + 2] : r; rgba[i * 4 + 3] = 255;
    }
  }
  return { bmp: await createImageBitmap(new ImageData(rgba, w, h)), w, h, gray: comps === 1 && !palette };
}

async function jpegOf(bmp, w, h, quality) {
  const c = new OffscreenCanvas(w, h);
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.fillStyle = '#fff';
  g.fillRect(0, 0, w, h);
  g.drawImage(bmp, 0, 0, w, h);
  const blob = await c.convertToBlob({ type: 'image/jpeg', quality });
  return new Uint8Array(await blob.arrayBuffer());
}

// Does this picture look like black linework on white paper? A safety net for the black-and-white
// option, which the person ticks knowing it's lossy: no check can tell a faint gray line from scanner
// noise for certain, so the option itself says marks may be lost. What this does catch, at the scan's
// own resolution (nothing scaled first): any real color at all, even a few pixels (a red revision, a
// blue utility line, a yellow mark), gray detail away from black ink, light gray down to just off the
// paper's own shade, dark or yellowed paper, and mostly-dark pictures. Ambiguous means no.
// gray: the scan's gray levels (filled in). Returns the gray level splitting ink from paper, or null.
export function inkThreshold(rgba, w, h, gray) {
  const n = w * h;
  const allow = 20 + Math.floor(n / 2e5); // (stray gray specks of scanner noise: about 400 on a full-size 300 dpi sheet; a gray line is thousands)
  const hist = new Float64Array(256);
  for (let i = 0, j = 0; j < n; i += 4, j++) {
    const r = rgba[i]; const g = rgba[i + 1]; const b = rgba[i + 2];
    const lum = (r * 77 + g * 150 + b * 29) >> 8;
    gray[j] = lum;
    hist[lum]++;
    if (Math.max(r, g, b) - Math.min(r, g, b) > 32) return null; // (any color at all)
  }
  // The paper: the commonest light level.
  let paper = 128;
  for (let v = 129; v < 256; v++) if (hist[v] > hist[paper]) paper = v;
  if (paper < 200) return null; // (dark or yellowed paper: leave it)
  const INK = 64;
  // Grays between ink and paper are fine only right beside ink (the soft edge of a black line).
  let lone = 0;
  const top = paper - 20; // (light gray counts, down to just off the paper's own speckle)
  for (let y = 0; y < h; y++) {
    for (let x = 0, j = y * w; x < w; x++, j++) {
      const v = gray[j];
      if (v < INK || v > top) continue;
      let byInk = false;
      for (let yy = Math.max(0, y - 2); yy <= Math.min(h - 1, y + 2) && !byInk; yy++) {
        for (let xx = Math.max(0, x - 2), k = yy * w + xx; xx <= Math.min(w - 1, x + 2); xx++, k++) if (gray[k] < INK) { byInk = true; break; }
      }
      if (!byInk && ++lone > allow) return null;
    }
  }
  // Otsu's split between ink and paper.
  let sum = 0;
  for (let v = 0; v < 256; v++) sum += v * hist[v];
  let wB = 0; let sumB = 0; let best = -1; let T = 128;
  for (let v = 0; v < 256; v++) {
    wB += hist[v]; if (!wB) continue;
    const wF = n - wB; if (!wF) break;
    sumB += v * hist[v];
    const between = wB * wF * ((sumB / wB) - ((sum - sumB) / wF)) ** 2;
    if (between > best) { best = between; T = v; }
  }
  T = Math.min(paper - 20, Math.max(INK, T));
  let dark = 0;
  for (let v = 0; v <= T; v++) dark += hist[v];
  return dark / n > 0.4 ? null : T;
}

// A scan as a Group 4 1-bit image at its own resolution, or null if it isn't purely black and white.
function bilevelScan(bmp, w, h) {
  const c = new OffscreenCanvas(w, h);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#fff';
  g.fillRect(0, 0, w, h);
  g.drawImage(bmp, 0, 0, w, h);
  const gray = new Uint8Array(w * h);
  const T = inkThreshold(g.getImageData(0, 0, w, h).data, w, h, gray);
  if (T === null) return null;
  const line = new Uint8Array(w);
  return encodeG4(w, h, (y) => {
    for (let x = 0, j = y * w; x < w; x++, j++) line[x] = gray[j] <= T ? 1 : 0;
    return line;
  });
}

// A 1-bit, one-color image kept with general-purpose compression, recompressed as Group 4 (exactly
// the same samples: a 0 sample is coded as "black", which CCITTFaxDecode gives back as 0).
function bilevelRecode(s) {
  const d = s.dict; const ctx = d.context;
  const mask = d.lookup(N('ImageMask'))?.asBoolean?.() === true || d.lookup(N('ImageMask'))?.toString() === 'true';
  if (!mask && num(d, 'BitsPerComponent', 0) !== 1) return null;
  if (!mask) {
    const cs = ctx.lookup(d.get(N('ColorSpace')));
    const fam = nameOf(cs) || (cs instanceof PDFArray ? nameOf(ctx.lookup(cs.get(0))) : null);
    const one = ['DeviceGray', 'G', 'CalGray', 'Indexed', 'I', 'Separation'].includes(fam)
      || (fam === 'ICCBased' && ctx.lookup(cs.get(1))?.dict?.lookupMaybe(N('N'), PDFNumber)?.asNumber() === 1);
    if (!one) return null;
  }
  const w = num(d, 'Width', 0); const h = num(d, 'Height', 0);
  if (!w || !h) return null;
  const rb = Math.ceil(w / 8);
  const raw = samplesOf(s, { len: rb * h, colors: 1, bpc: 1, columns: w });
  if (!raw) return null;
  const line = new Uint8Array(w);
  return encodeG4(w, h, (y) => {
    const o = y * rb;
    for (let x = 0; x < w; x++) line[x] = (raw[o + (x >> 3)] >> (7 - (x & 7))) & 1 ? 0 : 1;
    return line;
  });
}

// Puts Group 4 data in place of an image's own, keeping the rest of its dictionary.
function setG4(ctx, ref, s, data, w, h, gray) {
  const dict = s.dict.clone(ctx);
  for (const k of ['Filter', 'DecodeParms', 'Length', 'DL']) dict.delete(N(k));
  if (gray) {
    dict.set(N('ColorSpace'), N('DeviceGray'));
    dict.set(N('BitsPerComponent'), PDFNumber.of(1));
    dict.delete(N('Intent'));
  }
  dict.set(N('Width'), PDFNumber.of(w));
  dict.set(N('Height'), PDFNumber.of(h));
  dict.set(N('Filter'), N('CCITTFaxDecode'));
  dict.set(N('DecodeParms'), ctx.obj({ K: -1, Columns: w, Rows: h }));
  ctx.assign(ref, PDFRawStream.of(dict, data));
}

async function deflate(bytes) {
  const cs = new CompressionStream('deflate'); // zlib format, which is what FlateDecode is
  const out = new Response(new Blob([bytes]).stream().pipeThrough(cs));
  return new Uint8Array(await out.arrayBuffer());
}

const hashOf = async (bytes) => {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(h.subarray(0, 12), (b) => b.toString(16).padStart(2, '0')).join('');
};

// Replaces every reference to a key of `map` (ref string -> PDFRef) throughout the document.
function redirect(doc, map) {
  if (!map.size) return;
  const fix = (o) => {
    if (o instanceof PDFDict) { for (const [k, v] of o.entries()) { if (v instanceof PDFRef && map.has(v.toString())) o.set(k, map.get(v.toString())); else fix(v); } }
    else if (o instanceof PDFArray) { for (let i = 0; i < o.size(); i++) { const v = o.get(i); if (v instanceof PDFRef && map.has(v.toString())) o.set(i, map.get(v.toString())); else fix(v); } }
    else if (o instanceof PDFStream) fix(o.dict);
  };
  for (const [, obj] of doc.context.enumerateIndirectObjects()) fix(obj);
  const t = doc.context.trailerInfo;
  for (const k of ['Root', 'Info']) if (t[k] instanceof PDFRef && map.has(t[k].toString())) t[k] = map.get(t[k].toString());
}

// The objects the document still uses (reachable from its catalog and info), as ref strings.
function reachable(doc) {
  const ctx = doc.context;
  const seen = new Set();
  const stack = [];
  const t = ctx.trailerInfo;
  for (const k of ['Root', 'Info', 'Encrypt']) if (t[k]) stack.push(t[k]);
  while (stack.length) {
    const o = stack.pop();
    if (!o) continue;
    if (o instanceof PDFRef) {
      const key = o.toString();
      if (seen.has(key)) continue;
      seen.add(key);
      stack.push(ctx.lookup(o));
    } else if (o instanceof PDFDict) for (const [, v] of o.entries()) stack.push(v);
    else if (o instanceof PDFArray) for (const v of o.asArray()) stack.push(v);
    else if (o instanceof PDFStream) stack.push(o.dict);
  }
  return seen;
}

// Removes objects nothing refers to. Returns how many.
function sweep(doc) {
  const ctx = doc.context;
  const seen = reachable(doc);
  let removed = 0;
  for (const [ref] of ctx.enumerateIndirectObjects()) if (!seen.has(ref.toString())) { ctx.delete(ref); removed++; }
  return removed;
}

// Digitally signed or certified (or with usage rights, which are signed too): rewriting the file
// would break the signature.
export function isSigned(doc) {
  if (doc.catalog.lookupMaybe(N('Perms'), PDFDict)) return true;
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    const d = obj instanceof PDFDict ? obj : null;
    if (!d) continue;
    const type = nameOf(d.lookup(N('Type')));
    if (type === 'Sig' || type === 'DocTimeStamp') return true;
    if (nameOf(d.lookup(N('FT'))) === 'Sig' && d.get(N('V'))) return true;
    if (d.has(N('ByteRange')) && d.has(N('Contents'))) return true; // (a signature that doesn't say its type)
  }
  return false;
}
// The same for a file that can't be read here (it has a password, or is damaged): a signature says which
// bytes it covers, and that's written in the file as it is, never encrypted or packed away.
export const mentionsSignature = (bytes) => byteRanges(bytes) > 0;
// How many there are. (A name can be written with codes for its letters: /Byte#52ange is the same one.)
export function byteRanges(bytes) {
  const word = [...'ByteRange'].map((c) => c.charCodeAt(0));
  const hex = (c) => (c >= 48 && c <= 57 ? c - 48 : (c | 32) >= 97 && (c | 32) <= 102 ? (c | 32) - 87 : -1);
  const ends = (c) => c === undefined || c <= 32 || '()<>[]{}/%'.includes(String.fromCharCode(c));
  let n = 0;
  for (let i = bytes.indexOf(0x2f); i >= 0; i = bytes.indexOf(0x2f, i + 1)) {
    let [at, k] = [i + 1, 0];
    for (; k < word.length; k++) {
      let c = bytes[at++];
      if (c === 0x23) { c = hex(bytes[at]) * 16 + hex(bytes[at + 1]); at += 2; }
      if (c !== word[k]) break;
    }
    if (k === word.length && ends(bytes[at])) n++;
  }
  return n;
}
export async function hasSignature(bytes) {
  try { return isSigned(await PDFDocument.load(bytes, { updateMetadata: false })); } catch { return mentionsSignature(bytes); }
}
export const SIGNED_MSG = 'it is digitally signed, and making it smaller would break the signature';

// opts: { dpi (0 = leave images), quality (0..1), bw (black-and-white scans made 1-bit) }.
// Returns { bytes, before, after, images, scans, duplicates }. Throws for a signed PDF.
export async function reducePdf(bytes, { dpi = 150, quality = 0.75, bw = false, onProgress } = {}) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  if (isSigned(doc)) throw new Error(SIGNED_MSG);
  const ctx = doc.context;
  let images = 0; let scans = 0;
  const sizeOf = (s) => (s instanceof PDFRawStream ? s.contents.length : s.getContents().length);
  const refs = new Map([...ctx.enumerateIndirectObjects()].map(([r]) => [r.toString(), r]));

  // 1. Images: black-and-white scans made 1-bit, other big ones scaled down.
  if (dpi > 0 || bw) {
    const { shown, shared } = imagePlacements(doc);
    let n = 0;
    for (const [key, size] of shown) {
      onProgress?.(`Images: ${++n} of ${shown.size}…`);
      if (shared.has(key)) continue; // (also used where its size isn't known: kept as it is)
      const ref = refs.get(key);
      const s = ref && ctx.lookup(ref);
      if (!(s instanceof PDFStream) || size.w < 1 || size.h < 1) continue;
      const W = num(s.dict, 'Width', 0);
      const H = num(s.dict, 'Height', 0);
      if (!W || !H) continue;
      const isJpeg = filters(s).join() === 'DCTDecode';
      const scale = dpi > 0 ? Math.min(1, (dpi * size.w / 72) / W, (dpi * size.h / 72) / H) : 1;
      const tryBw = bw && !s.dict.get(N('SMask')) && W * H >= 100000;
      if (!tryBw && (dpi <= 0 || (scale > 0.9 && isJpeg))) continue; // already about right
      let px;
      try { px = await pixelsOf(s); } catch { px = null; }
      if (!px) continue;
      const old = sizeOf(s);
      try {
        if (tryBw) {
          const g4 = bilevelScan(px.bmp, W, H); // (at its own resolution)
          if (g4) {
            if (g4.length < old * 0.9) { setG4(ctx, ref, s, g4, W, H, true); scans++; }
            continue; // (black and white either way: not made a JPEG)
          }
          if (dpi <= 0 || (scale > 0.9 && isJpeg)) continue;
        }
        const w = Math.max(1, Math.round(W * scale));
        const h = Math.max(1, Math.round(H * scale));
        const jpg = await jpegOf(px.bmp, w, h, quality);
        if (jpg.length >= old * 0.9) continue;
        const dict = s.dict.clone(ctx);
        for (const k of ['Filter', 'DecodeParms', 'Length', 'DL']) dict.delete(N(k));
        dict.set(N('Width'), PDFNumber.of(w));
        dict.set(N('Height'), PDFNumber.of(h));
        dict.set(N('ColorSpace'), N('DeviceRGB'));
        dict.set(N('BitsPerComponent'), PDFNumber.of(8));
        dict.set(N('Filter'), N('DCTDecode'));
        ctx.assign(ref, PDFRawStream.of(dict, jpg));
        images++;
      } finally { px.bmp.close?.(); }
    }
  }

  // 1b. 1-bit images (anywhere, markups' looks too) recompressed as Group 4: no change to the pixels.
  onProgress?.('Recompressing black-and-white images…');
  for (const [ref, obj] of [...ctx.enumerateIndirectObjects()]) {
    if (!(obj instanceof PDFRawStream) || nameOf(obj.dict.lookup(N('Subtype'))) !== 'Image') continue;
    let g4 = null;
    try { g4 = bilevelRecode(obj); } catch { g4 = null; }
    if (g4 && g4.length < obj.contents.length * 0.9) {
      setG4(ctx, ref, obj, g4, num(obj.dict, 'Width', 0), num(obj.dict, 'Height', 0), false);
      scans++;
    }
  }

  // 2. Thumbnails and app-private data.
  for (const page of doc.getPages()) for (const k of ['Thumb', 'PieceInfo']) page.node.delete(N(k));
  doc.catalog.delete(N('PieceInfo'));

  // 3. Uncompressed streams (except images and things that must stay as they are).
  onProgress?.('Compressing…');
  for (const [ref, obj] of [...ctx.enumerateIndirectObjects()]) {
    if (!(obj instanceof PDFRawStream) || filters(obj).length) continue;
    const type = nameOf(obj.dict.lookup(N('Type')));
    if (type === 'Metadata' || type === 'XRef' || type === 'ObjStm') continue;
    if (obj.contents.length < 256) continue;
    const z = await deflate(obj.contents);
    if (z.length >= obj.contents.length * 0.95) continue;
    const dict = obj.dict.clone(ctx);
    dict.delete(N('Length'));
    dict.set(N('Filter'), N('FlateDecode'));
    ctx.assign(ref, PDFRawStream.of(dict, z));
  }

  // 4. Identical streams (fonts, images, drawings repeated across sheets) kept once.
  onProgress?.('Finding duplicates…');
  const keep = new Map();
  const dup = new Map();
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream) || obj.contents.length < 512) continue;
    const type = nameOf(obj.dict.lookup(N('Type')));
    if (type === 'XRef' || type === 'ObjStm') continue;
    const d = obj.dict.clone(ctx);
    d.delete(N('Length'));
    const key = `${await hashOf(obj.contents)}|${d.toString()}`;
    if (keep.has(key)) dup.set(ref.toString(), keep.get(key)); else keep.set(key, ref);
  }
  redirect(doc, dup);

  // 5. Leftovers.
  onProgress?.('Removing unused parts…');
  sweep(doc);
  const out = await doc.save({ useObjectStreams: true, addDefaultPage: false });
  return out.length < bytes.length ? { bytes: out, before: bytes.length, after: out.length, images, scans, duplicates: dup.size } : { bytes, before: bytes.length, after: bytes.length, images: 0, scans: 0, duplicates: 0 };
}
