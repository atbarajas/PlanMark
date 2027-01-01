// A scale that isn't what it's called, and scales that follow a page as it's resized or stitched.
//
// Before PlanMark counted a sheet's own units (/UserUnit), a scale picked or typed on such a sheet
// was stored as if they were points: it's called 1" = 25' and measures at 1" = 12.5'. One calibrated
// there is the other way round: it measures right, and its name is off. Nothing here changes what a
// scale measures: that's for the person to do (Scales, Verify Scale), once they've been told.
import { axes } from './geometry.js';
import { bounds } from './matchline.js';
import { parseScaleLabel, inchesPerPtToRatio, scaleLabel } from './units.js';
import { paperUnit, pageTurn, realLength, polyArea, viewportFor } from './measure.js';

const CAL = /\s*\(calibrated\)\s*$/;
export const isCalibrated = (label) => CAL.test(label || '');

// What's doubtful about a page scale's or viewport's scale, or null:
//   { label, x, y }            its name and what it measures disagree: lengths across (x) and up (y)
//                              would be that many times as long at the scale it's called
//   { label, x, y, cal: true } the same, but it was calibrated: likely only the name is off
//   { label, x: 1, y: 1, unknown: 'x' }  its name can't be read, so there's nothing to check it by: the scale
//                              across ('x': also a scale that's the same both ways), up ('y'), or both ('xy').
//                              With an x or y other than 1, the other direction is off as well
// A resized or stitched page gets new names for its scales, so what was doubtful before is kept with
// the scale (scale.doubt, saved in the PDF) until someone sets or verifies it.
export function scaleDoubt(v, unit = paperUnit(v?.page)) {
  const s = v?.scale;
  if (!(s?.inchesPerPt > 0)) return null;
  const kept = s.doubt; // (read from a PDF: only if it makes sense)
  if (kept && [kept.x, kept.y].every((k) => Number.isFinite(k) && k > 0)) {
    const { unknown, ...d } = { ...kept, label: String(kept.label ?? '') };
    return unknown ? { ...d, unknown: ['x', 'y', 'xy'].includes(unknown) ? unknown : s.yInchesPerPt ? 'xy' : 'x' } : d;
  }
  if (unit === 1) return null; // (an ordinary sheet: never had this)
  const said = s.xLabel || s.label;
  const sides = [[said, s.inchesPerPt]];
  if (s.yInchesPerPt) sides.push([s.yLabel, s.yInchesPerPt]);
  // (the pair's own "(calibrated)" is about both, unless it's the end of the vertical one's name)
  const both = s.yInchesPerPt && isCalibrated(s.label) && !isCalibrated(s.yLabel);
  const got = sides.map(([label, ipp]) => {
    const p = parseScaleLabel(String(label || '').replace(CAL, ''));
    if (!p) return { k: 1, unknown: !!label };
    const k = p.ratio / inchesPerPtToRatio(ipp, unit);
    // (the name's rounding is a share of what it says, so it's compared the same way round)
    return { k: Math.abs(k - 1) <= 0.005 || Math.abs(1 - 1 / k) <= p.within * 1.0001 ? 1 : k, cal: both || isCalibrated(label) };
  });
  const [x, y = { k: 1 }] = got;
  const off = got.filter((g) => g.k !== 1);
  const unknown = `${x.unknown ? 'x' : ''}${y.unknown ? 'y' : ''}`;
  if (off.some((g) => !g.cal)) return { label: s.label, x: x.cal ? 1 : x.k, y: y.cal ? 1 : y.k, ...(unknown ? { unknown } : {}) };
  if (unknown) return { label: s.label, x: 1, y: 1, unknown };
  if (off.length) return { label: s.label, x: x.k, y: y.k, cal: true };
  return null;
}

// Is it one that makes quantities wrong, as far as anyone can tell? (Not one that's only misnamed.)
export const doubtMatters = (d) => !!d && !d.cal;

// The doubt left once one direction (or both) has been set anew: keep = { x, y }, which stay as they were.
export function doubtLeft(d, keep) {
  if (!d || !(keep.x || keep.y)) return null;
  const { unknown, ...was } = d;
  const still = [...(unknown || '')].filter((a) => keep[a]).join(''); // (the direction nobody has looked at yet)
  const left = { ...was, x: keep.x ? d.x : 1, y: keep.y ? d.y : 1, ...(still ? { unknown: still } : {}) };
  return left.x === 1 && left.y === 1 && !still ? null : left;
}

// Only that its name can't be read: nothing to say about what it should be.
export const onlyUnknown = (d) => !!d?.unknown && d.x === 1 && d.y === 1;
// What can't be checked, in words, for “…, and PlanMark can't check …”.
export const unknownPart = (s, d) => (!s.yInchesPerPt || d.unknown === 'xy' ? 'it' : d.unknown === 'y' ? 'its vertical scale' : 'its horizontal scale');

// What a scale measures at, and what it would at the scale it was called, in words. `unit`: its page's.
export function doubtWords(s, d, unit = 1) {
  const say = (kx, ky) => {
    const x = scaleLabel(s.inchesPerPt * kx, s.display, unit);
    return s.yInchesPerPt ? `H ${x} · V ${scaleLabel(s.yInchesPerPt * ky, s.display, unit)}` : x;
  };
  return { is: say(1, 1), meant: say(d.x, d.y) };
}

// The same scale on paper, for a page whose units are `k` times as big.
export const scaleTimes = (sc, k) => (k === 1 ? { ...sc } : { ...sc, inchesPerPt: sc.inchesPerPt * k, ...(sc.yInchesPerPt ? { yInchesPerPt: sc.yInchesPerPt * k } : {}) });

// A scale for page `to`, taken from page `from`'s: the same on paper, and still in doubt if it was.
export function scaleForPage(sc, from, to) {
  if (from === to) return { ...sc };
  const d = scaleDoubt({ scale: sc }, paperUnit(from));
  return { ...scaleTimes(sc, paperUnit(to) / paperUnit(from)), ...(d ? { doubt: d } : {}) };
}

// A viewport's known points (a profile's datum, coordinates) go with the drawing under it.
export function movePoints(v, map) {
  const o = { ...v };
  if (o.profile?.pt) o.profile = { ...o.profile, pt: map(o.profile.pt) };
  if (o.coords?.a?.pt && o.coords?.b?.pt) o.coords = { ...o.coords, a: { ...o.coords.a, pt: map(o.coords.a.pt) }, b: { ...o.coords.b, pt: map(o.coords.b.pt) } };
  return o;
}

// A scale whose drawing became `s` times as big: each point of it is worth less, and the printed
// scale changed, so its name says the new one (e.g. 1/4" = 1' → 1" = 6.55').
// `unit`: the points in one unit of the page it ends up on; `doubt`: what was doubtful about it.
export function resizedScale(sc, s, unit = 1, doubt = null) {
  const x = sc.inchesPerPt / s;
  const y = sc.yInchesPerPt ? sc.yInchesPerPt / s : null;
  const cal = isCalibrated(sc.label) ? ' (calibrated)' : '';
  const xl = scaleLabel(x, sc.display, unit);
  const yl = y ? scaleLabel(y, sc.display, unit) : null;
  const o = y ? { ...sc, inchesPerPt: x, yInchesPerPt: y, xLabel: xl, yLabel: yl, label: `H ${xl} · V ${yl}${cal}` } : { ...sc, inchesPerPt: x, label: `${xl}${cal}` };
  if (doubt) o.doubt = doubt; else delete o.doubt;
  return o;
}

// A page scale or viewport (v) carried onto a new sheet, where its drawing may be bigger or smaller
// (another paper size) or the page turned: real lengths stay what they were. T: the matrix that takes
// the old page's points to the new one's. from, to: { turn, unit } of the two pages. Returns its scale
// and known points, for its copy: { scale, profile, coords } (those it has), `resized` if each point is
// worth something else now, and `lost`: those of 'profile' and 'coords' that can't go along, as they'd read wrong:
// stations run across the sheet as it's shown, and coordinates have one scale for every direction.
export function carriedScale(v, T, from, to) {
  const c = movePoints(v, ([x, y]) => [+(T[0] * x + T[2] * y + T[4]).toFixed(3), +(T[1] * x + T[3] * y + T[5]).toFixed(3)]);
  const same = (a, b) => Math.abs(a / b - 1) < 0.001;
  const [o, n] = [axes(from.turn || 0), axes(to.turn || 0)];
  const along = (q) => { const w = [T[0] * q[0] + T[2] * q[1], T[1] * q[0] + T[3] * q[1]]; const l = Math.hypot(...w); return { l, x: (w[0] * n.U[0] + w[1] * n.U[1]) / l, y: (w[0] * n.V[0] + w[1] * n.V[1]) / l }; };
  const [u, w] = [along(o.U), along(o.V)]; // (where the old sheet's across and up go, as the new one is shown)
  const keeps = { profile: u.x > 0.9999 && w.y > 0.9999, coords: same(u.l, w.l) && Math.abs(u.x * w.x + u.y * w.y) < 0.001 };
  const out = {};
  const lost = ['profile', 'coords'].filter((k) => c[k] && !keeps[k]);
  for (const k of ['profile', 'coords']) if (c[k] && keeps[k]) out[k] = c[k];
  if (lost.length) out.lost = lost;
  const sc = v.scale;
  if (!(sc?.inchesPerPt > 0)) return sc ? { ...out, scale: sc } : out;
  const [x, y] = [sc.inchesPerPt, sc.yInchesPerPt || sc.inchesPerPt];
  const det = T[0] * T[3] - T[1] * T[2];
  // What one point along q on the new page comes to, by the old page's scale.
  const worth = (q) => {
    const w = [(T[3] * q[0] - T[2] * q[1]) / det, (T[0] * q[1] - T[1] * q[0]) / det];
    return Math.hypot((w[0] * o.U[0] + w[1] * o.U[1]) * x, (w[0] * o.V[0] + w[1] * o.V[1]) * y);
  };
  const [nx, ny] = [worth(n.U), worth(n.V)];
  const unit = to.unit || 1;
  const swapped = Math.abs(u.y) > Math.abs(u.x); // (what was across is now up)
  const turned = swapped && !!sc.yInchesPerPt; // (its two scales change places, and what's doubtful about each)
  if (!turned && same(nx, x) && same(ny, y) && unit === (from.unit || 1)) return { ...out, scale: { ...sc } };
  const doubt = scaleDoubt(v, from.unit || 1);
  const resized = !same(nx * unit, x * (from.unit || 1)) || !same(ny * unit, y * (from.unit || 1)) || undefined;
  if (!turned && same(nx / x, ny / y)) return { ...out, scale: resizedScale(sc, x / nx, unit, doubt), resized };
  // Stretched more one way than the other (or its two scales change places): one for each way.
  const [xl, yl] = [scaleLabel(nx, sc.display, unit), scaleLabel(ny, sc.display, unit)];
  const scale = { ...sc, inchesPerPt: nx, yInchesPerPt: ny, xLabel: xl, yLabel: yl, label: `H ${xl} · V ${yl}${isCalibrated(sc.label) ? ' (calibrated)' : ''}` };
  delete scale.doubt;
  if (doubt) { // (one scale for both ways has its doubt under x: it's about both)
    const both = sc.yInchesPerPt ? doubt : { ...doubt, y: doubt.x, ...(doubt.unknown ? { unknown: 'xy' } : {}) };
    scale.doubt = swapped ? { ...both, x: both.y, y: both.x, ...(both.unknown ? { unknown: { x: 'y', y: 'x' }[both.unknown] || both.unknown } : {}) } : both;
  }
  return { ...out, scale, resized };
}

// Scales a markup's geometry about the PDF origin (to follow content scaled with resizePages).
// `unit`: the points in one unit of the page it ends up on (its own page's: resizing keeps them).
export function scaleItem(it, s, unit = paperUnit(it.page)) {
  const m = (p) => [p[0] * s, p[1] * s];
  let o = { ...it };
  if (o.pts) o.pts = o.pts.map(m);
  if (o.rect) o.rect = [...m(o.rect.slice(0, 2)), ...m(o.rect.slice(2))];
  if (o.quads) o.quads = o.quads.map((q) => q.map(m));
  if (o.cutouts) o.cutouts = o.cutouts.map((h) => h.map(m));
  if (o.clouds) o.clouds = o.clouds.map((h) => h.map(m));
  if (o.knees) o.knees = o.knees.map((k) => k && m(k));
  if (o.leaders) o.leaders = o.leaders.map((L) => ({ ...L, tip: m(L.tip), ...(L.knee ? { knee: m(L.knee) } : {}) }));
  if (o.width) o.width *= s;
  if (o.fontSize) o.fontSize = +(o.fontSize * s).toFixed(2);
  if (o.size && o.type === 'count') o.size *= s;
  if (o.type === 'viewport') {
    o = movePoints(o, m);
    if (o.scale) o.scale = resizedScale(o.scale, s, unit, scaleDoubt(it, unit));
  }
  return o;
}

// A page turned a quarter turn: across and up change places, so the scale (and what's doubtful) does.
export function swapScale(s) {
  if (!s?.yInchesPerPt) return s;
  const xL = s.yLabel; const yL = s.xLabel;
  const cal = isCalibrated(s.label) && !isCalibrated(s.yLabel) ? ' (calibrated)' : '';
  return {
    ...s, inchesPerPt: s.yInchesPerPt, yInchesPerPt: s.inchesPerPt, xLabel: xL, yLabel: yL,
    ...(xL && yL ? { label: `H ${xL} · V ${yL}${cal}` } : {}),
    ...(s.doubt ? { doubt: { ...s.doubt, x: s.doubt.y, y: s.doubt.x, ...(s.doubt.unknown ? { unknown: { x: 'y', y: 'x' }[s.doubt.unknown] || s.doubt.unknown } : {}) } } : {}),
  };
}

// A viewport's copy on a stitched page. map: its sheet's points → the new page's (which is upright and
// in plain points). Its box is the caller's; this does its scale and known points.
export function stitchedScale(v, map) {
  const o = map([0, 0]);
  const { U } = axes(pageTurn(v.page)); // (its sheet's across, as shown)
  const p = map(U);
  const f = Math.hypot(p[0] - o[0], p[1] - o[1]); // how much bigger it's drawn there
  const turn = ((Math.round((Math.atan2(p[1] - o[1], p[0] - o[0]) * 180) / Math.PI * 10) / 10) % 360 + 360) % 360;
  let c = movePoints(v, map);
  // Stations run across the sheet and elevations up it: with the sheet turned, they'd be read the wrong way.
  if (c.profile && turn >= 0.1) { c = { ...c }; delete c.profile; }
  if (!c.scale) return c;
  const same = Math.abs(f - 1) < 1e-6 && paperUnit(v.page) === 1;
  let scale = same ? { ...c.scale } : resizedScale(c.scale, f, 1, scaleDoubt(v));
  if (turn === 90 || turn === 270) scale = swapScale(scale);
  return { ...c, scale };
}

// Would one scale do for a stitched page? pieces: [{ page, toRoot (its points → the first's), scale }],
// the first's (`root`: { page, scale }) being the new page's. Returns the pieces it's wrong for, with
// how many times as long their lengths would read: [{ i, times }]. Those with no scale say nothing.
export function stitchMisfits(root, pieces, within) {
  const { U, V } = axes(pageTurn(root.page));
  const dirs = [U, V, [(U[0] + V[0]) / Math.SQRT2, (U[1] + V[1]) / Math.SQRT2]];
  const out = [];
  pieces.forEach((pc, i) => {
    if (!pc.scale) return;
    const [a, b, c, d] = pc.toRoot;
    const det = a * d - b * c;
    let worst = 1;
    for (const q of dirs) {
      const own = [(d * q[0] - c * q[1]) / det, (a * q[1] - b * q[0]) / det]; // the same line on its own sheet
      const times = realLength([0, 0], q, root.scale, root.page) / realLength([0, 0], own, pc.scale, pc.page);
      if (Math.abs(Math.log(times)) > Math.abs(Math.log(worst))) worst = times;
    }
    if (Math.abs(worst - 1) > within) out.push({ i, times: worst });
  });
  return out;
}

// The part of a stitched piece (poly: what's kept of its sheet) that a viewport covers: its box on the new
// page, or null if it's nowhere on the piece. It stops where the piece does, so it doesn't reach the next
// sheet's drawing. `pad`: that much more (or less) all round, for points right on the edge.
export function stitchedBox(v, poly, map, pad = 0) {
  const [x0, x1] = [Math.min(v.rect[0], v.rect[2]), Math.max(v.rect[0], v.rect[2])];
  const [y0, y1] = [Math.min(v.rect[1], v.rect[3]), Math.max(v.rect[1], v.rect[3])];
  let p = poly;
  for (const [i, edge, dir] of [[0, x0, 1], [0, x1, -1], [1, y0, 1], [1, y1, -1]]) {
    const inside = (q) => (q[i] - edge) * dir >= 0;
    p = p.flatMap((q, n) => {
      const r = p[(n + 1) % p.length];
      if (inside(q) === inside(r)) return inside(q) ? [q] : [];
      const t = (edge - q[i]) / (r[i] - q[i]);
      const cut = [q[0] + (r[0] - q[0]) * t, q[1] + (r[1] - q[1]) * t];
      return inside(q) ? [q, cut] : [cut];
    });
  }
  if (p.length < 3 || polyArea(p) < 1e-6) return null;
  const b = bounds(p.map(map));
  return [b[0] - pad, b[1] - pad, b[2] + pad, b[3] + pad];
}

// Measurements copied onto another page that wouldn't measure there what they do now. copies: [{ from, to,
// map (from's page's points → to's), ... }]; before, after: the markups each goes by. Returns the copies
// that change, each with times (how many times as long it would read; null: it would have no scale) and
// v (the viewport it would go by). One with no scale now has nothing to lose.
const BY_SCALE = new Set(['measure', 'dim', 'polylength', 'area', 'volume', 'radius', 'grade']);
export function scaleChanges(before, after, copies, within) {
  const out = [];
  for (const c of copies) {
    if (!c.from.pts?.length || !(BY_SCALE.has(c.from.type) || c.from.alignment)) continue;
    const was = viewportFor(before, c.from)?.scale;
    if (!was) continue;
    const v = viewportFor(after, c.to);
    if (!v) { out.push({ ...c, times: null, v: null }); continue; }
    const [o, x, y] = [[0, 0], [1, 0], [0, 1]].map(c.map);
    const toRoot = [x[0] - o[0], x[1] - o[1], y[0] - o[0], y[1] - o[1]];
    const [bad] = stitchMisfits({ page: c.to.page, scale: v.scale }, [{ page: c.from.page, toRoot, scale: was }], within);
    if (bad) out.push({ ...c, times: bad.times, v });
  }
  return out;
}
