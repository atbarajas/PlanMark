// PDF/A archive copies (PDF/A-2b, ISO 19005-2, level B: "looks the same for ever").
//
// toPdfA takes a finished PDF (in PlanMark: the flattened copy Save As makes, markups drawn into
// the pages) and changes what PDF/A doesn't allow, so the file stands on its own in an archive:
//
//   - Fonts: every font is inside the file. A font the PDF only names (Helvetica, Arial, Times,
//     Courier…, the way most CAD and markup text is written) gets Arimo, Tinos or Cousine
//     (vendor/fonts), the open fonts with the same letter widths, so text keeps its place.
//   - Colors: an sRGB output intent (the color profile the file is meant to be seen in), and a
//     CMYK profile for any printer (CMYK) colors, both made here (no outside profile files).
//   - Metadata: the title, author, dates and the "this is PDF/A-2b" mark, in XMP and the Info
//     dictionary, saying the same thing. A file ID in the trailer.
//   - Nothing that can change or run: no JavaScript or launch actions, no attachments, no
//     passwords, no form XFA, no outside streams. Links stay (they're allowed).
//   - Markups still in the file (only when the caller didn't flatten them): printable, with a
//     look of their own; hidden ones, pop-up notes and kinds PDF/A doesn't allow are removed.
//
// It returns the new bytes and a list of what it couldn't fix (short plain-English notes), so the
// app can say so. Checked with veraPDF (the PDF Association's reference checker) in development.
import {
  PDFDocument, PDFName, PDFString, PDFHexString, PDFArray, PDFDict, PDFNumber, PDFRef, PDFStream,
  PDFHeader,
} from '../vendor/pdf-lib.esm.min.js';
import '../vendor/fontkit.umd.min.js'; // self-contained build; defines self.fontkit
import { WIN_ANSI_EXTRA, MAC_ROMAN_HIGH, glyphNameText, decodeStream } from './textedit.js';
import { dropUnreachable } from './pdfio.js';
import { wholeXref } from './xref.js';

const { fontkit } = self;
const N = (s) => PDFName.of(s);
const nameOf = (v) => (v instanceof PDFName ? v.decodeText() : null);

// ---------- color profiles (ICC), built from the published sRGB numbers ----------

const D50 = [0.9642, 1.0, 0.8249];
const be32 = (a, o, v) => { a[o] = (v >>> 24) & 255; a[o + 1] = (v >>> 16) & 255; a[o + 2] = (v >>> 8) & 255; a[o + 3] = v & 255; };
const be16 = (a, o, v) => { a[o] = (v >>> 8) & 255; a[o + 1] = v & 255; };
const s15 = (a, o, v) => be32(a, o, Math.round(v * 65536) | 0);
const ascii = (a, o, s) => { for (let i = 0; i < s.length; i++) a[o + i] = s.charCodeAt(i); };

// ICC v2.1 profile from its class, color space, PCS and tags ([signature, bytes]); tags with the
// same bytes share them.
function iccProfile(cls, space, pcs, tags) {
  const date = new Date(Date.UTC(2026, 11, 7)); // fixed, so the same profile is made every time
  const datas = [];
  const table = [];
  let at = 128 + 4 + tags.length * 12;
  for (const [sig, data] of tags) {
    let d = datas.find((x) => x.data === data);
    if (!d) { d = { data, at }; datas.push(d); at += (data.length + 3) & ~3; }
    table.push([sig, d.at, data.length]);
  }
  const out = new Uint8Array(at);
  be32(out, 0, at);
  be32(out, 8, 0x02100000);
  ascii(out, 12, cls); ascii(out, 16, space); ascii(out, 20, pcs);
  be16(out, 24, date.getUTCFullYear()); be16(out, 26, date.getUTCMonth() + 1); be16(out, 28, date.getUTCDate());
  ascii(out, 36, 'acsp');
  s15(out, 68, D50[0]); s15(out, 72, D50[1]); s15(out, 76, D50[2]);
  be32(out, 128, tags.length);
  table.forEach(([sig, off, len], i) => { ascii(out, 132 + i * 12, sig); be32(out, 136 + i * 12, off); be32(out, 140 + i * 12, len); });
  for (const d of datas) out.set(d.data, d.at);
  return out;
}
function descTag(s) { // textDescriptionType (v2)
  const a = new Uint8Array(12 + s.length + 1 + 12 + 67);
  ascii(a, 0, 'desc'); be32(a, 8, s.length + 1); ascii(a, 12, s);
  return a; // (Unicode and ScriptCode parts left empty: zeros)
}
function textTag(s) { const a = new Uint8Array(8 + s.length + 1); ascii(a, 0, 'text'); ascii(a, 8, s); return a; }
function xyzTag([x, y, z]) { const a = new Uint8Array(20); ascii(a, 0, 'XYZ '); s15(a, 8, x); s15(a, 12, y); s15(a, 16, z); return a; }

const toLinear = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const fromLinear = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
// sRGB primaries, adapted to D50 (Bradford), as in the ICC's own sRGB profiles.
const RGB_TO_XYZ50 = [[0.4360747, 0.3850649, 0.1430804], [0.2225045, 0.7168786, 0.0606169], [0.0139322, 0.0971045, 0.7141733]];
const XYZ50_TO_RGB = [[3.1338561, -1.6168667, -0.4906146], [-0.9787684, 1.9161415, 0.0334540], [0.0719453, -0.2289914, 1.4052427]];
const mulV = (m, v) => m.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);

let srgbIcc = null;
export function srgbProfile() {
  if (srgbIcc) return srgbIcc;
  const n = 1024;
  const curv = new Uint8Array(12 + n * 2);
  ascii(curv, 0, 'curv'); be32(curv, 8, n);
  for (let i = 0; i < n; i++) be16(curv, 12 + i * 2, Math.round(toLinear(i / (n - 1)) * 65535));
  const col = (k) => xyzTag([RGB_TO_XYZ50[0][k], RGB_TO_XYZ50[1][k], RGB_TO_XYZ50[2][k]]);
  srgbIcc = iccProfile('mntr', 'RGB ', 'XYZ ', [
    ['desc', descTag('sRGB IEC61966-2.1')], ['cprt', textTag('No copyright, use freely')], ['wtpt', xyzTag(D50)],
    ['rXYZ', col(0)], ['gXYZ', col(1)], ['bXYZ', col(2)], ['rTRC', curv], ['gTRC', curv], ['bTRC', curv],
  ]);
  return srgbIcc;
}

// A plain CMYK profile (CMYK -> sRGB the simple way, c = 1 - r … with black), for printer colors a
// drawing uses: PDF/A wants every color tied to a profile. Viewers show these colors as they
// already did with no profile; nothing here is a real press condition.
const lab = (xyz) => {
  const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  const [fx, fy, fz] = xyz.map((v, i) => f(v / D50[i]));
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
};
const unlab = ([L, a, b]) => {
  const fy = (L + 16) / 116, fx = fy + a / 500, fz = fy - b / 200;
  const inv = (t) => (t ** 3 > 216 / 24389 ? t ** 3 : (116 * t - 16) / (24389 / 27));
  return [inv(fx) * D50[0], inv(fy) * D50[1], inv(fz) * D50[2]];
};
const clamp01 = (v) => Math.max(0, Math.min(1, v));
// lut16Type: in channels, out channels, grid points, f(inputs 0..1) -> outputs as 16-bit numbers.
function lut16(inN, outN, grid, fn) {
  const tableN = 2; // identity curves
  const clut = grid ** inN;
  const a = new Uint8Array(52 + inN * tableN * 2 + clut * outN * 2 + outN * tableN * 2);
  ascii(a, 0, 'mft2'); a[8] = inN; a[9] = outN; a[10] = grid;
  [1, 0, 0, 0, 1, 0, 0, 0, 1].forEach((v, i) => s15(a, 12 + i * 4, v));
  be16(a, 48, tableN); be16(a, 50, tableN);
  let o = 52;
  for (let c = 0; c < inN; c++) { be16(a, o, 0); be16(a, o + 2, 65535); o += 4; }
  const idx = new Array(inN).fill(0);
  for (let k = 0; k < clut; k++) {
    let r = k;
    for (let c = inN - 1; c >= 0; c--) { idx[c] = r % grid; r = Math.floor(r / grid); }
    for (const v of fn(idx.map((g) => g / (grid - 1)))) { be16(a, o, Math.round(clamp01(v) * 65535)); o += 2; }
  }
  for (let c = 0; c < outN; c++) { be16(a, o, 0); be16(a, o + 2, 65535); o += 4; }
  return a;
}
// v2 Lab encoding in a lut16: L 0..100 -> 0..65280, a/b -128..127.99 -> 0..65535.
const labOut = ([L, a, b]) => [L * 652.8 / 65535, (a + 128) * 256 / 65535, (b + 128) * 256 / 65535];
const labIn = ([l, a, b]) => [l * 65535 / 652.8, a * 65535 / 256 - 128, b * 65535 / 256 - 128];

let cmykIcc = null;
export function cmykProfile() {
  if (cmykIcc) return cmykIcc;
  const toLab = ([c, m, y, k]) => labOut(lab(mulV(RGB_TO_XYZ50, [c, m, y].map((v) => toLinear((1 - v) * (1 - k))))));
  const fromLab = (enc) => {
    const rgb = mulV(XYZ50_TO_RGB, unlab(labIn(enc))).map((v) => fromLinear(clamp01(v)));
    const k = 1 - Math.max(...rgb);
    return k >= 1 ? [0, 0, 0, 1] : [...rgb.map((v) => (1 - v - k) / (1 - k)), k];
  };
  const a2b = lut16(4, 3, 7, toLab);
  const b2a = lut16(3, 4, 9, fromLab);
  const gamt = lut16(3, 1, 2, () => [0]);
  cmykIcc = iccProfile('prtr', 'CMYK', 'Lab ', [
    ['desc', descTag('PlanMark plain CMYK')], ['cprt', textTag('No copyright, use freely')], ['wtpt', xyzTag(D50)],
    ['A2B0', a2b], ['A2B1', a2b], ['A2B2', a2b], ['B2A0', b2a], ['B2A1', b2a], ['B2A2', b2a], ['gamt', gamt],
  ]);
  return cmykIcc;
}

// ---------- fonts ----------

const FONT_FILES = { arimo: 'Arimo', tinos: 'Tinos', cousine: 'Cousine' };
const STYLES = ['regular', 'bold', 'italic', 'bolditalic'];
const STYLE_NAMES = ['Regular', 'Bold', 'Italic', 'BoldItalic'];
const defaultFontBytes = async (file) => {
  const r = await fetch(new URL(`../vendor/fonts/${file}.ttf`, import.meta.url));
  if (!r.ok) throw new Error(`Couldn't read the font ${file} (${r.status}).`);
  return new Uint8Array(await r.arrayBuffer());
};

// Which open font stands in for a font the PDF only names. null: none fits (symbol fonts).
export function standInFor(baseFont, flags = 0) {
  const n = String(baseFont || '').replace(/^[A-Z]{6}\+/, '');
  if (/symbol|dingbat|wingding|webding|marlett|math|ornament/i.test(n)) return null;
  const known = /helvet|arial|times|courier|liberation|arimo|tinos|cousine/i.test(n);
  // A symbol font (CAD's GD&T fonts and the like) that isn't a known text family: its letters
  // aren't letters, so no text font can stand in.
  if (flags & 4 && !(flags & 32) && !known) return null;
  const fam = /courier|mono|consol|lucida ?console|typewriter/i.test(n) || flags & 1 ? 'cousine'
    : /times|roman|serif(?!.*sans)|georgia|garamond|bookman|cambria|century|palatino|minion|baskerville/i.test(n) && !/sans/i.test(n) ? 'tinos'
      : 'arimo';
  const bold = /bold|black|heavy|demi|semibold|,bi?\b/i.test(n) || !!(flags & 0x40000);
  const italic = /italic|oblique|,i\b|,bi\b/i.test(n);
  const style = (bold ? 1 : 0) + (italic ? 2 : 0);
  return { file: `${fam}-${STYLES[style]}`, name: `${FONT_FILES[fam]}-${STYLE_NAMES[style]}`, fam, bold, italic, known };
}

// Adobe's StandardEncoding where it isn't plain ASCII: code -> [glyph name, letter]. (Codes 128-160
// and the ones not listed past 160 are empty in it.)
const STANDARD_ENC = {
  39: ['quoteright', '\u2019'], 96: ['quoteleft', '\u2018'],
  161: ['exclamdown', '\u00a1'], 162: ['cent', '\u00a2'], 163: ['sterling', '\u00a3'], 164: ['fraction', '\u2044'], 165: ['yen', '\u00a5'],
  166: ['florin', '\u0192'], 167: ['section', '\u00a7'], 168: ['currency', '\u00a4'], 169: ['quotesingle', "'"], 170: ['quotedblleft', '\u201c'],
  171: ['guillemotleft', '\u00ab'], 172: ['guilsinglleft', '\u2039'], 173: ['guilsinglright', '\u203a'], 174: ['fi', '\ufb01'], 175: ['fl', '\ufb02'],
  177: ['endash', '\u2013'], 178: ['dagger', '\u2020'], 179: ['daggerdbl', '\u2021'], 180: ['periodcentered', '\u00b7'], 182: ['paragraph', '\u00b6'],
  183: ['bullet', '\u2022'], 184: ['quotesinglbase', '\u201a'], 185: ['quotedblbase', '\u201e'], 186: ['quotedblright', '\u201d'],
  187: ['guillemotright', '\u00bb'], 188: ['ellipsis', '\u2026'], 189: ['perthousand', '\u2030'], 191: ['questiondown', '\u00bf'],
  193: ['grave', '\u0060'], 194: ['acute', '\u00b4'], 195: ['circumflex', '\u02c6'], 196: ['tilde', '\u02dc'], 197: ['macron', '\u00af'],
  198: ['breve', '\u02d8'], 199: ['dotaccent', '\u02d9'], 200: ['dieresis', '\u00a8'], 202: ['ring', '\u02da'], 203: ['cedilla', '\u00b8'],
  205: ['hungarumlaut', '\u02dd'], 206: ['ogonek', '\u02db'], 207: ['caron', '\u02c7'], 208: ['emdash', '\u2014'], 225: ['AE', '\u00c6'],
  227: ['ordfeminine', '\u00aa'], 232: ['Lslash', '\u0141'], 233: ['Oslash', '\u00d8'], 234: ['OE', '\u0152'], 235: ['ordmasculine', '\u00ba'],
  241: ['ae', '\u00e6'], 245: ['dotlessi', '\u0131'], 248: ['lslash', '\u0142'], 249: ['oslash', '\u00f8'], 250: ['oe', '\u0153'], 251: ['germandbls', '\u00df'],
};
// Ligature glyph names stand for one glyph (glyphNameText spells them out as letters).
const LIGATURES = { ff: '\ufb00', fi: '\ufb01', fl: '\ufb02', ffi: '\ufb03', ffl: '\ufb04' };
const glyphText = (name) => LIGATURES[name] || glyphNameText(name) || null;

// The letter each one-byte code stands for in the font's encoding (null: none).
function codeText(base, diffs, code) {
  if (diffs.has(code)) return diffs.get(code);
  if (base === 'mac' && code >= 128) return MAC_ROMAN_HIGH[code - 128] || null;
  if (base === 'std' && (STANDARD_ENC[code] || code >= 128)) return STANDARD_ENC[code]?.[1] || null;
  if (code < 32) return null;
  if (code === 127 || (code >= 128 && code < 160 && base !== 'win')) return null;
  if (code >= 128 && code < 160) return WIN_ANSI_EXTRA[code] || null;
  if (code === 160) return ' '; // (WinAnsi's second space)
  if (code === 173) return '-'; // (and its second hyphen)
  return String.fromCharCode(code);
}

// Puts an open font into a simple font (Type1 / TrueType) the PDF only names.
function embedStandIn(ctx, font, pick, fk, fileRef, notes) {
  const enc = font.get(N('Encoding'));
  const encDict = font.lookup(N('Encoding')) instanceof PDFDict ? font.lookup(N('Encoding')) : null;
  let base = 'win';
  const encName = nameOf(font.lookup(N('Encoding')));
  if (encName === 'MacRomanEncoding') base = 'mac';
  else if (encName === 'WinAnsiEncoding') base = 'win';
  else if (encDict) {
    const be = nameOf(encDict.lookup(N('BaseEncoding')));
    base = be === 'MacRomanEncoding' ? 'mac' : be === 'WinAnsiEncoding' ? 'win' : 'std';
  } else base = 'std'; // none, or StandardEncoding / a font's own: read as Adobe's standard one
  const diffs = new Map();
  const diffArr = encDict?.lookup(N('Differences')) instanceof PDFArray ? encDict.lookup(N('Differences')) : null;
  if (diffArr) {
    let code = 0;
    for (let i = 0; i < diffArr.size(); i++) {
      const v = diffArr.lookup(i);
      if (v instanceof PDFNumber) code = v.asNumber();
      else if (v instanceof PDFName) diffs.set(code++, glyphText(v.decodeText()));
    }
  }
  // PDF/A: a (non-symbolic) TrueType font's encoding is WinAnsi or MacRoman, with Differences on top.
  if (base === 'std') {
    const d = [];
    // StandardEncoding said in WinAnsi terms: each code where the two differ, unless the font's own
    // Differences already name it.
    for (const [c, [name]] of Object.entries(STANDARD_ENC)) if (!diffs.has(+c)) d.push(+c, N(name));
    const arr = diffArr ? [...d, ...diffArr.asArray()] : d;
    font.set(N('Encoding'), ctx.obj({ Type: 'Encoding', BaseEncoding: 'WinAnsiEncoding', Differences: arr }));
  } else if (encDict && !encDict.has(N('BaseEncoding'))) encDict.set(N('BaseEncoding'), N(base === 'mac' ? 'MacRomanEncoding' : 'WinAnsiEncoding'));
  else if (!enc) font.set(N('Encoding'), N('WinAnsiEncoding'));
  const upm = fk.unitsPerEm;
  const sc = (v) => Math.round((v * 1000) / upm);
  const notdef = sc(fk.getGlyph(0).advanceWidth);
  const widths = [];
  for (let c = 0; c < 256; c++) {
    const t = codeText(base, diffs, c);
    const cp = t ? t.codePointAt(0) : null;
    widths.push(cp != null && fk.hasGlyphForCodePoint(cp) ? sc(fk.glyphForCodePoint(cp).advanceWidth) : notdef);
  }
  const old = font.lookupMaybe(N('FontDescriptor'), PDFDict);
  const flags = 32 | (pick.fam === 'tinos' ? 2 : 0) | (pick.fam === 'cousine' ? 1 : 0) | (pick.italic ? 64 : 0) | (pick.bold ? 0x40000 : 0);
  const bb = fk.bbox;
  const fd = ctx.obj({
    Type: 'FontDescriptor', FontName: pick.name, Flags: flags,
    FontBBox: [sc(bb.minX), sc(bb.minY), sc(bb.maxX), sc(bb.maxY)], ItalicAngle: fk.italicAngle || 0,
    Ascent: sc(fk.ascent), Descent: sc(fk.descent), CapHeight: sc(fk.capHeight || fk.ascent), StemV: pick.bold ? 140 : 80,
    FontFile2: fileRef,
  });
  for (const k of ['Lang', 'Style']) if (old?.has(N(k))) fd.set(N(k), old.get(N(k)));
  font.set(N('Subtype'), N('TrueType'));
  font.set(N('BaseFont'), N(pick.name));
  font.set(N('FirstChar'), ctx.obj(0));
  font.set(N('LastChar'), ctx.obj(255));
  font.set(N('Widths'), ctx.obj(widths));
  font.set(N('FontDescriptor'), ctx.register(fd));
  if (!pick.known) notes.add('Some text used a font that wasn\'t inside the PDF; it was given a look-alike open font, so a few letters may sit slightly differently.');
}

const embedded = (fd) => fd && ['FontFile', 'FontFile2', 'FontFile3'].some((k) => fd.has(N(k)));

// ---------- the clean-up ----------

const BAD_ACTIONS = new Set(['Launch', 'Sound', 'Movie', 'ResetForm', 'ImportData', 'JavaScript', 'Hide', 'SetOCGState', 'Rendition', 'Trans', 'GoTo3DView', 'RichMediaExecute', 'SubmitForm', 'SetState', 'NOP']);
const OK_NAMED = new Set(['NextPage', 'PrevPage', 'FirstPage', 'LastPage']);
const badAction = (a) => a instanceof PDFDict && (BAD_ACTIONS.has(nameOf(a.get(N('S')))) || (nameOf(a.get(N('S'))) === 'Named' && !OK_NAMED.has(nameOf(a.lookup(N('N'))))));
// A field's type, from it or the field it belongs to.
const fieldType = (ctx, d) => { for (let f = d, i = 0; f instanceof PDFDict && i < 32; f = ctx.lookup(f.get(N('Parent'))), i++) { const t = nameOf(f.lookup(N('FT'))); if (t) return t; } return null; };
const BAD_ANNOTS = new Set(['FileAttachment', 'Sound', 'Movie', 'Screen', '3D', 'RichMedia', 'Projection']);
const BLEND_MODES = new Set(['Normal', 'Compatible', 'Multiply', 'Screen', 'Overlay', 'Darken', 'Lighten', 'ColorDodge', 'ColorBurn', 'HardLight', 'SoftLight', 'Difference', 'Exclusion', 'Hue', 'Saturation', 'Color', 'Luminosity']);
const MAX_STRING = 32767;

const xmlEsc = (s) => String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]))
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ''); // (characters XML can't hold)
const xmpDate = (d) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');

function xmpPacket({ title, author, subject, keywords, creator, producer, created, modified }) {
  const alt = (v) => `<rdf:Alt><rdf:li xml:lang="x-default">${xmlEsc(v)}</rdf:li></rdf:Alt>`;
  return `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/"
    xmlns:dc="http://purl.org/dc/elements/1.1/"
    xmlns:xmp="http://ns.adobe.com/xap/1.0/"
    xmlns:pdf="http://ns.adobe.com/pdf/1.3/">
   <pdfaid:part>2</pdfaid:part>
   <pdfaid:conformance>B</pdfaid:conformance>
   <dc:format>application/pdf</dc:format>
${title ? `   <dc:title>${alt(title)}</dc:title>\n` : ''}${author ? `   <dc:creator><rdf:Seq><rdf:li>${xmlEsc(author)}</rdf:li></rdf:Seq></dc:creator>\n` : ''}${subject ? `   <dc:description>${alt(subject)}</dc:description>\n` : ''}${keywords ? `   <pdf:Keywords>${xmlEsc(keywords)}</pdf:Keywords>\n` : ''}   <pdf:Producer>${xmlEsc(producer)}</pdf:Producer>
   <xmp:CreatorTool>${xmlEsc(creator)}</xmp:CreatorTool>
   <xmp:CreateDate>${xmpDate(created)}</xmp:CreateDate>
   <xmp:ModifyDate>${xmpDate(modified)}</xmp:ModifyDate>
   <xmp:MetadataDate>${xmpDate(modified)}</xmp:MetadataDate>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
}

const pdfDate = (s) => {
  const m = /D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?(?:([+-])(\d{2})'?(\d{2})?'?|Z)?/.exec(s || '');
  if (!m) return null;
  const [, y, mo = '01', d = '01', h = '00', mi = '00', se = '00', sign, oh = '00', om = '00'] = m;
  const t = Date.UTC(+y, +mo - 1, +d, +h, +mi, +se) - (sign ? (sign === '-' ? -1 : 1) * (+oh * 60 + +om) * 60000 : 0);
  return Number.isFinite(t) ? new Date(t) : null;
};
const infoText = (info, k) => {
  const v = info?.lookup(N(k));
  return v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : '';
};

// bytes: an unencrypted PDF. Returns { bytes, notes } (notes: what may still keep it from passing a
// strict PDF/A check, in plain English; empty when all is well).
export async function toPdfA(bytes, { title, author, subject, keywords, creator = 'PlanMark', producer = 'PlanMark', fontBytes = defaultFontBytes, now = new Date(), id = null } = {}) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const ctx = doc.context;
  const notes = new Set();
  ctx.header = PDFHeader.forVersion(1, 7);
  const cat = doc.catalog;
  const oldInfo = ctx.lookupMaybe(ctx.trailerInfo.Info, PDFDict);

  // The catalog: no actions on open, no scripts, attachments or XFA.
  for (const k of ['AA', 'Version', 'NeedsRendering', 'Collection', 'Perms', 'Requirements', 'Threads', 'SpiderInfo', 'Legal']) cat.delete(N(k));
  const open = cat.lookup(N('OpenAction'));
  if (badAction(open)) cat.delete(N('OpenAction'));
  const names = cat.lookupMaybe(N('Names'), PDFDict);
  if (names) {
    if (names.has(N('EmbeddedFiles'))) notes.add('Files attached to the PDF were left out (PDF/A-2b doesn\'t keep attachments).');
    for (const k of ['JavaScript', 'EmbeddedFiles', 'AlternatePresentations', 'Renditions']) names.delete(N(k));
  }
  for (const k of cat.keys()) if (/^(PM|BSI)/.test(k.decodeText())) cat.delete(k); // (PlanMark's and Bluebeam's own editing data: not needed in an archive copy)
  const form = cat.lookupMaybe(N('AcroForm'), PDFDict);
  if (form) { form.delete(N('XFA')); form.delete(N('NeedAppearances')); }

  // Layers: each setting named, the whole list in its order, no automatic switching.
  const ocp = cat.lookupMaybe(N('OCProperties'), PDFDict);
  if (ocp) {
    const all = ocp.lookupMaybe(N('OCGs'), PDFArray)?.asArray() || [];
    const cfgs = [ocp.lookupMaybe(N('D'), PDFDict), ...(ocp.lookupMaybe(N('Configs'), PDFArray)?.asArray().map((r) => ctx.lookupMaybe(r, PDFDict)) || [])].filter(Boolean);
    const taken = new Set();
    cfgs.forEach((c, i) => {
      c.delete(N('AS'));
      let nm = c.lookup(N('Name'));
      let s = nm instanceof PDFString || nm instanceof PDFHexString ? nm.decodeText() : '';
      if (!s || taken.has(s)) { s = i ? `Layers ${i + 1}` : 'Layers'; while (taken.has(s)) s += '+'; c.set(N('Name'), PDFHexString.fromText(s)); }
      taken.add(s);
      const order = c.lookupMaybe(N('Order'), PDFArray);
      if (order) {
        const seen = new Set();
        const walk = (a) => { for (const v of a.asArray()) { if (v instanceof PDFRef) seen.add(v.toString()); const sub = ctx.lookup(v); if (sub instanceof PDFArray) walk(sub); } };
        walk(order);
        for (const r of all) if (!seen.has(r.toString())) order.push(r);
      }
    });
  }

  // Markups and links left in the file.
  const pages = doc.getPages();
  for (const page of pages) {
    page.node.normalize(); // (its own Resources, not one inherited from the page tree)
    page.node.delete(N('AA'));
    page.node.delete(N('PresSteps'));
    const annots = page.node.lookupMaybe(N('Annots'), PDFArray);
    if (!annots) continue;
    const keep = [];
    let dropped = 0;
    for (const r of annots.asArray()) {
      const d = ctx.lookupMaybe(r, PDFDict);
      if (!d) continue;
      const sub = nameOf(d.get(N('Subtype')));
      const f = d.lookup(N('F'))?.asNumber?.() || 0;
      if (sub === 'Popup') { continue; } // pop-up notes: their markup keeps its comment
      if (BAD_ANNOTS.has(sub) || f & 2 || f & 1) { dropped++; continue; } // (hidden ones can't stay hidden in PDF/A)
      d.delete(N('Popup'));
      d.delete(N('AA'));
      const ap = d.lookupMaybe(N('AP'), PDFDict);
      if (sub !== 'Link') {
        let n = ap?.get(N('N'));
        const nd = ctx.lookup(n);
        if (nd instanceof PDFDict && !(nd instanceof PDFStream) && !(sub === 'Widget' && fieldType(ctx, d) === 'Btn')) {
          // (a look per state: only buttons may have that) the state shown now
          n = nd.get(N(nameOf(d.get(N('AS'))) || 'Off')) || nd.values()[0];
        }
        if (!n) { dropped++; continue; }
        if (!(ctx.lookup(n) instanceof PDFDict) || ctx.lookup(n) instanceof PDFStream) d.delete(N('AS')); // (a state only goes with a look per state)
        d.set(N('AP'), ctx.obj({ N: n }));
      } else if (ap) d.delete(N('AP'));
      d.set(N('F'), ctx.obj((f | 4) & ~(1 | 2 | 32 | 256)));
      keep.push(r);
    }
    if (dropped) notes.add('Markups PDF/A can\'t keep (hidden ones, attachments, sounds or ones without a look of their own) were left out.');
    if (keep.length) page.node.set(N('Annots'), ctx.obj(keep)); else page.node.delete(N('Annots'));
  }
  // A form whose fields no page shows any more (they were drawn into the pages): gone.
  if (form) {
    const live = pages.some((p) => p.node.lookupMaybe(N('Annots'), PDFArray)?.asArray().some((r) => nameOf(ctx.lookupMaybe(r, PDFDict)?.get(N('Subtype'))) === 'Widget'));
    if (!live) cat.delete(N('AcroForm'));
  }

  dropUnreachable(doc); // (what was taken out above, e.g. attached files, mustn't stay in the file unseen)

  // Every object: fonts, actions, streams, images, transparency settings.
  const fontJobs = [];
  const drawers = pages.filter((p) => p.node.Contents()).map((p) => [p.node.Resources(), p.node.Contents()]); // [resources, content] pairs, for which fonts are used
  const resourceDicts = new Set(pages.map((p) => p.node.Resources()).filter(Boolean));
  // The plain CMYK profile, for printer colors wherever the drawing names them.
  const cmyk = ctx.register(ctx.obj([N('ICCBased'), ctx.register(ctx.flateStream(cmykProfile(), { N: 4 }))]));
  const isCmyk = (v) => {
    const o = ctx.lookup(v);
    return nameOf(o) === 'DeviceCMYK' || (o instanceof PDFArray && o.size() === 1 && nameOf(ctx.lookup(o.get(0))) === 'DeviceCMYK');
  };
  const visit = (o, seen) => {
    if (o instanceof PDFArray) {
      // Color spaces built on printer colors: a spot color's or DeviceN's stand-in colors, an indexed
      // palette's base (a page's DefaultCMYK doesn't reach these).
      const kind = nameOf(o.get(0));
      if ((kind === 'Separation' || kind === 'DeviceN') && o.size() > 2 && isCmyk(o.get(2))) o.set(2, cmyk);
      if (kind === 'Indexed' && o.size() > 1 && isCmyk(o.get(1))) o.set(1, cmyk);
      for (const v of o.asArray()) if (!(v instanceof PDFRef)) visit(v, seen);
      return;
    }
    const d = o instanceof PDFStream ? o.dict : o instanceof PDFDict ? o : null;
    if (!d || seen.has(d)) return;
    seen.add(d);
    d.delete(N('AA'));
    if (d !== cat) d.delete(N('Metadata')); // (XMP on pages, images…: only the document's own is checked and kept)
    for (const k of ['A', 'Next', 'OpenAction']) {
      const a = d.lookup(N(k));
      if (badAction(a)) d.delete(N(k));
      else if (k === 'Next' && a instanceof PDFArray) { // (a list of next actions)
        const keep = a.asArray().filter((x) => !badAction(ctx.lookup(x)));
        if (!keep.length) d.delete(N(k)); else if (keep.length < a.size()) d.set(N(k), ctx.obj(keep));
      }
    }
    const type = nameOf(d.get(N('Type')));
    const sub = nameOf(d.get(N('Subtype')));
    if (d.has(N('ShadingType')) && isCmyk(d.get(N('ColorSpace')))) d.set(N('ColorSpace'), cmyk);
    if (nameOf(d.get(N('S'))) === 'Transparency' && isCmyk(d.get(N('CS')))) d.set(N('CS'), cmyk);
    if (type === 'Annot' || d.has(N('Rect')) && d.has(N('Subtype'))) { // (a markup's colors given in CMYK: said in RGB)
      for (const k of ['C', 'IC']) {
        const c = d.lookup(N(k));
        if (c instanceof PDFArray && c.size() === 4) {
          const [cc, m, y, kk] = c.asArray().map((x) => ctx.lookup(x)?.asNumber?.() ?? 0);
          d.set(N(k), ctx.obj([cc, m, y].map((v) => +((1 - v) * (1 - kk)).toFixed(4))));
        }
      }
    }
    if (o instanceof PDFStream) {
      for (const k of ['F', 'FFilter', 'FDecodeParms']) d.delete(N(k));
      const filt = d.lookup(N('Filter'));
      if ([filt, ...(filt instanceof PDFArray ? filt.asArray() : [])].some((x) => nameOf(x) === 'LZWDecode')) notes.add('Part of the file is packed in an old way (LZW) that PDF/A doesn\'t allow.');
      if (sub === 'Image') {
        d.delete(N('Alternates')); d.delete(N('OPI'));
        if (d.has(N('Interpolate'))) d.set(N('Interpolate'), ctx.obj(false));
      }
      if (sub === 'Form') {
        d.delete(N('OPI')); d.delete(N('PS')); d.delete(N('Ref'));
        if (nameOf(d.get(N('Subtype2'))) === 'PS') d.delete(N('Subtype2'));
      }
      if (sub === 'PS') notes.add('The file holds PostScript, which PDF/A doesn\'t allow.');
      if ((sub === 'Form' || d.has(N('PatternType'))) && d.lookupMaybe(N('Resources'), PDFDict)) resourceDicts.add(d.lookupMaybe(N('Resources'), PDFDict));
      if (sub === 'Form' || d.has(N('PatternType')) || (d.has(N('BBox')) && !sub)) drawers.push([d.lookupMaybe(N('Resources'), PDFDict) || null, o]);
    }
    if (type === 'ExtGState' || d.has(N('TR')) || d.has(N('TR2')) || d.has(N('BM')) || d.has(N('HTP'))) {
      d.delete(N('TR')); d.delete(N('HTP'));
      if (d.has(N('TR2')) && nameOf(d.get(N('TR2'))) !== 'Default') d.set(N('TR2'), N('Default'));
      const bm = d.lookup(N('BM'));
      const bms = bm instanceof PDFArray ? bm.asArray().map((x) => nameOf(ctx.lookup(x))) : [nameOf(bm)];
      if (bm && !bms.some((x) => BLEND_MODES.has(x))) d.set(N('BM'), N('Normal'));
      else if (bm instanceof PDFArray) d.set(N('BM'), N(bms.find((x) => BLEND_MODES.has(x))));
    }
    if ((type === 'Font' || (!type && d.has(N('BaseFont')) && /^(Type1|TrueType|MMType1|Type0)$/.test(sub || ''))) && !(o instanceof PDFStream)) {
      if (sub === 'Type3' && d.lookupMaybe(N('Resources'), PDFDict)) resourceDicts.add(d.lookupMaybe(N('Resources'), PDFDict));
      if (sub === 'Type3') for (const v of d.lookupMaybe(N('CharProcs'), PDFDict)?.values() || []) drawers.push([d.lookupMaybe(N('Resources'), PDFDict) || null, v]);
      fontJobs.push(d);
    }
    if (sub === 'Widget' || type === 'Annot') {
      const ap = d.lookupMaybe(N('AP'), PDFDict);
      for (const st of ap ? ap.values() : []) { const s = ctx.lookup(st); if (s instanceof PDFStream && s.dict.lookupMaybe(N('Resources'), PDFDict)) resourceDicts.add(s.dict.lookupMaybe(N('Resources'), PDFDict)); }
    }
    for (const [k, v] of d.entries()) {
      if ((v instanceof PDFString || v instanceof PDFHexString) && strLen(v) > MAX_STRING) {
        if (/^(PM|BSI)/.test(k.decodeText())) d.delete(k); else notes.add('Some text in the file is longer than PDF/A allows.');
      } else if (!(v instanceof PDFRef)) visit(v, seen);
    }
  };
  const seen = new Set();
  for (const [, obj] of ctx.enumerateIndirectObjects()) visit(obj, seen);

  // Fonts: each one used is inside the file. (Fonts only listed, never used to draw, are left as
  // they are: PDF/A only asks for the ones that draw, and stand-ins would only make the file bigger.)
  const used = usedFonts(ctx, drawers);
  const files = new Map(); // font file name -> { ref, fk }
  for (const font of fontJobs) {
    if (!used.has(font)) continue;
    const sub = nameOf(font.get(N('Subtype')));
    if (sub === 'Type3') continue;
    if (sub === 'Type0') {
      const desc = font.lookupMaybe(N('DescendantFonts'), PDFArray)?.lookupMaybe(0, PDFDict);
      if (!embedded(desc?.lookupMaybe(N('FontDescriptor'), PDFDict))) notes.add(`The font ${nameOf(font.get(N('BaseFont'))) || ''} isn't inside the PDF and can't be swapped for another without moving its letters.`);
      continue;
    }
    const fd = font.lookupMaybe(N('FontDescriptor'), PDFDict);
    if (embedded(fd)) continue;
    const baseFont = nameOf(font.get(N('BaseFont'))) || '';
    const pick = standInFor(baseFont, fd?.lookup(N('Flags'))?.asNumber?.() || 0);
    if (!pick) { notes.add(`The symbol font ${baseFont.replace(/^[A-Z]{6}\+/, '')} isn't inside the PDF, and PlanMark has no stand-in for it.`); continue; }
    let f = files.get(pick.file);
    if (!f) {
      const raw = await fontBytes(pick.file);
      const fk = fontkit.create(raw);
      const stream = ctx.flateStream(raw, { Length1: raw.length });
      f = { ref: ctx.register(stream), fk };
      files.set(pick.file, f);
    }
    embedStandIn(ctx, font, pick, f.fk, f.ref, notes);
  }

  // Colors: sRGB as the file's output intent; printer (CMYK) colors tied to a profile too.
  const icc = ctx.flateStream(srgbProfile(), { N: 3 });
  cat.set(N('OutputIntents'), ctx.obj([ctx.obj({
    Type: 'OutputIntent', S: 'GTS_PDFA1', OutputConditionIdentifier: PDFString.of('sRGB IEC61966-2.1'),
    Info: PDFString.of('sRGB IEC61966-2.1'), RegistryName: PDFString.of('http://www.color.org'), DestOutputProfile: ctx.register(icc),
  })]));
  for (const res of resourceDicts) {
    let cs = res.lookupMaybe(N('ColorSpace'), PDFDict);
    if (!cs) { cs = ctx.obj({}); res.set(N('ColorSpace'), cs); }
    const had = cs.lookup(N('DefaultCMYK'));
    if (!(had instanceof PDFArray && nameOf(had.lookup(0)) === 'ICCBased')) cs.set(N('DefaultCMYK'), cmyk);
  }

  // The document's information, the same in both places it's kept.
  const created = pdfDate(infoText(oldInfo, 'CreationDate')) || now;
  // (the same text in both places: XML can't hold control characters and turns \r into \n)
  const clean = (v) => String(v || '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
  const meta = {
    title: clean(title ?? infoText(oldInfo, 'Title')),
    author: clean(author ?? infoText(oldInfo, 'Author')),
    subject: clean(subject ?? infoText(oldInfo, 'Subject')),
    keywords: clean(keywords ?? infoText(oldInfo, 'Keywords')),
    creator, producer, created, modified: now,
  };
  const info = ctx.obj({});
  if (meta.title) info.set(N('Title'), PDFHexString.fromText(meta.title));
  if (meta.author) info.set(N('Author'), PDFHexString.fromText(meta.author));
  if (meta.subject) info.set(N('Subject'), PDFHexString.fromText(meta.subject));
  if (meta.keywords) info.set(N('Keywords'), PDFHexString.fromText(meta.keywords));
  info.set(N('Creator'), PDFHexString.fromText(creator));
  info.set(N('Producer'), PDFHexString.fromText(producer));
  info.set(N('CreationDate'), PDFString.fromDate(created));
  info.set(N('ModDate'), PDFString.fromDate(now));
  ctx.trailerInfo.Info = ctx.register(info);
  const xmp = ctx.stream(new TextEncoder().encode(xmpPacket(meta)), { Type: 'Metadata', Subtype: 'XML' });
  cat.set(N('Metadata'), ctx.register(xmp));
  // The file's ID (two copies of the same number for a new file).
  const hex = id || [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  ctx.trailerInfo.ID = ctx.obj([PDFHexString.of(hex), PDFHexString.of(hex)]);
  delete ctx.trailerInfo.Encrypt;

  dropUnreachable(doc); // (the old XMP and anything else replaced above)
  const out = wholeXref(await doc.save({ useObjectStreams: false, updateFieldAppearances: false }));
  return { bytes: out, notes: [...notes] };
}

// The font dictionaries text is drawn with: each Tf in each content stream, looked up in the
// resources it's drawn with (a form without resources of its own uses its page's: any page's here).
function usedFonts(ctx, drawers) {
  const out = new Set();
  const fontsOf = (res) => ctx.lookup(res?.get(N('Font'))) instanceof PDFDict ? ctx.lookup(res.get(N('Font'))) : null;
  // Each form's drawer: the resources it was drawn with when it has none of its own (the page's or
  // form's that draws it), found through their XObject lists.
  const drawnFrom = new Map(); // form stream -> resources dict of the first page or form that draws it
  for (const [res] of drawers) {
    const xo = ctx.lookup(res?.get(N('XObject')));
    if (!(xo instanceof PDFDict)) continue;
    for (const v of xo.values()) { const st = ctx.lookup(v); if (st instanceof PDFStream && !drawnFrom.has(st)) drawnFrom.set(st, res); }
  }
  const anyPage = new Map(); // font name -> the distinct fonts of that name anywhere
  for (const [res] of drawers) {
    for (const [k, v] of fontsOf(res)?.entries() || []) {
      const set = anyPage.get(k.decodeText()) || new Map();
      set.set(String(v), v);
      anyPage.set(k.decodeText(), set);
    }
  }
  for (const [ownRes, content] of drawers) {
    const parts = content instanceof PDFArray ? content.asArray() : [content];
    let text = '';
    for (const c of parts) {
      const st = ctx.lookup(c);
      if (st instanceof PDFStream) { try { text += ` ${new TextDecoder('latin1').decode(decodeStream(st))}`; } catch { /* unreadable: nothing drawn from it */ } }
    }
    let res = ownRes;
    const from = content instanceof PDFStream ? drawnFrom.get(content) : null;
    // PDF/A: a form names its resources itself. One with none of its own gets those of what draws
    // it (all of them, so its pictures, colors and transparency come along with its fonts).
    if (!res && from && /\bTf\b/.test(text)) { content.dict.set(N('Resources'), from); res = from; }
    for (const m of text.matchAll(/\/([^\s\/\[\]()<>{}%]+)\s+[-+]?[\d.]+\s+Tf\b/g)) {
      const name = m[1].replace(/#([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
      let ref = fontsOf(res)?.get(N(name));
      if (!ref) {
        // Its own resources lack the font: the one of that name where it's drawn, else the only
        // font of that name in the file (two different ones: left alone rather than guessed).
        // (Still counted as used when nothing can be named for it, e.g. a pattern with no resources.)
        const any = [...(anyPage.get(name)?.values() || [])];
        ref = fontsOf(from)?.get(N(name)) || (any.length === 1 ? any[0] : null);
        if (ref && res && content instanceof PDFStream) {
          let fd = fontsOf(res);
          if (!fd) { fd = ctx.obj({}); res.set(N('Font'), fd); }
          fd.set(N(name), ref);
        }
      }
      const f = ctx.lookup(ref);
      if (f instanceof PDFDict) out.add(f);
    }
  }
  return out;
}

const strLen = (v) => (v instanceof PDFHexString ? Math.ceil(v.asString().length / 2) : v.asString().length);
