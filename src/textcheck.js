// Where a page's letters are, read by PDF.js and not by the code that rewrites pages (redact.js), so
// that one can check the other:
//   - Redact's safety check (redactChecked): after redacting, every letter away from the boxes must
//     still be there, within a point of where it was. If not, nothing is handed back: the PDF stays as
//     it was and the message says which page it was.
//   - the letters at a box's edge (cutWords): a box takes every letter it touches, whole, so a label
//     that crosses its edge loses its end. The Apply window names them first.
import * as pdfjsLib from '../vendor/pdf.min.mjs';
import { applyRedactions, polyMeetsBox } from './redact.js';
import { mul, apply } from './textedit.js';

const { OPS } = pdfjsLib;
const START = { font: null, size: 0, tc: 0, tw: 0, th: 1, tl: 0, ts: 0 };
const norm = (r) => [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])];

// Every letter a page draws, in drawing order, also those in forms and those that don't show:
// [{ ch, x, y, quad, size, run }]; x, y: where it stands, quad: the space it takes, run: which piece
// of text it's from. (Page space, like markups. Spaces are left out.)
export async function pageLetters(pdf, index) {
  const page = await pdf.getPage(index + 1);
  const { fnArray, argsArray } = await page.getOperatorList({ annotationMode: pdfjsLib.AnnotationMode.DISABLE });
  const fonts = new Map();
  for (let i = 0; i < fnArray.length; i++) {
    const names = fnArray[i] === OPS.setFont ? [argsArray[i][0]] : fnArray[i] === OPS.setGState ? argsArray[i][0].filter(([k]) => k === 'Font').map(([, v]) => v[0]) : [];
    for (const nm of names) if (nm && !fonts.has(nm)) fonts.set(nm, await new Promise((ok) => { page.commonObjs.get(nm, ok); }));
  }
  const out = [];
  let gs = { ...START, ctm: [1, 0, 0, 1, 0, 0] };
  const stack = [];
  let tm = [1, 0, 0, 1, 0, 0];
  let tlm = tm;
  let run = 0;
  const save = () => stack.push({ ...gs });
  const restore = () => { if (stack.length) gs = stack.pop(); };
  const line = (x, y) => { tlm = mul(tlm, [1, 0, 0, 1, x, y]); tm = tlm; };
  const show = (glyphs) => {
    const font = fonts.get(gs.font);
    if (!font || !glyphs) return;
    const em = gs.size * (font.fontMatrix?.[0] || 0.001);
    const trm = mul(gs.ctm, tm);
    const down = !!font.vertical;
    let at = 0; // along the line
    run++;
    for (const g of glyphs) {
      if (typeof g === 'number') { at -= (g / 1000) * gs.size * (down ? 1 : gs.th); continue; }
      if (!g) continue;
      const more = gs.tc + (g.isSpace ? gs.tw : 0);
      let quad; let step; let o;
      if (down) {
        const v = g.vmetric || font.defaultVMetrics || [-1000, 0, 0];
        const cell = v[0] * em; // (down the page: negative)
        step = cell + more;
        const half = (g.width * em) / 2 + gs.size * 0.1;
        o = [0, at];
        quad = [[-half, at + cell], [half, at + cell], [half, at], [-half, at]];
      } else {
        const w = g.width * em * gs.th;
        step = w + more * gs.th;
        o = [at, gs.ts];
        quad = [[at, gs.ts - gs.size * 0.25], [at + w, gs.ts - gs.size * 0.25], [at + w, gs.ts + gs.size * 0.95], [at, gs.ts + gs.size * 0.95]];
      }
      const ch = g.unicode || g.fontChar || '';
      if (!g.isSpace && ch.trim()) {
        const [x, y] = apply(trm, o);
        const q = quad.map((p) => apply(trm, p));
        out.push({ ch, x, y, quad: q, size: Math.hypot(q[3][0] - q[0][0], q[3][1] - q[0][1]) / 1.2, run });
      }
      at += step;
    }
    tm = mul(tm, down ? [1, 0, 0, 1, 0, at] : [1, 0, 0, 1, at, 0]);
  };
  for (let i = 0; i < fnArray.length; i++) {
    const a = argsArray[i];
    switch (fnArray[i]) {
      case OPS.save: save(); break;
      case OPS.restore: restore(); break;
      case OPS.transform: gs.ctm = mul(gs.ctm, a); break;
      case OPS.paintFormXObjectBegin: save(); if (a[0]) gs.ctm = mul(gs.ctm, a[0]); break;
      case OPS.beginGroup: save(); if (a[0]?.matrix) gs.ctm = mul(gs.ctm, a[0].matrix); break;
      case OPS.paintFormXObjectEnd: case OPS.endGroup: restore(); break;
      case OPS.setGState: for (const [k, v] of a[0]) if (k === 'Font') [gs.font, gs.size] = v; break;
      case OPS.beginText: tm = [1, 0, 0, 1, 0, 0]; tlm = tm; break;
      case OPS.setFont: [gs.font, gs.size] = a; break;
      case OPS.setCharSpacing: [gs.tc] = a; break;
      case OPS.setWordSpacing: [gs.tw] = a; break;
      case OPS.setHScale: gs.th = a[0] / 100; break;
      case OPS.setLeading: [gs.tl] = a; break;
      case OPS.setTextRise: [gs.ts] = a; break;
      case OPS.setTextMatrix: tlm = Array.from(Array.isArray(a[0]) ? a[0] : a); tm = tlm; break;
      case OPS.moveText: line(a[0], a[1]); break;
      case OPS.setLeadingMoveText: gs.tl = -a[1]; line(a[0], a[1]); break;
      case OPS.nextLine: line(0, -gs.tl); break;
      case OPS.showText: show(a[0]); break;
      default:
    }
  }
  page.cleanup();
  return out;
}

const openPdf = (bytes) => pdfjsLib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;

// The letters of `before` that `after` doesn't have in the same place (each of `after` counts once).
// `slack`: how far, in points, one may be from where it was.
export function movedLetters(before, after, slack = 1) {
  const cell = (v) => Math.floor(v / (2 * slack));
  const grid = new Map();
  for (const g of after) {
    const k = `${g.ch}|${cell(g.x)}|${cell(g.y)}`;
    if (grid.has(k)) grid.get(k).push(g); else grid.set(k, [g]);
  }
  const used = new Set();
  return before.filter((g) => {
    let best = null; let d = slack;
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        for (const o of grid.get(`${g.ch}|${cell(g.x) + i}|${cell(g.y) + j}`) || []) {
          const far = Math.hypot(o.x - g.x, o.y - g.y);
          if (far <= d && !used.has(o)) { d = far; best = o; }
        }
      }
    }
    if (best) used.add(best);
    return !best;
  });
}

// Whether a letter is close enough to a box that the box may take it (a hair more than touching).
const nearBox = (g, boxes, by = 0.5) => boxes.some((r) => polyMeetsBox(g.quad, [r[0] - by, r[1] - by, r[2] + by, r[3] + by]));

// Whether a letter reaches well out of the boxes that take it: its middle line does, at either end.
const sticksOut = (g, boxes) => [[0, 3], [1, 2]].some(([a, b]) => {
  const x = (g.quad[a][0] + g.quad[b][0]) / 2; const y = (g.quad[a][1] + g.quad[b][1]) / 2; const by = 0.1 * g.size;
  return !boxes.some((r) => x >= r[0] - by && x <= r[2] + by && y >= r[1] - by && y <= r[3] + by);
});

// applyRedactions, checked: on each page with boxes, the letters away from them have to be where they
// were. Throws (naming the page: `nameOf(index)`) if any went or moved, so nothing of it is used.
export async function redactChecked(bytes, byPage, { nameOf = (i) => `page ${i + 1}`, redact = applyRedactions, ...opts } = {}) {
  const result = await redact(bytes, byPage, opts);
  const was = await openPdf(bytes);
  const now = await openPdf(result.bytes);
  try {
    for (const [index, list] of byPage) {
      const boxes = list.map((b) => norm(b.rect));
      const away = (await pageLetters(was, index)).filter((g) => !nearBox(g, boxes));
      const lost = movedLetters(away, await pageLetters(now, index));
      if (lost.length) {
        const words = lost.slice(0, 24).map((g) => g.ch).join('');
        throw new Error(`Nothing was redacted, and the PDF is as it was. On ${nameOf(index)}, ${lost.length === 1 ? 'a letter' : `${lost.length} letters`} outside the boxes would have moved or gone (“${words}${lost.length > 24 ? '…' : ''}”). Try a box around all of that text, or take that page's marks off to redact the others.`);
      }
    }
  } finally { was.destroy(); now.destroy(); }
  return result;
}

// Words across the edge of an area box: [{ page, word, gone }], gone: the letters that go (all of them,
// for one letter half in the box, or a line the box's edge runs along). (Not for marks made from a
// text selection: those take what was selected.)
export async function cutWords(bytes, byPage) {
  const out = [];
  const pdf = await openPdf(bytes);
  try {
    for (const [index, list] of byPage) {
      const boxes = list.filter((b) => !b.text).map((b) => norm(b.rect)).filter((r) => r[2] > r[0] && r[3] > r[1]);
      if (!boxes.length) continue;
      const taken = list.filter((b) => b.text).map((b) => norm(b.rect));
      let word = [];
      const end = () => {
        const gone = word.filter((g) => boxes.some((r) => polyMeetsBox(g.quad, r)));
        const kept = word.filter((g) => !gone.includes(g) && !nearBox(g, taken, 0));
        if (gone.length && (kept.length || gone.some((g) => sticksOut(g, boxes)))) out.push({ page: index, word: word.map((g) => g.ch).join(''), gone: gone.map((g) => g.ch).join('') });
        word = [];
      };
      for (const g of await pageLetters(pdf, index)) {
        const p = word[word.length - 1];
        // (the next letter of the same word starts about where the last one ended)
        if (p && Math.hypot(g.quad[0][0] - p.quad[1][0], g.quad[0][1] - p.quad[1][1]) > 0.2 * Math.max(g.size, p.size)) end();
        word.push(g);
      }
      end();
    }
  } finally { pdf.destroy(); }
  return out;
}
