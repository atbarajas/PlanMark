// Fill area and hatch takeoff: the closed outline around a point, or the areas a hatch covers, from
// the drawing's own linework (vectors.js).
//
// How: the linework near the point is drawn on a fine grid, the grid is flood filled from the point,
// and the edge of what filled is traced. That outline is then put back onto the drawing's real lines
// (corners onto their crossings, sides onto the lines, curves followed along their arcs), so the
// area is measured to the lines' centers, as a takeoff by hand would be, not to the grid.
//
// Hatching inside an area would stop the fill at every hatch line, so hatch patterns (many short
// parallel lines of one style) are left out of the boundaries. The hatch takeoff does the opposite:
// it finds where a hatch pattern is drawn, and outlines each patch.
import { SnapIndex } from './snap.js';
import { vectorKind, vectorInBox, simplify, nearestVector, pointInPoly } from './vectors.js';

const MAX_PX = 3200;           // grid size cap per side
const styleKey = (e) => `${e.layer || ''}|${e.stroke || ''}|${(e.width || 0).toFixed(2)}`;
const angleOf = (e) => { const [a, b] = [e.pts[0], e.pts[e.pts.length - 1]]; return ((Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI + 180) % 180; };

// ---------- hatch patterns ----------
// The hatch patterns among some linework: groups of one style (layer, color, width) that are mostly
// short straight lines running in one or two directions. Returns Map(styleKey -> { angles, spacing }).
export function hatchStyles(els) {
  const groups = new Map();
  for (const e of els) {
    if (!e.stroke) continue;
    const k = styleKey(e);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(e);
  }
  const out = new Map();
  for (const [k, g] of groups) {
    if (g.length < 12) continue;
    const lines = g.filter((e) => e.pts.length === 2 && !e.closed);
    if (lines.length < 0.85 * g.length) continue;
    const bins = new Map();
    for (const e of lines) { const b = Math.round(angleOf(e) / 2) % 90; bins.set(b, (bins.get(b) || 0) + 1); }
    const top = [...bins.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2);
    if (top.reduce((s, [, n]) => s + n, 0) < 0.8 * lines.length) continue;
    const angles = top.filter(([, n]) => n >= 0.15 * lines.length).map(([b]) => b * 2);
    // Spacing: the distance between neighbouring parallel lines. A hatch is many lines side by side;
    // a dashed outline that CAD exported as short pieces is a few lines with many pieces on each
    // (pieces in line with each other), so it isn't one.
    let spacing = Infinity;
    let rows = 0; let pieces = 0;
    for (const ang of angles) {
      const t = (ang * Math.PI) / 180;
      const nrm = [-Math.sin(t), Math.cos(t)];
      const offs = lines.filter((e) => Math.abs(((((angleOf(e) - ang + 90) % 180) + 180) % 180) - 90) < 2)
        .map((e) => { const m = [(e.pts[0][0] + e.pts[1][0]) / 2, (e.pts[0][1] + e.pts[1][1]) / 2]; return m[0] * nrm[0] + m[1] * nrm[1]; })
        .sort((a, b) => a - b);
      const gaps = [];
      let distinct = offs.length ? 1 : 0;
      for (let i = 1; i < offs.length; i++) { const d = offs[i] - offs[i - 1]; if (d > 0.05) { gaps.push(d); distinct++; } }
      rows += distinct; pieces += offs.length;
      gaps.sort((a, b) => a - b);
      if (gaps.length) spacing = Math.min(spacing, gaps[Math.floor(gaps.length / 2)]);
    }
    if (!Number.isFinite(spacing) || rows < 6 || rows < 0.4 * pieces) continue;
    out.set(k, { angles, spacing, count: g.length });
  }
  return out;
}

// ---------- the grid ----------
function makeGrid(box, res) {
  const W = Math.max(8, Math.ceil((box[2] - box[0]) * res));
  const H = Math.max(8, Math.ceil((box[3] - box[1]) * res));
  return { box, res, W, H, toPx: (p) => [(p[0] - box[0]) * res, (box[3] - p[1]) * res], toPt: (x, y) => [box[0] + x / res, box[3] - y / res] };
}
function canvas2d(W, H) {
  const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(W, H) : Object.assign(document.createElement('canvas'), { width: W, height: H });
  return { c, g: c.getContext('2d', { willReadFrequently: true }) };
}
// The linework drawn on the grid as walls (1), each line as wide as it is plus `grow` pt.
function drawWalls(grid, els, grow) {
  const { c, g } = canvas2d(grid.W, grid.H);
  g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = '#000';
  for (const e of els) {
    g.lineWidth = Math.max(1.2, ((e.width || 0) + grow) * grid.res);
    g.beginPath();
    e.pts.forEach((p, i) => { const q = grid.toPx(p); if (i) g.lineTo(q[0], q[1]); else g.moveTo(q[0], q[1]); });
    if (e.closed) g.closePath();
    g.stroke();
  }
  const d = g.getImageData(0, 0, grid.W, grid.H).data;
  const wall = new Uint8Array(grid.W * grid.H);
  for (let i = 0; i < wall.length; i++) wall[i] = d[i * 4 + 3] > 24 ? 1 : 0;
  if (c.width) { c.width = 1; c.height = 1; }
  return wall;
}
// Flood fill (4-connected) from pixel (x, y) through non-walls. Returns the filled mask and whether it
// reached the grid's edge.
function flood(wall, W, H, x, y) {
  const fill = new Uint8Array(W * H);
  if (wall[y * W + x]) return null;
  const st = [x, y];
  let edge = false;
  while (st.length) {
    const yy = st.pop(); let xx = st.pop();
    let i = yy * W + xx;
    if (fill[i] || wall[i]) continue;
    while (xx > 0 && !wall[i - 1] && !fill[i - 1]) { xx--; i--; }
    let up = false; let dn = false;
    for (; xx < W && !wall[i] && !fill[i]; xx++, i++) {
      fill[i] = 1;
      if (xx === 0 || xx === W - 1 || yy === 0 || yy === H - 1) edge = true;
      if (yy > 0) { const a = !wall[i - W] && !fill[i - W]; if (a && !up) st.push(xx, yy - 1); up = a; }
      if (yy < H - 1) { const b = !wall[i + W] && !fill[i + W]; if (b && !dn) st.push(xx, yy + 1); dn = b; }
    }
  }
  return { fill, edge };
}
// The outline loops of a mask: pixel-edge loops in grid corners, [[x, y], …] each.
function traceLoops(mask, W, H) {
  const out = new Map(); // corner -> next corners
  const K = (x, y) => y * (W + 1) + x;
  const add = (x0, y0, x1, y1) => { const k = K(x0, y0); const v = out.get(k); if (v) v.push(K(x1, y1)); else out.set(k, [K(x1, y1)]); };
  const at = (x, y) => x >= 0 && y >= 0 && x < W && y < H && mask[y * W + x];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (!mask[y * W + x]) continue;
      if (!at(x, y - 1)) add(x, y, x + 1, y);
      if (!at(x + 1, y)) add(x + 1, y, x + 1, y + 1);
      if (!at(x, y + 1)) add(x + 1, y + 1, x, y + 1);
      if (!at(x - 1, y)) add(x, y + 1, x, y);
    }
  }
  // At a corner where two filled pixels touch only diagonally, two edges leave the same point: take
  // the right turn (towards the region the loop is going round), so each region and each hole is its
  // own loop and an island touching the edge at a corner still comes out as a hole.
  const loops = [];
  const pick = (nexts, dx, dy) => {
    if (nexts.length === 1 || (dx === 0 && dy === 0)) return nexts.pop();
    let best = 0; let bs = -9;
    nexts.forEach((n, i) => {
      const x = n % (W + 1) - cx; const y = Math.floor(n / (W + 1)) - cy;
      const sc = x === -dy && y === dx ? 2 : x === dx && y === dy ? 1 : 0; // right, straight, left (y down)
      if (sc > bs) { bs = sc; best = i; }
    });
    return nexts.splice(best, 1)[0];
  };
  let cx = 0; let cy = 0;
  for (const [start, nexts] of out) {
    while (nexts.length) {
      const loop = [];
      let k = start;
      let dx = 0; let dy = 0;
      let guard = 0;
      do {
        cx = k % (W + 1); cy = Math.floor(k / (W + 1));
        loop.push([cx, cy]);
        const n = out.get(k);
        if (!n?.length) break;
        const nk = pick(n, dx, dy);
        dx = nk % (W + 1) - cx; dy = Math.floor(nk / (W + 1)) - cy;
        k = nk;
      } while (k !== start && guard++ < 1e7);
      if (loop.length >= 4) loops.push(loop);
    }
  }
  return loops;
}
const ringArea = (P) => { let a = 0; for (let i = 0; i < P.length; i++) { const p = P[i]; const q = P[(i + 1) % P.length]; a += p[0] * q[1] - q[0] * p[1]; } return a / 2; };
function simplifyRing(P, tol) {
  if (P.length < 8) return P;
  // split at the point farthest from the first, simplify the two halves
  let far = 0; let fd = -1;
  for (let i = 1; i < P.length; i++) { const d = Math.hypot(P[i][0] - P[0][0], P[i][1] - P[0][1]); if (d > fd) { fd = d; far = i; } }
  const a = simplify(P.slice(0, far + 1), tol);
  const b = simplify([...P.slice(far), P[0]], tol);
  return [...a.slice(0, -1), ...b.slice(0, -1)];
}

// ---------- putting the outline back onto the drawing's lines ----------
// edge: how far the traced edge sits from the line it stops at (half the line width and gap, pt);
// px: one grid cell, pt. Corners go onto a line crossing (or end) only when it is about where the
// traced corner is, so a crossing on a neighbouring parallel line isn't taken; other points go onto
// the nearest line.
function snapRing(ring, els, edge, px, gap = 0) {
  // How far a point may move depends on the line it sits against (half its width plus any gap
  // bridged), not on the thickest line nearby: a heavy border mustn't let a thin curb line's corners
  // jump to the next line over.
  const reach = edge * 1.6 + 2.5 * px; // the most anything can be from its line
  // The lines whose (wide) edge the point sits against: at a corner where a thin line meets a thick
  // one, the thick one counts too, so the corner can reach their crossing.
  const tolsAt = (p) => {
    let line = 0; let corner = 0; let nearest = Infinity;
    for (const e of els) {
      const n = nearestVector([e], p, reach);
      if (!n) continue;
      const half = ((e.width || 0) + gap) / 2;
      if (n.d < nearest) { nearest = n.d; line = half; }
      if (n.d <= half + 2.5 * px) corner = Math.max(corner, half);
    }
    const c = Math.max(corner, line);
    return { tol: line * 1.6 + 2.5 * px, cornerTol: c * 1.5 + 1.5 * px }; // a corner sits about √2 × the thicker half-width from the crossing
  };
  const ix = new SnapIndex();
  for (const e of els) {
    const P = e.pts;
    const plain = !e.arcs.length && !e.curved;
    const m = e.closed ? P.length : P.length - 1;
    for (let i = 0; i < m; i++) {
      const a = P[i]; const b = P[(i + 1) % P.length];
      const f = plain || i === 0 ? 1 : 0;
      ix.add(a[0], a[1], b[0], b[1], f | (plain || i === m - 1 ? 2 : 0) | (plain ? 0 : 4));
    }
  }
  const offCorner = new Set(['Midpoint', 'Center', 'Quadrant', 'Tangent', 'Perpendicular', 'On line']);
  const offLine = new Set(['Midpoint', 'Center', 'Quadrant', 'Tangent', 'Perpendicular', 'Endpoint', 'Intersection']);
  const snapped = ring.map((p) => {
    const { tol, cornerTol } = tolsAt(p);
    const c = ix.query(p, cornerTol, [], offCorner);
    if (c) return c.pt;
    const l = ix.query(p, tol, [], offLine);
    return l ? l.pt : p;
  });
  // Follow curves: between two points on the same curved line, its own points; between points on two
  // curved lines that meet end to end (CAD writes each arc as its own path), along the first to where
  // they meet, then along the second.
  const out = [];
  const curved = els.filter((e) => e.arcs.length || e.curved);
  // The points of e between two places on it (nearestVector results), the short way round.
  const between = (e, na, nb) => {
    const P = e.pts; const n = P.length; const ia = na.i; const ib = nb.i;
    if (ia === ib) return [];
    let fwd = ib - ia; let back = ia - ib;
    if (e.closed) { fwd = (fwd + n) % n; back = (back + n) % n; }
    const add = [];
    if (fwd > 0 && (fwd <= back || back <= 0)) for (let t = 1; t <= fwd && add.length < 2e5; t++) add.push(P[(ia + t) % n]);
    else if (back > 0) for (let t = 0; t < back && add.length < 2e5; t++) add.push(P[(ia - t + n) % n]);
    return add;
  };
  const near = (e, p) => nearestVector([e], p, 0.05);
  for (let k = 0; k < snapped.length; k++) {
    const a = snapped[k]; const b = snapped[(k + 1) % snapped.length];
    out.push(a);
    if (!curved.length) continue;
    // Of every way along the lines from a to b, the shortest that stays close to the straight way
    // (a circle drawn as two half arcs meets itself at both ends: take the near one).
    const limit = 1.6 * Math.hypot(b[0] - a[0], b[1] - a[1]) + 1;
    const lenOf = (pts) => { let L = 0; let prev = a; for (const q of pts) { L += Math.hypot(q[0] - prev[0], q[1] - prev[1]); prev = q; } return L + Math.hypot(b[0] - prev[0], b[1] - prev[1]); };
    let add = null; let addL = Infinity;
    const offer = (pts) => { const L = lenOf(pts); if (L <= limit && L < addL) { add = pts; addL = L; } };
    for (const e of curved) { // one curved line through both
      const x = near(e, a); const y = x && near(e, b);
      if (x && y) offer(between(e, x, y));
    }
    if (!add) { // two lines meeting end to end, a on one and b on the other, at least one of them curved
      const local = els.filter((e) => vectorInBox(e, [Math.min(a[0], b[0]) - 1, Math.min(a[1], b[1]) - 1, Math.max(a[0], b[0]) + 1, Math.max(a[1], b[1]) + 1]));
      const onA = local.map((e) => [e, near(e, a)]).filter(([, x]) => x);
      const onB = local.map((e) => [e, near(e, b)]).filter(([, x]) => x);
      for (const [ea, xa] of onA) {
        if (ea.closed) continue;
        for (const [eb, xb] of onB) {
          if (eb === ea || eb.closed || !(curved.includes(ea) || curved.includes(eb))) continue;
          for (const pa of [ea.pts[0], ea.pts[ea.pts.length - 1]]) {
            for (const pb of [eb.pts[0], eb.pts[eb.pts.length - 1]]) {
              if (Math.hypot(pa[0] - pb[0], pa[1] - pb[1]) > 0.05) continue;
              offer([...between(ea, xa, near(ea, pa)), pa, ...between(eb, near(eb, pb), xb)]);
            }
          }
        }
      }
    }
    if (add?.length) out.push(...add);
  }
  // drop repeats and straight-through points
  const clean = [];
  for (const p of out) { const q = clean[clean.length - 1]; if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-4) clean.push(p); }
  while (clean.length > 1 && Math.hypot(clean[0][0] - clean[clean.length - 1][0], clean[0][1] - clean[clean.length - 1][1]) < 1e-4) clean.pop();
  return simplifyRing(clean, 0.002);
}

// A corner that came out cut (a side shorter than `cut` between two much longer ones): put back where
// those two meet.
function sharpCorners(ring, cut) {
  const P = ring.map((p) => [...p]);
  const len = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  for (let i = 0; i < P.length && P.length > 3; i++) {
    const n = P.length;
    const [z, a, b, c] = [P[(i + n - 1) % n], P[i], P[(i + 1) % n], P[(i + 2) % n]];
    const short = len(a, b);
    if (short >= cut || len(z, a) < 3 * short || len(b, c) < 3 * short) continue;
    const u = [a[0] - z[0], a[1] - z[1]]; const v = [c[0] - b[0], c[1] - b[1]];
    const den = u[0] * v[1] - u[1] * v[0];
    if (Math.abs(den) < 0.3 * Math.hypot(...u) * Math.hypot(...v)) continue; // (nearly in line: no corner)
    const t = ((b[0] - z[0]) * v[1] - (b[1] - z[1]) * v[0]) / den;
    const q = [z[0] + u[0] * t, z[1] + u[1] * t];
    if (len(q, a) > 1.5 * short || len(q, b) > 1.5 * short) continue;
    P[i] = q;
    P.splice((i + 1) % n, 1);
    i--;
  }
  return P;
}

function ringsToShape(loops, grid, els, edge, { minHole, gap = 0 }) {
  const rings = loops.map((L) => L.map(([x, y]) => grid.toPt(x, y)));
  let outer = null; let oa = 0;
  for (const r of rings) { const a = Math.abs(ringArea(r)); if (a > oa) { oa = a; outer = r; } }
  if (!outer) return null;
  const px = 1 / grid.res;
  // (no linework to go back onto, on a scan: the traced edge itself, smoothed a little more)
  const tidy = (r) => (els ? snapRing(simplifyRing(r, 0.75 * px), els, edge, px, gap) : sharpCorners(simplifyRing(r, 1.5 * px), 6 * px));
  const small = [];
  const holes = rings.filter((r) => r !== outer).filter((r) => {
    let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
    for (const p of r) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
    if (Math.hypot(x1 - x0, y1 - y0) >= minHole) return true;
    small.push(r);
    return false;
  });
  const out = { outline: tidy(outer), cutouts: holes.map(tidy).filter((h) => h.length >= 3) };
  const ccw = (r) => (ringArea(r) > 0 ? r : [...r].reverse());
  out.outline = ccw(out.outline);
  out.cutouts = out.cutouts.map((h) => ccw(h));
  out.area = Math.abs(ringArea(out.outline)) - out.cutouts.reduce((s, h) => s + Math.abs(ringArea(h)), 0);
  // Small islands (text, symbols, or small real ones like tree wells) are counted in the area: say so.
  if (small.length) out.smallIslands = { count: small.length, area: small.reduce((s, h) => s + Math.abs(ringArea(h)), 0), minHole };
  return out;
}

// ---------- fill from a point ----------
// The closed outline around `seed` (PDF points) from the linework `els` (visible elements of a page,
// pageBox its box). opts: gap (pt, bridge small gaps up to this wide), bridge (pt, close openings up to
// this wide across their middle: a driveway, a doorway), ignore(e) (linework to leave out),
// hatch (leave out hatch patterns, default true), minHole (pt, smaller islands are not cut out).
// Returns { outline, cutouts, area (sq pt), closedBy } or { error }.
export function fillAt(els, seed, pageBox, opts = {}) {
  const gap0 = Math.max(0, Number(opts.gap) || 0);
  const bridge = Math.max(0, Number(opts.bridge) || 0);
  const minHole = opts.minHole ?? 18;
  // A filled shape around the point (a solid or pattern fill, drawn as one closed path): that shape.
  const inShapes = els.filter((e) => e.closed && e.fill && !e.stroke && e.pts.length >= 3 && !(opts.ignore && opts.ignore(e)) && vectorInBox(e, [seed[0], seed[1], seed[0], seed[1]]) && pointInPoly(seed, e.pts))
    .sort((a, b) => Math.abs(ringArea(a.pts)) - Math.abs(ringArea(b.pts)));
  let span = 300;
  for (let tries = 0; tries < 6; tries++) {
    const box = [Math.max(pageBox[0], seed[0] - span), Math.max(pageBox[1], seed[1] - span), Math.min(pageBox[2], seed[0] + span), Math.min(pageBox[3], seed[1] + span)];
    const whole = box[0] <= pageBox[0] && box[1] <= pageBox[1] && box[2] >= pageBox[2] && box[3] >= pageBox[3];
    let near = els.filter((e) => e.stroke && vectorInBox(e, box) && !(opts.ignore && opts.ignore(e)));
    if (opts.hatch !== false) {
      const hs = hatchStyles(near);
      if (hs.size) near = near.filter((e) => !hs.has(styleKey(e)));
    }
    let gap = gap0;
    if (bridge) {
      const doors = doorsIn(near, bridge);
      if (doors.size) near = near.filter((e) => !doors.has(e));
      const { lines, px } = bridgesFor(near, box, seed, bridge);
      near = [...near, ...lines];
      gap = Math.max(gap, Math.min(bridge, 1.5 * px)); // (openings too narrow for it to tell from a line)
    }
    const res = Math.min(8, Math.max(1, MAX_PX / Math.max(box[2] - box[0], box[3] - box[1])));
    const grid = makeGrid(box, res);
    const wall = drawWalls(grid, near, gap);
    const [sx, sy] = grid.toPx(seed).map(Math.floor);
    if (sx < 0 || sy < 0 || sx >= grid.W || sy >= grid.H) return { error: 'That point is off the page.' };
    const f = flood(wall, grid.W, grid.H, sx, sy);
    if (!f) {
      if (inShapes.length) break;
      return { error: 'That point is on a line: click inside the area, off its lines.' };
    }
    if (f.edge && !whole) { span *= 2.5; continue; }
    if (f.edge) {
      if (inShapes.length) break;
      return { error: `The area around that point isn't closed${bridge ? ' (even with the gaps closed)' : gap ? ` (even bridging gaps up to ${gap} pt)` : ''}: its outline has a gap, or there's no outline. Close it, or bridge gaps with a gap width.` };
    }
    const shape = ringsToShape(traceLoops(f.fill, grid.W, grid.H), grid, near, (near.reduce((m, e) => Math.max(m, e.width || 0), 0) + gap) / 2, { minHole, gap });
    if (!shape) return { error: 'Nothing to fill there.' };
    shape.closedBy = near.length;
    return shape;
  }
  if (inShapes.length) {
    const e = inShapes[0];
    const P = ringArea(e.pts) > 0 ? e.pts : [...e.pts].reverse();
    return { outline: P, cutouts: [], area: Math.abs(ringArea(P)), filledShape: true };
  }
  return { error: 'The area around that point is too big to fill (it runs off the page or has a gap).' };
}

// ---------- hatch takeoff ----------
// Where the hatch at (or nearest) `at` is drawn: every patch of that pattern (same layer, color,
// width, direction and spacing) in `box`, outlined, with its area. Each patch's edge goes onto the
// drawing's boundary lines where there are any, and along the hatch lines' ends where there aren't.
// Returns { patches: [{ outline, cutouts, area }], style: { layer, stroke, angles, spacing } } or { error }.
export function hatchAreas(els, at, box, opts = {}) {
  // Look close to the point first, then wider, then the whole sheet, until a hatch turns up; the
  // hatch picked is then the one whose lines come nearest the point, from that same set.
  // A wider look stops early only when the hatch it found is right under the point (a small legend
  // swatch has too few lines to count as a hatch on its own, but the same hatch on the sheet does).
  const around = (d) => els.filter((e) => e.stroke && vectorInBox(e, [at[0] - d, at[1] - d, at[0] + d, at[1] + d]));
  let hs = new Map(); let best = null;
  for (const make of [() => around(60), () => around(200), () => els.filter((e) => e.stroke)]) {
    const cand = make();
    const h = hatchStyles(cand);
    if (!h.size) continue;
    let b = null;
    for (const e of cand) {
      const k = styleKey(e);
      if (!h.has(k)) continue;
      const n = nearestVector([e], at, 400);
      if (n && (!b || n.d < b.d)) b = { k, d: n.d };
    }
    if (!b) continue;
    hs = h; best = b;
    if (b.d <= Math.max(4, h.get(b.k).spacing * 1.5)) break;
  }
  if (!best) return { error: 'There\'s no hatch pattern there (hatching is many short parallel lines of one color and layer). Click right on the hatch, or zoom out of a busy spot.' };
  const style = hs.get(best.k);
  const sameDir = (e) => style.angles.some((a) => Math.abs(((angleOf(e) - a + 90) % 180 + 180) % 180 - 90) < 3);
  const mine = els.filter((e) => e.stroke && styleKey(e) === best.k && e.pts.length === 2 && sameDir(e) && vectorInBox(e, box));
  if (mine.length < 3) return { error: 'Too little of that hatch to outline.' };
  const others = els.filter((e) => e.stroke && styleKey(e) !== best.k && vectorInBox(e, box) && !(opts.ignore && opts.ignore(e)));
  // at least 3 grid cells between hatch lines, within the grid size cap
  const res = Math.min(6, MAX_PX / Math.max(box[2] - box[0], box[3] - box[1]), Math.max(1, 3 / Math.max(0.3, style.spacing)));
  const grid = makeGrid(box, res);
  // The hatch lines drawn wide enough to merge into solid patches (closing the spacing between them),
  // then cut back by the same amount from the patch edges.
  const r = style.spacing * 0.75;
  const cover = drawWalls(grid, mine, 2 * r);
  const shrunk = erode(cover, grid.W, grid.H, r * res);
  // components
  const seen = new Uint8Array(grid.W * grid.H);
  const patches = [];
  const minArea = (opts.minArea ?? 4 * style.spacing * style.spacing) ;
  for (let i = 0; i < shrunk.length; i++) {
    if (!shrunk[i] || seen[i]) continue;
    // One patch: its cells and the box around them (only that box is traced, not the whole sheet).
    const cells = [];
    const st = [i];
    seen[i] = 1;
    let x0 = Infinity; let y0 = Infinity; let x1 = -1; let y1 = -1;
    while (st.length) {
      const j = st.pop(); cells.push(j);
      const x = j % grid.W; const y = (j / grid.W) | 0;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (const k of [x > 0 ? j - 1 : -1, x < grid.W - 1 ? j + 1 : -1, y > 0 ? j - grid.W : -1, y < grid.H - 1 ? j + grid.W : -1]) if (k >= 0 && shrunk[k] && !seen[k]) { seen[k] = 1; st.push(k); }
    }
    if (cells.length / (res * res) < minArea) continue;
    const w = x1 - x0 + 1; const h = y1 - y0 + 1;
    const comp = new Uint8Array(w * h);
    for (const j of cells) comp[(((j / grid.W) | 0) - y0) * w + (j % grid.W) - x0] = 1;
    const sub = { ...grid, W: w, H: h, toPt: (x, y) => grid.toPt(x + x0, y + y0) };
    // the patch edge is near the hatch lines' ends, within about r of a boundary line where there is one
    const shape = ringsToShape(traceLoops(comp, w, h), sub, others, r, { minHole: style.spacing * 3, gap: 2 * r });
    if (shape && shape.area >= minArea) patches.push(shape);
    if (patches.length >= 500) break;
  }
  const ex = mine[0];
  return { patches, style: { layer: ex.layer || null, stroke: ex.stroke, width: ex.width, angles: style.angles, spacing: style.spacing } };
}
// Pixels at least r px inside the mask.
function erode(mask, W, H, r) {
  const d = distances2(W, H, (i) => !mask[i]);
  const out = new Uint8Array(W * H);
  const r2 = r * r;
  for (let i = 0; i < W * H; i++) out[i] = d[i] > r2 ? 1 : 0;
  return out;
}
// Each pixel's distance, squared, to the nearest one where at(i) is true (Euclidean distance
// transform, Felzenszwalb–Huttenlocher).
function distances2(W, H, at) {
  const INF = 1e20;
  const n1 = Math.max(W, H);
  const f = new Float64Array(n1);
  const v = new Int32Array(n1);
  const z = new Float64Array(n1 + 1);
  const d = new Float64Array(W * H);
  for (let i = 0; i < W * H; i++) d[i] = at(i) ? 0 : INF;
  const dt = (o, step, n) => {
    for (let q = 0; q < n; q++) f[q] = d[o + q * step];
    let k = 0; v[0] = 0; z[0] = -INF; z[1] = INF;
    for (let q = 1; q < n; q++) {
      let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) { k--; s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
      k++; v[k] = q; z[k] = s; z[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < n; q++) { while (z[k + 1] < q) k++; d[o + q * step] = (q - v[k]) * (q - v[k]) + f[v[k]]; }
  };
  for (let x = 0; x < W; x++) dt(x, W, H);
  for (let y = 0; y < H; y++) dt(y * W, 1, W);
  return d;
}

// ---------- openings (a driveway, a doorway) closed across their middle ----------
// The straight lines that close every opening narrower than g pixels around the space (sx, sy) is in:
// [[[x, y], [x, y]], …], from one side of the opening to the other. How: the parts of the open space
// wider than g are told apart, each narrower spot goes to the wide part nearest to it, and where two
// meet is the opening. The walls themselves aren't thickened, so the area keeps its true size.
export function gapLines(wall, W, H, sx, sy, g) {
  const N = W * H;
  const r2 = (g / 2) * (g / 2);
  const d = distances2(W, H, (i) => wall[i]);
  const lab = new Int32Array(N);
  let labels = 0;
  const near = (i, fn) => { const x = i % W; if (x > 0) fn(i - 1); if (x < W - 1) fn(i + 1); if (i >= W) fn(i - W); if (i < N - W) fn(i + W); };
  for (let i = 0; i < N; i++) {
    if (lab[i] || !(d[i] > r2)) continue;
    labels++;
    lab[i] = labels;
    const st = [i];
    while (st.length) near(st.pop(), (k) => { if (!lab[k] && d[k] > r2) { lab[k] = labels; st.push(k); } });
  }
  if (labels < 2) return [];
  // Outward from the wide parts, nearest first (5 a step across, 7 on the diagonal), round the walls.
  const cost = new Int32Array(N).fill(0x7fffffff);
  const buckets = [[]];
  const put = (i, c) => { (buckets[c] ||= []).push(i); };
  for (let i = 0; i < N; i++) if (lab[i]) { cost[i] = 0; let edge = false; near(i, (k) => { if (!lab[k]) edge = true; }); if (edge) put(i, 0); }
  for (let c = 0; c < buckets.length; c++) {
    const list = buckets[c];
    if (!list) continue;
    for (const i of list) {
      if (cost[i] !== c) continue;
      const x = i % W; const y = (i / W) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if ((!dx && !dy) || x + dx < 0 || x + dx >= W || y + dy < 0 || y + dy >= H) continue;
          const k = i + dy * W + dx;
          if (wall[k] || (dx && dy && (wall[i + dx] || wall[i + dy * W]))) continue;
          const nc = c + (dx && dy ? 7 : 5);
          if (nc < cost[k]) { cost[k] = nc; lab[k] = lab[i]; put(k, nc); }
        }
      }
    }
    buckets[c] = null;
  }
  const me = lab[sy * W + sx];
  if (!me) return [];
  // Where this space meets another: one run of pixels per opening.
  const meet = new Uint8Array(N);
  for (let i = 0; i < N; i++) if (lab[i] === me) near(i, (k) => { if (lab[k] && lab[k] !== me) meet[i] = 1; });
  const out = [];
  for (let i = 0; i < N; i++) {
    if (meet[i] !== 1) continue;
    const run = [i];
    meet[i] = 2;
    for (let q = 0; q < run.length; q++) {
      const x = run[q] % W; const y = (run[q] / W) | 0;
      for (let yy = Math.max(0, y - 1); yy <= Math.min(H - 1, y + 1); yy++) for (let xx = Math.max(0, x - 1); xx <= Math.min(W - 1, x + 1); xx++) { const k = yy * W + xx; if (meet[k] === 1) { meet[k] = 2; run.push(k); } }
    }
    // The walls it runs between: the two wall pixels beside it that are farthest apart.
    const sides = new Set();
    for (const k of run) {
      const x = k % W; const y = (k / W) | 0;
      for (let yy = Math.max(0, y - 2); yy <= Math.min(H - 1, y + 2); yy++) for (let xx = Math.max(0, x - 2); xx <= Math.min(W - 1, x + 2); xx++) if (wall[yy * W + xx]) sides.add(yy * W + xx);
    }
    const P = [...sides].map((k) => [k % W, (k / W) | 0]);
    if (P.length < 2) continue;
    const far = (p) => P.reduce((b, q) => (Math.hypot(q[0] - p[0], q[1] - p[1]) > Math.hypot(b[0] - p[0], b[1] - p[1]) ? q : b), p);
    let a = far(P[0]); let b = far(a);
    for (let t = 0; t < 4; t++) { const c = far(b); if (c === a) break; a = b; b = c; }
    out.push([[a[0] + 0.5, a[1] + 0.5], [b[0] + 0.5, b[1] + 0.5]]);
  }
  return out;
}
// The linework of open doors: a swing (a quarter circle no bigger than the openings being closed, about
// a line's end) and that line, the door. Left out, or they would take a bite out of the room. A curb
// return has no such line.
function doorsIn(els, g) {
  const out = new Set();
  for (const e of els) { const d = doorOf(e, els, g); if (d) { out.add(e); d.forEach((x) => out.add(x)); } }
  return out;
}
function doorOf(e, els, g) {
  if (!e.arcs.length || e.curved) return null;
  const { c, r } = e.arcs[0];
  if (r > g * 1.15 || e.arcs.some((a) => Math.hypot(a.c[0] - c[0], a.c[1] - c[1]) > r * 0.05 || Math.abs(a.r - r) > r * 0.05)) return null;
  const ends = [e.pts[e.arcs[0].from], e.pts[e.arcs[e.arcs.length - 1].to]];
  const turn = Math.abs(Math.atan2((ends[0][0] - c[0]) * (ends[1][1] - c[1]) - (ends[0][1] - c[1]) * (ends[1][0] - c[0]), (ends[0][0] - c[0]) * (ends[1][0] - c[0]) + (ends[0][1] - c[1]) * (ends[1][1] - c[1])));
  if (turn < Math.PI / 5 || turn > Math.PI * 0.56) return null;
  const at = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < r * 0.12;
  const leaf = (P, closed) => P.some((p, i) => { const q = P[(i + 1) % P.length]; return (closed || i < P.length - 1) && ends.some((n) => (at(p, c) && at(q, n)) || (at(q, c) && at(p, n))); });
  if (leaf(e.pts, e.closed)) return [];
  const lines = els.filter((x) => x !== e && !x.arcs.length && x.pts.length === 2 && leaf(x.pts, false));
  return lines.length ? lines : null;
}
// The openings up to `bridge` pt wide around the seed, as lines of the drawing (for fillAt).
function bridgesFor(els, box, seed, bridge) {
  const big = Math.max(box[2] - box[0], box[3] - box[1]);
  const grid = makeGrid(box, Math.min(8, MAX_PX / big, Math.max(1400 / big, 6 / bridge)));
  const wall = drawWalls(grid, els, 0);
  const [sx, sy] = grid.toPx(seed).map(Math.floor);
  if (sx < 0 || sy < 0 || sx >= grid.W || sy >= grid.H || wall[sy * grid.W + sx]) return { lines: [], px: 1 / grid.res };
  const ix = new SnapIndex();
  for (const e of els) for (let i = 0; i < (e.closed ? e.pts.length : e.pts.length - 1); i++) { const a = e.pts[i]; const b = e.pts[(i + 1) % e.pts.length]; ix.add(a[0], a[1], b[0], b[1], e.arcs.length || e.curved ? 4 : 3); }
  const ends = new Set(['Midpoint', 'Center', 'Quadrant', 'Tangent', 'Perpendicular', 'On line']);
  const line = new Set(['Midpoint', 'Center', 'Quadrant', 'Tangent', 'Perpendicular', 'Endpoint', 'Intersection']);
  const lines = gapLines(wall, grid.W, grid.H, sx, sy, bridge * grid.res).map((ab) => {
    const pts = ab.map(([x, y]) => { const p = grid.toPt(x, y); return (ix.query(p, 4 / grid.res, [], ends) || ix.query(p, 4 / grid.res, [], line) || { pt: p }).pt; });
    const [a, b] = pts;
    return { pts: [[...a], [...b]], arcs: [], closed: false, curved: false, stroke: '#000000', fill: null, width: 0, dash: false, layer: null, oc: null, bbox: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])] };
  });
  return { lines, px: 1 / grid.res };
}

// ---------- fill on a scanned sheet ----------
// The ink of a picture of the sheet (its gray levels, 0 black to 255 white), told from the paper around
// it, so a gray or unevenly lit scan reads too. r: how far around each pixel to look.
export function inkOf(gray, W, H, r) {
  const sum = new Float64Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) { let row = 0; for (let x = 0; x < W; x++) { row += gray[y * W + x]; sum[(y + 1) * (W + 1) + x + 1] = sum[y * (W + 1) + x + 1] + row; } }
  const ink = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const y0 = Math.max(0, y - r); const y1 = Math.min(H, y + r + 1);
    for (let x = 0; x < W; x++) {
      const x0 = Math.max(0, x - r); const x1 = Math.min(W, x + r + 1);
      const mean = (sum[y1 * (W + 1) + x1] - sum[y0 * (W + 1) + x1] - sum[y1 * (W + 1) + x0] + sum[y0 * (W + 1) + x0]) / ((x1 - x0) * (y1 - y0));
      const v = gray[y * W + x];
      if (v < 70 || v < mean * 0.82 - 6) ink[y * W + x] = 1;
    }
  }
  return ink;
}
// The closed space around `seed` on a scan. ink: its pixels (changed here); grid: { W, H, res (pixels
// per pt), toPx, toPt }. opts: bridge (pt, openings up to this wide are closed), minHole, speck (pt,
// marks smaller than this each way, such as letters and dirt, are left out). The outline runs along
// the middle of the lines, as on a drawing with linework. Returns what fillAt does.
export function fillScan(ink, grid, seed, opts = {}) {
  const { W, H, res } = grid;
  const minHole = opts.minHole ?? 18;
  const speck = (opts.speck ?? 9) * res;
  const [sx, sy] = grid.toPx(seed).map(Math.floor);
  if (sx < 0 || sy < 0 || sx >= W || sy >= H) return { error: 'That point is off the page.' };
  const seen = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) {
    if (!ink[i] || seen[i]) continue;
    const list = [i]; seen[i] = 1;
    let x0 = W; let y0 = H; let x1 = 0; let y1 = 0;
    for (let q = 0; q < list.length; q++) {
      const x = list[q] % W; const y = (list[q] / W) | 0;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (let yy = Math.max(0, y - 1); yy <= Math.min(H - 1, y + 1); yy++) for (let xx = Math.max(0, x - 1); xx <= Math.min(W - 1, x + 1); xx++) { const k = yy * W + xx; if (ink[k] && !seen[k]) { seen[k] = 1; list.push(k); } }
    }
    if (x1 - x0 < speck && y1 - y0 < speck) for (const k of list) ink[k] = 0;
  }
  // The walls: the ink and one pixel round it, which closes the pinholes a scan leaves in a line.
  const wall = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (ink[y * W + x]) for (let yy = Math.max(0, y - 1); yy <= Math.min(H - 1, y + 1); yy++) for (let xx = Math.max(0, x - 1); xx <= Math.min(W - 1, x + 1); xx++) wall[yy * W + xx] = 1;
  if (wall[sy * W + sx]) return { error: 'That point is on a line: click inside the area, off its lines.' };
  if (opts.bridge > 0) { // (looked for on a coarser copy)
    const k = Math.max(1, Math.min(Math.ceil(Math.max(W, H) / 1400), Math.floor((opts.bridge * res) / 6)));
    const w = Math.ceil(W / k); const h = Math.ceil(H / k);
    const small = new Uint8Array(w * h);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (wall[y * W + x]) small[((y / k) | 0) * w + ((x / k) | 0)] = 1;
    // (each end from its square of the coarser copy to the wall's own pixel nearest the square's middle)
    const own = ([cx, cy]) => {
      const mx = cx * k; const my = cy * k;
      let at = [mx, my]; let near = Infinity;
      for (let y = Math.floor(cy) * k; y < Math.min(H, (Math.floor(cy) + 1) * k); y++) for (let x = Math.floor(cx) * k; x < Math.min(W, (Math.floor(cx) + 1) * k); x++) { const q = Math.hypot(x + 0.5 - mx, y + 0.5 - my); if (wall[y * W + x] && q < near) { near = q; at = [x, y]; } }
      return at;
    };
    const ends = gapLines(small, w, h, (sx / k) | 0, (sy / k) | 0, (opts.bridge * res) / k).map((ab) => ab.map(own)); // (all found before any is drawn)
    for (const [a, b] of ends) {
      const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) * 2) || 1;
      for (let t = 0; t <= n; t++) {
        const x = Math.round(a[0] + ((b[0] - a[0]) * t) / n); const y = Math.round(a[1] + ((b[1] - a[1]) * t) / n);
        for (let yy = Math.max(0, y - 1); yy <= Math.min(H - 1, y + 1); yy++) for (let xx = Math.max(0, x - 1); xx <= Math.min(W - 1, x + 1); xx++) wall[yy * W + xx] = 1;
      }
    }
    if (wall[sy * W + sx]) return { error: 'That point is in an opening being closed: click farther inside the area.' };
  }
  const f = flood(wall, W, H, sx, sy);
  if (f.edge) return { error: `The area around that point isn't closed${opts.bridge ? ', even with the gaps closed' : ''}: its outline has a gap, or there's no outline.` };
  // Out to the middle of the lines round it (a thick solid wall: to its face).
  let x0 = W; let y0 = H; let x1 = 0; let y1 = 0;
  const thick = [];
  const run = (i, step, n) => { let t = 0; while (t < n && !ink[i + step * (t + 1)] && t < 2) t++; const from = t; while (t < n && ink[i + step * (t + 1)]) t++; return t - from; };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (!f.fill[i]) continue;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (const [k, step, n] of [[i - 1, -1, x], [i + 1, 1, W - 1 - x], [i - W, -W, y], [i + W, W, H - 1 - y]]) if (n && wall[k]) { const t = run(i, step, n); if (t) thick.push(t); }
    }
  }
  thick.sort((a, b) => a - b);
  const line = thick[thick.length >> 1] || 0;
  const grow = 1 + (line > 4 * res ? 0 : line / 2);
  const m = Math.ceil(grow) + 1;
  x0 = Math.max(0, x0 - m); y0 = Math.max(0, y0 - m); x1 = Math.min(W - 1, x1 + m); y1 = Math.min(H - 1, y1 + m);
  const w = x1 - x0 + 1; const h = y1 - y0 + 1;
  const d = distances2(w, h, (i) => f.fill[(((i / w) | 0) + y0) * W + (i % w) + x0]);
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < mask.length; i++) mask[i] = d[i] <= grow * grow ? 1 : 0;
  const sub = { ...grid, W: w, H: h, toPt: (x, y) => grid.toPt(x + x0, y + y0) };
  const shape = ringsToShape(traceLoops(mask, w, h), sub, null, 0, { minHole });
  return shape ? { ...shape, scan: true } : { error: 'Nothing to fill there.' };
}
export { vectorKind };
