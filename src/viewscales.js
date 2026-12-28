// Viewports suggested from a sheet's view titles.
//
// Adapted from redcolumn's view scales (apps/web/src/measure/viewScales.ts), Copyright 2026 Colby
// Gallagher and the redcolumn contributors, Apache License 2.0 (https://github.com/ColbyGallagher/redcolumn).
// Changed for PlanMark: plain JavaScript on PDF.js text runs and PlanMark's scale notes (1" = 20',
// 1/4" = 1'-0", 1:500), the title block found on any side of the sheet, views at the sheet's own
// scale still claiming their linework (so a plan beside a profile isn't taken into the profile's box),
// and real inches per point.
//
// Detail and profile sheets write each view's scale under or beside it: "DETAIL 3  SCALE: 1" = 5'",
// "PROFILE  HORIZ: 1" = 20'  VERT: 1" = 2'". Each title is paired with the drawing it labels (the
// linework nearer it than any other title, linework below a title counting three times as far, as
// titles go under their views) and a viewport is suggested over that linework.

import { scaleNotes, noteAxes } from './scalecheck.js';

const MM = 72 / 25.4;
const CELL = 4 * MM;

// The page's text runs joined into lines: [{ runs, text, c, h, box: [x0, y0, x1, y1] }].
export function textLines(items) {
  const runs = items.filter((it) => String(it.s || '').trim()).map((it) => {
    const [bl, br, , tl] = it.quad;
    const dx = br[0] - bl[0]; const dy = br[1] - bl[1];
    const L = Math.hypot(dx, dy) || 1;
    return { it, bl, u: [dx / L, dy / L], L, h: Math.hypot(tl[0] - bl[0], tl[1] - bl[1]) || 1 };
  });
  // Lines kept in buckets by direction and baseline (8 pt bands), so each run only looks at its neighbours.
  const lines = [];
  const buckets = new Map();
  // Direction in 0.05-radian steps round the circle (wrapping, so text reading right to left, at
  // ±180°, lands in one step whichever side of the cut it falls); runs look in the steps either side.
  const STEPS = Math.round((2 * Math.PI) / 0.05);
  const dirStep = (u) => ((Math.round(Math.atan2(u[1], u[0]) / 0.05) % STEPS) + STEPS) % STEPS;
  const perp = (u, p) => p[0] * u[1] - p[1] * u[0];
  const BAND = 8;
  for (const r of runs) {
    const along = r.bl[0] * r.u[0] + r.bl[1] * r.u[1];
    const off = perp(r.u, r.bl);
    const dk = dirStep(r.u);
    const reach = Math.ceil((0.35 * r.h * 1.25) / BAND) + 1;
    let line = null;
    for (const ds of [dk, (dk + 1) % STEPS, (dk + STEPS - 1) % STEPS]) for (let k = Math.floor(off / BAND) - reach; k <= Math.floor(off / BAND) + reach && !line; k++) {
      if (line) break;
      line = (buckets.get(`${ds}:${k}`) || []).find((l) => {
        if (l.u[0] * r.u[0] + l.u[1] * r.u[1] < 0.995 || Math.abs(l.h / r.h - 1) > 0.25) return false;
        if (Math.abs((r.bl[0] - l.bl[0]) * l.u[1] - (r.bl[1] - l.bl[1]) * l.u[0]) > 0.35 * l.h) return false;
        return along + r.L >= l.lo - 2.5 * l.h && along <= l.hi + 2.5 * l.h; // overlapping or just beside, either side
      }) || null;
    }
    if (line) { line.runs.push(r); line.lo = Math.min(line.lo, along); line.hi = Math.max(line.hi, along + r.L); }
    else {
      const l = { runs: [r], u: r.u, bl: r.bl, h: r.h, lo: along, hi: along + r.L };
      lines.push(l);
      const key = `${dk}:${Math.floor(off / BAND)}`;
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(l);
    }
  }
  return lines.map((l) => {
    l.runs.sort((a, b) => (a.bl[0] * l.u[0] + a.bl[1] * l.u[1]) - (b.bl[0] * l.u[0] + b.bl[1] * l.u[1]));
    const pts = l.runs.flatMap((r) => r.it.quad);
    const box = [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
    const items2 = l.runs.map((r) => ({ ...r.it, eol: false }));
    return { runs: items2, text: items2.map((r) => r.s.trim()).join(' '), c: [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2], h: l.h, u: l.u, box };
  });
}

// View titles holding a scale: [{ text, name, ratio, metric, axis ('x' | 'y' | undefined), c, h, box }].
// HORIZONTAL / HORIZ / H and VERTICAL / VERT / V before a scale give its axis; one line can give both.
export function viewTitles(lines) {
  const out = [];
  for (const line of lines) {
    const notes = scaleNotes(line.runs).filter((n) => n.ratio);
    if (!notes.length) continue;
    const axes = noteAxes(notes);
    for (const n of notes) {
      const axis = axes.get(n);
      out.push({ text: line.text, ratio: n.ratio, metric: n.metric, ...(axis ? { axis } : {}), c: line.c, h: line.h, box: line.box, line });
    }
  }
  // A view's name: its line without the scale ("DETAIL 3"), else the line just above it.
  for (const t of out) {
    let name = t.text.replace(/(?:HORIZ\w*|VERT\w*|\bH\b|\bV\b)\.?\s*(?:SCALE)?\s*[:=]?\s*$/i, '');
    for (const n of scaleNotes(t.line.runs)) name = name.replace(n.text, ' ');
    name = name.replace(/\b(?:HORIZ\w*|VERT\w*|SCALE|H|V)\b\.?\s*[:=]?/gi, ' ').replace(/[,;:=\s]+/g, ' ').trim();
    if (!/[A-Z]{2}/i.test(name)) {
      // The line just above it, "above" as the text reads (pages can be turned).
      const u = t.line.u; const up = [-u[1], u[0]];
      const at = (l) => ({ dy: (l.c[0] - t.c[0]) * up[0] + (l.c[1] - t.c[1]) * up[1], half: Math.abs((l.box[2] - l.box[0]) * u[0]) / 2 + Math.abs((l.box[3] - l.box[1]) * u[1]) / 2, dx: (l.c[0] - t.c[0]) * u[0] + (l.c[1] - t.c[1]) * u[1] });
      const mine = at(t.line);
      const above = lines.map((l) => ({ l, ...at(l) }))
        .filter(({ l, dy, dx, half }) => l !== t.line && dy > 0 && dy < 4 * t.h && Math.abs(dx) < half + mine.half && Math.abs(l.u[0] * u[0] + l.u[1] * u[1]) > 0.995 && !scaleNotes(l.runs).some((n) => n.ratio))
        .sort((a, b) => a.dy - b.dy)[0];
      name = above ? above.l.text : '';
    }
    t.name = name.slice(0, 60) || 'View';
  }
  return out;
}

// Where the drawing is: inside the sheet's frame (its outermost long rules), and not the title block
// (a strip down one side, inside the frame, found from its long rule). `view`: the page box.
export function drawingArea(view, segs) {
  const [X0, Y0, X1, Y1] = [Math.min(view[0], view[2]), Math.min(view[1], view[3]), Math.max(view[0], view[2]), Math.max(view[1], view[3])];
  const W = X1 - X0; const H = Y1 - Y0;
  const vert = []; const hor = [];
  for (const g of segs) {
    if (g[4]) continue; // dashed: a grid line, not a border
    if (Math.abs(g[2] - g[0]) < 1 && Math.abs(g[3] - g[1]) > H * 0.7) vert.push((g[0] + g[2]) / 2);
    if (Math.abs(g[3] - g[1]) < 1 && Math.abs(g[2] - g[0]) > W * 0.7) hor.push((g[1] + g[3]) / 2);
  }
  const pick = (list, lo, hi, f, dflt) => { const l = list.filter((v) => v >= lo && v <= hi); return l.length ? f(...l) : dflt; };
  let left = pick(vert, X0, X0 + W * 0.06, Math.max, X0);
  let right = pick(vert, X1 - W * 0.06, X1, Math.min, X1);
  let bottom = pick(hor, Y0, Y0 + H * 0.06, Math.max, Y0);
  let top = pick(hor, Y1 - H * 0.06, Y1, Math.min, Y1);
  // The title block: a long rule 6–30% in from one side; the narrowest such strip.
  const strips = [
    { side: 'right', at: pick(vert, X1 - W * 0.3, X1 - W * 0.06, Math.min, null), w: (v) => X1 - v },
    { side: 'left', at: pick(vert, X0 + W * 0.06, X0 + W * 0.3, Math.max, null), w: (v) => v - X0 },
    { side: 'bottom', at: pick(hor, Y0 + H * 0.06, Y0 + H * 0.3, Math.max, null), w: (v) => (v - Y0) * (W / H) },
    { side: 'top', at: pick(hor, Y1 - H * 0.3, Y1 - H * 0.06, Math.min, null), w: (v) => (Y1 - v) * (W / H) },
  ].filter((s) => s.at != null).sort((a, b) => a.w(a.at) - b.w(b.at));
  const tb = strips[0];
  if (tb?.side === 'right') right = tb.at;
  else if (tb?.side === 'left') left = tb.at;
  else if (tb?.side === 'bottom') bottom = tb.at;
  else if (tb?.side === 'top') top = tb.at;
  return [left, bottom, right, top];
}

const inBox = (b, p) => p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3];

// Viewports to suggest for one page: [{ name, rect: [x0, y0, x1, y1], ratio, yRatio?, metric, text }].
// `pageRatio`: the sheet's own scale (real / paper), whose views need no viewport (they still keep
// their linework). `up`: the page's "up" in PDF space ([0, 1] unless the page is turned), as titles
// go under their views. `skip`: points (PDF space) where the sheet's own scale note is written.
export function proposeViews(view, items, segs, pageRatio = null, { up = [0, 1], skip = [] } = {}) {
  const area = drawingArea(view, segs);
  // Not the sheet's own scale note (in the title block): `skip` holds where it is written.
  const pad = (b, d) => [b[0] - d, b[1] - d, b[2] + d, b[3] + d];
  const titles = viewTitles(textLines(items)).filter((t) => inBox(area, t.c) && !skip.some((c) => inBox(pad(t.box, 2), c)));
  if (!titles.length) return [];
  // How far a title reaches to its drawing: 45 mm, more on big sheets (8% of the long side).
  const reach = Math.max(45 * MM, 0.08 * Math.max(Math.abs(view[2] - view[0]), Math.abs(view[3] - view[1])));
  // Views: a title (or a horizontal and a vertical scale written near each other).
  const views = [];
  for (const t of titles.filter((x) => x.axis !== 'y')) views.push({ titles: [t], at: t.c });
  for (const t of titles.filter((x) => x.axis === 'y')) {
    // Its across scale: one marked HORIZ near it first, else an unmarked one ("SCALE: 1" = 20'").
    const near = views.filter((v) => !v.titles.some((o) => o.axis === 'y'))
      .map((v) => ({ v, d: Math.hypot(v.at[0] - t.c[0], v.at[1] - t.c[1]), x: v.titles.some((o) => o.axis === 'x') }))
      .filter((n) => n.d <= reach).sort((a, b) => (b.x - a.x) || a.d - b.d)[0];
    if (near && near.d <= reach) near.v.titles.push(t); else views.push({ titles: [t], at: t.c });
  }
  // Same scales close together (a detail's title and its scale bar's title) are one view.
  const key = (v) => v.titles.map((t) => `${t.axis || ''}${t.ratio.toPrecision(6)}`).sort().join();
  const merged = [];
  for (const v of views) {
    const same = merged.find((m) => key(m) === key(v) && Math.hypot(m.at[0] - v.at[0], m.at[1] - v.at[1]) <= reach);
    if (same) same.titles.push(...v.titles); else merged.push(v);
  }
  const xOf = (v) => v.titles.find((t) => t.axis !== 'y');
  const yOf = (v) => v.titles.find((t) => t.axis === 'y');
  // A view's scales: a vertical scale alone goes with the sheet's own scale across.
  const scalesOf = (v) => {
    const x = xOf(v); const y = yOf(v);
    if (x) return { ratio: x.ratio, yRatio: y && Math.abs(y.ratio / x.ratio - 1) > 0.005 ? y.ratio : null, metric: x.metric };
    if (pageRatio) return { ratio: pageRatio, yRatio: Math.abs(y.ratio / pageRatio - 1) > 0.005 ? y.ratio : null, metric: y.metric };
    return { ratio: y.ratio, yRatio: null, metric: y.metric };
  };
  const needs = (v) => {
    const sc = scalesOf(v);
    return !!sc.yRatio || !pageRatio || Math.abs(sc.ratio / pageRatio - 1) > 0.005;
  };
  if (!merged.some(needs)) return [];
  // Linework into 4 mm cells; rules longer than half the area (frames, borders) left out.
  const cols = Math.max(1, Math.ceil((area[2] - area[0]) / CELL));
  const rows = Math.max(1, Math.ceil((area[3] - area[1]) / CELL));
  if (cols * rows > 4e6) return [];
  const filled = new Uint8Array(cols * rows);
  const longest = Math.max(area[2] - area[0], area[3] - area[1]) / 2;
  for (const g of segs) {
    const L = Math.hypot(g[2] - g[0], g[3] - g[1]);
    if (L > longest) continue;
    const steps = Math.max(1, Math.ceil(L / (CELL / 2)));
    for (let k = 0; k <= steps; k++) {
      const c = Math.floor((g[0] + ((g[2] - g[0]) * k) / steps - area[0]) / CELL);
      const r = Math.floor((g[1] + ((g[3] - g[1]) * k) / steps - area[1]) / CELL);
      if (c >= 0 && c < cols && r >= 0 && r < rows) filled[r * cols + c] = 1;
    }
  }
  // Linework in blocks (cells joined across gaps up to about 12 mm); each block goes to the title
  // nearest it, if one is near (a block's nearest part within reach, below a title counting three
  // times as far, as titles go under their views). Blocks no title is near belong to no view.
  const side = [up[1], -up[0]];
  const GAP = 3;
  const blob = new Int32Array(cols * rows).fill(-1);
  const blobs = [];
  for (let start = 0; start < filled.length; start++) {
    if (!filled[start] || blob[start] >= 0) continue;
    const cells = [start];
    blob[start] = blobs.length;
    for (let k = 0; k < cells.length; k++) {
      const c0 = cells[k] % cols; const r0 = (cells[k] - c0) / cols;
      for (let r = Math.max(0, r0 - GAP); r <= Math.min(rows - 1, r0 + GAP); r++) {
        for (let c = Math.max(0, c0 - GAP); c <= Math.min(cols - 1, c0 + GAP); c++) {
          const j = r * cols + c;
          if (filled[j] && blob[j] < 0) { blob[j] = blobs.length; cells.push(j); }
        }
      }
    }
    blobs.push(cells);
  }
  const boxes = merged.map(() => [Infinity, Infinity, -Infinity, -Infinity]);
  for (const cells of blobs) {
    let best = -1; let bestD = reach;
    merged.forEach((v, i) => {
      for (const j of cells) {
        const c = j % cols; const r = (j - c) / cols;
        const dx = area[0] + (c + 0.5) * CELL - v.at[0]; const dy = area[1] + (r + 0.5) * CELL - v.at[1];
        const a = dx * up[0] + dy * up[1]; // above the title (+) or below it (-)
        const d = Math.hypot(dx * side[0] + dy * side[1], a < 0 ? a * 3 : a);
        if (d < bestD) { best = i; bestD = d; }
      }
    });
    if (best < 0) continue;
    const b = boxes[best];
    for (const j of cells) {
      const c = j % cols; const r = (j - c) / cols;
      const x = area[0] + (c + 0.5) * CELL; const y = area[1] + (r + 0.5) * CELL;
      b[0] = Math.min(b[0], x - CELL / 2); b[1] = Math.min(b[1], y - CELL / 2); b[2] = Math.max(b[2], x + CELL / 2); b[3] = Math.max(b[3], y + CELL / 2);
    }
  }
  const out = [];
  merged.forEach((v, i) => {
    if (!needs(v)) return;
    const b = boxes[i];
    if (!(b[2] > b[0] && b[3] > b[1])) return;
    // The box takes in its title too.
    const tb = v.titles.reduce((a, t) => [Math.min(a[0], t.box[0]), Math.min(a[1], t.box[1]), Math.max(a[2], t.box[2]), Math.max(a[3], t.box[3])], b);
    const sc = scalesOf(v);
    const name = v.titles.find((t) => t.name && t.name !== 'View')?.name || 'View';
    out.push({ name, rect: tb, ratio: sc.ratio, ...(sc.yRatio ? { yRatio: sc.yRatio } : {}), metric: sc.metric, text: [...new Set(v.titles.map((t) => t.text))].join(' / ') });
  });
  return out.sort((a, b) => b.rect[3] - a.rect[3] || a.rect[0] - b.rect[0]);
}
