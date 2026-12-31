// Stitch sheets: drawings split across match lines (a long road on C-101, C-102, C-103…) put back
// together into one continuous page, at full size, so the whole plan can be read, marked up and
// measured in one place.
//
// Each sheet is shown as it appears on screen (its rotation and crop applied), trimmed to the part
// to keep (usually up to the match line), and placed on a big canvas. Positions are in "display"
// points: x right, y down, from a sheet's top-left. The new page holds each kept part as a copy of
// the sheet's own drawing (vector, not a picture), so text stays sharp and searchable.
import { PDFDocument, pushGraphicsState, popGraphicsState, moveTo, lineTo, closePath, clip, endPath } from '../vendor/pdf-lib.esm.min.js';
import { apply, translate, keptPolygon, bounds, compose } from './matchline.js';

const norm = (r) => (((r % 360) + 360) % 360);

// How a page's own coordinates (PDF points, y up) relate to the page as shown (y down, from its
// top-left, at 100%), for a crop box { x, y, width, height } and a /Rotate.
export function displayMap(cb, rot) {
  const { x: x0, y: y0, width: w, height: h } = cb;
  const x1 = x0 + w;
  const y1 = y0 + h;
  const r = norm(rot);
  const side = r % 180 !== 0;
  const toDisp = {
    0: ([px, py]) => [px - x0, y1 - py],
    90: ([px, py]) => [py - y0, px - x0],
    180: ([px, py]) => [x1 - px, py - y0],
    270: ([px, py]) => [y1 - py, x1 - px],
  }[r];
  const toPdf = {
    0: ([dx, dy]) => [x0 + dx, y1 - dy],
    90: ([dx, dy]) => [x0 + dy, y0 + dx],
    180: ([dx, dy]) => [x1 - dx, y0 + dy],
    270: ([dx, dy]) => [x1 - dy, y1 - dx],
  }[r];
  return { toDisp, toPdf, w: side ? h : w, h: side ? w : h };
}

// The stitched page's size and, for each sheet, how a point on it (its own PDF points) lands on the
// new page (PDF points). sheets: [{ index, keep: [x0, y0, x1, y1] (display points on that sheet),
// clips (half-planes cutting the kept part, e.g. at a match line), and T, the affine map from the
// sheet's display points onto the canvas (turned and moved), or at: [X, Y], where the kept part's
// top-left sits when it isn't turned }], maps: per sheet a displayMap.
export const sheetT = (s) => s.T || translate(s.at[0] - s.keep[0], s.at[1] - s.keep[1]);

export function stitchLayout(sheets, maps, margin = 0) {
  const polys = sheets.map((s) => keptPolygon(s.keep, s.clips).map((p) => apply(sheetT(s), p)));
  const all = bounds(polys.flat());
  const minX = all[0] - margin;
  const minY = all[1] - margin;
  const W = all[2] + margin - minX;
  const H = all[3] + margin - minY;
  const place = sheets.map((s, k) => {
    const m = maps[k];
    const T = sheetT(s);
    // Sheet display point → canvas → new page (y up from the bottom).
    const map = (p) => { const d = apply(T, m.toDisp(p)); return [d[0] - minX, H - (d[1] - minY)]; };
    const poly = polys[k].map((q) => [q[0] - minX, q[1] - minY]); // the kept part on the new page, display
    const keepRect = bounds(poly);
    return { map, poly, keepRect };
  });
  return { width: W, height: H, place };
}

// The affine matrix [a b c d e f] of a map that is affine (found from three points).
function matrixOf(map) {
  const o = map([0, 0]);
  const x = map([1, 0]);
  const y = map([0, 1]);
  return [x[0] - o[0], x[1] - o[1], y[0] - o[0], y[1] - o[1], o[0], o[1]];
}

const MAX = 14400; // PDF pages are at most 200 in on a side

// Adds the stitched page at `at` (page index). Returns { bytes, width, height, maps } where maps[k]
// moves a point of sheets[k] onto the new page (for its markups).
export async function stitchPages(bytes, sheets, { at = null, margin = 0 } = {}) {
  if (sheets.length < 1) throw new Error('Pick the sheets to stitch.');
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const pages = doc.getPages();
  const maps = sheets.map((s) => {
    const p = pages[s.index];
    if (!p) throw new Error(`There's no page ${s.index + 1}.`);
    return displayMap(p.getCropBox(), p.getRotation().angle);
  });
  const lay = stitchLayout(sheets, maps, margin);
  if (lay.width > MAX + 0.5 || lay.height > MAX + 0.5) {
    throw new Error(`The stitched page would be ${Math.round(lay.width / 72)} × ${Math.round(lay.height / 72)} in, and a PDF page can be at most 200 in on a side. Trim the sheets closer to their match lines, or stitch fewer at a time.`);
  }
  const W = Math.min(MAX, lay.width);
  const H = Math.min(MAX, lay.height);
  const embedded = [];
  for (let k = 0; k < sheets.length; k++) {
    const s = sheets[k];
    const m = maps[k];
    const corners = [[s.keep[0], s.keep[1]], [s.keep[2], s.keep[3]]].map(m.toPdf);
    const bb = {
      left: Math.min(corners[0][0], corners[1][0]), right: Math.max(corners[0][0], corners[1][0]),
      bottom: Math.min(corners[0][1], corners[1][1]), top: Math.max(corners[0][1], corners[1][1]),
    };
    // The sheet's drawing, clipped to the part kept and moved (and turned) into place.
    embedded.push(await doc.embedPage(pages[s.index], bb, matrixOf(lay.place[k].map)));
  }
  const page = doc.insertPage(at ?? doc.getPageCount(), [W, H]);
  embedded.forEach((e, k) => {
    // A sheet that's turned, or cut along a match line, is clipped to its kept part on the new page.
    const { poly } = lay.place[k];
    const cut = sheets[k].T && (sheets[k].T[1] || sheets[k].T[2]) || sheets[k].clips?.length;
    if (cut) {
      page.pushOperators(pushGraphicsState(), ...poly.map((q, i) => (i ? lineTo : moveTo)(q[0], H - q[1])), closePath(), clip(), endPath());
    }
    page.drawPage(e, { x: 0, y: 0, xScale: 1, yScale: 1 });
    if (cut) page.pushOperators(popGraphicsState());
  });
  return { bytes: await doc.save(), width: W, height: H, maps: lay.place.map((p) => p.map), keepRects: lay.place.map((p) => p.keepRect), polys: lay.place.map((p) => p.poly) };
}

// ---- stitching by regions and match lines (stitchplan.js) ----

// Where stitchRegions puts each piece: { finals (each piece's page's points → the new page's), width, height,
// shrink }. box, rot: the first piece's page's crop box { x, y, width, height } and rotation.
export function placeRegions(box, rot, pieces, margin = 36) {
  // The first sheet as it's shown (its rotation), y up: the new page's way up.
  const dm = displayMap(box, rot);
  const R = matrixOf((p) => { const d = dm.toDisp(p); return [d[0], -d[1]]; });
  const Ms = pieces.map((pc) => compose(R, pc.toRoot));
  const world = pieces.map((pc, k) => pc.poly.map((p) => apply(Ms[k], p)));
  const all = world.flat();
  if (!all.length || pieces.some((pc) => pc.poly.length < 3)) throw new Error('Nothing of the sheets is left to stitch: check the regions, and which side of each match line is kept.');
  const [x0, y0, x1, y1] = bounds(all);
  const shrink = Math.min(1, (MAX - 2 * margin) / (x1 - x0), (MAX - 2 * margin) / (y1 - y0));
  const F = [shrink, 0, 0, shrink, margin - x0 * shrink, margin - y0 * shrink];
  const width = (x1 - x0) * shrink + 2 * margin;
  const height = (y1 - y0) * shrink + 2 * margin;
  return { finals: Ms.map((M) => compose(F, M)), width, height, shrink };
}

// One new page of joined regions: pieces [{ page, poly (that page's own PDF points), toRoot (affine:
// that page's points → the first piece's page's points) }]. The first piece's sheet sets which way is
// up (its rotation). Past 200 in on a side, everything is shrunk to fit (shrink < 1; the scale goes with
// it). Returns { bytes, width, height, shrink, maps } (maps[k]: piece k's page points → the new page's).
// The new page's drawing is the sheets' own (vector), clipped to each kept part. Adapted from
// redcolumn's stitchPages (apps/web/src/documents/stitchPages.ts), Copyright Colby Gallagher and the
// redcolumn contributors, Apache License 2.0 (vendor/NOTICE-redcolumn.txt). Changed for PlanMark: plain
// JavaScript; the pieces are regions of sheets (src/stitchplan.js), not whole sheets, in the sheets'
// own PDF points.
export async function stitchRegions(bytes, pieces, { at = null, margin = 36 } = {}) {
  if (pieces.length < 1) throw new Error('Nothing to stitch.');
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const pages = doc.getPages();
  const root = pages[pieces[0].page];
  if (!root) throw new Error(`There's no page ${pieces[0].page + 1}.`);
  const { finals, width: W, height: H, shrink } = placeRegions(root.getCropBox(), root.getRotation().angle, pieces, margin);
  const embedded = [];
  for (let k = 0; k < pieces.length; k++) {
    const pg = pages[pieces[k].page];
    if (!pg) throw new Error(`There's no page ${pieces[k].page + 1}.`);
    const b = bounds(pieces[k].poly);
    // (a blank sheet, with no drawing at all, adds nothing: pdf-lib can't embed a page with no content)
    embedded.push(pg.node.Contents() ? await doc.embedPage(pg, { left: b[0], bottom: b[1], right: b[2], top: b[3] }, finals[k]) : null);
  }
  const page = doc.insertPage(at ?? doc.getPageCount(), [W, H]);
  embedded.forEach((e, k) => {
    if (!e) return;
    const poly = pieces[k].poly.map((p) => apply(finals[k], p));
    page.pushOperators(pushGraphicsState(), ...poly.map((q, i) => (i ? lineTo : moveTo)(q[0], q[1])), closePath(), clip(), endPath());
    page.drawPage(e, { x: 0, y: 0, xScale: 1, yScale: 1 });
    page.pushOperators(popGraphicsState());
  });
  return { bytes: await doc.save(), width: W, height: H, shrink, maps: finals.map((m) => (p) => apply(m, p)) };
}
