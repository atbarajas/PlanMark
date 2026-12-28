// Pasting at a picked point (Copy with Base Point), and keeping the real-world size when the sheets'
// scales differ.
//
// A calibration is { x, y, label }: real inches per PDF point along the sheet's on-screen across (x)
// and up (y) directions. They differ on a profile with a separate vertical scale (measure.js
// realLength measures that way too). null where there's no scale: then lengths are paper inches and
// a real-world size can't be kept.
import { viewportAt, viewportFor } from './measure.js';
import { axes } from './geometry.js';
import { moveItem } from './sets.js';

export function calOfScale(sc) {
  return sc?.inchesPerPt > 0 ? { x: sc.inchesPerPt, y: sc.yInchesPerPt > 0 ? sc.yInchesPerPt : sc.inchesPerPt, label: sc.label || '' } : null;
}

// The scale a markup measures at, as the measurements work it out (the viewport most of its points
// are in, the first point's on a tie); a box by its middle.
export function calOfItem(items, it) {
  const vp = it.pts?.length ? viewportFor(items, it) : it.rect ? viewportAt(items, it.page, [(it.rect[0] + it.rect[2]) / 2, (it.rect[1] + it.rect[3]) / 2]) : null;
  return calOfScale(vp?.scale);
}

export const sameCal = (a, b) => (!a || !b ? a === b : Math.abs(a.x / b.x - 1) < 0.005 && Math.abs(a.y / b.y - 1) < 0.005);

// The one scale a set of markups measures at: { cal } (cal null: no scale), or { mixed: true }.
// (Viewports themselves are left out: they are the scale.)
export function calOfItems(items, list) {
  let first;
  for (const it of list) {
    if (it.type === 'viewport') continue;
    const c = calOfItem(items, it);
    if (first === undefined) first = c;
    else if (!sameCal(first, c)) return { mixed: true };
  }
  return { cal: first ?? null };
}

// The map for a paste: a point's offset from the base point, along the copied sheet's on-screen
// across and up, times kx and ky, laid out along this sheet's across and up from pt. So a sheet
// turned differently gets the paste turned with it (it looks the same on screen).
export function pasteMap(srcRot, base, dstRot, pt, kx = 1, ky = 1) {
  const S = axes(srcRot || 0);
  const D = axes(dstRot || 0);
  return (p) => {
    const v = [p[0] - base[0], p[1] - base[1]];
    const u = (v[0] * S.U[0] + v[1] * S.U[1]) * kx;
    const w = (v[0] * S.V[0] + v[1] * S.V[1]) * ky;
    return [pt[0] + u * D.U[0] + w * D.V[0], pt[1] + u * D.U[1] + w * D.V[1]];
  };
}

// Boxes that hold their own shape (text, callouts, stamps): when stretched one way more than the
// other they keep their shape, their middle going where it should, at the size across gives.
const KEEP_SHAPE = new Set(['text', 'callout', 'cloudplus', 'stamp', 'typewriter']);

// The pasted copies (new ids; src: { items, base, rot }). k = [across, up]; factor: typed scale.
export function pasteGeometry(src, page, rot, pt, k = [1, 1], factor = 1) {
  const [kx, ky] = [k[0] * factor, k[1] * factor];
  const map = pasteMap(src.rot, src.base, rot, pt, kx, ky);
  const uneven = Math.abs(kx - ky) > 1e-9 * Math.max(kx, ky);
  const turned = (axes(src.rot || 0).U[0] !== 0) !== (axes(rot || 0).U[0] !== 0); // a quarter turn between them
  return src.items.map((o) => {
    const it = moveItem(o, map, page);
    if (uneven && o.rect && KEEP_SHAPE.has(o.type)) {
      const r = o.rect;
      const c = map([(r[0] + r[2]) / 2, (r[1] + r[3]) / 2]);
      const [w, h] = [Math.abs(r[2] - r[0]) / 2 * kx, Math.abs(r[3] - r[1]) / 2 * kx];
      const [hw, hh] = turned ? [h, w] : [w, h];
      it.rect = [c[0] - hw, c[1] - hh, c[0] + hw, c[1] + hh];
    }
    return it;
  });
}

// What can't be stretched one way more than the other without changing its shape or what it
// measures: curved sides, turned boxes, radius / diameter circles (one type, asDiameter), arcs, and
// angle measurements (they read the angle as drawn, which stretching one way changes).
export const stretchRefused = (it) => (it.bend || []).some((b) => Math.abs(b || 0) > 1e-9) || Math.abs(it.angle || 0) > 0.05 || it.type === 'radius' || it.type === 'arc' || it.type === 'angle';

// Pasting at the same real-world size with the base point at pt on page `page` of a document whose
// markups are `items`. place(k) makes the copies for multipliers k. The scale used is the one the
// pasted markups themselves would measure at, from where they land (as the measurements do), not
// just the scale under the base point; if they'd land in another viewport, that one's scale is
// tried. Returns { k, items, from, to }, or { why } when the real-world size can't be kept.
export function realPasteAt(src, items, page, pt, place) {
  if (src.cal?.mixed) return { why: 'the copied markups are at different scales' };
  const from = src.cal?.cal;
  if (!from) return { why: 'where it was copied has no scale' };
  const here = items.filter((x) => x.page === page);
  let to = calOfScale(viewportAt(items, page, pt)?.scale);
  if (!to) { // (no scale under the base point: the scale of the viewport the copies land in, if any)
    const probe = place([1, 1]);
    const got = calOfItems([...here, ...probe], probe);
    if (got.mixed) return { why: 'it would land across areas of different scales' };
    to = got.cal;
  }
  for (let n = 0; n < 2; n++) {
    if (!to) return { why: 'this spot has no scale' };
    const k = [from.x / to.x, from.y / to.y];
    const made = place(k);
    const got = calOfItems([...here, ...made], made);
    if (got.mixed) return { why: 'it would land across areas of different scales' };
    if (!got.cal) return { why: 'it would land where there is no scale' };
    if (sameCal(got.cal, to)) {
      if (Math.abs(k[0] / k[1] - 1) > 1e-6 && src.items.some(stretchRefused)) return { why: 'the scales differ across and up here, and curved or turned markups can\'t be stretched one way only' };
      return { k, items: made, from, to };
    }
    to = got.cal; // (they land in another viewport: try its scale)
  }
  return { why: 'it would land across areas of different scales' };
}
