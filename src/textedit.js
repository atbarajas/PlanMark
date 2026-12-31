// Editing the PDF's own text (not markups).
//
// The page's content streams are tokenized and interpreted just far enough to know, for every text
// showing operator (Tj, TJ, ', "), where it draws in page space, which font and size it uses, and
// how far it advances. To edit, the chosen operators are replaced by an empty TJ that advances by
// exactly the same amount (so any text after it on the same line stays put), and the new text is
// drawn in a separate content stream at the same position, size, angle, spacing and color.
// The new text is drawn in the PDF's own font wherever that font has the letters (embedded fonts
// are often subsets holding only the letters the page used); any other letters use the closest
// standard font (or an installed one picked by the user).
// Text inside form XObjects (e.g. markups another app flattened) is edited in a private copy of the
// form, so other places that draw the same form are unchanged.
import {
  PDFDocument, PDFName, PDFArray, PDFDict, PDFNumber, PDFRawStream, PDFStream, StandardFonts,
  decodePDFRawStream, pushGraphicsState, popGraphicsState, beginText, endText, setFontAndSize,
  setTextMatrix, showText, setFillingRgbColor, setTextRenderingMode, setCharacterSqueeze,
  setCharacterSpacing, setWordSpacing, setTextRise, PDFHexString, PDFOperator,
} from '../vendor/pdf-lib.esm.min.js';
import '../vendor/fontkit.umd.min.js'; // self-contained build; defines self.fontkit

const { fontkit } = self;

// ---------- tokenizer ----------

const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set([40, 41, 60, 62, 91, 93, 123, 125, 47, 37]);
// The same as lookup tables (1: white space, 2: delimiter), for speed: a big plan sheet's drawing
// is millions of characters.
const KIND = new Uint8Array(256);
WS.forEach((c) => { KIND[c] = 1; });
DELIM.forEach((c) => { KIND[c] = 2; });

// A plain number (123, -4.5, .5, 7.) read straight from the bytes, or null if `b[s..e)` isn't one.
function readNumber(b, s, e) {
  let i = s;
  let neg = false;
  if (b[i] === 43 || b[i] === 45) { neg = b[i] === 45; i++; }
  let v = 0;
  let digits = 0;
  while (i < e && b[i] >= 48 && b[i] <= 57) { v = v * 10 + (b[i] - 48); i++; digits++; }
  let scale = 1;
  if (i < e && b[i] === 46) {
    i++;
    while (i < e && b[i] >= 48 && b[i] <= 57) { v = v * 10 + (b[i] - 48); scale *= 10; i++; digits++; }
  }
  if (i !== e || !digits) return null;
  // (whole digits over a power of ten: both exact under 15 digits, so this is what parseFloat gives)
  v /= scale;
  return neg ? -v : v;
}

export function tokenize(b) {
  const toks = [];
  scan(b, 0, b.length, toks);
  return toks;
}

// The same, in slices with `pause()` awaited between them, so a big sheet's drawing can be read
// while the page stays responsive (Snapshot trims in the background).
export async function tokenizeAsync(b, pause) {
  const toks = [];
  let i = 0;
  while (i < b.length) {
    i = scan(b, i, i + 262144, toks); // (a token that starts before the slice's end is read whole)
    await pause();
  }
  return toks;
}

// Reads tokens starting before `stop` into `toks`; returns where it stopped.
function scan(b, i, stop, toks) {
  const n = b.length;
  const isEnd = (c) => KIND[c] !== 0;
  while (i < n && i < stop) {
    const c = b[i];
    if (KIND[c] === 1) { i++; continue; }
    const s = i;
    if (c === 37) { while (i < n && b[i] !== 10 && b[i] !== 13) i++; continue; } // % comment
    if (c === 40) { // (literal string)
      const out = [];
      let depth = 1;
      i++;
      while (i < n && depth) {
        let ch = b[i++];
        if (ch === 92) { // backslash escape
          const e = b[i++];
          const map = { 110: 10, 114: 13, 116: 9, 98: 8, 102: 12 };
          if (map[e] !== undefined) out.push(map[e]);
          else if (e >= 48 && e <= 55) {
            let v = e - 48;
            for (let k = 0; k < 2 && b[i] >= 48 && b[i] <= 55; k++) v = v * 8 + (b[i++] - 48);
            out.push(v & 255);
          } else if (e === 13) { if (b[i] === 10) i++; } else if (e === 10) { /* line continuation */ } else out.push(e);
          continue;
        }
        if (ch === 40) depth++;
        else if (ch === 41 && --depth === 0) break;
        out.push(ch);
      }
      toks.push({ t: 'str', v: Uint8Array.from(out), s, e: i });
      continue;
    }
    if (c === 60 && b[i + 1] === 60) { toks.push({ t: '<<', s, e: i + 2 }); i += 2; continue; }
    if (c === 62 && b[i + 1] === 62) { toks.push({ t: '>>', s, e: i + 2 }); i += 2; continue; }
    if (c === 60) { // <hex string>
      i++;
      let hex = '';
      while (i < n && b[i] !== 62) { const ch = String.fromCharCode(b[i++]); if (/[0-9a-fA-F]/.test(ch)) hex += ch; }
      i++;
      if (hex.length % 2) hex += '0';
      toks.push({ t: 'str', v: Uint8Array.from(hex.match(/../g) || [], (h) => parseInt(h, 16)), s, e: i });
      continue;
    }
    if (c === 91 || c === 93 || c === 123 || c === 125) { toks.push({ t: String.fromCharCode(c), s, e: i + 1 }); i++; continue; }
    if (c === 47) { // /Name
      i++;
      while (i < n && !isEnd(b[i])) i++;
      const raw = String.fromCharCode(...b.subarray(s + 1, i)).replace(/#([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
      toks.push({ t: 'name', v: raw, s, e: i });
      continue;
    }
    while (i < n && KIND[b[i]] === 0) i++;
    if (i === s) { i++; continue; } // stray delimiter
    // (numbers are most of a drawing: read without making a string first; long ones, where adding
    // up digits could differ from parseFloat in the last place, go the usual way)
    if (i - s < 16) {
      const num = readNumber(b, s, i);
      if (num !== null) { toks.push({ t: 'num', v: num, s, e: i }); continue; }
    }
    const word = String.fromCharCode(...b.subarray(s, i));
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) { toks.push({ t: 'num', v: parseFloat(word), s, e: i }); continue; }
    if (word === 'BI') { // inline image: skip to EI
      let j = i;
      while (j < n - 2 && !(WS.has(b[j - 1]) && b[j] === 69 && b[j + 1] === 73 && (j + 2 >= n || WS.has(b[j + 2]) || DELIM.has(b[j + 2])))) j++;
      toks.push({ t: 'op', v: 'BI…EI', s, e: j + 2 });
      i = j + 2;
      continue;
    }
    toks.push({ t: 'op', v: word, s, e: i });
  }
  return i;
}

// ---------- fonts ----------

export const mul = (A, B) => [
  A[0] * B[0] + A[2] * B[1], A[1] * B[0] + A[3] * B[1],
  A[0] * B[2] + A[2] * B[3], A[1] * B[2] + A[3] * B[3],
  A[0] * B[4] + A[2] * B[5] + A[4], A[1] * B[4] + A[3] * B[5] + A[5],
];
export const invert = (m) => {
  const d = m[0] * m[3] - m[1] * m[2] || 1e-12;
  return [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d];
};
export const apply = (m, [x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

export const WIN_ANSI_EXTRA = {
  128: '€', 130: '‚', 131: 'ƒ', 132: '„', 133: '…', 134: '†', 135: '‡', 136: 'ˆ', 137: '‰', 138: 'Š', 139: '‹', 140: 'Œ',
  142: 'Ž', 145: '‘', 146: '’', 147: '“', 148: '”', 149: '•', 150: '–', 151: '—', 152: '˜', 153: '™', 154: 'š', 155: '›',
  156: 'œ', 158: 'ž', 159: 'Ÿ',
};

// Mac OS Roman, codes 128-255 (the /MacRomanEncoding that PDFs from macOS apps use: there code 165 is
// a bullet, not a yen sign).
export const MAC_ROMAN_HIGH = 'ÄÅÇÉÑÖÜáàâäãåçéèêëíìîïñóòôöõúùûü†°¢£§•¶ß®©™´¨≠ÆØ∞±≤≥¥µ∂∑∏π∫ªºΩæø¿¡¬√ƒ≈∆«»…\u00a0ÀÃÕŒœ–—“”‘’÷◊ÿŸ⁄€‹›\ufb01\ufb02‡·‚„‰ÂÊÁËÈÍÎÏÌÓÔ\uf8ffÒÚÛÙıˆ˜¯˘˙˚¸˝˛ˇ';
// Where /StandardEncoding's plain-text codes aren't the ASCII letter: curly quotes at 39 and 96.
// (Its codes past 127 aren't read; the page's own ToUnicode or Differences usually cover them.)
const STANDARD_DIFF = { 39: '\u2019', 96: '\u2018' };
// Glyph names a font's /Differences gives its codes, for the letters they stand for: single letters
// and digits by name, uniXXXX / uXXXX, and the common punctuation and symbols.
const GLYPH_NAMES = {
  space: ' ', nbspace: '\u00a0', exclam: '!', quotedbl: '"', numbersign: '#', dollar: '$', percent: '%', ampersand: '&',
  quotesingle: "'", parenleft: '(', parenright: ')', asterisk: '*', plus: '+', comma: ',', hyphen: '-', minus: '\u2212',
  period: '.', slash: '/', zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7',
  eight: '8', nine: '9', colon: ':', semicolon: ';', less: '<', equal: '=', greater: '>', question: '?', at: '@',
  bracketleft: '[', backslash: '\\', bracketright: ']', asciicircum: '^', underscore: '_', grave: '`', braceleft: '{',
  bar: '|', braceright: '}', asciitilde: '~', bullet: '\u2022', endash: '\u2013', emdash: '\u2014', quoteleft: '\u2018',
  quoteright: '\u2019', quotedblleft: '\u201c', quotedblright: '\u201d', quotesinglbase: '\u201a', quotedblbase: '\u201e',
  ellipsis: '\u2026', degree: '\u00b0', plusminus: '\u00b1', multiply: '\u00d7', divide: '\u00f7', section: '\u00a7',
  paragraph: '\u00b6', copyright: '\u00a9', registered: '\u00ae', trademark: '\u2122', dagger: '\u2020', daggerdbl: '\u2021',
  periodcentered: '\u00b7', onehalf: '\u00bd', onequarter: '\u00bc', threequarters: '\u00be', mu: '\u00b5',
  fi: 'fi', fl: 'fl', ff: 'ff', ffi: 'ffi', ffl: 'ffl', Euro: '\u20ac', cent: '\u00a2', sterling: '\u00a3', yen: '\u00a5',
  diameter: '\u2300', emptyset: '\u2205', lessequal: '\u2264', greaterequal: '\u2265', notequal: '\u2260',
};
export function glyphNameText(n) {
  const name = n.replace(/\..*$/, ''); // "a.sc", "one.alt" …
  if (GLYPH_NAMES[name]) return GLYPH_NAMES[name];
  if (/^[A-Za-z]$/.test(name)) return name;
  let m = name.match(/^uni((?:[0-9A-F]{4})+)$/);
  if (m) {
    const units = m[1].match(/.{4}/g).map((h) => parseInt(h, 16));
    // uniXXXX holds whole characters: a surrogate pair is two halves in order, never a half alone.
    for (let k = 0; k < units.length; k++) {
      const u = units[k];
      if (u >= 0xd800 && u <= 0xdbff && units[k + 1] >= 0xdc00 && units[k + 1] <= 0xdfff) k++;
      else if (u >= 0xd800 && u <= 0xdfff) return null;
    }
    return String.fromCharCode(...units);
  }
  m = name.match(/^u([0-9A-F]{4,6})$/);
  if (m) {
    const cp = parseInt(m[1], 16);
    // Only real Unicode letters: no surrogate halves, nothing past U+10FFFF.
    if (cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff)) return String.fromCodePoint(cp);
  }
  return null;
}

function parseToUnicode(bytes) {
  const src = new TextDecoder('latin1').decode(bytes);
  const map = new Map();
  let codeLen = 1;
  const hexToStr = (h) => {
    let s = '';
    for (let k = 0; k + 4 <= h.length; k += 4) s += String.fromCharCode(parseInt(h.slice(k, k + 4), 16));
    if (h.length === 2) s = String.fromCharCode(parseInt(h, 16));
    return s;
  };
  for (const block of src.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const m of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) {
      codeLen = Math.max(codeLen, m[1].length / 2);
      map.set(parseInt(m[1], 16), hexToStr(m[2]));
    }
  }
  for (const block of src.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const m of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<([0-9a-fA-F]*)>|\[([^\]]*)\])/g)) {
      codeLen = Math.max(codeLen, m[1].length / 2);
      const lo = parseInt(m[1], 16);
      const hi = parseInt(m[2], 16);
      if (m[4] !== undefined) {
        const base = hexToStr(m[4]);
        for (let c = lo; c <= hi && c - lo < 65536; c++) {
          map.set(c, base.slice(0, -1) + String.fromCharCode(base.charCodeAt(base.length - 1) + (c - lo)));
        }
      } else {
        const list = [...m[5].matchAll(/<([0-9a-fA-F]*)>/g)].map((x) => hexToStr(x[1]));
        list.forEach((s, k) => map.set(lo + k, s));
      }
    }
  }
  return { map, codeLen };
}

export const decodeStream = (s) => {
  if (s instanceof PDFRawStream) return decodePDFRawStream(s).decode();
  if (s instanceof PDFStream) return s.getContents();
  return new Uint8Array();
};

export function fontInfo(fontDict, approxWidth) {
  const name = (k) => fontDict.lookupMaybe(PDFName.of(k), PDFName)?.decodeText?.() ?? fontDict.lookupMaybe(PDFName.of(k), PDFName)?.asString?.()?.slice(1);
  const subtype = name('Subtype');
  const baseFont = name('BaseFont') || '';
  const info = { baseFont, type0: subtype === 'Type0', widths: new Map(), dw: 1000, toUnicode: null, codeLen: 1, subtype };
  const tu = fontDict.lookupMaybe(PDFName.of('ToUnicode'), PDFStream);
  if (tu) { try { const p = parseToUnicode(decodeStream(tu)); info.toUnicode = p.map; info.codeLen = p.codeLen; } catch { /* ignore */ } }
  if (info.type0) {
    info.codeLen = 2;
    // Its CMap: codes read two bytes at a time only for Identity and the UCS-2 / UTF-16 CMaps (or an
    // embedded CMap whose code ranges are all two bytes); others mix code lengths. Vertical writing
    // (-V, /WMode 1) puts glyphs down the page. Where glyphs fall isn't certain then (`unsure`).
    const enc = fontDict.lookup(PDFName.of('Encoding'));
    let twoByte = false;
    if (enc instanceof PDFName) {
      const n = enc.asString().slice(1);
      twoByte = /^Identity-[HV]$/.test(n) || /UCS2|UTF16/i.test(n);
      if (/-V$/.test(n)) info.vertical = true;
    } else if (enc instanceof PDFStream) {
      try {
        const t = new TextDecoder('latin1').decode(decodeStream(enc));
        if (/\/WMode\s+1\b/.test(t)) info.vertical = true;
        const ranges = [...t.matchAll(/begincodespacerange([\s\S]*?)endcodespacerange/g)].flatMap((m) => [...m[1].matchAll(/<([0-9a-fA-F]*)>/g)].map((x) => x[1].length));
        twoByte = ranges.length > 0 && ranges.every((l) => l === 4);
        const parent = enc.dict.lookupMaybe(PDFName.of('UseCMap'), PDFName)?.asString().slice(1);
        if (!ranges.length && parent) twoByte = /^Identity-[HV]$/.test(parent) || /UCS2|UTF16/i.test(parent);
      } catch { twoByte = false; }
    }
    if (!twoByte) info.unsure = true;
    const desc = fontDict.lookupMaybe(PDFName.of('DescendantFonts'), PDFArray)?.lookupMaybe(0, PDFDict);
    if (info.vertical) {
      // Vertical advance: DW2's second number (default -1000); per-glyph W2 metrics aren't read.
      const dw2 = desc?.lookupMaybe(PDFName.of('DW2'), PDFArray)?.asArray().map((x) => desc.context.lookup(x).asNumber?.());
      info.vAdvance = Math.abs(dw2?.[1] ?? -1000) || 1000;
      if (desc?.has(PDFName.of('W2'))) info.unsure = true;
    }
    if (desc) {
      const dfd = desc.lookupMaybe(PDFName.of('FontDescriptor'), PDFDict);
      info.embedded = !!dfd && ['FontFile', 'FontFile2', 'FontFile3'].some((k) => dfd.has(PDFName.of(k)));
      info.dw = desc.lookupMaybe(PDFName.of('DW'), PDFNumber)?.asNumber() ?? 1000;
      const W = desc.lookupMaybe(PDFName.of('W'), PDFArray);
      if (W) {
        const a = W.asArray().map((x) => desc.context.lookup(x));
        for (let k = 0; k < a.length;) {
          const c1 = a[k].asNumber();
          if (a[k + 1] instanceof PDFArray) {
            a[k + 1].asArray().forEach((w, j) => info.widths.set(c1 + j, desc.context.lookup(w).asNumber()));
            k += 2;
          } else {
            const c2 = a[k + 1].asNumber();
            const w = a[k + 2].asNumber();
            for (let c = c1; c <= c2; c++) info.widths.set(c, w);
            k += 3;
          }
        }
      }
    }
  } else {
    info.codeLen = 1;
    const first = fontDict.lookupMaybe(PDFName.of('FirstChar'), PDFNumber)?.asNumber() ?? 0;
    const W = fontDict.lookupMaybe(PDFName.of('Widths'), PDFArray);
    if (W) W.asArray().forEach((w, j) => info.widths.set(first + j, fontDict.context.lookup(w).asNumber()));
    const fd = fontDict.lookupMaybe(PDFName.of('FontDescriptor'), PDFDict);
    info.dw = fd?.lookupMaybe(PDFName.of('MissingWidth'), PDFNumber)?.asNumber() || 0;
    if (!W) info.approx = approxWidth; // standard 14 font without a Widths array
    info.embedded = !!fd && ['FontFile', 'FontFile2', 'FontFile3'].some((k) => fd.has(PDFName.of(k)));
    const enc = fontDict.lookup(PDFName.of('Encoding'));
    const encName = enc instanceof PDFName ? enc.asString() : null;
    const encDict = enc instanceof PDFDict ? enc : null;
    // Letters and digits sit at their ASCII codes in all of these.
    info.plainEncoding = encDict ? !encDict.has(PDFName.of('Differences'))
      : !encName || ['/WinAnsiEncoding', '/StandardEncoding', '/MacRomanEncoding'].includes(encName);
    // How codes read as letters when there's no ToUnicode map: the base encoding, then /Differences.
    const base = encName || encDict?.lookupMaybe(PDFName.of('BaseEncoding'), PDFName)?.asString();
    info.mac = base === '/MacRomanEncoding';
    // A standard Type 1 font (Times, Helvetica, Courier) that names no base encoding and isn't embedded
    // uses its built-in one, StandardEncoding. Not Symbol or ZapfDingbats, nor a font marked
    // symbolic, nor an embedded font program (which brings its own encoding).
    const symbolic = ((fd?.lookupMaybe(PDFName.of('Flags'), PDFNumber)?.asNumber() ?? 0) & 4) !== 0;
    const builtInStd = !base && subtype === 'Type1' && !info.embedded && !symbolic
      && /^(Times|Helvetica|Courier)/.test(baseFont.replace(/^[A-Z]{6}\+/, ''));
    info.std = base === '/StandardEncoding' || builtInStd;
    const diffs = encDict?.lookupMaybe(PDFName.of('Differences'), PDFArray);
    if (diffs) {
      info.diff = new Map();
      info.glyphNames = new Map(); // (as written, for their widths: also names that stand for no letter here)
      let code = 0;
      for (const x of diffs.asArray().map((v) => fontDict.context.lookup(v))) {
        if (x instanceof PDFNumber) code = x.asNumber();
        else if (x instanceof PDFName) { const nm = x.decodeText?.() ?? x.asString().slice(1); const t = glyphNameText(nm); if (t) info.diff.set(code, t); info.glyphNames.set(code, nm); code++; }
      }
    }
    // An embedded TrueType program can be asked which glyphs it really has (subsets drop the rest).
    const ff2 = fd?.lookupMaybe(PDFName.of('FontFile2'), PDFStream);
    if (ff2) {
      let prog;
      info.hasGlyph = (code) => {
        if (prog === undefined) { try { prog = fontkit.create(decodeStream(ff2)); } catch { prog = null; } }
        if (!prog) return false;
        for (const cp of [code, 0xf000 + code]) {
          try {
            const g = prog.glyphForCodePoint(cp);
            if (g && g.id && (code === 32 || g.path.commands.length)) return true;
          } catch { /* not in this cmap */ }
        }
        return false;
      };
    }
    if (subtype === 'Type3') { // widths are in glyph space, scaled by the font matrix
      const fm = fontDict.lookupMaybe(PDFName.of('FontMatrix'), PDFArray);
      const a = fm ? fontDict.context.lookup(fm.get(0))?.asNumber?.() : 0.001;
      if (a) for (const [c, w] of info.widths) info.widths.set(c, w * a * 1000);
    }
  }
  return info;
}

export const codesOf = (bytes, font) => {
  const out = [];
  if (font.codeLen === 2) for (let k = 0; k + 1 < bytes.length; k += 2) out.push((bytes[k] << 8) | bytes[k + 1]);
  else for (const v of bytes) out.push(v);
  return out;
};

export function glyphWidth(font, code) {
  if (font.widths.has(code)) return font.widths.get(code);
  if (font.approx) return font.approx(code, font.baseFont, decodeText(font, [code]), { glyph: font.glyphNames?.get(code), std: font.std });
  // (a code its /Widths leaves out is as wide as /MissingWidth says: nothing, if it says nothing)
  return font.type0 || font.widths.size ? font.dw : font.dw || 500;
}

export function decodeText(font, codes) {
  return codes.map((c) => {
    if (font.toUnicode?.has(c)) return font.toUnicode.get(c);
    if (font.type0) return '�';
    if (font.diff?.has(c)) return font.diff.get(c);
    if (font.mac && c >= 128) return MAC_ROMAN_HIGH[c - 128];
    if (font.std && STANDARD_DIFF[c]) return STANDARD_DIFF[c];
    return WIN_ANSI_EXTRA[c] || String.fromCharCode(c);
  }).join('');
}

// ---------- interpreter ----------

// Every text-showing operator on a page: [{ stream, from, to, op, text, fontName, font, size, th, tr,
// fill, trm (text space at the start -> page space), adv (text-space advance), start, end, height }].
// Text inside form XObjects (grouped objects, e.g. markups another app flattened) is read too: each
// time a form is drawn (Do) it gets its own entry in `streams`, with the form, the parent stream and
// where the Do sits in it, so an edit can change a private copy of that form.
export function readPageText(doc, pageIndex, approxWidth) {
  const page = doc.getPage(pageIndex);
  const node = page.node;
  const pageRes = node.Resources();
  const fontCaches = new Map(); // Font dict -> Map(name -> font)
  const fontsOf = (res) => res?.lookupMaybe(PDFName.of('Font'), PDFDict) || null;
  const getFont = (res, nm) => {
    const fd = fontsOf(res);
    if (!fontCaches.has(fd)) fontCaches.set(fd, new Map());
    const cache = fontCaches.get(fd);
    if (!cache.has(nm)) {
      const d = fd?.lookupMaybe(PDFName.of(nm), PDFDict);
      cache.set(nm, d ? fontInfo(d, approxWidth) : { baseFont: '', widths: new Map(), dw: 500, codeLen: 1 });
    }
    return cache.get(nm);
  };
  const keyName = (k) => k.decodeText?.() ?? k.asString().slice(1);
  // Every font in a resource dict, for reusing in edits.
  const fontList = (res) => { const fd = fontsOf(res); return fd ? fd.keys().map((k) => ({ name: keyName(k), font: getFont(res, keyName(k)) })) : []; };

  const contents = node.get(PDFName.of('Contents'));
  const refs = contents instanceof PDFArray ? contents.asArray() : contents ? [contents] : [];
  const streams = refs.map((r) => ({ ref: r, bytes: decodeStream(doc.context.lookup(r)), res: pageRes, depth: 0 }));

  let gs = { ctm: [1, 0, 0, 1, 0, 0], fill: [0, 0, 0], font: null, size: 12, tc: 0, tw: 0, th: 1, tl: 0, ts: 0, tr: 0 };
  let stack = [];
  let tm = [1, 0, 0, 1, 0, 0];
  let tlm = [1, 0, 0, 1, 0, 0];
  const runs = [];
  let hasForms = false;
  const copyGs = (g) => ({ ...g, ctm: [...g.ctm], fill: [...g.fill] });

  const interpret = (si) => {
    const st = streams[si];
    const res = st.res;
    const toks = tokenize(st.bytes);
    let operands = [];
    let firstTok = null;
    const containers = [];
    for (const tk of toks) {
      if (firstTok === null && tk.t !== 'op') firstTok = tk;
      if (tk.t === '[' || tk.t === '<<') { containers.push({ kind: tk.t, items: [] }); continue; }
      if (tk.t === ']' || tk.t === '>>') {
        const c = containers.pop();
        const v = { arr: c?.items || [] };
        if (containers.length) containers[containers.length - 1].items.push(v); else operands.push(v);
        continue;
      }
      if (tk.t !== 'op') {
        if (containers.length) containers[containers.length - 1].items.push(tk.v); else operands.push(tk.v);
        continue;
      }
      const a = operands;
      const from = firstTok ? firstTok.s : tk.s;
      operands = [];
      firstTok = null;
      const show = (items, opName) => {
        const font = getFont(res, gs.font || '');
        let adv = 0;
        const allCodes = [];
        font.used ??= new Set(); // codes the page draws in this font: surely in it, even in a subset
        for (const item of items) {
          if (typeof item === 'number') { adv += (-item / 1000) * gs.size * gs.th; continue; }
          for (const code of codesOf(item, font)) {
            allCodes.push(code);
            font.used.add(code);
            const space = font.codeLen === 1 && code === 32 ? gs.tw : 0;
            adv += ((glyphWidth(font, code) / 1000) * gs.size + gs.tc + space) * gs.th;
          }
        }
        const trm = mul(gs.ctm, tm);
        const start = apply(trm, [0, gs.ts]);
        const end = apply(trm, [adv, gs.ts]);
        const vScale = Math.hypot(trm[2], trm[3]);
        runs.push({
          stream: si, from, to: tk.e, op: opName, text: decodeText(font, allCodes), fontName: gs.font, font,
          size: gs.size, th: gs.th, tr: gs.tr, fill: [...gs.fill], trm, adv, start, end, height: gs.size * vScale,
          tw: gs.tw, tc: gs.tc, ts: gs.ts, fonts: () => fontList(res),
        });
        tm = mul(tm, [1, 0, 0, 1, adv, 0]);
      };
      const nextLine = () => { tlm = mul(tlm, [1, 0, 0, 1, 0, -gs.tl]); tm = [...tlm]; };
      switch (tk.v) {
        case 'q': stack.push(copyGs(gs)); break;
        case 'Q': if (stack.length) gs = stack.pop(); break;
        case 'cm': if (a.length === 6) gs.ctm = mul(gs.ctm, a); break;
        case 'BT': tm = [1, 0, 0, 1, 0, 0]; tlm = [1, 0, 0, 1, 0, 0]; break;
        case 'Tf': gs.font = a[0]; gs.size = a[1]; break;
        case 'Tc': gs.tc = a[0]; break;
        case 'Tw': gs.tw = a[0]; break;
        case 'Tz': gs.th = a[0] / 100; break;
        case 'TL': gs.tl = a[0]; break;
        case 'Ts': gs.ts = a[0]; break;
        case 'Tr': gs.tr = a[0]; break;
        case 'Td': tlm = mul(tlm, [1, 0, 0, 1, a[0], a[1]]); tm = [...tlm]; break;
        case 'TD': gs.tl = -a[1]; tlm = mul(tlm, [1, 0, 0, 1, a[0], a[1]]); tm = [...tlm]; break;
        case 'Tm': if (a.length === 6) { tlm = [...a]; tm = [...a]; } break;
        case 'T*': nextLine(); break;
        case 'Tj': if (a[0] instanceof Uint8Array) show([a[0]], 'Tj'); break;
        case 'TJ': if (a[0]?.arr) show(a[0].arr.filter((x) => typeof x === 'number' || x instanceof Uint8Array), 'TJ'); break;
        case "'": nextLine(); if (a[0] instanceof Uint8Array) show([a[0]], "'"); break;
        case '"': gs.tw = a[0]; gs.tc = a[1]; nextLine(); if (a[2] instanceof Uint8Array) show([a[2]], '"'); break;
        case 'g': gs.fill = [a[0], a[0], a[0]]; break;
        case 'rg': gs.fill = [a[0], a[1], a[2]]; break;
        case 'k': gs.fill = [(1 - a[0]) * (1 - a[3]), (1 - a[1]) * (1 - a[3]), (1 - a[2]) * (1 - a[3])]; break;
        case 'sc': case 'scn': {
          const nums = a.filter((x) => typeof x === 'number');
          if (nums.length === 1) gs.fill = [nums[0], nums[0], nums[0]];
          else if (nums.length === 3) gs.fill = nums;
          else if (nums.length === 4) gs.fill = [(1 - nums[0]) * (1 - nums[3]), (1 - nums[1]) * (1 - nums[3]), (1 - nums[2]) * (1 - nums[3])];
          break;
        }
        case 'Do': {
          hasForms = true;
          if (typeof a[0] !== 'string' || st.depth >= 12) break;
          const xobjs = res?.lookupMaybe(PDFName.of('XObject'), PDFDict);
          const ref = xobjs?.get(PDFName.of(a[0]));
          const form = ref && doc.context.lookup(ref);
          if (!(form instanceof PDFStream) || form.dict.get(PDFName.of('Subtype'))?.toString() !== '/Form') break;
          // A form drawing itself (directly or through others) would never end.
          let looped = false;
          for (let p = si; p !== undefined; p = streams[p].parent) if (streams[p].form === form) { looped = true; break; }
          if (looped) break;
          let bytesOf;
          try { bytesOf = decodeStream(form); } catch { break; }
          const mx = form.dict.lookupMaybe(PDFName.of('Matrix'), PDFArray);
          const m = mx ? mx.asArray().map((n) => n.asNumber?.() ?? 0) : [1, 0, 0, 1, 0, 0];
          const saved = { gs, stack, tm, tlm };
          gs = copyGs(gs);
          gs.ctm = mul(gs.ctm, m.length === 6 ? m : [1, 0, 0, 1, 0, 0]);
          stack = [];
          const ownRes = form.dict.lookupMaybe(PDFName.of('Resources'), PDFDict);
          streams.push({ form, formRef: ref, bytes: bytesOf, res: ownRes || res, ownRes: !!ownRes, depth: st.depth + 1,
            parent: si, doFrom: from, doTo: tk.e, ctm: [...gs.ctm] });
          interpret(streams.length - 1);
          ({ gs, stack, tm, tlm } = saved);
          break;
        }
        default:
      }
    }
  };
  for (let i = 0; i < refs.length; i++) interpret(i);
  return { runs, streams, hasForms, fonts: () => fontList(pageRes) };
}

// ---------- editing ----------

export const inQuad = (p, quad) => {
  let sign = 0;
  for (let k = 0; k < 4; k++) {
    const [a, b] = [quad[k], quad[(k + 1) % 4]];
    const cross = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    if (Math.abs(cross) < 1e-9) continue;
    if (!sign) sign = Math.sign(cross); else if (Math.sign(cross) !== sign) return false;
  }
  return true;
};

// Grows a quad outward by `m` (PDF units) on every side.
function growQuad(quad, m) {
  const cx = quad.reduce((s, p) => s + p[0], 0) / 4;
  const cy = quad.reduce((s, p) => s + p[1], 0) / 4;
  return quad.map(([x, y]) => {
    const d = Math.hypot(x - cx, y - cy) || 1;
    return [x + ((x - cx) / d) * m, y + ((y - cy) / d) * m];
  });
}

// Text runs whose middle falls inside the selected text's quad.
export function runsInQuad(runs, quad) {
  const h = Math.hypot(quad[3][0] - quad[0][0], quad[3][1] - quad[0][1]);
  const q = growQuad(quad, Math.max(1, h * 0.25));
  return runs.filter((r) => {
    if (!r.adv) return false;
    const up = [r.trm[2], r.trm[3]];
    const ul = Math.hypot(...up) || 1;
    const mid = [(r.start[0] + r.end[0]) / 2 + (up[0] / ul) * r.height * 0.3, (r.start[1] + r.end[1]) / 2 + (up[1] / ul) * r.height * 0.3];
    return inQuad(mid, q);
  });
}

export function standardFontFor(baseFont) {
  const n = baseFont.replace(/^[A-Z]{6}\+/, '');
  const bold = /bold|black|heavy|semibold|demi/i.test(n);
  const italic = /italic|oblique/i.test(n);
  if (/courier|mono|consol|menlo|monaco|lucidaconsole|ocr-?b/i.test(n)) {
    return bold && italic ? StandardFonts.CourierBoldOblique : bold ? StandardFonts.CourierBold : italic ? StandardFonts.CourierOblique : StandardFonts.Courier;
  }
  if (/times|serif|roman|georgia|garamond|minion/i.test(n) && !/sans/i.test(n)) {
    return bold && italic ? StandardFonts.TimesRomanBoldItalic : bold ? StandardFonts.TimesRomanBold : italic ? StandardFonts.TimesRomanItalic : StandardFonts.TimesRoman;
  }
  return bold && italic ? StandardFonts.HelveticaBoldOblique : bold ? StandardFonts.HelveticaBold : italic ? StandardFonts.HelveticaOblique : StandardFonts.Helvetica;
}

const latin1 = (s) => new TextEncoder().encode(s); // content operators are plain ASCII

// The character code for `ch` in the PDF's own font, or null if that font can't draw it. Embedded
// fonts are checked against the letters the font says it has (its ToUnicode map and widths);
// a font that isn't embedded is drawn by the viewer, so any plain Latin letter works.
export function originalCode(font, ch) {
  if (!font) return null;
  if (!font.rev) {
    font.rev = new Map();
    for (const [code, s] of font.toUnicode || []) if (s === s.normalize() && [...s].length === 1 && !font.rev.has(s)) font.rev.set(s, code);
  }
  let code = font.rev.get(ch);
  if (code === undefined && !font.toUnicode?.size && !font.type0 && font.plainEncoding) {
    const c = ch.charCodeAt(0);
    // A plain-text code, if the font's own encoding really gives that letter there
    // (StandardEncoding has curly quotes where ASCII has ' and `).
    if (c >= 32 && c < 127 && decodeText(font, [c]) === ch) code = c;
  }
  // Other letters the page itself draws in this font (a Mac bullet, a letter a /Differences names):
  // drawn there, so surely in the font.
  if (code === undefined && !font.type0 && font.used) {
    for (const c of font.used) if (decodeText(font, [c]) === ch) { code = c; break; }
  }
  if (code === undefined) return null;
  if (font.embedded && !font.used?.has(code) && !font.hasGlyph?.(code)) return null;
  if (!font.embedded && font.type0) return null;
  return code;
}

const plainName = (f) => f.baseFont.replace(/^[A-Z]{6}\+/, '');

// The original font and its other subsets on the page (same font, split into several pieces;
// common in PDFs from CAD and from macOS): [{ name, font }], the run's own first.
function familyOf(main, pageFonts) {
  const base = plainName(main.font);
  const out = [{ name: main.fontName, font: main.font }];
  if (base) for (const f of pageFonts) if (f.name !== main.fontName && plainName(f.font) === base) out.push(f);
  return out;
}
const pick = (family, ch) => {
  for (const f of family) { const c = originalCode(f.font, ch); if (c !== null) return { ...f, code: c }; }
  return null;
};

// Which letters of `text` the original font has: { usable, missing: 'XYZ' } (spaces always count).
export function originalCoverage(family, text) {
  const missing = new Set();
  for (const ch of text) if (ch !== ' ' && !pick(family, ch)) missing.add(ch);
  const usable = [...text].some((ch) => ch !== ' ' && !missing.has(ch));
  return { usable, missing: [...missing].join('') };
}

const mainRun = (hit) => hit.find((r) => r.text.trim()) || hit[0];

const isQuad = (q) => typeof q[0][0] === 'number';
const lineText = (hit) => hit.map((r) => r.text).join('').replace(/\s+/g, ' ').trim();

// Where each line starts and how it's aligned, from the lines' runs (page space).
function lineGeometry(lines) {
  const f = mainRun(lines[0].hit);
  const u = [f.trm[0], f.trm[1]];
  const ul = Math.hypot(...u) || 1;
  const dir = [u[0] / ul, u[1] / ul];
  const along = (p) => p[0] * dir[0] + p[1] * dir[1];
  const ends = lines.map((l) => {
    const a = Math.min(...l.hit.map((r) => along(r.start)));
    const b = Math.max(...l.hit.map((r) => along(r.end)));
    return { a, b, start: l.hit.reduce((m, r) => (along(r.start) < along(m.start) ? r : m)).start };
  });
  let align = 'left';
  if (lines.length > 1) {
    const tol = f.height * 0.5;
    const spread = (xs) => Math.max(...xs) - Math.min(...xs);
    const lefts = ends.map((e) => e.a);
    const centers = ends.map((e) => (e.a + e.b) / 2);
    const rights = ends.map((e) => e.b);
    if (spread(lefts) > tol) align = spread(centers) <= tol ? 'center' : spread(rights) <= tol ? 'right' : 'left';
  }
  // From one line's start to the next; for a single line, the usual 1.2 line spacing downward.
  const up = [f.trm[2], f.trm[3]];
  const upl = Math.hypot(...up) || 1;
  const pitch = lines.length > 1
    ? [(ends.at(-1).start[0] - ends[0].start[0]) / (lines.length - 1), (ends.at(-1).start[1] - ends[0].start[1]) / (lines.length - 1)]
    : [-(up[0] / upl) * f.height * 1.2, -(up[1] / upl) * f.height * 1.2];
  return { dir, along, ends, align, pitch, width: Math.max(...ends.map((e) => e.b)) - Math.min(...ends.map((e) => e.a)) };
}

// The text (and style) that an edit would replace: `quads` is one line's quad or a list of them
// (a paragraph). text has a line break between lines.
export async function peekText(bytes, pageIndex, quads, approxWidth) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const { runs, hasForms } = readPageText(doc, pageIndex, approxWidth);
  const lines = (isQuad(quads) ? [quads] : quads).map((q) => ({ hit: runsInQuad(runs, q) })).filter((l) => l.hit.length);
  if (!lines.length) return { hasForms, runs: 0 };
  const f = mainRun(lines[0].hit);
  const font = f.font;
  const family = familyOf(f, f.fonts());
  const geo = lineGeometry(lines);
  const scale = Math.hypot(f.trm[0], f.trm[1]);
  return {
    runs: lines.reduce((n, l) => n + l.hit.length, 0), hasForms,
    lines: lines.map((l) => lineText(l.hit)), text: lines.map((l) => lineText(l.hit)).join('\n'),
    font: standardFontFor(font.baseFont), originalFont: font.baseFont.replace(/^[A-Z]{6}\+/, ''),
    // The size on the page: many PDFs set the font to 1 pt and scale it with the text matrix.
    size: f.height || f.size, invisible: f.tr === 3 || f.tr === 7, fill: f.fill,
    letterSpacing: f.tc * f.th * scale, // page units
    wordSpacing: f.tw * f.th * scale,
    align: geo.align, width: geo.width, lineGap: Math.hypot(...geo.pitch), // page units
    // Lines that fill the width are wrapped prose: offer to reflow them.
    wrapped: lines.length > 2 && geo.ends.slice(0, -1).every((e) => e.b - e.a > geo.width * 0.7),
    // For the editor's live check of which letters the original font can draw.
    canDraw: (text) => originalCoverage(family, text.replace(/\n/g, ' ')),
  };
}

// Replaces the text at `quads` (one line's quad, or a paragraph's line quads) with `newText`
// (empty = delete). Each line of newText goes where the matching line was; extra lines continue at
// the same spacing; lines with unchanged text are left alone. Returns new bytes.
// Options: color [r,g,b] to recolor; fontBytes (an installed .ttf/.otf) or stdFont (a StandardFonts
// name) to draw all of it in that font. By default the original font is used wherever it has the
// letters, and fallbackBytes (an installed copy of the original) or the closest standard font for
// the rest. reflow rewraps the paragraph to its width (line breaks typed stay).
export async function replaceText(bytes, pageIndex, quads, newText, {
  approxWidth, sanitize, color = null, fontBytes = null, stdFont = null, fallbackBytes = null, reflow = false,
}) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const ctx = doc.context;
  // pdf-lib tidies the page (wrapping its content streams) the first time a font is added; do it
  // now, so the stream positions read below stay right.
  doc.getPage(pageIndex).node.normalize();
  const { runs, streams } = readPageText(doc, pageIndex, approxWidth);
  const single = isQuad(quads);
  const lines = (single ? [quads] : quads).map((q) => ({ hit: runsInQuad(runs, q) })).filter((l) => l.hit.length);
  if (!lines.length) throw new Error('No editable text was found there.');
  lines.forEach((l) => { l.text = lineText(l.hit); });
  const first = mainRun(lines[0].hit);
  const geo = lineGeometry(lines);
  const family = familyOf(first, first.fonts());
  const node = doc.getPage(pageIndex).node;
  const restyle = !!(color || fontBytes || stdFont);
  // New text goes where the first line was: on the page, or inside the same grouped object
  // (form XObject), so it keeps that object's layer, clipping and fonts.
  const home = first.stream;
  const inForm = !!streams[home].form;

  // Grouped objects that change get a private copy (another page or markup may share the
  // original), with its own copy of the resources when something is added to them.
  const N = (n) => PDFName.of(n);
  const ownRes = new Map(); // stream index -> resources dict for the copy
  const resFor = (si) => {
    if (!ownRes.has(si)) ownRes.set(si, streams[si].res ? streams[si].res.clone(ctx) : ctx.obj({}));
    return ownRes.get(si);
  };
  const cloned = new Set();
  const addResource = (si, kind, prefix, ref) => {
    if (!streams[si].form) return kind === 'Font' ? node.newFontDictionary(prefix, ref) : node.newXObject(prefix, ref);
    const r = resFor(si);
    let sub = r.lookupMaybe(N(kind), PDFDict);
    if (!cloned.has(`${si} ${kind}`)) { sub = sub ? sub.clone(ctx) : ctx.obj({}); r.set(N(kind), sub); cloned.add(`${si} ${kind}`); }
    let k = 1;
    while (sub.has(N(`${prefix}${k}`))) k++;
    sub.set(N(`${prefix}${k}`), ref);
    return N(`${prefix}${k}`);
  };

  // The font for letters the original doesn't have (or for everything, when one was picked).
  let other = null;
  const otherFont = async () => {
    if (other) return other;
    const bytesOf = fontBytes || (!stdFont && fallbackBytes);
    let font;
    if (bytesOf) {
      doc.registerFontkit(fontkit);
      font = await doc.embedFont(bytesOf, { subset: true });
    } else font = await doc.embedFont(stdFont || standardFontFor(first.font.baseFont));
    other = { font, name: addResource(home, 'Font', 'PMEdit', font.ref), plain: !bytesOf };
    return other;
  };

  // Splits text into pieces, each in one font: one of the original's (f), or the other font (null).
  // A space stays in the font before it when that font has one (else any subset that does, else
  // the other font), so copied and searched text keeps its spaces.
  const piecesOf = (text) => {
    const own = !fontBytes && !stdFont && originalCoverage(family, text).usable;
    const pieces = [];
    for (const ch of text) {
      const prev = pieces.at(-1)?.f;
      const f = !own ? null : ch === ' ' ? (prev && originalCode(prev.font, ' ') !== null ? prev : pick(family, ' ')) : pick(family, ch);
      const key = f ? f.name : null;
      if (pieces.length && (pieces.at(-1).f ? pieces.at(-1).f.name : null) === key) pieces.at(-1).s += ch; else pieces.push({ f, s: ch });
    }
    return pieces;
  };
  const s = first.size;
  const spaceGap = 278; // thousandths of the font size, for a space a subset font lacks
  // Width of a line of text on the page.
  const widthOf = async (text) => {
    let w = 0;
    for (const p of piecesOf(text)) {
      for (const ch of p.s) {
        let gw;
        if (p.f) { const c = originalCode(p.f.font, ch); gw = c === null ? spaceGap : glyphWidth(p.f.font, c); } else {
          const o = await otherFont();
          gw = o.font.widthOfTextAtSize(o.plain ? sanitize(ch) : ch, 1000);
        }
        w += (gw / 1000) * s + (first.tc || 0) + (ch === ' ' ? first.tw || 0 : 0);
      }
    }
    return w * first.th * Math.hypot(first.trm[0], first.trm[1]);
  };

  // The new lines, wrapped to the paragraph's width if asked.
  let wanted = single ? [newText.replace(/\n/g, ' ')] : newText.split('\n');
  if (reflow && !single) {
    const out = [];
    for (const para of wanted) {
      let cur = '';
      for (const word of para.split(/ +/)) {
        const next = cur ? `${cur} ${word}` : word;
        if (cur && (await widthOf(next)) > geo.width * 1.01) { out.push(cur); cur = word; } else cur = next;
      }
      out.push(cur);
    }
    wanted = out;
  }
  if (!newText.trim()) wanted = [];

  // 1. Swap each removed line's operators for an empty TJ with the same advance.
  const removed = new Set();
  const draws = [];
  for (let i = 0; i < Math.max(lines.length, wanted.length); i++) {
    const o = lines[i];
    const t = wanted[i];
    if (o && t !== undefined && t === o.text && !restyle) continue; // untouched line
    if (o) o.hit.forEach((r) => removed.add(r));
    if (t === undefined || !t.trim()) continue;
    // Where it starts: the line's own start (or the next line down), then shifted for alignment.
    const k = o ? i : lines.length - 1;
    const base = o ? geo.ends[i] : geo.ends.at(-1);
    let at = [base.start[0] + geo.pitch[0] * (i - k), base.start[1] + geo.pitch[1] * (i - k)];
    if (geo.align !== 'left') {
      const w = await widthOf(t);
      const anchor = geo.align === 'center' ? (base.a + base.b) / 2 : base.b;
      const shift = anchor - (geo.align === 'center' ? w / 2 : w) - geo.along(at);
      at = [at[0] + geo.dir[0] * shift, at[1] + geo.dir[1] * shift];
    }
    draws.push({ text: t, at, run: o ? mainRun(o.hit) : first });
  }
  // Byte edits per stream: removed text, and Do's that now draw a changed copy of a form.
  const edits = new Map();
  const addEdit = (si, from, to, text) => {
    if (!edits.has(si)) edits.set(si, []);
    edits.get(si).push({ from, to, text });
  };
  for (const r of removed) {
    const kern = r.size && r.th ? -(r.adv / r.th) * 1000 / r.size : 0;
    let rep = `[${kern.toFixed(3)}] TJ`;
    if (r.op === "'") rep = `T* ${rep}`;
    if (r.op === '"') rep = `${r.tw} Tw ${r.tc} Tc T* ${rep}`;
    addEdit(r.stream, r.from, r.to, rep);
  }
  const spliced = (si, tail = null) => {
    const src = streams[si].bytes;
    const parts = [];
    let pos = 0;
    for (const ed of (edits.get(si) || []).sort((x, y) => x.from - y.from)) {
      parts.push(src.subarray(pos, ed.from), latin1(` ${ed.text} `));
      pos = ed.to;
    }
    parts.push(src.subarray(pos));
    if (tail) parts.unshift(latin1('q\n')), parts.push(latin1('\nQ\n'), tail);
    const merged = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) { merged.set(p, o); o += p.length; }
    return merged;
  };

  // 2. Draw the new lines, with the original's size, angle, spacing and color.
  let formTail = null;
  let pageOps = null;
  if (draws.length) {
    const ops = [
      pushGraphicsState(), beginText(),
      setFillingRgbColor(...(color || first.fill).map((v) => Math.max(0, Math.min(1, v)))),
      setTextRenderingMode(first.tr === 7 ? 3 : first.tr),
      setCharacterSqueeze(first.th * 100),
      setCharacterSpacing(first.tc || 0), setWordSpacing(first.tw || 0), setTextRise(first.ts || 0),
    ];
    // Inside a form, positions are in the form's own space.
    const back = inForm ? invert(streams[home].ctm) : null;
    for (const d of draws) {
      const m = d.run.trm;
      // Tm in page space with unit glyph size (the main run's size and angle); the size goes in Tf.
      const t = [m[0], m[1], m[2], m[3], d.at[0], d.at[1]];
      ops.push(setTextMatrix(...(back ? mul(back, t) : t)));
      for (const p of piecesOf(d.text)) {
        if (p.f) {
          const font = p.f.font;
          const items = [];
          let codes = [];
          const flush = () => { if (codes.length) items.push(PDFHexString.of(codes.map((c) => c.toString(16).padStart(font.codeLen * 2, '0')).join(''))); codes = []; };
          for (const ch of p.s) {
            const c = originalCode(font, ch);
            if (c === null) { flush(); items.push(ctx.obj(-spaceGap - ((first.tc || 0) + (first.tw || 0)) * 1000 / (s || 1))); } else codes.push(c);
          }
          flush();
          ops.push(setFontAndSize(p.f.name, s), PDFOperator.of('TJ', [ctx.obj(items)]));
        } else {
          const o = await otherFont();
          ops.push(setFontAndSize(o.name, s), showText(o.font.encodeText(o.plain ? sanitize(p.s) : p.s)));
        }
      }
    }
    ops.push(endText(), popGraphicsState());
    if (inForm) formTail = latin1(`${ops.map((op) => op.toString()).join('\n')}\n`); else pageOps = ops;
  }

  // Changed forms, innermost first: each becomes a new form, and its parent draws that instead.
  const order = streams.map((st, i) => i).filter((i) => streams[i].form).sort((x, y) => streams[y].depth - streams[x].depth);
  for (const si of order) {
    const st = streams[si];
    const tail = si === home ? formTail : null;
    if (!edits.has(si) && !tail && !ownRes.has(si)) continue;
    const copy = ctx.flateStream(spliced(si, tail));
    for (const [k, v] of st.form.dict.entries()) {
      if (!['/Length', '/Filter', '/DecodeParms', '/DL'].includes(k.toString())) copy.dict.set(k, v);
    }
    if (ownRes.has(si)) copy.dict.set(N('Resources'), ownRes.get(si));
    const name = addResource(st.parent, 'XObject', 'PMEd', ctx.register(copy));
    addEdit(st.parent, st.doFrom, st.doTo, `${name.toString()} Do`);
  }

  // The page's own streams that changed.
  const contents = node.get(PDFName.of('Contents'));
  const arr = contents instanceof PDFArray ? contents : ctx.obj([contents]);
  if (!(contents instanceof PDFArray)) node.set(PDFName.of('Contents'), arr);
  for (const si of edits.keys()) if (!streams[si].form) arr.set(si, ctx.register(ctx.flateStream(spliced(si))));
  if (pageOps) {
    const before = ctx.register(ctx.contentStream([pushGraphicsState()]));
    const after = ctx.register(ctx.contentStream([popGraphicsState()]));
    node.wrapContentStreams(before, after);
    node.addContentStream(ctx.register(ctx.contentStream(pageOps)));
  }
  return doc.save();
}
