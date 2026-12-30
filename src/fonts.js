// Helvetica metrics from pdf-lib, so on-screen text wraps exactly like the text saved into the PDF.
import { PDFDocument, StandardFonts } from '../vendor/pdf-lib.esm.min.js';
import '../vendor/fontkit.umd.min.js'; // (installed fonts: read to check their licence, letters and widths)

let font = null;
let boldFont = null;
const faces = {}; // 'helv' | 'times' | 'cour', then '', 'B', 'I', 'BI' -> the font
const encodable = new Map();

// The three families every PDF viewer has (no font file needed, so Bluebeam and Acrobat show text
// in them exactly as here), each upright, bold, italic and both.
export const FACE_NAMES = {
  helv: ['Helvetica', 'HelveticaBold', 'HelveticaOblique', 'HelveticaBoldOblique'],
  times: ['TimesRoman', 'TimesRomanBold', 'TimesRomanItalic', 'TimesRomanBoldItalic'],
  cour: ['Courier', 'CourierBold', 'CourierOblique', 'CourierBoldOblique'],
};
export const faceKey = (family, bold, italic) => `${FACE_NAMES[family] ? family : 'helv'}${bold ? 'B' : ''}${italic ? 'I' : ''}`;

export async function initFonts() {
  const doc = await PDFDocument.create();
  for (const [fam, names] of Object.entries(FACE_NAMES)) {
    for (const [k, suffix] of [[0, ''], [1, 'B'], [2, 'I'], [3, 'BI']]) faces[fam + suffix] = await doc.embedFont(StandardFonts[names[k]]);
  }
  for (const nm of ['Symbol', 'ZapfDingbats']) faces[nm] = await doc.embedFont(StandardFonts[nm]); // (their letters' widths)
  font = faces.helv;
  boldFont = faces.helvB;
}

function canEncode(ch) {
  if (!encodable.has(ch)) {
    try { font.encodeText(ch); encodable.set(ch, true); } catch { encodable.set(ch, false); }
  }
  return encodable.get(ch);
}

// Standard PDF Helvetica only covers WinAnsi characters; replace anything else.
export function sanitizeText(s) {
  let out = '';
  for (const ch of String(s)) {
    if (ch === '\r') continue;
    if (ch === '\n') out += ch;
    else if (ch === '\t') out += '    ';
    else out += canEncode(ch) ? ch : '?';
  }
  return out;
}

// A text's width: its letters' own widths added up, as a PDF shows it and as Bluebeam measures it to
// break its lines. (pdf-lib's own measure draws pairs like "TW" or "AV" closer together, which neither
// does: the lines came out a little wider than counted, and broke at another word in Bluebeam.)
const letterWidths = new WeakMap(); // font -> Map(letter -> its width at size 1)
function widthOf(f, s, size) {
  let m = letterWidths.get(f);
  if (!m) letterWidths.set(f, m = new Map());
  let w = 0;
  for (const ch of sanitizeText(s)) {
    let c = m.get(ch);
    if (c === undefined) m.set(ch, c = f.widthOfTextAtSize(ch, 1000) / 1000);
    w += c;
  }
  return w * size;
}
export const textWidth = (s, size, bold = false) => widthOf(bold ? boldFont : font, s, size);
// The same for any of the three families, bold and italic too.
export const faceWidth = (s, size, family = 'helv', bold = false, italic = false) => widthOf(faces[faceKey(family, bold, italic)] || (bold ? boldFont : font), s, size);

// Glyph width (1/1000 em) for a standard-14 font that has no /Widths array in the PDF: its own face's
// (a bold letter is wider), for the letter its code draws: the one its encoding names (`glyph`), or its
// built-in or StandardEncoding one (`std`), or else `ch`. Any other font: as Helvetica.
// (Looked up once per character: Snapshot and the other content tools ask for every letter on a
// sheet, and pdf-lib's lookup is slow enough to take seconds on a big plan sheet.)
const stdWidths = new Map();
export function standardWidth(code, baseFont = '', ch = String.fromCharCode(code), { glyph = null, std = false } = {}) {
  if (/courier/i.test(baseFont)) return 600;
  if (!font) return 556; // (before initFonts)
  const pi = /^(?:[A-Z]{6}\+)?(Symbol|ZapfDingbats)/.exec(baseFont)?.[1];
  const face = pi || faceKey(/times/i.test(baseFont) ? 'times' : 'helv', /bold/i.test(baseFont), /italic|oblique/i.test(baseFont));
  const key = `${face}|${glyph ? `/${glyph}` : ''}|${pi || std ? code : ch}`;
  let w = stdWidths.get(key);
  if (w === undefined) {
    const named = (nm) => (nm ? faces[face].embedder.font.getWidthOfGlyph(nm) : undefined);
    w = named(glyph) ?? (!glyph && (pi || std) ? codeWidth(faces[face], pi || 'standard', code) : named(GLYPH_OF[ch]));
    if (w === undefined) { try { w = faces[face].widthOfTextAtSize(ch, 1000); } catch { w = 556; } }
    stdWidths.set(key, w);
  }
  return w;
}
// Letters the text fonts have that pdf-lib can't measure as text (it knows only the Windows set).
const GLYPH_OF = {
  '\u0131': 'dotlessi', '\u0141': 'Lslash', '\u0142': 'lslash', '\ufb01': 'fi', '\ufb02': 'fl', '\u2044': 'fraction',
  '\u02c7': 'caron', '\u02d8': 'breve', '\u02d9': 'dotaccent', '\u02da': 'ring', '\u02db': 'ogonek', '\u02dd': 'hungarumlaut',
  '\u2202': 'partialdiff', '\u2206': 'Delta', '\u2211': 'summation', '\u2212': 'minus', '\u221a': 'radical',
  '\u2260': 'notequal', '\u2264': 'lessequal', '\u2265': 'greaterequal', '\u25ca': 'lozenge',
};
// The fonts' own lists have their letters in the order of their built-in codes, with these gaps.
const BUILT_IN = {
  standard: [[32, 126], [161, 175], [177, 180], [182, 189], [191, 191], [193, 200], [202, 203], [205, 208], [225, 225], [227, 227], [232, 235], [241, 241], [245, 245], [248, 251]],
  Symbol: [[32, 126], [160, 239], [241, 254]],
  ZapfDingbats: [[32, 126], [128, 141], [161, 239], [241, 254]],
};
function codeWidth(f, list, code) {
  const letters = f.embedder.font.CharMetrics;
  let at = 0;
  for (const [a, b] of BUILT_IN[list]) {
    if (code >= a && code <= b) return letters[at + code - a].WX;
    at += b - a + 1;
  }
  return letters[0].WX; // (a code with no letter: as wide as a space)
}

// A font collection (.ttc: Helvetica Neue, Avenir Next, Cambria…) holds several fonts in one file,
// sharing tables. PDF embedding wants one font, so this copies the one named `ps` (its PostScript
// name) out as a file of its own. A single-font file comes back as it is.
export function fontFromCollection(bytes, ps) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const tag = (o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
  if (b.length < 12 || tag(0) !== 'ttcf') return b;
  const count = dv.getUint32(8);
  const fonts = [];
  for (let k = 0; k < count; k++) {
    const at = dv.getUint32(12 + 4 * k);
    const n = dv.getUint16(at + 4);
    const tables = [];
    for (let i = 0; i < n; i++) {
      const r = at + 12 + 16 * i;
      tables.push({ tag: tag(r), sum: dv.getUint32(r + 4), off: dv.getUint32(r + 8), len: dv.getUint32(r + 12) });
    }
    fonts.push({ at, n, tables });
  }
  // The PostScript name (name ID 6) of each font in the collection.
  const psName = (f) => {
    const t = f.tables.find((x) => x.tag === 'name');
    if (!t) return '';
    const cnt = dv.getUint16(t.off + 2);
    const str = t.off + dv.getUint16(t.off + 4);
    for (let i = 0; i < cnt; i++) {
      const r = t.off + 6 + 12 * i;
      if (dv.getUint16(r + 6) !== 6) continue;
      const plat = dv.getUint16(r);
      const len = dv.getUint16(r + 8);
      const o = str + dv.getUint16(r + 10);
      if (plat === 3 || plat === 0) { let s = ''; for (let j = 0; j < len; j += 2) s += String.fromCharCode(dv.getUint16(o + j)); return s; }
      if (plat === 1) return String.fromCharCode(...b.subarray(o, o + len));
    }
    return '';
  };
  const f = fonts.find((x) => psName(x) === ps) || (ps ? null : fonts[0]);
  if (!f) throw new Error(`The font ${ps} isn't in this font file.`);
  const pad = (x) => (x + 3) & ~3;
  let size = 12 + 16 * f.n;
  for (const t of f.tables) size += pad(t.len);
  const out = new Uint8Array(size);
  const ov = new DataView(out.buffer);
  out.set(b.subarray(f.at, f.at + 12), 0); // sfnt version, table count, search fields
  let pos = 12 + 16 * f.n;
  f.tables.forEach((t, i) => {
    const r = 12 + 16 * i;
    for (let j = 0; j < 4; j++) out[r + j] = t.tag.charCodeAt(j);
    ov.setUint32(r + 4, t.sum);
    ov.setUint32(r + 8, pos);
    ov.setUint32(r + 12, t.len);
    out.set(b.subarray(t.off, t.off + t.len), pos);
    pos += pad(t.len);
  });
  return out;
}

// ---------- fonts installed on this computer, for text boxes ----------
//
// A text box can be in any font family installed here (it.font 'fam:<family>'). The app hands over
// its font list ({ family, style, ps }) and a way to read a face's file (readFile(ps) → bytes).
// A family that isn't installed here, or can't be put in a PDF (its licence forbids it, or its file
// can't be read), is drawn, measured and saved in the nearest standard font instead, the same on
// screen as in the file (shapes.js textFont), and the app is told once (onFontProblem).
let ownFaces = [];
const famByLower = new Map(); // 'calibri' -> 'Calibri' (other apps write names in any case)
const psByLower = new Map(); // 'calibri-bold' -> its face
let ownReady = Promise.resolve();
let readFile = null;
const loaded = new Map(); // `${family}|${b}|${i}` -> Promise of the face (below) or null
const ready = new Map(); // the same, once read: { font (fontkit), bytes, bold, italic, noSubset } or null
const unusable = new Set(); // families that can't be put in a PDF here
let problem = () => {};
const told = new Set();
export const onFontProblem = (fn) => { problem = fn || (() => {}); };
export function fontProblem(msg) { if (told.has(msg)) return; told.add(msg); try { problem(msg); } catch { /* (only a message) */ } }
export function useInstalledFonts(list, read) {
  readFile = read || null;
  loaded.clear(); ready.clear(); unusable.clear(); famByLower.clear(); psByLower.clear(); told.clear();
  ownReady = Promise.resolve(list).then((l) => {
    ownFaces = (l || []).filter((f) => f?.family);
    for (const f of ownFaces) { famByLower.set(f.family.toLowerCase(), f.family); if (f.ps) psByLower.set(String(f.ps).toLowerCase(), f); }
  }, () => { ownFaces = []; });
  return ownReady;
}
export const installedFontsReady = () => ownReady;
// The family as installed here (any case), or null.
export const installedFamily = (name) => famByLower.get(String(name || '').trim().toLowerCase()) || null;
// The family of an installed face by its PostScript name (Calibri-Bold → Calibri), or null.
export const familyOfPs = (ps) => psByLower.get(String(ps || '').toLowerCase())?.family || null;
export const hasFamily = (family) => { const f = installedFamily(family); return !!f && !unusable.has(f); };
export const installedFamilies = () => [...new Set(ownFaces.map((f) => f.family))].sort((a, b) => a.localeCompare(b));
const BOLD = /bold|black|heavy|semibold|demibold|extrabold|ultrabold/i;
const ITAL = /italic|oblique/i;
// The installed face nearest to bold / italic, and whether it really is (else PlanMark makes it so:
// thicker letters, slanted letters, the same on screen as in the PDF).
export function pickFace(family, bold, italic) {
  const fam = installedFamily(family);
  const faces = ownFaces.filter((f) => f.family === fam);
  if (!faces.length) return null;
  const score = (f) => (BOLD.test(f.style) === !!bold ? 4 : 0) + (ITAL.test(f.style) === !!italic ? 2 : 0)
    + (/^(regular|roman|book|normal|medium|plain)$/i.test(f.style || '') || (bold && /^bold( italic| oblique)?$/i.test(f.style || '')) ? 1 : 0);
  const face = faces.reduce((a, f) => (score(f) > score(a) ? f : a));
  return { face, family: fam, bold: BOLD.test(face.style || ''), italic: ITAL.test(face.style || '') };
}
const faceKeyOf = (family, b, i) => `${installedFamily(family)}|${!!b}|${!!i}`;
// The face's file, read and checked once: null if it can't be put in a PDF (then the family isn't
// offered for drawing any more, and the app is told).
export function loadFace(family, bold, italic) {
  const pick = pickFace(family, bold, italic);
  if (!pick || !readFile || unusable.has(pick.family)) return Promise.resolve(null);
  const key = faceKeyOf(family, bold, italic);
  if (!loaded.has(key)) {
    loaded.set(key, (async () => {
      let face = null;
      try {
        const bytes = await readFile(pick.face.ps);
        if (bytes?.length) {
          const font = self.fontkit.create(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
          const fs = font['OS/2']?.fsType || {};
          // The font's own licence flags (OS/2 fsType): "no embedding" and bitmap-only fonts can't
          // go into a PDF; "no subsetting" goes in whole.
          if (fs.noEmbedding || fs.bitmapOnly) {
            unusable.add(pick.family);
            fontProblem(`${pick.family}'s licence doesn't allow it to be put in a PDF, so text in it is shown and saved in a standard font.`);
          } else {
            face = { font, bytes, bold: pick.bold, italic: pick.italic, noSubset: !!fs.noSubsetting, ps: pick.face.ps };
            face.css = await showFace(`PMFace-${pick.face.ps}`, bytes); // (the screen draws this very file)
            // The screen couldn't take the file (the browser turned it down): it isn't used for the
            // PDF either, so the screen and the file never show different faces. Both use a standard font.
            if (face.css === false) {
              face = null;
              unusable.add(pick.family);
              fontProblem(`${pick.family} couldn't be shown on screen here, so text in it is shown and saved in a standard font.`);
            }
          }
        }
      } catch (err) { console.warn('Font not read', pick.face.ps, err); }
      if (!face && !unusable.has(pick.family)) {
        unusable.add(pick.family);
        fontProblem(`${pick.family} couldn't be read, so text in it is shown and saved in a standard font.`);
      }
      ready.set(key, face);
      return face;
    })());
  }
  return loaded.get(key);
}
// A family that couldn't be put in a PDF here (told once); drawn in a standard font from now on.
export function markUnusable(family, why) {
  const f = installedFamily(family) || family;
  if (unusable.has(f)) return;
  unusable.add(f);
  fontProblem(`${f} ${why}, so text in it is shown and saved in a standard font.`);
}
export const faceReady = (family, bold, italic) => ready.get(faceKeyOf(family, bold, italic));
// The screen's copy of a font file (FontFace), under a name of its own, so the screen draws the very
// face the PDF gets (not one the browser picks or makes by weight and slant). Null where there's no
// screen (nothing to match); false where the browser turned the file down.
async function showFace(name, bytes) {
  if (typeof FontFace === 'undefined' || typeof document === 'undefined') return null;
  try {
    const ff = new FontFace(name, bytes);
    await ff.load();
    document.fonts.add(ff);
    return name;
  } catch (err) { console.warn('Font not shown', name, err); return false; }
}

// ---------- letters a font lacks ----------
//
// Where an installed font has no letter for a character (⌀, ℄, Δ…), the letter comes from Arimo, the
// open look-alike of Helvetica bundled with PlanMark (vendor/fonts, SIL Open Font License: it may be
// put in a PDF). One neither has is "?" on screen and in the PDF alike, and the app is told. The same
// pieces are measured, drawn and saved (shapes.js splits the text into them).
const FB_FILES = ['regular', 'bold', 'italic', 'bolditalic'];
const fbLoaded = new Map(); // 0-3 -> promise
const fbReady = new Map(); // 0-3 -> { font, bytes, css } or null
const fbIndex = (b, i) => (b ? 1 : 0) + (i ? 2 : 0);
export function loadFallback(bold, italic) {
  const k = fbIndex(bold, italic);
  if (!fbLoaded.has(k)) {
    fbLoaded.set(k, (async () => {
      let face = null;
      try {
        const r = await fetch(new URL(`../vendor/fonts/arimo-${FB_FILES[k]}.ttf`, import.meta.url));
        if (!r.ok) throw new Error(r.status);
        const bytes = new Uint8Array(await r.arrayBuffer());
        face = { font: self.fontkit.create(bytes), bytes, bold: !!bold, italic: !!italic };
        // (turned down by the browser: its letters are shown in Helvetica/Arial, which have Arimo's
        // very widths, so they sit where the PDF puts them; the PDF still gets Arimo)
        face.css = (await showFace(`PMFallback-${FB_FILES[k]}`, bytes)) || null;
      } catch (err) { console.warn('Fallback font not read', err); }
      fbReady.set(k, face);
      return face;
    })());
  }
  return fbLoaded.get(k);
}
export const fallbackReady = (bold, italic) => fbReady.get(fbIndex(bold, italic));
// Pieces of `s` by where each letter comes from: 'own' (the installed face), 'fb' (Arimo) or 'none'
// (neither: shown and saved as "?"). Before a font's file is read, it counts as having every letter.
export function coverageRuns(s, family, bold, italic) {
  const own = faceReady(family, bold, italic)?.font;
  const fb = fallbackReady(bold, italic)?.font;
  const out = [];
  for (const ch of String(s)) {
    const cp = ch.codePointAt(0);
    const src = ch === ' ' || !own || own.hasGlyphForCodePoint(cp) ? 'own' : !fb || fb.hasGlyphForCodePoint(cp) ? 'fb' : 'none';
    const t = src === 'none' ? '?' : ch;
    const at = src === 'none' ? 'fb' : src;
    const last = out[out.length - 1];
    if (last && last.src === at) last.s += t; else out.push({ s: t, src: at, lost: [] });
    if (src === 'none') out[out.length - 1].lost.push(ch);
  }
  return out;
}
// Width in the face, as pdf-lib lays it out in the PDF (its glyphs' advances, no kerning).
export function faceTextWidth(font, s, size) {
  if (!s) return 0;
  const { glyphs } = font.layout(s);
  return glyphs.reduce((w, g) => w + g.advanceWidth, 0) * (size / font.unitsPerEm);
}
// A piece's width: in the installed face, or in Arimo (Helvetica's widths until Arimo is read: the same).
export function runWidth(r, size, family, bold, italic) {
  if (r.src === 'own') {
    const f = faceReady(family, bold, italic)?.font;
    return f ? faceTextWidth(f, r.s, size) : canvasWidth(r.s, size, family, bold, italic);
  }
  const fb = fallbackReady(bold, italic)?.font;
  return fb ? faceTextWidth(fb, r.s, size) : textWidth(r.s, size, bold);
}
// Widths in an installed family: from its file once it's read (exactly as saved), the browser's
// layout of the same font until then.
let measureCtx = null;
function canvasWidth(s, size, family, bold, italic) {
  const pick = pickFace(family, bold, italic);
  if (!measureCtx) measureCtx = (typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1) : document.createElement('canvas')).getContext('2d');
  // (the face itself: a bold or italic the family hasn't is made by PlanMark, at the same widths)
  measureCtx.font = `${pick?.italic ? 'italic ' : ''}${pick?.bold ? 'bold ' : ''}100px "${String(pick?.family || family).replace(/["\\]/g, '')}", Helvetica, Arial, sans-serif`;
  return (measureCtx.measureText(s).width * size) / 100;
}
// Where a line's letters are really drawn, from its start and its baseline: [left, bottom, right, top].
// The installed face's own outlines; for the standard fonts, as far as any of their plain letters goes.
export function inkOf(s, size, font, bold = false, italic = false) {
  s = String(s).replace(/\t/g, '    ');
  const fam = font?.startsWith?.('fam:') ? font.slice(4) : null;
  const runs = fam ? coverageRuns(s, fam, bold, italic) : [{ s, src: font === 'fallback' ? 'fb' : 'std' }];
  const box = [0, 0, 0, 0];
  let u = 0;
  for (const r of runs) {
    const f = r.src === 'std' ? null : (r.src === 'own' ? faceReady(fam, bold, italic) : fallbackReady(bold, italic))?.font;
    if (f) {
      const k = size / f.unitsPerEm;
      for (const g of f.layout(r.s).glyphs) {
        const b = g.bbox;
        if (b && b.maxX > b.minX) { box[0] = Math.min(box[0], u + b.minX * k); box[1] = Math.min(box[1], b.minY * k); box[2] = Math.max(box[2], u + b.maxX * k); box[3] = Math.max(box[3], b.maxY * k); }
        u += g.advanceWidth * k;
      }
    } else {
      const wOf = (t) => (r.src === 'std' ? (font || italic ? faceWidth(t, size, font, bold, italic) : textWidth(t, size, bold)) : runWidth({ ...r, s: t }, size, fam || '', bold, italic));
      const plain = r.src === 'std' && /^[\x20-\x7e\u2010-\u2026]*$/.test(r.s); // (else an accent may be over a capital)
      box[1] = Math.min(box[1], -size * (plain ? 0.25 : 0.3)); box[3] = Math.max(box[3], size * (plain ? 0.76 : 1));
      if (italic && r.s.trim()) { // (leaning letters go past their own width: f and / the most)
        if (/^[fgjpyJ/]/.test(r.s)) box[0] = Math.min(box[0], u - size * 0.17);
      }
      if (r.s.trim()) box[2] = Math.max(box[2], u + wOf(r.s.trimEnd()) + (italic ? size * 0.18 : 0));
      u += wOf(r.s);
    }
  }
  return box;
}
export function ownWidth(s, size, family, bold = false, italic = false) {
  s = String(s).replace(/\t/g, '    ');
  if (!faceReady(family, bold, italic)?.font) return canvasWidth(s, size, family, bold, italic);
  return coverageRuns(s, family, bold, italic).reduce((w, r) => w + runWidth(r, size, family, bold, italic), 0);
}
