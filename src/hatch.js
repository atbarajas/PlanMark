// Hatch patterns of your own, and Bluebeam Revu's (.bhx hatch sets and the hatches on its markups).
//
// A hatch pattern is one tile, repeated across the shape: lines and dots in a unit square (x right,
// y up, 0 to 1), as Revu describes its own hatches. The tile is `size` points across at 100%, and
// scaleX/scaleY stretch it (a tile scaleY times as tall as it is wide when scaleX is 1). Lines are
// lineWidth points wide; a small dot is lineWidth across, a large one twice that.
//
//   { id, name, size, scaleX, scaleY, lineWidth,
//     elements: [{ type: 'line', x1, y1, x2, y2 } | { type: 'dot', x, y, size: 'small' | 'large' }] }
//
// A markup with one carries fillPattern 'h:<id>' and a copy of the pattern (hatchSpec), so the file
// shows it on any computer, as a markup carries its line type.
//
// Saved, a hatched markup's appearance draws the hatch as lines (shapes.js expandHatches), which
// every PDF viewer shows; Bluebeam also gets its own hatch keys (/Pattern: the tile as a tiling
// pattern, /PatternName, /PatternColor), so the hatch stays when the markup is changed in Revu.
//
// The .bhx layout and Bluebeam's hatch keys follow redcolumn's hatch reader and writer
// (packages/markup/src/hatchSet.ts, bluebeamHatch.ts and revuWrite.ts), Copyright 2026 Colby
// Gallagher and the redcolumn contributors, Apache License 2.0 (https://github.com/ColbyGallagher/redcolumn).
// Written anew for PlanMark in plain JavaScript.

export const HATCH_GAP = 6; // the built-in hatches: points between lines

// A short fingerprint of some text (FNV-1a), for ids that differ when the pattern does.
const hash = (str) => { let h = 0x811c9dc5; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(36); };
const r6 = (n) => Math.round(n * 1e6) / 1e6;
const fin = (n, d = 0) => (Number.isFinite(+n) ? +n : d);

// ---------- what a pattern is ----------

// A pattern cleaned up (numbers, limits), or null when it draws nothing.
export function cleanSpec(s) {
  if (!s || typeof s !== 'object') return null;
  const elements = (Array.isArray(s.elements) ? s.elements : []).flatMap((e) => {
    if (e?.type === 'line') {
      const v = [e.x1, e.y1, e.x2, e.y2].map((n) => fin(n));
      return v.every((n) => Math.abs(n) <= 4) ? [{ type: 'line', x1: r6(v[0]), y1: r6(v[1]), x2: r6(v[2]), y2: r6(v[3]) }] : [];
    }
    if (e?.type === 'dot') {
      const x = fin(e.x); const y = fin(e.y);
      return Math.abs(x) <= 4 && Math.abs(y) <= 4 ? [{ type: 'dot', x: r6(x), y: r6(y), size: e.size === 'large' ? 'large' : 'small' }] : [];
    }
    return [];
  }).slice(0, 2000);
  if (!elements.length) return null;
  const clamp = (n, lo, hi, d) => Math.min(hi, Math.max(lo, fin(n, d) || d));
  return {
    ...(s.id ? { id: String(s.id) } : {}), name: String(s.name || 'Hatch').slice(0, 120),
    size: r6(clamp(s.size, 1, 288, 18)), scaleX: r6(clamp(s.scaleX, 0.05, 20, 1)), scaleY: r6(clamp(s.scaleY, 0.05, 20, 1)),
    lineWidth: r6(Math.min(36, Math.max(0.05, fin(s.lineWidth, 1)))), elements,
  };
}
// The pattern's look as text (its elements in any order), so the same pattern is found twice.
export function specKey(s) {
  const r = (n) => Math.round(n * 1e4) / 1e4;
  // (a line as far as it shows in its tile, either way round: a .bhx line run past the tile and the
  // same line read back from a PDF's tile, cut at its edge, are one hatch)
  const line = (e) => { const c = clipLine(e, [0, 0, 1, 1]); if (!c) return null; const a = [c.x1, c.y1].map(r); const b = [c.x2, c.y2].map(r); return `L${(a[0] < b[0] || (a[0] === b[0] && a[1] <= b[1]) ? [...a, ...b] : [...b, ...a])}`; };
  const els = s.elements.map((e) => (e.type === 'line' ? line(e) : `D${r(e.x)},${r(e.y)},${e.size}`)).filter(Boolean).sort();
  return [r(s.size * s.scaleX), r(s.size * s.scaleY), r(s.lineWidth), ...els].join('|'); // (the tile as drawn: 18 pt at half scale = 9 pt)
}
export const specId = (s) => `bb-${hash(specKey(s))}`;

// PlanMark's own hatches as tiles: each draws just what the built-in one does (lines 6 pt apart, half
// a point wide; dots 6 pt apart, 1.5 pt across), so Bluebeam can be given them as its hatches.
const LO = -0.05;
const HI = 1.05;
const D = HATCH_GAP * Math.SQRT2; // a 45° line once per tile of this size is 6 pt from the next
const lines = (...a) => a.map(([x1, y1, x2, y2]) => ({ type: 'line', x1, y1, x2, y2 }));
const UP = lines([LO, LO, HI, HI], [LO, 1 + LO, -LO, HI], [1 + LO, LO, HI, -LO]); // rising to the right
const DOWN = lines([LO, HI, HI, LO], [LO, -LO, -LO, LO], [1 + LO, HI, HI, 1 + LO]);
const H = lines([LO, 0.5, HI, 0.5]);
const V = lines([0.5, LO, 0.5, HI]);
const tile = (name, size, lineWidth, elements) => ({ name, size, scaleX: 1, scaleY: 1, lineWidth, elements });
export const BUILTIN_TILES = {
  diag: tile('Diagonal', D, 0.5, UP),
  bdiag: tile('Back diagonal', D, 0.5, DOWN),
  cross: tile('Crosshatch', D, 0.5, [...UP, ...DOWN]),
  horiz: tile('Horizontal', HATCH_GAP, 0.5, H),
  vert: tile('Vertical', HATCH_GAP, 0.5, V),
  grid: tile('Grid', HATCH_GAP, 0.5, [...H, ...V]),
  dots: tile('Dots', HATCH_GAP, 1.5, [{ type: 'dot', x: 0.5, y: 0.5, size: 'small' }]),
};

// ---------- drawing it in a shape ----------

// Even-odd inside test.
function inside(rings, x, y) {
  let c = false;
  for (const r of rings) {
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [xi, yi] = r[i]; const [xj, yj] = r[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
    }
  }
  return c;
}
// The parts of the segment a-b inside the rings: [[p, q]…].
function clipSegment(rings, a, b) {
  const dx = b[0] - a[0]; const dy = b[1] - a[1];
  const ts = [0, 1];
  for (const r of rings) {
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const p = r[j]; const q = r[i];
      const ex = q[0] - p[0]; const ey = q[1] - p[1];
      const den = dx * ey - dy * ex;
      if (Math.abs(den) < 1e-12) continue;
      const t = ((p[0] - a[0]) * ey - (p[1] - a[1]) * ex) / den;
      const u = ((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / den;
      if (t > 0 && t < 1 && u >= 0 && u <= 1) ts.push(t);
    }
  }
  ts.sort((x, y) => x - y);
  const out = [];
  for (let k = 0; k + 1 < ts.length; k++) {
    const t0 = ts[k]; const t1 = ts[k + 1];
    if (t1 - t0 < 1e-9) continue;
    const m = (t0 + t1) / 2;
    if (!inside(rings, a[0] + dx * m, a[1] + dy * m)) continue;
    const last = out[out.length - 1];
    if (last && Math.abs(last.t1 - t0) < 1e-9) last.t1 = t1; else out.push({ t0, t1 });
  }
  return out.map(({ t0, t1 }) => [[a[0] + dx * t0, a[1] + dy * t0], [a[0] + dx * t1, a[1] + dy * t1]]);
}

const MAX_PIECES = 40000; // past this many, the tile is drawn bigger so a huge area stays quick

// The pattern across the shape (rings in PDF points), level as the page is shown (rot: the page's
// turn, as shapes.js gives it), at `scale` times its size. Tiles sit on one grid across the page, so
// neighbouring shapes line up. Returns { lines: [[a, b]…], dots: [[p, big]…], lineWidth, dotWidth }.
export function hatchPieces(rings, spec, rot = 0, scale = 1) {
  const s = cleanSpec(spec);
  const out = { lines: [], dots: [], lineWidth: 0, dotWidth: 0 };
  if (!s || !rings.length) return out;
  const t = (-rot * Math.PI) / 180; // seen → PDF space (as hatchSegments in shapes.js turns lines)
  const c = Math.cos(t); const sn = Math.sin(t);
  const back = ([u, v]) => [u * c - v * sn, u * sn + v * c];
  const to = ([x, y]) => [x * c + y * sn, -x * sn + y * c];
  const R = rings.map((r) => r.map(to));
  const xs = R.flat().map((p) => p[0]); const ys = R.flat().map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  let k = Math.max(0.05, scale);
  let W = s.size * s.scaleX * k; let Hh = s.size * s.scaleY * k;
  const per = s.elements.length;
  const cells = () => (Math.floor(x1 / W) - Math.floor(x0 / W) + 2) * (Math.floor(y1 / Hh) - Math.floor(y0 / Hh) + 2);
  while (cells() * per > MAX_PIECES) { k *= 1.5; W *= 1.5; Hh *= 1.5; }
  out.lineWidth = s.lineWidth * k;
  out.dotWidth = s.lineWidth * k;
  const ls = s.elements.filter((e) => e.type === 'line');
  const ds = s.elements.filter((e) => e.type === 'dot');
  // Each tile's lines, gathered by the straight line they lie on and joined where they meet or
  // overlap, give or take a rounding (a tile's lines may run a little past its edges): drawn
  // once, so a see-through hatch has no darker spots where tiles meet.
  const runs = new Map(); // line key -> { d: direction, n: normal offset, iv: [[from, to]…] }
  const seenDots = new Set();
  for (let i = Math.floor(x0 / W) - 1; i <= Math.floor(x1 / W); i++) {
    for (let j = Math.floor(y0 / Hh) - 1; j <= Math.floor(y1 / Hh); j++) {
      const ox = i * W; const oy = j * Hh;
      for (const e of ls) {
        const a = [ox + e.x1 * W, oy + e.y1 * Hh]; const b = [ox + e.x2 * W, oy + e.y2 * Hh];
        if (Math.max(a[0], b[0]) < x0 || Math.min(a[0], b[0]) > x1 || Math.max(a[1], b[1]) < y0 || Math.min(a[1], b[1]) > y1) continue;
        let dx = b[0] - a[0]; let dy = b[1] - a[1];
        const len = Math.hypot(dx, dy);
        if (len < 1e-9) continue;
        dx /= len; dy /= len;
        if (dx < -1e-9 || (Math.abs(dx) <= 1e-9 && dy < 0)) { dx = -dx; dy = -dy; } // (one direction per line)
        const nOff = -dy * a[0] + dx * a[1];
        const key = `${Math.round(Math.atan2(dy, dx) * 1e5)}|${Math.round(nOff * 1e3)}`;
        const t0 = dx * a[0] + dy * a[1]; const t1 = dx * b[0] + dy * b[1];
        let r = runs.get(key);
        if (!r) runs.set(key, (r = { d: [dx, dy], n: nOff, iv: [] }));
        r.iv.push([Math.min(t0, t1), Math.max(t0, t1)]);
      }
      for (const e of ds) {
        const p = [ox + e.x * W, oy + e.y * Hh];
        if (p[0] < x0 || p[0] > x1 || p[1] < y0 || p[1] > y1) continue;
        const key = p.map((n) => Math.round(n * 100)).join(',');
        if (seenDots.has(key) || !inside(R, p[0], p[1])) continue;
        seenDots.add(key);
        out.dots.push([back(p), e.size === 'large']);
      }
    }
  }
  for (const { d: [dx, dy], n, iv } of runs.values()) {
    iv.sort((u, v) => u[0] - v[0]);
    const joined = [];
    for (const v of iv) { const last = joined[joined.length - 1]; if (last && v[0] <= last[1] + 1e-3) last[1] = Math.max(last[1], v[1]); else joined.push([...v]); }
    const at = (t) => [dx * t - dy * n, dy * t + dx * n];
    for (const [t0, t1] of joined) for (const [p, q] of clipSegment(R, at(t0), at(t1))) out.lines.push([back(p), back(q)]);
  }
  return out;
}

// ---------- Bluebeam's hatch on a markup (/Pattern) ----------

const fmt = (n) => { const v = Math.round(n * 1e4) / 1e4; return Object.is(v, -0) ? '0' : String(v); };

// The tile as a coloured tiling pattern, as Bluebeam keeps a hatched markup's (its /Pattern), in PDF
// space: { dict, content } (dict: the stream's keys; content: its operators). color: [r, g, b], 0-1.
export function tilePattern(spec, color, rot = 0) {
  const s = cleanSpec(spec);
  if (!s) return null;
  const W = s.size * s.scaleX; const Hh = s.size * s.scaleY;
  const rgb = color.map(fmt).join(' ');
  const ops = [`0 0 ${fmt(W)} ${fmt(Hh)} re W n`, `${fmt(s.lineWidth)} w`, '0 J 0 j', `${rgb} RG`, `${rgb} rg`];
  const ls = s.elements.filter((e) => e.type === 'line');
  if (ls.length) {
    for (const e of ls) ops.push(`${fmt(e.x1 * W)} ${fmt(e.y1 * Hh)} m ${fmt(e.x2 * W)} ${fmt(e.y2 * Hh)} l`);
    ops.push('S');
  }
  // (PDF has no circle: a dot is four curves; one drawn on the tile's edge is drawn on the other edges too)
  const dots = [];
  for (const e of s.elements.filter((x) => x.type === 'dot')) {
    const r = (e.size === 'large' ? s.lineWidth : s.lineWidth / 2);
    for (const dx of [0, -1, 1]) for (const dy of [0, -1, 1]) {
      const x = (e.x + dx) * W; const y = (e.y + dy) * Hh;
      if ((dx || dy) && (x + r < 0 || x - r > W || y + r < 0 || y - r > Hh)) continue;
      const q = r * 0.5522847498;
      dots.push(`${fmt(x + r)} ${fmt(y)} m ${fmt(x + r)} ${fmt(y + q)} ${fmt(x + q)} ${fmt(y + r)} ${fmt(x)} ${fmt(y + r)} c ${fmt(x - q)} ${fmt(y + r)} ${fmt(x - r)} ${fmt(y + q)} ${fmt(x - r)} ${fmt(y)} c ${fmt(x - r)} ${fmt(y - q)} ${fmt(x - q)} ${fmt(y - r)} ${fmt(x)} ${fmt(y - r)} c ${fmt(x + q)} ${fmt(y - r)} ${fmt(x + r)} ${fmt(y - q)} ${fmt(x + r)} ${fmt(y)} c`);
    }
  }
  if (dots.length) ops.push(...dots, 'f');
  const t = (-rot * Math.PI) / 180; // level as the page is shown, as PlanMark draws it
  const turned = Math.abs(t) > 1e-9;
  return {
    dict: { Type: 'Pattern', PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, r6(W), r6(Hh)], XStep: r6(W), YStep: r6(Hh), Resources: {},
      ...(turned ? { Matrix: [Math.cos(t), Math.sin(t), -Math.sin(t), Math.cos(t), 0, 0].map(r6) } : {}) },
    content: ops.join('\n'),
  };
}

// A tiling pattern's tile read back as a pattern (Bluebeam's /Pattern on its markups), or null when
// it draws anything but lines and round dots. nums(key): the stream's numbers for that key ([] if
// none); content: its operators. rot: the page's turn, so the tile comes out as it's seen.
export function specFromTile(nums, content, rot = 0, name = 'Bluebeam hatch') {
  if (nums('PatternType')[0] !== 1 || String(content).length > 400000) return null;
  const parsed = parseTile(String(content));
  const W0 = Math.abs(nums('XStep')[0] || 0); const H0 = Math.abs(nums('YStep')[0] || 0);
  if (!parsed || !(W0 > 0 && H0 > 0)) return null;
  const box = nums('BBox');
  const bx = Math.min(box[0] ?? 0, box[2] ?? 0); const by = Math.min(box[1] ?? 0, box[3] ?? 0);
  const m = nums('Matrix').length === 6 ? nums('Matrix') : [1, 0, 0, 1, 0, 0];
  // pattern space → seen: the pattern's matrix, then the page's turn
  const t = (rot * Math.PI) / 180;
  const c = Math.cos(t); const sn = Math.sin(t);
  const lin = (x, y) => { const u = m[0] * x + m[2] * y; const v = m[1] * x + m[3] * y; return [u * c - v * sn, u * sn + v * c]; };
  const ex = lin(1, 0); const ey = lin(0, 1);
  const upright = (v) => Math.min(Math.abs(v[0]), Math.abs(v[1])) < 1e-6 * Math.max(Math.abs(v[0]), Math.abs(v[1]));
  if (!upright(ex) || !upright(ey)) return null; // (a tile turned at an angle isn't a tile as Revu describes one)
  const corners = [[0, 0], [W0, 0], [0, H0], [W0, H0]].map(([x, y]) => lin(x, y));
  const cx = Math.min(...corners.map((p) => p[0])); const cy = Math.min(...corners.map((p) => p[1]));
  const W = Math.max(...corners.map((p) => p[0])) - cx; const Hh = Math.max(...corners.map((p) => p[1])) - cy;
  if (!(W > 0.5 && Hh > 0.5)) return null;
  const k = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1;
  const unit = ([x, y]) => { const p = lin(x - bx, y - by); return [r6((p[0] - cx) / W), r6((p[1] - cy) / Hh)]; };
  const lw = parsed.lineWidth * k;
  // (a tile draws only inside its box: lines that run past it, as Revu's own Brick does, are cut there)
  const ub = box.length === 4 ? [[box[0], box[1]], [box[2], box[1]], [box[0], box[3]], [box[2], box[3]]].map(unit) : null;
  const cut = ub && [Math.min(...ub.map((q) => q[0])), Math.min(...ub.map((q) => q[1])), Math.max(...ub.map((q) => q[0])), Math.max(...ub.map((q) => q[1]))];
  const elements = [
    ...parsed.lines.map(([p, q]) => { const [x1, y1] = unit(p); const [x2, y2] = unit(q); return clipLine({ type: 'line', x1, y1, x2, y2 }, cut); }).filter(Boolean),
    ...parsed.dots.map((d) => { const [x, y] = unit(d.at); return { type: 'dot', x, y, size: d.r * k > lw * 0.75 ? 'large' : 'small' }; }),
  ].filter((e) => (e.type === 'line' ? [e.x1, e.y1, e.x2, e.y2] : [e.x, e.y]).every((n) => n >= -1.5 && n <= 2.5));
  // (dots drawn again past the tile's edges are the same dots: kept once)
  const dk = new Set();
  const els = elements.filter((e) => {
    if (e.type !== 'dot') return true;
    const key = `${(((Math.round(e.x * 1e4) % 1e4) + 1e4) % 1e4)},${(((Math.round(e.y * 1e4) % 1e4) + 1e4) % 1e4)},${e.size}`;
    if (dk.has(key)) return false;
    dk.add(key);
    return true;
  });
  return cleanSpec({ name, size: W, scaleX: 1, scaleY: Hh / W, lineWidth: lw, elements: els });
}

// A hatch with its lines cut to its tile (as a tile read back from a PDF is): for comparing.
export const clipSpec = (s) => s && { ...s, elements: s.elements.map((e) => (e.type === 'line' ? clipLine(e, [0, 0, 1, 1]) : e)).filter(Boolean) };

// A tile line cut to the box [x0, y0, x1, y1] (none: as it is), or null when none of it is inside.
function clipLine(e, b) {
  if (!b) return e;
  const dx = e.x2 - e.x1; const dy = e.y2 - e.y1;
  let t0 = 0; let t1 = 1;
  for (const [pp, q] of [[-dx, e.x1 - b[0]], [dx, b[2] - e.x1], [-dy, e.y1 - b[1]], [dy, b[3] - e.y1]]) {
    if (Math.abs(pp) < 1e-12) { if (q < -1e-9) return null; continue; }
    const r = q / pp;
    if (pp < 0) t0 = Math.max(t0, r); else t1 = Math.min(t1, r);
  }
  if (t1 - t0 < 1e-6) return null;
  const out = { type: 'line', x1: r6(e.x1 + t0 * dx), y1: r6(e.y1 + t0 * dy), x2: r6(e.x1 + t1 * dx), y2: r6(e.y1 + t1 * dy) };
  return Math.hypot(out.x2 - out.x1, out.y2 - out.y1) < 1e-3 ? null : out; // (a sliver left by rounding: none)
}

// The lines and dots a tile's content draws, or null when it draws anything else.
const IGNORED = new Set(['J', 'j', 'M', 'd', 'i', 'ri', 'gs', 'RG', 'rg', 'G', 'g', 'K', 'k', 'CS', 'cs', 'SC', 'sc', 'SCN', 'scn', 'W', 'W*', 'q', 'Q', 'cm']);
function parseTile(content) {
  const out = [];
  const dots = [];
  let lineWidth = null;
  let width = 1;
  let round = false; // (round line ends: a line as good as no length is a dot, as Revu's dots are)
  let args = [];
  let path = [];
  let at = [0, 0];
  const cur = () => path[path.length - 1] || (path.push({ pts: [at], curved: false }), path[0]);
  const close = (s) => { const a = s.pts[0]; const b = s.pts[s.pts.length - 1]; if (a[0] !== b[0] || a[1] !== b[1]) s.pts.push(a); };
  const stroke = () => { lineWidth ??= width; for (const s of path) for (let i = 1; i < s.pts.length; i++) {
    const [a, b] = [s.pts[i - 1], s.pts[i]];
    if (round && Math.hypot(b[0] - a[0], b[1] - a[1]) < width * 0.05) dots.push({ at: a, r: width / 2 }); else out.push([a, b]);
  } };
  const fill = () => { // only round dots are filled in a hatch
    for (const s of path) {
      const xs = s.pts.map((p) => p[0]); const ys = s.pts.map((p) => p[1]);
      const w = Math.max(...xs) - Math.min(...xs); const h = Math.max(...ys) - Math.min(...ys);
      if (!s.curved || !(w > 0) || Math.abs(w - h) > w * 0.05) return false;
      dots.push({ at: [(Math.max(...xs) + Math.min(...xs)) / 2, (Math.max(...ys) + Math.min(...ys)) / 2], r: w / 2 });
    }
    return true;
  };
  for (const tok of content.replace(/%[^\r\n]*/g, ' ').split(/[\s\[\]]+/)) {
    if (!tok || tok.startsWith('/')) continue;
    const n = Number(tok);
    if (Number.isFinite(n)) { args.push(n); continue; }
    const v = args;
    args = [];
    if (tok === 'w') width = v[0] ?? width;
    else if (tok === 'J') round = v[0] === 1;
    else if (tok === 'm') { at = [v[0], v[1]]; path.push({ pts: [at], curved: false }); }
    else if (tok === 'l') { const s = cur(); at = [v[0], v[1]]; s.pts.push(at); }
    else if (tok === 'c' || tok === 'v' || tok === 'y') {
      const s = cur();
      const p0 = at;
      const p3 = [v[v.length - 2], v[v.length - 1]];
      const p1 = tok === 'v' ? p0 : [v[0], v[1]];
      const p2 = tok === 'c' ? [v[2], v[3]] : tok === 'v' ? [v[0], v[1]] : p3;
      for (let q = 1; q <= 8; q++) {
        const t = q / 8; const u = 1 - t;
        s.pts.push([0, 1].map((i) => u * u * u * p0[i] + 3 * u * u * t * p1[i] + 3 * u * t * t * p2[i] + t * t * t * p3[i]));
      }
      s.curved = true;
      at = p3;
    } else if (tok === 'h') { if (path.length) close(cur()); }
    else if (tok === 're') {
      const [x, y, w, h] = v;
      path.push({ pts: [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]], curved: false });
    } else if (['S', 's', 'f', 'F', 'f*', 'B', 'B*', 'b', 'b*', 'n'].includes(tok)) {
      if (tok === 's' || tok === 'b' || tok === 'b*') path.forEach(close);
      if (tok === 'S' || tok === 's') stroke();
      else if (tok !== 'n' && !fill()) return null;
      path = [];
    } else if (!IGNORED.has(tok)) return null;
    if (out.length + dots.length > 2000) return null;
  }
  if (!out.length && !dots.length) return null;
  return { lineWidth: lineWidth ?? dots[0].r * 2, lines: out, dots };
}

// ---------- .bhx hatch sets ----------

// Revu's tile sizes (a set's <Size>), as points across.
const TILE_POINTS = { quarterinch: 18, halfinch: 36, oneinch: 72, inch: 72, centimeter: 72 / 2.54, millimeter: 72 / 25.4 };
const TILE_NAMES = [[18, 'QuarterInch'], [36, 'HalfInch'], [72, 'OneInch'], [72 / 2.54, 'Centimeter'], [72 / 25.4, 'Millimeter']];

// A .bhx file's hatches, as your hatch patterns: { title, hatches, skipped: [{ name, why }] }.
// unpackTitle: reads a <Title> Revu stored compressed (btx.js's plainText).
export async function parseBhx(xml, fallbackTitle = 'Revu hatches', unpackTitle = async (s) => s) {
  const doc = new DOMParser().parseFromString(String(xml).replace(/^﻿/, ''), 'application/xml');
  const root = doc.documentElement;
  if (!root || doc.querySelector('parsererror') || root.tagName !== 'BluebeamRevuHatchSet') throw new Error('This isn\'t a Bluebeam hatch set (.bhx).');
  const kids = (e, tag) => [...(e?.children || [])].filter((c) => c.tagName === tag);
  const field = (e, tag) => kids(e, tag)[0]?.textContent.trim();
  const title = (await unpackTitle(field(root, 'Title') || '')) || fallbackTitle;
  const hatches = [];
  const skipped = [];
  for (const h of kids(root, 'Hatch')) {
    const name = (h.getAttribute('Name') || '').trim();
    if (!name) { skipped.push({ name: '(no name)', why: 'it has no name' }); continue; }
    const bad = new Set();
    const elements = kids(h, 'Element').flatMap((e) => {
      const ty = e.getAttribute('Type');
      const n = (k) => fin(e.getAttribute(k));
      if (ty === 'Line') return [{ type: 'line', x1: n('X1'), y1: n('Y1'), x2: n('X2'), y2: n('Y2') }];
      if (ty === 'Dot') return [{ type: 'dot', x: n('X'), y: n('Y'), size: /^large$/i.test(e.getAttribute('Size') || '') ? 'large' : 'small' }];
      bad.add(ty || 'unknown');
      return [];
    });
    const sizeName = (field(h, 'Size') || '').toLowerCase();
    const spec = cleanSpec({ name, size: TILE_POINTS[sizeName] ?? 18, scaleX: fin(field(h, 'ScaleX'), 1), scaleY: fin(field(h, 'ScaleY'), 1), lineWidth: fin(field(h, 'LineWidth'), 1), elements });
    if (!spec) { skipped.push({ name, why: 'nothing in it can be drawn' }); continue; }
    if (bad.size) skipped.push({ name, why: `drawn without its ${[...bad].join(', ')} pieces`, partial: true });
    if (sizeName && TILE_POINTS[sizeName] === undefined) skipped.push({ name, why: `its size "${field(h, 'Size')}" isn't one PlanMark knows, so it's a quarter inch`, partial: true });
    hatches.push({ ...spec, id: specId(spec) });
  }
  return { title, hatches, skipped };
}

// Hatch patterns as a .bhx file, laid out as Revu writes one (byte order mark, CRLF, the title as hex
// of zlib-compressed text: packTitle). Revu sizes its tiles by name only: a pattern of another size
// is written at the nearest, with its ScaleX/ScaleY making up the difference.
export async function writeBhx(title, hatches, packTitle = async (s) => s) {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const num = (n) => { const v = Math.round(n * 1e6) / 1e6; return Object.is(v, -0) ? '0' : String(v); };
  const out = ['<?xml version="1.0" encoding="utf-8"?>', '<BluebeamRevuHatchSet Version="1">', `  <Title>${await packTitle(title)}</Title>`];
  for (const h of hatches) {
    const s = cleanSpec(h);
    if (!s) continue;
    const [pt, label] = TILE_NAMES.reduce((a, b) => (Math.abs(b[0] - s.size) < Math.abs(a[0] - s.size) ? b : a));
    const k = s.size / pt;
    out.push(`  <Hatch Name="${esc(s.name)}">`, `    <ScaleX>${num(s.scaleX * k)}</ScaleX>`, `    <ScaleY>${num(s.scaleY * k)}</ScaleY>`,
      `    <Size>${label}</Size>`, `    <LineWidth>${num(s.lineWidth)}</LineWidth>`,
      ...s.elements.map((e) => (e.type === 'line'
        ? `    <Element Type="Line" X1="${num(e.x1)}" Y1="${num(e.y1)}" X2="${num(e.x2)}" Y2="${num(e.y2)}" />`
        : `    <Element Type="Dot" X="${num(e.x)}" Y="${num(e.y)}" Size="${e.size === 'large' ? 'Large' : 'Small'}" />`)),
      '  </Hatch>');
  }
  out.push('</BluebeamRevuHatchSet>');
  return `﻿${out.join('\r\n')}\r\n`;
}
