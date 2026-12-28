// The fonts review stamps are drawn in, as outlines: Arimo, Tinos and Cousine (vendor/fonts, SIL Open
// Font License 1.1), the open fonts with the same letter widths as Helvetica (Arial), Times and
// Courier. A stamp's text is turned into vector shapes from the same font files on screen and in
// the saved PDF, so Bluebeam and Acrobat show exactly the letters PlanMark does: no font of theirs
// stands in. (The words are also in the annotation's text, for search and comment lists.)
//
// ✓ ✔ ✗ ✘, which these fonts don't have, are drawn as marks of their own. Any other character they
// don't have shows as "?", the same everywhere; the stamp dialogs say which ones.
import '../vendor/fontkit.umd.min.js'; // self-contained build; defines self.fontkit

const { fontkit } = self;
const FILES = { helv: 'arimo', times: 'tinos', cour: 'cousine' };
const STYLE = ['regular', 'bold', 'italic', 'bolditalic'];
const fonts = new Map(); // 'helv' + '' | 'B' | 'I' | 'BI' -> fontkit font (loaded)
const failed = new Set(); // same key: its file couldn't be read or made sense of (tried again by loadStampFonts)
const loading = new Map(); // same key -> promise
let onReady = () => {};
export const setStampFontListener = (fn) => { onReady = fn; };

const keyOf = (fam, b, i) => `${FILES[fam] ? fam : 'helv'}${b ? 'B' : ''}${i ? 'I' : ''}`;

function load(fam, b, i, retry = false) {
  const k = keyOf(fam, b, i);
  if (fonts.has(k)) return Promise.resolve(fonts.get(k));
  if (failed.has(k) && !retry) return Promise.resolve(null);
  if (!loading.has(k)) {
    failed.delete(k);
    const f = FILES[fam] || FILES.helv;
    const url = new URL(`../vendor/fonts/${f}-${STYLE[(b ? 1 : 0) + (i ? 2 : 0)]}.ttf`, import.meta.url);
    loading.set(k, fetch(url).then((r) => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
      .then((buf) => fontkit.create(new Uint8Array(buf)))
      .then((font) => { if (!font?.layout) throw new Error('not a font'); return font; })
      .catch(() => null)
      .then((font) => {
        if (font) fonts.set(k, font); else failed.add(k);
        loading.delete(k);
        onReady();
        return font;
      }));
  }
  return loading.get(k);
}

// The font, or null while it's loading (it starts then; the listener hears when it's in) or if it
// couldn't be loaded (stampFontState says which).
export function stampFont(fam, b, i) {
  const k = keyOf(fam, b, i);
  if (fonts.has(k)) return fonts.get(k);
  load(fam, b, i);
  return null;
}
// 'ready', 'loading' or 'failed'.
export function stampFontState(fam, b, i) {
  const k = keyOf(fam, b, i);
  return fonts.has(k) ? 'ready' : failed.has(k) ? 'failed' : 'loading';
}
// All of these loaded (before a PDF is written or a stamp's size is settled, so its letters are
// outlines). One that failed before is tried again. True if they all are in.
export const loadStampFonts = (faces) => Promise.all(faces.map((f) => load(f.font, f.b, f.i, true))).then((all) => all.every(Boolean));

const MARKS = { '✓': 'check', '✔': 'check', '✗': 'cross', '✘': 'cross' };
const MARK_W = 0.8; // (em)

// What a run of text draws: its width and shapes (paths in em-free units: u right, v up from the
// baseline, already at `size`), or null while the font loads.
// Returns { w, fill: cmds (glyph outlines), marks: [{ cmds, width }] (✓ ✗, stroked), missing: Set }
// (shared with other callers: not to be changed).
const SHAPES = new Map(); // recent runs' shapes, so a preview or a page of stamps doesn't lay them out again
export function textShapes(s, size, fam, b, i) {
  const font = stampFont(fam, b, i);
  if (!font) return null;
  const key = `${keyOf(fam, b, i)}|${size}|${s}`;
  const hit = SHAPES.get(key);
  if (hit) { SHAPES.delete(key); SHAPES.set(key, hit); return hit; }
  const out = shapesOf(font, s, size);
  SHAPES.set(key, out);
  if (SHAPES.size > 500) SHAPES.delete(SHAPES.keys().next().value);
  return out;
}
function shapesOf(font, s, size) {
  const k = size / font.unitsPerEm;
  const fill = [];
  const marks = [];
  const missing = new Set();
  let x = 0;
  // pieces: plain text the font has (laid out together, kerning and all), and the marks between
  const chars = [...String(s ?? '').replace(/[\r\n\t]/g, ' ')];
  let run = '';
  const flush = () => {
    if (!run) return;
    const lay = font.layout(run);
    lay.glyphs.forEach((g, n) => {
      const p = lay.positions[n];
      const ox = x + p.xOffset * k;
      const oy = p.yOffset * k;
      let cur = null;
      let start = null;
      for (const c of g.path.commands) {
        const a = c.args;
        const pt = (j) => [ox + a[j] * k, oy + a[j + 1] * k];
        if (c.command === 'moveTo') { cur = pt(0); start = cur; fill.push(['M', cur]); }
        else if (c.command === 'lineTo') { cur = pt(0); fill.push(['L', cur]); }
        else if (c.command === 'quadraticCurveTo') { // as a cubic
          const q = pt(0); const e = pt(2);
          fill.push(['C', [cur[0] + (2 / 3) * (q[0] - cur[0]), cur[1] + (2 / 3) * (q[1] - cur[1])], [e[0] + (2 / 3) * (q[0] - e[0]), e[1] + (2 / 3) * (q[1] - e[1])], e]);
          cur = e;
        } else if (c.command === 'bezierCurveTo') { cur = pt(4); fill.push(['C', pt(0), pt(2), cur]); }
        else if (c.command === 'closePath') { fill.push(['Z']); cur = start; }
      }
      x += p.xAdvance * k;
    });
    run = '';
  };
  for (const ch of chars) {
    const mark = MARKS[ch];
    if (mark) {
      flush();
      const e = size;
      const at = (u, v) => [x + u * e, v * e];
      marks.push(mark === 'check'
        ? { cmds: [['M', at(0.1, 0.36)], ['L', at(0.3, 0.08)], ['L', at(0.7, 0.7)]], width: e * 0.11 }
        : { cmds: [['M', at(0.14, 0.08)], ['L', at(0.62, 0.6)], ['M', at(0.14, 0.6)], ['L', at(0.62, 0.08)]], width: e * 0.11 });
      x += MARK_W * e;
    } else if (ch === ' ' || font.hasGlyphForCodePoint(ch.codePointAt(0))) run += ch;
    else { missing.add(ch); run += '?'; }
  }
  flush();
  return { w: x, fill, marks, missing };
}

// The characters in `s` that can't be shown (they show as "?"), once the font is in.
export function missingChars(s, fam, b, i) {
  return textShapes(s, 10, fam, b, i)?.missing || new Set();
}
