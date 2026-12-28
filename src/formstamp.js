// Review stamps (kind 'form'): header lines each with their own look, tick boxes for the action
// taken (the stamp's colour can follow the one ticked), and fields filled in when it's placed.
//
// Drawn with the same primitives as every other markup (shapes.js), so the PDF's appearance, which
// is what Bluebeam and Acrobat show, is the drawing on screen. Its letters are outlines from the
// stamp fonts (stampfonts.js: the widths of Helvetica, Times and Courier), the same shapes on screen
// and in the PDF, so no other app's font stands in.
//
// The selected action is `actions.pick`, an index into the list: anything that reorders or removes
// actions keeps it on the same action (or -1 when that action goes).
// it = { type: 'stamp', kind: 'form', rect, color, width, frame: 'rounded'|'square'|'none',
//   fill, fillOpacity, opacity, font: 'helv'|'times'|'cour', spacing (line spacing, × size),
//   sep: 'rule'|'gap'|'none' (between the header and the rest),
//   lines: [{ s, size, b, i, u, align: 'left'|'center'|'right', color (null: the stamp's) }],
//   actions: { list: [{ s, color }], pick (index, or -1: none yet), cols, byColor, size },
//   fields: [{ s (its label), v (its value), list: [choices] }], fieldSize, minW }
// Sizes are in points at the stamp's own size; resizing the stamp scales it all together.
import { faceWidth } from './fonts.js';
import { applyM } from './geometry.js';
import { textShapes, stampFontState } from './stampfonts.js';

const K = 0.5523; // cubic Bézier circle constant
const PAD = 7;

export const REVIEW_ACTIONS = () => [
  { s: 'No Exceptions Taken', color: '#2b8a3e' },
  { s: 'Make Corrections Noted', color: '#1c62b9' },
  { s: 'Revise and Resubmit', color: '#e8590c' },
  { s: 'Rejected', color: '#c92a2a' },
  { s: 'For Information Only', color: '#495057' },
];

// The look a line starts with in the designer.
export const lineDefaults = (o = {}) => ({ s: '', size: 10, b: false, i: false, u: false, align: 'center', color: null, ...o });

// The built-in review stamp.
export function reviewStampItem() {
  return {
    type: 'stamp', kind: 'form', color: '#1c62b9', width: 1.5, frame: 'rounded', font: 'helv', spacing: 1.2, sep: 'rule', opacity: 1,
    lines: [lineDefaults({ s: 'SUBMITTAL REVIEW', size: 15, b: true })],
    actions: { list: REVIEW_ACTIONS(), pick: -1, cols: 1, byColor: true, size: 8.5 },
    fields: [{ s: 'Reviewed by', v: '{user}', list: [] }, { s: 'Date', v: '{date}', list: [] }, { s: 'Resubmittal no.', v: '', list: [] }],
    fieldSize: 8.5,
  };
}

// Styles to start a new stamp from (the designer's "Start from"; saved ones are added to these).
export const STAMP_STYLES = () => [
  { name: 'Submittal review', item: reviewStampItem() },
  { name: 'Project header', item: { ...reviewStampItem(), color: '#1c62b9', frame: 'square', width: 2,
    lines: [lineDefaults({ s: 'PROJECT NAME', size: 18, b: true }), lineDefaults({ s: 'Agency · CIP No. · Federal Project No.', size: 9 })] } },
  { name: 'Simple', item: { type: 'stamp', kind: 'form', color: '#2b8a3e', width: 2, frame: 'rounded', font: 'helv', spacing: 1.2, sep: 'none', opacity: 1,
    lines: [lineDefaults({ s: 'REVIEWED', size: 20, b: true }), lineDefaults({ s: '{user} · {date}', size: 9 })], actions: null, fields: [], fieldSize: 8.5 } },
];

// Whether placing it has anything to ask (an action to tick, a field to fill).
export const formAsks = (it) => !!(it.actions?.list?.length || it.fields?.length);

// The stamp's colour: the ticked action's, when the colour follows it.
export function formColor(it) {
  const a = it.actions;
  const picked = a?.list?.[a.pick];
  return (a?.byColor && picked?.color) || it.color || '#1c62b9';
}

// Every face (family, bold, italic) the stamp's text uses, for the fonts a saved PDF needs.
export function formFaces(it) {
  const fam = it.font || 'helv';
  const out = (it.lines || []).map((l) => ({ font: fam, b: !!l.b, i: !!l.i }));
  if (it.actions?.list?.length || it.fields?.length) out.push({ font: fam, b: false, i: false }, { font: fam, b: true, i: false });
  return out;
}

// The stamp as text, for other apps' comment lists and PlanMark's search: the header, the action
// ticked, and the fields.
export function formSummary(it) {
  const a = it.actions;
  return [
    ...(it.lines || []).map((l) => l.s).filter((s) => s?.trim()),
    ...(a?.list?.[a.pick] ? [`[X] ${a.list[a.pick].s}`] : []),
    ...(it.fields || []).filter((f) => f.s || f.v).map((f) => `${f.s}: ${f.v || ''}`),
  ].join('\n');
}

// Natural size and what to draw, in the stamp's own points: u to the right, v negative downward
// (top-left at 0, 0).
export function formLayout(it) {
  const fam = it.font || 'helv';
  const main = formColor(it);
  const spacing = it.spacing || 1.2;
  const lines = (it.lines || []).filter((l) => l && (l.s ?? '') !== undefined);
  const acts = it.actions?.list?.length ? it.actions : null;
  const fields = it.fields || [];
  const bs = acts?.size || 8.5;
  const ffs = it.fieldSize || 8.5;
  const lw = (it.width ?? 1.5);
  // The text as outlines from the stamp fonts (stampfonts.js). Until a font is in, the PDF standard
  // font of the same widths stands in on screen (`pending`: its size isn't settled yet, and a PDF
  // waits for the fonts; `failed`: a font file couldn't be read, so no PDF is written with it).
  let pending = false;
  let failed = false;
  const missing = new Set();
  const shapes = (s, fs, b, i) => {
    const sh = textShapes(s, fs, fam, b, i);
    if (!sh) { pending = true; if (stampFontState(fam, b, i) === 'failed') failed = true; } else sh.missing.forEach((c) => missing.add(c));
    return sh;
  };
  const measure = (s, fs, b, i) => { const sh = shapes(s, fs, b, i); return sh ? sh.w : faceWidth(s, fs, fam, b, i); };
  // widths first
  const lineW = lines.map((l) => measure(l.s || '', l.size || 10, l.b, l.i));
  const cols = Math.max(1, Math.min(3, acts?.cols || 1));
  const rows = acts ? Math.ceil(acts.list.length / cols) : 0;
  // (an action's room is its bold width, the way it reads once ticked: ticking another doesn't move them)
  const actW = acts ? Math.max(...acts.list.map((x) => bs + 4 + Math.max(measure(x.s || '', bs, false, false), measure(x.s || '', bs, true, false)))) : 0;
  const actsW = acts ? cols * actW + (cols - 1) * 12 : 0;
  const labelW = fields.length ? Math.max(...fields.map((f) => measure(f.s ? `${f.s}:` : '', ffs, true, false))) : 0;
  const fieldsW = fields.length ? labelW + 5 + Math.max(60, ...fields.map((f) => measure(f.v || '', ffs, false, false))) : 0;
  const W = Math.max(it.minW || 0, ...lineW, actsW, fieldsW, 40) + 2 * PAD;
  const P = [];
  const text = (s, u, base, fs, b, i, color) => {
    const sh = shapes(s, fs, b, i);
    if (!sh) { P.push({ k: 'text', fs, color, bold: !!b, italic: !!i, font: fam, lines: [{ u, v: -base, s }] }); return; }
    const at = ([x, y]) => [u + x, y - base];
    if (sh.fill.length) P.push({ k: 'path', cmds: sh.fill.map(([c, ...pts]) => [c, ...pts.map(at)]), fill: color, fillOpacity: 1, glyphs: true });
    for (const m of sh.marks) P.push({ k: 'path', cmds: m.cmds.map(([c, ...pts]) => [c, ...pts.map(at)]), stroke: color, width: m.width, cap: 'round' });
  };
  const seg = (u1, y1, u2, y2, width, color, deco) => P.push({ k: 'path', cmds: [['M', [u1, -y1]], ['L', [u2, -y2]]], stroke: color, width, ...(deco ? { deco: true } : {}) });
  let y = PAD;
  lines.forEach((l, n) => {
    const fs = l.size || 10;
    const tw = lineW[n];
    const u = l.align === 'left' ? PAD : l.align === 'right' ? W - PAD - tw : (W - tw) / 2;
    const base = y + fs * 0.76;
    const color = l.color || main;
    if (l.s) text(l.s, u, base, fs, l.b, l.i, color);
    if (l.u && l.s) seg(u, base + fs * 0.13, u + tw, base + fs * 0.13, Math.max(0.4, fs * 0.06), color, true);
    y += fs * spacing;
  });
  if (lines.length && (acts || fields.length)) {
    const sep = it.sep || 'rule';
    if (sep === 'rule') { y += 2; seg(PAD, y, W - PAD, y, Math.max(0.5, lw * 0.6), main); y += 5; } else y += sep === 'gap' ? 6 : 1;
  }
  if (acts) {
    acts.list.forEach((x, n) => {
      const c = Math.floor(n / rows);
      const r = n % rows;
      const u = PAD + c * (actW + 12);
      const top = y + r * bs * 1.5;
      const box = [[u, -top], [u + bs, -top], [u + bs, -(top + bs)], [u, -(top + bs)]];
      P.push({ k: 'path', cmds: [['M', box[0]], ['L', box[1]], ['L', box[2]], ['L', box[3]], ['Z']], stroke: main, width: Math.max(0.5, bs * 0.08) });
      if (n === acts.pick) { // ticked: a cross in the box
        const q = bs * 0.2;
        seg(u + q, top + q, u + bs - q, top + bs - q, Math.max(0.8, bs * 0.14), main);
        seg(u + bs - q, top + q, u + q, top + bs - q, Math.max(0.8, bs * 0.14), main);
      }
      text(x.s || '', u + bs + 4, top + bs * 0.82, bs, n === acts.pick, false, main);
    });
    y += rows * bs * 1.5 - bs * 0.5 + (fields.length ? 6 : 0);
  }
  fields.forEach((f) => {
    const base = y + ffs * 0.8;
    if (f.s) text(`${f.s}:`, PAD, base, ffs, true, false, main);
    const u = PAD + labelW + 5;
    if (f.v) text(f.v, u + 1, base, ffs, false, false, main);
    seg(u, base + 2, W - PAD, base + 2, 0.5, main);
    y += ffs * 1.65;
  });
  const H = y + PAD - (fields.length ? ffs * 0.35 : 0);
  return { W, H, prims: P, main, pending, failed, missing };
}

// The frame, in the stamp's own points.
function framePath(W, H, kind) {
  if (kind === 'square') return [['M', [0, 0]], ['L', [W, 0]], ['L', [W, -H]], ['L', [0, -H]], ['Z']];
  const r = Math.min(H * 0.14, 7);
  return [
    ['M', [r, 0]], ['L', [W - r, 0]], ['C', [W - r + r * K, 0], [W, -r + r * K], [W, -r]],
    ['L', [W, -H + r]], ['C', [W, -H + r - r * K], [W - r + r * K, -H], [W - r, -H]],
    ['L', [r, -H]], ['C', [r - r * K, -H], [0, -H + r - r * K], [0, -H + r]],
    ['L', [0, -r]], ['C', [0, -r + r * K], [r - r * K, 0], [r, 0]], ['Z'],
  ];
}

// Drawn in a box w × h whose top-left is at frame matrix M (see stampFrame in shapes.js): scaled to
// fit, keeping its proportions, in the middle.
export function formStampPrims(it, M, w, h) {
  const L = formLayout(it);
  const k = Math.min(w / L.W, h / L.H) || 1;
  const ou = (w - L.W * k) / 2;
  const ov = -(h - L.H * k) / 2;
  // (to 1/100 pt: the letters' outlines are most of a stamp's PDF, and finer is invisible)
  const r2 = (n) => Math.round(n * 100) / 100;
  const at = (p) => applyM(M, [ou + p[0] * k, ov + p[1] * k]).map(r2);
  const op = it.opacity ?? 1;
  const fade = op < 1 ? { strokeOpacity: op } : {};
  const kind = it.frame || 'rounded';
  const outline = framePath(L.W, L.H, kind === 'none' ? 'square' : kind).map(([c, ...pts]) => [c, ...pts.map(at)]);
  const out = [{
    k: 'path', cmds: outline, hitFill: true,
    ...(kind !== 'none' ? { stroke: L.main, width: (it.width ?? 1.5) * k, ...fade } : {}),
    ...(it.fill ? { fill: it.fill, fillOpacity: (it.fillOpacity ?? 1) * op } : {}),
  }];
  for (const p of L.prims) {
    if (p.k === 'path') {
      out.push({ ...p, cmds: p.cmds.map(([c, ...pts]) => [c, ...pts.map(at)]), ...(p.width ? { width: p.width * k } : {}),
        ...(p.stroke ? fade : {}), ...(p.fill ? { fillOpacity: (p.fillOpacity ?? 1) * op } : {}) });
    }
    else out.push({ ...p, M, fs: p.fs * k, ...(op < 1 ? { opacity: op } : {}), lines: p.lines.map((l) => ({ ...l, u: ou + l.u * k, v: ov + l.v * k })) });
  }
  return out;
}

// The box a new stamp gets: its natural size, centred on (0, 0).
export function formNaturalRect(it) {
  const { W, H } = formLayout(it);
  return [-W / 2, -H / 2, W / 2, H / 2];
}
