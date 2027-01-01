// Bluebeam's PDF content tools: Snapshot (an image of an area), Snapshot Content (the area's own
// vector content), Cut Content (that, then erase it) and Erase Content (remove what's in an area,
// with no box drawn, using the redaction code).
//
// Snapshots become stamp artwork (assets): a pasted snapshot is a stamp markup, so it can be moved,
// resized, flattened and saved like any other.
import { PDFDocument, PDFName, PDFArray, PDFDict, PDFRef, PDFStream, ParseSpeeds, rgb } from '../vendor/pdf-lib.esm.min.js';
import * as pdfjsLib from '../vendor/pdf.min.mjs';
import { tokenize, decodeStream } from './textedit.js';
import { applyRedactions, FAR } from './redact.js';
import { splitOwned } from './pages.js';
import { pruneResources, shownByFile } from './pdfio.js';

const norm = (r) => [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])];

// The four boxes around `r` (everything outside it), out to well past any page.
function outside(r) {
  const F = FAR; // (anything drawn beyond it stops a Snapshot's trim: see FAR)
  return [[-F, -F, F, r[1]], [-F, r[3], F, F], [-F, r[1], r[0], r[3]], [r[2], r[1], F, r[3]]];
}

// A one-page PDF holding just what's drawn inside `rect` (PDF space) on page `pageIndex`: text,
// linework and images, cut at the edges, the page's rotation kept. Markups aren't included.
// kinds: { text, graphics, images } (true by default): what to take (Content's filters).
const ALL = { text: true, graphics: true, images: true };
const allKinds = (k) => !k || (k.text !== false && k.graphics !== false && k.images !== false);
const others = (k) => ({ text: k.text === false, graphics: k.graphics === false, images: k.images === false });

// byMiddle: a letter belongs to the area if its middle is inside (so Move, which lifts the area and
// erases it, takes each letter on the edge exactly once instead of losing it).
// background: the page stays responsive while it's made (see applyRedactions).
// poly (strict only): a polygon area inside `rect` whose sides run straight across or up and down:
// what's outside it is taken out exactly too, not only clipped (a clip hides, it doesn't remove).
// One with slanted sides is cut along those as well (outlineCuts); it throws for one that can't be
// (it crosses itself, or has very many corners): see snapshotContentPoly and Snapshot, which then
// keep a picture.
// What's left keeps only the resources it uses (a picture or form outside the area isn't carried
// along unseen), in a fresh file holding nothing else; if that can't be made sure of, it throws.
// strict: throw rather than keep resources it couldn't check (a Snapshot: kept in files as artwork).
export async function snapshotContent(bytes, pageIndex, rect, approxWidth, kinds = null, byMiddle = false, { background = false, poly = null, strict = true } = {}) {
  const r = norm(rect);
  const src = await PDFDocument.load(bytes, { updateMetadata: false });
  const out = await PDFDocument.create();
  const [page] = await out.copyPages(src, [pageIndex]);
  out.addPage(page);
  page.node.delete(PDFName.of('Annots'));
  const one = await out.save();
  // Everything outside the box is removed (not just hidden), so the snapshot stays small.
  const outline = poly?.length > 2 && strict ? poly : null;
  const slanted = outline && !rectilinear(outline);
  const away = [...outside(r), ...(outline && !slanted ? outsidePolygon(outline, r) : [])];
  let { bytes: trimmed } = await applyRedactions(one, new Map([[0, away.map((b) => ({ rect: b, fill: null, text: byMiddle }))]]), { approxWidth, background, sanitize: strict, area: r, outline, cuts: slanted ? outlineCuts(outline) : [] });
  // Only some kinds: the others inside go too. (Content filtering only, after the cleaning above:
  // forms are gone into, keeping the kinds asked for in them; pictures left out go whole.)
  if (!allKinds(kinds)) ({ bytes: trimmed } = await applyRedactions(trimmed, new Map([[0, [{ rect: r, fill: null }]]]), { approxWidth, kinds: others(kinds), background, whole: strict }));
  const doc = await PDFDocument.load(trimmed, { updateMetadata: false });
  const p = doc.getPage(0);
  p.setMediaBox(r[0], r[1], r[2] - r[0], r[3] - r[1]);
  p.setCropBox(r[0], r[1], r[2] - r[0], r[3] - r[1]);
  for (const k of ['BleedBox', 'TrimBox', 'ArtBox']) p.node.delete(PDFName.of(k));
  return keepOnlyUsed(doc, strict);
}

// The one page of `doc` in a fresh file with only the resources its drawing uses (pdf-lib writes every
// object it has read, used or not: what was taken out would still be in the file). Throws if some of
// it couldn't be read to be sure.
async function keepOnlyUsed(doc, strict = true) {
  // (only what draws it: links, beads, actions, tags or thumbnails could reach other pages or objects)
  const node = doc.getPage(0).node;
  const keep = new Set(['Type', 'Parent', 'MediaBox', 'CropBox', 'Rotate', 'Resources', 'Contents', 'Group', 'UserUnit']);
  for (const k of node.keys()) if (!keep.has(k.decodeText ? k.decodeText() : String(k).slice(1))) node.delete(k);
  if (pruneResources(doc) && strict) throw new Error('some of the area\'s drawing couldn\'t be read to take out what it doesn\'t use');
  const out = await PDFDocument.create({ updateMetadata: false });
  const [pg] = await out.copyPages(doc, [0]);
  out.addPage(pg);
  if (strict) checkRefs(out);
  return out.save();
}

// Every picture and form the kept drawing draws (/X Do) and every graphics state it sets (gs, and
// the soft mask group in it) is there, in the drawing and in every form, soft mask group and tiling
// pattern it reaches. Throws if one isn't (the snapshot is then kept as a picture rather than with
// missing artwork). (Fonts aren't checked: a sheet's own drawing can name a font it doesn't hold, as
// form fields' text often does, and readers then use a standard one.)
export function checkRefs(doc) {
  const ctx = doc.context;
  const look = (o) => (o instanceof PDFRef ? ctx.lookup(o) : o);
  const list = (res, key) => { const d = look(res?.get?.(PDFName.of(key))); return d instanceof PDFDict ? d : null; };
  const done = new Set();
  const missing = (what, name) => { throw new Error(`the kept drawing uses ${what} /${name}, which isn't there`); };
  const walk = (stream, res, depth) => {
    if (depth > 40) throw new Error('drawing nested too deep to check');
    if (done.has(stream)) return;
    done.add(stream);
    const own = look(stream.dict?.get(PDFName.of('Resources')));
    const r = own instanceof PDFDict ? own : res;
    walkBytes(decodeStream(stream), r, depth);
  };
  const walkBytes = (bytes, res, depth) => {
    const t = tokenize(bytes);
    for (let i = 0; i < t.length; i++) {
      const tk = t[i];
      if (tk.t !== 'op') continue;
      const nameAt = (k) => (t[i - k]?.t === 'name' ? t[i - k].v : null);
      if (tk.v === 'Do') {
        const nm = nameAt(1);
        const x = nm && look(list(res, 'XObject')?.get(PDFName.of(nm)));
        if (!(x instanceof PDFStream)) missing('the picture or form', nm);
        if (String(x.dict.get(PDFName.of('Subtype'))) === '/Form') walk(x, res, depth + 1);
      } else if (tk.v === 'gs') {
        const nm = nameAt(1);
        const g = nm && look(list(res, 'ExtGState')?.get(PDFName.of(nm)));
        if (!(g instanceof PDFDict)) missing('the graphics state', nm);
        const sm = look(g.get(PDFName.of('SMask')));
        const grp = sm instanceof PDFDict && look(sm.get(PDFName.of('G')));
        if (grp instanceof PDFStream) walk(grp, res, depth + 1);
      } else if (tk.v === 'scn' || tk.v === 'SCN') {
        const nm = nameAt(1);
        if (!nm) continue;
        const pat = look(list(res, 'Pattern')?.get(PDFName.of(nm)));
        if (pat instanceof PDFStream) walk(pat, res, depth + 1); // (a tiling pattern's own pictures and forms)
      }
    }
  };
  const page = doc.getPage(0);
  const res = look(page.node.get(PDFName.of('Resources')));
  const contents = look(page.node.get(PDFName.of('Contents')));
  const streams = contents instanceof PDFArray ? contents.asArray().map(look) : contents ? [contents] : [];
  const parts = streams.map((st) => decodeStream(st));
  const all = new Uint8Array(parts.reduce((n, c) => n + c.length + 1, 0));
  let o = 0;
  for (const c of parts) { all.set(c, o); o += c.length; all[o++] = 10; }
  walkBytes(all, res instanceof PDFDict ? res : null, 0);
}

// Boxes covering what's inside `r` but outside the polygon (even-odd), in bands: within a band no
// corner falls, so each side is straight and what's inside lies within the span its ends make; what's
// beyond that span, the box takes out. Left over: slivers along slanted sides (clipped by the caller).
// A polygon whose sides all run straight across or straight up and down (an L, a U, steps): what's
// outside it is boxes exactly, so it can be taken out exactly.
export const rectilinear = (poly) => poly.length > 2 && poly.every((a, i) => { const b = poly[(i + 1) % poly.length]; return Math.abs(a[0] - b[0]) < 1e-6 || Math.abs(a[1] - b[1]) < 1e-6; });

// What's outside a polygon of any shape, as cuts that can be made exactly: each a box in a space of its
// own, { m: from the page to that space, box }. Beyond each side of the hull around it: everything past
// a line, so a box in a space turned to that line. What's between the hull and a dent in the outline is
// made triangles, and a triangle is just three parallelograms, one at each corner, half its sides long:
// boxes in spaces whose axes run along those two sides. A line drawn right along the outline itself
// stays (half of it is inside); one along a hull side across a dent goes.
// Throws if the outline crosses itself, or needs more cuts than are worth making (each goes through
// the drawing once).
const MAX_CUTS = 64;
export function outlineCuts(poly) {
  const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  // (the same point twice, or one on a straight side: no corner)
  let P = poly.filter((p, i) => dist(p, poly[(i + 1) % poly.length]) > 1e-3);
  for (let k = P.length; k--;) {
    const a = P[(k + P.length - 1) % P.length];
    const b = P[(k + 1) % P.length];
    if (P.length > 3 && Math.abs(cross(a, b, P[k])) < 1e-3 * dist(a, b) && dist(a, P[k]) + dist(P[k], b) < dist(a, b) + 1e-3) P.splice(k, 1);
  }
  const area = P.reduce((s, p, i) => { const q = P[(i + 1) % P.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;
  if (P.length < 3 || Math.abs(area) < 0.01) throw new Error('an outline with nothing in it');
  if (area < 0) P.reverse(); // (counterclockwise)
  const n = P.length;
  if (n > 200) throw new Error('an outline with too many corners to cut');
  // Sides that touch or cross others than their neighbours.
  const meets = (a, b, c, d) => {
    const s = (v) => (Math.abs(v) < 1e-9 ? 0 : Math.sign(v));
    const [o1, o2, o3, o4] = [s(cross(a, b, c)), s(cross(a, b, d)), s(cross(c, d, a)), s(cross(c, d, b))];
    if (o1 !== o2 && o3 !== o4) return true;
    const on = (p, q, r, o) => o === 0 && r[0] >= Math.min(p[0], q[0]) && r[0] <= Math.max(p[0], q[0]) && r[1] >= Math.min(p[1], q[1]) && r[1] <= Math.max(p[1], q[1]);
    return on(a, b, c, o1) || on(a, b, d, o2) || on(c, d, a, o3) || on(c, d, b, o4);
  };
  for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) if (!(i === 0 && j === n - 1) && meets(P[i], P[(i + 1) % n], P[j], P[(j + 1) % n])) throw new Error('an outline that crosses itself');
  // (a side back along the one before it: a spike)
  for (let i = 0; i < n; i++) { const [a, b, c] = [P[i], P[(i + 1) % n], P[(i + 2) % n]]; if (Math.abs(cross(a, b, c)) < 1e-9 * dist(a, b) * dist(b, c) && (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]) < 0) throw new Error('an outline that folds back on itself'); }
  const E = 1e-3; // (how much a cut stops short of a side of the outline, or goes over where it's only a cut's own side)
  const F = FAR;
  // From the page to the space at `o` whose axes run along e and f (each one point long).
  const into = (o, e, f) => { const d = e[0] * f[1] - e[1] * f[0]; return [f[1] / d, -e[1] / d, -f[0] / d, e[0] / d, (f[0] * o[1] - f[1] * o[0]) / d, (e[1] * o[0] - e[0] * o[1]) / d]; };
  const unit = (a, b) => { const l = dist(a, b); return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; };
  // The hull, as the corners' places in P (going around it, they come in the same order). A corner right
  // on a side of it counts as one of its corners too.
  const byX = P.map((_, i) => i).sort((i, j) => P[i][0] - P[j][0] || P[i][1] - P[j][1]);
  const half = (list) => { const h = []; for (const i of list) { while (h.length > 1 && cross(P[h[h.length - 2]], P[h[h.length - 1]], P[i]) <= 0) h.pop(); h.push(i); } return h; };
  const ring = [...half(byX).slice(0, -1), ...half([...byX].reverse()).slice(0, -1)];
  const hull = P.map((_, i) => i).filter((i) => ring.includes(i) || ring.some((a, k) => { const c = ring[(k + 1) % ring.length]; return Math.abs(cross(P[a], P[c], P[i])) < 1e-6 * dist(P[a], P[c]); }));
  const cuts = [];
  const isSide = (i, j) => (i + 1) % n === j || (j + 1) % n === i;
  hull.forEach((i, k) => {
    const j = hull[(k + 1) % hull.length];
    const e = unit(P[i], P[j]);
    cuts.push({ m: into(P[i], e, [-e[1], e[0]]), box: [-F, -F, F, isSide(i, j) ? -E : E] });
    if (isSide(i, j)) return;
    // The dent between them, corner by corner (the other way around, so it's counterclockwise too).
    const dent = [];
    for (let c = j; ; c = (c + n - 1) % n) { dent.push(c); if (c === i) break; }
    while (dent.length > 2) {
      const ear = dent.findIndex((b, q) => {
        const a = dent[(q + dent.length - 1) % dent.length];
        const c = dent[(q + 1) % dent.length];
        if (cross(P[a], P[b], P[c]) <= 1e-9) return false;
        return !dent.some((d) => d !== a && d !== b && d !== c && cross(P[a], P[b], P[d]) >= -1e-9 && cross(P[b], P[c], P[d]) >= -1e-9 && cross(P[c], P[a], P[d]) >= -1e-9);
      });
      if (ear < 0) throw new Error('an outline that couldn\'t be followed');
      const t = [dent[(ear + dent.length - 1) % dent.length], dent[ear], dent[(ear + 1) % dent.length]];
      for (let q = 0; q < 3; q++) {
        const [a, b, c] = [t[q], t[(q + 1) % 3], t[(q + 2) % 3]];
        const low = (x) => (isSide(a, x) ? E : -E);
        cuts.push({ m: into(P[a], unit(P[a], P[b]), unit(P[a], P[c])), box: [low(c), low(b), dist(P[a], P[b]) / 2 + E, dist(P[a], P[c]) / 2 + E] });
      }
      dent.splice(ear, 1);
    }
  });
  if (cuts.length > MAX_CUTS) throw new Error('an outline with too many corners to cut');
  return cuts;
}

// Exact only for a rectilinear polygon (bands from corner to corner, no margin); throws otherwise.
export function outsidePolygon(poly, r, bands = 64) {
  if (!rectilinear(poly)) throw new Error('only a polygon with straight-across and up-and-down sides can be cut exactly');
  const ys = [...new Set([r[1], r[3], ...poly.map((p) => p[1]).filter((y) => y > r[1] && y < r[3])])];
  const step = (r[3] - r[1]) / bands;
  for (let y = r[1] + step; y < r[3] - 1e-6; y += step) ys.push(y);
  ys.sort((a, b) => a - b);
  const spans = (y) => {
    const xs = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      if ((a[1] <= y) !== (b[1] <= y)) xs.push(a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
    }
    xs.sort((p, q) => p - q);
    const out = [];
    for (let i = 0; i + 1 < xs.length; i += 2) out.push([xs[i], xs[i + 1]]);
    return out;
  };
  const boxes = [];
  const pad = 0; // (exact: nothing beyond the outline is kept)
  for (let i = 0; i + 1 < ys.length; i++) {
    const y0 = ys[i];
    const y1 = ys[i + 1];
    if (y1 - y0 < 1e-6) continue;
    const a = spans(y0 + 1e-6);
    const b = spans(y1 - 1e-6);
    // (the same sides cross the band's top and bottom, in the same order: no corner inside it)
    const ins = a.length === b.length
      ? a.map((s, k) => [Math.min(s[0], b[k][0]) - pad, Math.max(s[1], b[k][1]) + pad])
      : null;
    if (!ins) throw new Error('the outline couldn\'t be followed exactly'); // (never for a rectilinear one)
    ins.sort((p, q) => p[0] - q[0]);
    let x = r[0] - 1;
    for (const [l, rr] of ins) { if (l > x) boxes.push([x, y0, l, y1]); x = Math.max(x, rr); }
    if (x < r[2] + 1) boxes.push([x, y0, r[2] + 1, y1]);
  }
  return boxes.filter((b) => b[2] - b[0] > 0.01);
}

// The same one-page PDF as snapshotContent shows, made at once: the page cut to `rect` by its boxes
// only, with everything outside still in it (hidden). Snapshot pastes this straight away and swaps
// in snapshotContent's trimmed copy (smaller, quicker to draw) when that's ready.
export async function cropPage(bytes, pageIndex, rect) {
  const r = norm(rect);
  const src = await PDFDocument.load(bytes, { updateMetadata: false });
  const out = await PDFDocument.create();
  const [page] = await out.copyPages(src, [pageIndex]);
  out.addPage(page);
  page.node.delete(PDFName.of('Annots'));
  page.setMediaBox(r[0], r[1], r[2] - r[0], r[3] - r[1]);
  page.setCropBox(r[0], r[1], r[2] - r[0], r[3] - r[1]);
  for (const k of ['BleedBox', 'TrimBox', 'ArtBox']) page.node.delete(PDFName.of(k));
  return out.save();
}

// Removes what's drawn inside `rects` on a page (text, linework, image pixels); markups and form
// fields stay. Returns { bytes, count }.
export async function eraseContent(bytes, pageIndex, rects, approxWidth, polys = null, kinds = null, byMiddle = false) {
  return applyRedactions(bytes, new Map([[pageIndex, rects.map((r) => ({ rect: norm(r), fill: null, text: byMiddle }))]]), { approxWidth, keepAnnots: true, polys, kinds: kinds ? { ...ALL, ...kinds } : null });
}

// A PNG of the area as it looks on screen (page content only), at about `dpi`.
// opts.ocConfig: which layers show. opts.poly: keep only what's inside this polygon (PDF points). opts.overlay(S, scale, w, h): what to draw on top (the markups)
// as { multiply, normal } SVG, S mapping a PDF point to the picture's pixels. `multiply` (highlights)
// is blended into the page so the drawing shows through; `normal` goes over it as is.
export async function snapshotImage(pdfPage, rect, dpi = 200, opts = {}) {
  const r = norm(rect);
  let scale = dpi / 72;
  const area = (r[2] - r[0]) * (r[3] - r[1]) * scale * scale;
  if (area > 30e6) scale *= Math.sqrt(30e6 / area);
  const vp = pdfPage.getViewport({ scale });
  const pts = [[r[0], r[1]], [r[2], r[3]]].map((p) => vp.convertToViewportPoint(...p));
  const x0 = Math.min(pts[0][0], pts[1][0]);
  const y0 = Math.min(pts[0][1], pts[1][1]);
  const w = Math.max(1, Math.round(Math.abs(pts[0][0] - pts[1][0])));
  const h = Math.max(1, Math.round(Math.abs(pts[0][1] - pts[1][1])));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  if (opts.base?.draw) opts.base.draw(ctx, x0, y0, w, h, scale); // (the page as shown, painted by the viewer: see paintPageAsShown in main.js)
  else if (opts.base) { // the page as already drawn on screen (opts.base: { canvas, vp }, its viewport): copied, not drawn again
    const f = (opts.base.canvas.width / opts.base.vp.width) * (opts.base.vp.scale / scale);
    ctx.drawImage(opts.base.canvas, x0 * f, y0 * f, w * f, h * f, 0, 0, w, h);
  } else await pdfPage.render({ canvasContext: ctx, viewport: vp, transform: [1, 0, 0, 1, -x0, -y0], ...(opts.ocConfig ? { optionalContentConfigPromise: Promise.resolve(opts.ocConfig) } : {}) }).promise;
  const layers = opts.overlay?.((p) => { const q = vp.convertToViewportPoint(p[0], p[1]); return [q[0] - x0, q[1] - y0]; }, scale, w, h) || {};
  for (const mode of ['multiply', 'normal']) await drawSvg(ctx, layers[mode], w, h, mode);
  if (opts.poly?.length > 2) { // a polygon snapshot: clear (see-through) outside the polygon
    ctx.globalCompositeOperation = 'destination-in';
    ctx.beginPath();
    opts.poly.forEach((p, i) => { const q = vp.convertToViewportPoint(p[0], p[1]); ctx[i ? 'lineTo' : 'moveTo'](q[0] - x0, q[1] - y0); });
    ctx.closePath();
    ctx.fill();
    ctx.globalCompositeOperation = 'source-over';
  }
  const blob = await new Promise((ok) => canvas.toBlob(ok, 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}

// Draws a page whether or not PlanMark is on screen. PDF.js draws for the screen a slice per screen
// refresh, and a window that's behind another app gets none: so the picture a Snapshot puts on the
// Mac clipboard for other apps waited until you came back to PlanMark, and pasting it in another app
// straight away pasted what was there before. Drawn as for printing it doesn't wait; the layers shown
// are still those shown on screen.
async function renderUnwatched(doc, page, params) {
  const [shown, oc] = await Promise.all([doc.getOptionalContentConfig({ intent: 'display' }), doc.getOptionalContentConfig({ intent: 'print' })]);
  for (const [id, g] of Object.entries(shown?.getGroups() || {})) oc.setVisibility(id, g.visible, false);
  return page.render({ ...params, intent: 'print', annotationMode: pdfjsLib.AnnotationMode.DISABLE, optionalContentConfigPromise: Promise.resolve(oc) }).promise;
}

// A PNG of a one-page PDF (a Snapshot made as a PDF: the picture for other apps is made from it, so
// both show the same), at about `dpi`; see-through where the PDF draws nothing.
export async function pdfPicture(bytes, dpi = 200) {
  const doc = await pdfjsLib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
  const canvas = document.createElement('canvas');
  try {
    const page = await doc.getPage(1);
    const v1 = page.getViewport({ scale: 1 });
    let scale = dpi / 72;
    if (v1.width * v1.height * scale * scale > 30e6) scale = Math.sqrt(30e6 / (v1.width * v1.height));
    const vp = page.getViewport({ scale });
    canvas.width = Math.max(1, Math.round(vp.width));
    canvas.height = Math.max(1, Math.round(vp.height));
    await renderUnwatched(doc, page, { canvasContext: canvas.getContext('2d'), viewport: vp, background: 'rgba(0,0,0,0)' });
    const blob = await new Promise((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error('No picture'))), 'image/png'));
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    canvas.width = canvas.height = 0;
    doc.destroy();
  }
}

// A one-page PDF made a picture: the same page (box, turn) showing a picture of what it shows, at
// about `dpi`, see-through where it draws nothing. For a Snapshot whose trimming failed: the quick
// copy still holds the rest of the sheet (hidden), and that mustn't be kept or saved; a picture of it
// looks the same (though it blurs if made much bigger, as a picture Snapshot always did).
// poly: only what's inside this polygon (PDF space) is kept; outside it the picture is see-through.
export async function pictureCopy(bytes, dpi = 200, poly = null) {
  const src = await PDFDocument.load(bytes, { updateMetadata: false });
  const sp = src.getPage(0);
  const box = sp.getCropBox();
  const doc = await pdfjsLib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
  const canvas = document.createElement('canvas');
  let png;
  try {
    const page = await doc.getPage(1);
    // (drawn as the page lies, unturned: the copy keeps the turn, as the quick copy had it)
    let scale = dpi / 72;
    if (box.width * box.height * scale * scale > 30e6) scale = Math.sqrt(30e6 / (box.width * box.height));
    if (Math.max(box.width, box.height) * scale > 16000) scale = 16000 / Math.max(box.width, box.height); // (a long strip: canvases stop at ~16,000 px a side)
    const vp = page.getViewport({ scale, rotation: 0 });
    canvas.width = Math.max(1, Math.round(vp.width));
    canvas.height = Math.max(1, Math.round(vp.height));
    const ctx = canvas.getContext('2d');
    await renderUnwatched(doc, page, { canvasContext: ctx, viewport: vp, background: 'rgba(0,0,0,0)' });
    if (poly?.length > 2) {
      ctx.globalCompositeOperation = 'destination-in';
      ctx.beginPath();
      poly.forEach((p, i) => { const q = vp.convertToViewportPoint(p[0], p[1]); ctx[i ? 'lineTo' : 'moveTo'](q[0], q[1]); });
      ctx.closePath();
      ctx.fill();
      ctx.globalCompositeOperation = 'source-over';
    }
    const blob = await new Promise((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error('No picture'))), 'image/png'));
    png = new Uint8Array(await blob.arrayBuffer());
  } finally {
    canvas.width = canvas.height = 0;
    doc.destroy();
  }
  const out = await PDFDocument.create();
  const page = out.addPage([box.width, box.height]);
  page.setMediaBox(box.x, box.y, box.width, box.height);
  page.setCropBox(box.x, box.y, box.width, box.height);
  page.setRotation(sp.getRotation());
  page.drawImage(await out.embedPng(png), { x: box.x, y: box.y, width: box.width, height: box.height });
  return out.save();
}

// The same page (box, turn) left white: for a Snapshot that couldn't be kept at all, so a copy
// already pasted stays a plain white box (to delete) rather than losing its artwork.
export async function blankCopy(bytes) {
  const sp = (await PDFDocument.load(bytes, { updateMetadata: false })).getPage(0);
  const box = sp.getCropBox();
  const out = await PDFDocument.create();
  const page = out.addPage([box.width, box.height]);
  page.setMediaBox(box.x, box.y, box.width, box.height);
  page.setCropBox(box.x, box.y, box.width, box.height);
  page.setRotation(sp.getRotation());
  page.drawRectangle({ x: box.x, y: box.y, width: box.width, height: box.height, color: rgb(1, 1, 1) });
  return out.save();
}

// SVG that's drawn as a picture can't reach the app's in-memory images (PNG and JPG stamps), and leaves
// them out without a word. This puts them inside it. Anything that draws primsToSvg's markups into a
// picture needs it.
export async function inlineImages(svg) {
  if (!svg.includes('href="blob:')) return svg;
  const urls = [...new Set([...svg.matchAll(/href="(blob:[^"]+)"/g)].map((m) => m[1]))];
  const inline = await Promise.all(urls.map((u) => fetch(u).then((r) => r.blob()).then((b) => new Promise((ok) => {
    const fr = new FileReader();
    fr.onload = () => ok(fr.result);
    fr.onerror = () => ok(u);
    fr.readAsDataURL(b);
  })).catch(() => u)));
  urls.forEach((u, i) => { svg = svg.split(`href="${u}"`).join(`href="${inline[i]}"`); });
  return svg;
}

async function drawSvg(ctx, svg, w, h, mode) {
  if (!svg) return;
  svg = await inlineImages(svg);
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><style>text{font-family:Helvetica,Arial,sans-serif;white-space:pre}</style>${svg}</svg>`)}`;
  try {
    await img.decode();
    ctx.globalCompositeOperation = mode === 'multiply' ? 'multiply' : 'source-over';
    ctx.drawImage(img, 0, 0);
  } catch { /* the markups couldn't be drawn; keep the page */ } finally { ctx.globalCompositeOperation = 'source-over'; }
}

// ---------- polygon areas ----------
// The content tools also take a polygon (an array of points, PDF space). What's copied or erased is
// clipped to it exactly, and everything well inside it is really removed, using boxes that fit
// inside the polygon (the redaction code works with boxes).

const ptsOf = (poly) => poly.map(([x, y]) => `${x.toFixed(3)} ${y.toFixed(3)}`);
const polyPath = (poly) => { const p = ptsOf(poly); return `${p[0]} m ${p.slice(1).map((q) => `${q} l`).join(' ')} h`; };

// Boxes that together fill most of the polygon and never reach outside it.
export function polygonBoxes(poly, step = null) {
  const ys = poly.map((p) => p[1]);
  const y0 = Math.min(...ys);
  const y1 = Math.max(...ys);
  const h = step || Math.max(1, (y1 - y0) / 16);
  const spans = (y) => { // inside intervals along the line at height y (even-odd)
    const xs = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      if ((a[1] <= y) !== (b[1] <= y)) xs.push(a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
    }
    xs.sort((p, q) => p - q);
    const out = [];
    for (let i = 0; i + 1 < xs.length; i += 2) out.push([xs[i], xs[i + 1]]);
    return out;
  };
  const meet = (A, B) => {
    const out = [];
    for (const [a0, a1] of A) for (const [b0, b1] of B) { const l = Math.max(a0, b0); const r = Math.min(a1, b1); if (r > l) out.push([l, r]); }
    return out;
  };
  const boxes = [];
  for (let y = y0; y < y1 - 1e-6; y += h) {
    const top = Math.min(y + h, y1);
    // Between these heights every side is straight, so what's inside at all of them is inside throughout.
    const at = [y + 1e-6, top - 1e-6, ...ys.filter((v) => v > y && v < top)];
    let s = spans(at[0]);
    for (const v of at.slice(1)) s = meet(s, spans(v));
    for (const [l, r] of s) if (r - l > 0.01) boxes.push([l, y, r, top]);
  }
  return boxes;
}

// Clips a page's own drawing to a polygon (keep: 'inside') or away from it ('outside'), by wrapping
// its content in a clipping path. Exact at the edges; markups aren't touched.
export async function clipPageContent(bytes, pageIndex, poly, keep = 'inside') {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const page = doc.getPage(pageIndex);
  const clip = keep === 'inside'
    ? `q ${polyPath(poly)} W n\n`
    : `q -100000 -100000 200000 200000 re ${polyPath(poly)} W* n\n`;
  const pre = doc.context.register(doc.context.stream(clip));
  const post = doc.context.register(doc.context.stream('\nQ\n'));
  const contents = page.node.lookup(PDFName.of('Contents'));
  const old = contents instanceof PDFArray ? contents.asArray() : contents ? [page.node.get(PDFName.of('Contents'))] : [];
  page.node.set(PDFName.of('Contents'), doc.context.obj([pre, ...old, post]));
  return doc.save();
}

// Whether a page has form fields (the PDF's own) whose box meets `rect` (PDF space).
export async function fieldsIn(bytes, pageIndex, rect) {
  const r = norm(rect);
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const annots = doc.getPage(pageIndex).node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  for (let i = 0; i < (annots?.size() || 0); i++) {
    const d = annots.lookupMaybe(i, PDFDict);
    if (String(d?.get(PDFName.of('Subtype'))) !== '/Widget') continue;
    const b = d.lookupMaybe(PDFName.of('Rect'), PDFArray)?.asArray().map((v) => d.context.lookup(v)?.asNumber?.() ?? 0);
    if (!b || b.length < 4) return true; // (one we can't place: counted)
    const q = norm(b);
    if (q[0] <= r[2] && q[2] >= r[0] && q[1] <= r[3] && q[3] >= r[1]) return true;
  }
  return false;
}

// A white box behind everything on a page (as a Snapshot's picture had, so a pasted snapshot covers
// what's under it). rect: the box, PDF space.
export async function whiteBehind(bytes, pageIndex, rect) {
  const r = norm(rect);
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const page = doc.getPage(pageIndex);
  const white = doc.context.register(doc.context.stream(`q 1 g ${[r[0], r[1], r[2] - r[0], r[3] - r[1]].map((v) => v.toFixed(3)).join(' ')} re f Q\n`));
  const contents = page.node.lookup(PDFName.of('Contents'));
  const old = contents instanceof PDFArray ? contents.asArray() : contents ? [page.node.get(PDFName.of('Contents'))] : [];
  page.node.set(PDFName.of('Contents'), doc.context.obj([white, ...old]));
  return doc.save();
}

// Snapshot Content of a polygon: the box around it, clipped to the polygon.
export async function snapshotContentPoly(bytes, pageIndex, poly, approxWidth, kinds = null, byMiddle = false, strict = true) {
  const xs = poly.map((p) => p[0]);
  const ys = poly.map((p) => p[1]);
  const r = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  // Kept (a Snapshot Content): cut exactly along the outline. Moved (not strict): clipped, as it's drawn
  // back in. One with slanted sides that can't be cut exactly (see snapshotContent) is kept as a picture
  // of what's inside it, drawn straight from the page cut to the box and masked to the outline. (With
  // some kinds left out, those are taken out first.)
  if (strict && !rectilinear(poly)) {
    try {
      return await clipPageContent(await snapshotContent(bytes, pageIndex, r, approxWidth, kinds, byMiddle, { poly, strict }), 0, poly, 'inside');
    } catch (err) { console.warn('Content kept as a picture:', err); }
    const all = !kinds || (kinds.text !== false && kinds.graphics !== false && kinds.images !== false);
    return pictureCopy(all ? await cropPage(bytes, pageIndex, r) : await snapshotContent(bytes, pageIndex, r, approxWidth, kinds, byMiddle), 200, poly);
  }
  return clipPageContent(await snapshotContent(bytes, pageIndex, r, approxWidth, kinds, byMiddle, { poly, strict }), 0, poly, 'inside');
}

// Erase Content in a polygon: letters inside it and the linework in boxes filling most of it are
// removed, and the drawing is clipped exactly at its edges (each box costs a pass over the page, so
// there are only a few: what's left between them and the edge is hidden by the clip).
export async function eraseContentPoly(bytes, pageIndex, poly, approxWidth, kinds = null) {
  const boxes = polygonBoxes(poly);
  const { bytes: out, count } = await eraseContent(bytes, pageIndex, boxes.length ? boxes : [[0, 0, 0, 0]], approxWidth, [poly], kinds);
  // The clip hides everything at the edges, so only when every kind goes.
  return { bytes: allKinds(kinds) ? await clipPageContent(out, pageIndex, poly, 'outside') : out, count };
}

// Moves, turns or flips what's drawn in an area: it's lifted out (only the kinds asked for) and drawn
// back through the map M ([a b c d e f], page space), as the page's own content (not a markup).
// area: a box [x0, y0, x1, y1] or a polygon. Returns { bytes, count }.
export async function transformContent(bytes, pageIndex, area, M, approxWidth, kinds = null) {
  const poly = Array.isArray(area[0]) ? area : null;
  // Letters on the outline's edge go with the area when their middle is inside (they're erased from
  // the page then), rather than being dropped from both.
  const lifted = poly ? await snapshotContentPoly(bytes, pageIndex, poly, approxWidth, kinds, true, false) : await snapshotContent(bytes, pageIndex, area, approxWidth, kinds, true, { strict: false });
  const { bytes: erased, count } = poly ? await eraseContentPoly(bytes, pageIndex, poly, approxWidth, kinds) : await eraseContent(bytes, pageIndex, [area], approxWidth, null, kinds, true);
  const doc = await PDFDocument.load(erased, { updateMetadata: false });
  // Embedded at its own coordinates, clipped to the area's box (not the box's size at the origin).
  const src = await PDFDocument.load(lifted, { updateMetadata: false });
  const xs = poly ? poly.map((p) => p[0]) : [area[0], area[2]];
  const ys = poly ? poly.map((p) => p[1]) : [area[1], area[3]];
  const form = await doc.embedPage(src.getPage(0), { left: Math.min(...xs), bottom: Math.min(...ys), right: Math.max(...xs), top: Math.max(...ys) }, [1, 0, 0, 1, 0, 0]);
  const page = doc.getPage(pageIndex);
  const name = page.node.newXObject('PMMoved', form.ref);
  // The lifted page keeps the page's own coordinates (its box is the area), so M places it directly.
  const f = (n) => +n.toFixed(5);
  const ops = `q ${M.map(f).join(' ')} cm /${name.asString().slice(1)} Do Q\n`;
  const st = doc.context.register(doc.context.stream(ops));
  const contents = page.node.lookup(PDFName.of('Contents'));
  const old = contents instanceof PDFArray ? contents.asArray() : contents ? [page.node.get(PDFName.of('Contents'))] : [];
  // Balance whatever the page left open, then draw.
  const pre = doc.context.register(doc.context.stream('q\n'));
  const post = doc.context.register(doc.context.stream('\nQ\n'));
  page.node.set(PDFName.of('Contents'), doc.context.obj([pre, ...old, post, st]));
  return { bytes: await doc.save(), count };
}

// ---- recolor ----
// Sets every color the drawing uses (lines, fills, text) on the given pages to one color, as the
// page's own content: e.g. a gray background under markups. White stays white (paper, masks), and
// pictures, gradients and patterns stay as they are. Forms (blocks) the pages draw are recolored
// too, wherever else they're used.
const FILL_OPS = new Set(['rg', 'g', 'k', 'sc', 'scn']);
const STROKE_OPS = new Set(['RG', 'G', 'K', 'SC', 'SCN']);
function isWhite(op, v) {
  const o = op.toLowerCase();
  if (o === 'g' || (o.startsWith('sc') && v.length === 1)) return v[0] >= 0.98;
  if (o === 'rg' || (o.startsWith('sc') && v.length === 3)) return v.every((x) => x >= 0.98);
  if (o === 'k' || (o.startsWith('sc') && v.length === 4)) return v.every((x) => x <= 0.02);
  return false;
}
export function recolorStream(bytes, rgb) {
  const toks = tokenize(bytes);
  const c = rgb.map((x) => +x.toFixed(4)).join(' ');
  const edits = [];
  let ops = [];
  for (const tk of toks) {
    if (tk.t !== 'op') { ops.push(tk); continue; }
    const fill = FILL_OPS.has(tk.v);
    if ((fill || STROKE_OPS.has(tk.v)) && ops.length && ops.every((o) => o.t === 'num')) {
      const v = ops.map((o) => o.v);
      if (!isWhite(tk.v, v)) edits.push({ s: ops[0].s, e: tk.e, text: fill ? `/DeviceRGB cs ${c} sc` : `/DeviceRGB CS ${c} SC` });
      // White given in the current colour space (sc / scn) stays white, but said in RGB: an earlier
      // change here may have switched the space to RGB, where its 1 or 4 numbers wouldn't fit.
      else if (/^sc/i.test(tk.v)) edits.push({ s: ops[0].s, e: tk.e, text: fill ? '/DeviceRGB cs 1 1 1 sc' : '/DeviceRGB CS 1 1 1 SC' });
    }
    ops = [];
  }
  if (!edits.length) return null;
  const enc = new TextEncoder();
  const parts = [];
  let at = 0;
  for (const ed of edits) { parts.push(bytes.subarray(at, ed.s), enc.encode(ed.text)); at = ed.e; }
  parts.push(bytes.subarray(at));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
export async function recolorContent(bytes, pages, rgb) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const ctx = doc.context;
  const seen = new Set();
  let n = 0;
  const forms = (res) => {
    const xo = res?.lookupMaybe(PDFName.of('XObject'), PDFDict);
    if (!xo) return;
    for (const [, ref] of xo.entries()) {
      if (!(ref instanceof PDFRef) || seen.has(String(ref))) continue;
      seen.add(String(ref));
      const st = ctx.lookup(ref);
      if (!(st instanceof PDFStream) || st.dict.lookupMaybe(PDFName.of('Subtype'), PDFName)?.asString() !== '/Form') continue;
      const out = recolorStream(decodeStream(st), rgb);
      if (out) {
        const dict = {};
        for (const [k, v] of st.dict.entries()) if (!['Filter', 'Length', 'DecodeParms'].includes(k.decodeText())) dict[k.decodeText()] = v;
        ctx.assign(ref, ctx.flateStream(out, dict));
        n++;
      }
      forms(st.dict.lookupMaybe(PDFName.of('Resources'), PDFDict));
    }
  };
  for (const i of pages) {
    const page = doc.getPage(i);
    const contents = page.node.lookup(PDFName.of('Contents'));
    const sp = splitOwned(page.node); // the header, watermark and crop keep their own colours
    const streams = sp ? sp.mid.map((r) => ctx.lookup(r)) : contents instanceof PDFArray ? contents.asArray().map((r) => ctx.lookup(r)) : contents ? [contents] : [];
    const joined = streams.map((st) => decodeStream(st));
    const all = new Uint8Array(joined.reduce((a, b) => a + b.length + 1, 0));
    let o = 0;
    for (const j of joined) { all.set(j, o); o += j.length; all[o++] = 10; }
    const out = recolorStream(all, rgb);
    if (out) { const ref = ctx.register(ctx.flateStream(out)); page.node.set(PDFName.of('Contents'), sp ? ctx.obj([...sp.pre, ref, ...sp.post]) : ref); n++; }
    forms(page.node.lookupMaybe(PDFName.of('Resources'), PDFDict) || ctx.lookupMaybe(page.node.getInheritableAttribute(PDFName.of('Resources')), PDFDict));
  }
  return { bytes: await doc.save(), changed: n };
}

// ---------- flattening layers ----------
// The drawing's own layers (CAD layers: optional content the pages draw with) become plain drawing:
// what's on a showing layer stays, unmarked; what's on a hidden layer is deleted; the layers go out of
// the PDF's layer list. Markup layers (layers only markups use) are left alone.
// hidden: names of layers hidden now; only: names to flatten (others keep being layers), or null for all;
// markupLayers: names of layers PlanMark's own markups are on (they're not in the PDF until it's saved);
// markupKeys: which of the PDF's layers they are (their layerKey).
// Returns { bytes, flattened: [names], removed: [names], left: [names], onMarkups: [names] }: left are
// layers left as they were, because part of the PDF using them couldn't be read (or uses them in a way
// PlanMark doesn't change); onMarkups, layers whose drawing was flattened but that stay in the list
// because markups are on them (with their state); removed, the hidden ones whose drawing was deleted
// (of both kinds).
export async function flattenLayers(bytes, hidden, only = null, { markupLayers = null, markupKeys = null, asInFile = null, _left = null } = {}) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, parseSpeed: ParseSpeeds.Fastest });
  const ctx = doc.context;
  const N = (k) => PDFName.of(k);
  const props = doc.catalog.lookupMaybe(N('OCProperties'), PDFDict);
  if (!props) return { bytes, flattened: [], removed: [], left: [], onMarkups: [] };
  const ocgs = props.lookupMaybe(N('OCGs'), PDFArray);
  const nameByRef = new Map();
  for (let i = 0; i < (ocgs?.size() || 0); i++) {
    const v = ctx.lookup(ocgs.get(i), PDFDict)?.get(N('Name'));
    nameByRef.set(String(ocgs.get(i)), v ? v.decodeText() : 'Unnamed layer');
  }
  const resolve = (v) => (v instanceof PDFRef ? ctx.lookup(v) : v);
  // Some PDFs (sheets combined into one set) have the drawing point at copies of the layers rather
  // than at the ones in the layer list; a copy is the same layer as the listed one with its name.
  const ocgName = (v) => {
    const key = String(v);
    if (nameByRef.has(key)) return nameByRef.get(key);
    const dict = resolve(v);
    if (!(dict instanceof PDFDict) || dict.lookupMaybe(N('Type'), PDFName)?.asString() !== '/OCG') return null;
    const nm = dict.get(N('Name'));
    const name = nm?.decodeText ? nm.decodeText() : 'Unnamed layer';
    nameByRef.set(key, name);
    return name;
  };
  // An OCMD's /OCGs (one layer, an array, or a reference to an array) and its /VE expression.
  const ocgList = (dict) => {
    const g = resolve(dict.get(N('OCGs')));
    return g instanceof PDFArray ? g.asArray() : dict.get(N('OCGs')) ? [dict.get(N('OCGs'))] : [];
  };
  const veOf = (dict) => { const e = resolve(dict.get(N('VE'))); return e instanceof PDFArray ? e : null; };
  // Every layer an /OC value names (an OCG; an OCMD's /OCGs and the ones in its /VE), as ref strings.
  const members = (v, depth = 0) => {
    if (!v || depth > 32) return [];
    if (ocgName(v) !== null) return [String(v)];
    const dict = resolve(v);
    if (dict instanceof PDFArray) return dict.asArray().flatMap((x) => members(x, depth + 1)); // (inside a VE)
    if (!(dict instanceof PDFDict)) return [];
    return [...ocgList(dict).flatMap((x) => members(x, depth + 1)), ...(veOf(dict) ? members(veOf(dict), depth + 1) : [])];
  };
  // Layers markups (annotations) are on: they stay in the layer list (their drawing is still made
  // plain), so a markup never points at a layer that's gone.
  const byAnnots = new Set(markupLayers || []);
  // (and the ones that decide whether a markup shows that's on a rule about several: see layerFinder in pdfio.js)
  for (const dict of markupKeys?.size ? [doc.catalog, ...doc.getPages().map((p) => p.node)] : []) {
    for (const [k, v] of dict.lookupMaybe(N('PMLayerKeys'), PDFDict)?.entries() || []) if (markupKeys.has(k.decodeText())) for (const m of members(v)) byAnnots.add(nameByRef.get(m));
  }
  for (const page of doc.getPages()) {
    const annots = page.node.lookupMaybe(N('Annots'), PDFArray);
    for (let i = 0; i < (annots?.size() || 0); i++) {
      const a = ctx.lookup(annots.get(i));
      if (a instanceof PDFDict && a.get(N('OC'))) for (const k of members(a.get(N('OC')))) byAnnots.add(nameByRef.get(k));
    }
  }
  const flat = (v) => { const nm = ocgName(v); return nm !== null && (!only || only.has(nm)); };
  const fileShows = asInFile?.size ? shownByFile(doc) : null; // (names with some layers on and some off: each as the file has it)
  const on = (v) => (asInFile?.has(ocgName(v)) ? fileShows(v) : !hidden.has(ocgName(v))); // a flattened layer's state from now on
  const used = new Set(); // names of flattened layers the drawing used
  // An /OC value with the flattened layers fixed at their state: true (always showing), false
  // (never), or null (still up to layers that stay). /P and /VE as the PDF spec has them.
  const evalVE = (e, depth = 0) => {
    if (depth > 32) return null;
    if (ocgName(e) !== null) { if (!flat(e)) return null; used.add(ocgName(e)); return on(e); }
    const arr = resolve(e);
    if (!(arr instanceof PDFArray) || !arr.size()) return null;
    const op = arr.get(0) instanceof PDFName ? arr.get(0).asString() : '';
    const args = arr.asArray().slice(1).map((x) => evalVE(x, depth + 1));
    if (op === '/Not') return args[0] === null || args[0] === undefined ? null : !args[0];
    if (op === '/And') return args.includes(false) ? false : args.every((x) => x === true) ? true : null;
    if (op === '/Or') return args.includes(true) ? true : args.length && args.every((x) => x === false) ? false : null;
    return null;
  };
  const evalOC = (v) => {
    if (!v) return null;
    if (ocgName(v) !== null) return evalVE(v);
    const dict = resolve(v);
    if (!(dict instanceof PDFDict)) return null;
    if (veOf(dict)) return evalVE(veOf(dict));
    const list = ocgList(dict).filter((r) => ocgName(r) !== null).map((r) => evalVE(r));
    if (!list.length) return null;
    const p = dict.lookupMaybe(N('P'), PDFName)?.asString() || '/AnyOn';
    const any = (x) => list.includes(x);
    const all = (x) => list.every((y) => y === x);
    if (p === '/AllOn') return any(false) ? false : all(true) ? true : null;
    if (p === '/AnyOff') return any(false) ? true : all(true) ? false : null;
    if (p === '/AllOff') return any(true) ? false : all(false) ? true : null;
    return any(true) ? true : all(false) ? false : null;
  };
  const hasFlat = (v) => members(v).some((k) => { const nm = nameByRef.get(k); return nm != null && (!only || only.has(nm)); });
  // A membership still up to layers that stay, without the flattened ones (the same visibility):
  // a new OCMD, so markups or other files' copies pointing at the old one keep theirs.
  const simplerOf = new Map();
  const simplifyVE = (e, depth = 0) => { // → { c: true/false } or { e: expression }
    if (depth > 32) return { e };
    if (ocgName(e) !== null) return flat(e) ? { c: on(e) } : { e };
    const arr = resolve(e);
    if (!(arr instanceof PDFArray) || !arr.size()) return { e };
    const op = arr.get(0) instanceof PDFName ? arr.get(0).asString() : '';
    const parts = arr.asArray().slice(1).map((x) => simplifyVE(x, depth + 1));
    if (op === '/Not') return parts[0]?.c !== undefined ? { c: !parts[0].c } : { e: ctx.obj([N('Not'), parts[0]?.e ?? arr.get(1)]) };
    if (op === '/And' || op === '/Or') {
      const stop = op === '/Or'; // (Or: a true decides it; And: a false)
      if (parts.some((x) => x.c === stop)) return { c: stop };
      const rest = parts.filter((x) => x.c === undefined).map((x) => x.e);
      if (!rest.length) return { c: !stop };
      if (rest.length === 1) return { e: rest[0] };
      return { e: ctx.obj([N(op.slice(1)), ...rest]) };
    }
    return { e };
  };
  const simplified = (v) => {
    const key = String(v);
    if (simplerOf.has(key)) return simplerOf.get(key);
    const dict = resolve(v);
    let out;
    if (veOf(dict)) {
      const s = simplifyVE(veOf(dict)); // (only asked for one still up to other layers: an expression)
      const refs = [...new Map([...ocgListRefs(s.e)].map((r) => [String(r), r])).values()];
      out = ocgName(s.e) !== null
        ? ctx.register(ctx.obj({ Type: 'OCMD', OCGs: s.e, P: 'AnyOn' }))
        : ctx.register(ctx.obj({ Type: 'OCMD', OCGs: ctx.obj(refs), VE: s.e }));
    } else {
      const keep = ocgList(dict).filter((r) => ocgName(r) === null || !flat(r));
      const p = dict.lookupMaybe(N('P'), PDFName)?.asString()?.slice(1) || 'AnyOn';
      out = ctx.register(ctx.obj({ Type: 'OCMD', OCGs: ctx.obj(keep), P: p }));
    }
    simplerOf.set(key, out);
    return out;
  };
  // the layer refs (OCGs) in an expression
  function* ocgListRefs(e, depth = 0) {
    if (depth > 32 || !e) return;
    if (ocgName(e) !== null) { yield e; return; }
    const arr = resolve(e);
    if (arr instanceof PDFArray) for (const x of arr.asArray()) yield* ocgListRefs(x, depth + 1);
  }
  const enc = new TextEncoder();
  const dec = new TextDecoder('latin1');
  // Property names a stream's marked content uses (/Tag /name BDC or DP).
  const namesIn = (toks) => {
    const out = new Set();
    let ops = [];
    for (const tk of toks) {
      if (tk.t !== 'op') { ops.push(tk); continue; }
      if (tk.v === 'BDC' || tk.v === 'DP') { const nm = ops.filter((o) => o.t === 'name')[1]; if (nm && ops[ops.length - 1] === nm) out.add(nm.v); }
      ops = [];
    }
    return out;
  };
  // One content stream: "/OC /name BDC … EMC" around always-showing content loses its markers; around
  // never-showing content it goes, content and all; one still up to other layers points at the
  // simpler membership. Returns { out (or null: unchanged), names (property names it uses after) }.
  const flattenStream = (b, res) => {
    const pr = res?.lookupMaybe(N('Properties'), PDFDict);
    const toks = tokenize(b);
    const stack = [];
    let edits = [];
    let ops = [];
    // What a hidden layer leaves behind: not its drawing, but the settings it changes that what follows
    // still uses (a cm without q around it, colours, the font, line positions, a clip), so the visible
    // drawing after it stays where and how it was.
    const KEEP = new Set(['q', 'Q', 'cm', 'w', 'J', 'j', 'M', 'd', 'ri', 'i', 'gs', 'CS', 'cs', 'SC', 'SCN', 'sc', 'scn', 'G', 'g', 'RG', 'rg', 'K', 'k',
      'BT', 'ET', 'Tc', 'Tw', 'Tz', 'TL', 'Tf', 'Tr', 'Ts', 'Td', 'TD', 'Tm', 'T*', 'm', 'l', 'c', 'v', 'y', 'h', 're', 'W', 'W*', 'n']);
    const PAINT = new Set(['S', 's', 'f', 'F', 'f*', 'B', 'B*', 'b', 'b*']);
    const stateOnly = (i0, i1) => {
      const out = [];
      let args = [];
      for (let i = i0; i < i1; i++) {
        const t = toks[i];
        if (t.t !== 'op') { args.push(t); continue; }
        const raw = (x) => dec.decode(b.subarray(x.s, x.e));
        if (KEEP.has(t.v)) out.push([...args.map(raw), t.v].join(' '));
        else if (PAINT.has(t.v)) out.push('n'); // the path still ends (a clip set with it still applies)
        else if (t.v === "'") out.push('T*'); // shows a line: the next line still starts lower
        else if (t.v === '"' && args.length >= 2) out.push(`${raw(args[0])} Tw ${raw(args[1])} Tc T*`);
        args = [];
      }
      return out.join('\n');
    };
    toks.forEach((tk, ti) => {
      if (tk.t !== 'op') { ops.push(tk); return; }
      if (tk.v === 'BDC' || tk.v === 'BMC') {
        const tag = ops.find((o) => o.t === 'name');
        const prop = ops.filter((o) => o.t === 'name')[1];
        const v = tk.v === 'BDC' && tag?.v === 'OC' && prop && pr ? pr.get(N(prop.v)) : null;
        const r = v ? evalOC(v) : null;
        if (r !== null) stack.push({ oc: true, vis: r, s: ops[0].s, e: tk.e, i: ti + 1 });
        else {
          if (v && hasFlat(v)) pr.set(N(prop.v), simplified(v)); // (the same visibility for every stream using it)
          stack.push({ oc: false });
        }
      } else if (tk.v === 'EMC') {
        const m = stack.pop();
        if (m?.oc) {
          if (m.vis) edits.push({ s: m.s, e: m.e }, { s: tk.s, e: tk.e });
          else { edits = edits.filter((x) => x.s < m.s); edits.push({ s: m.s, e: tk.e, text: stateOnly(m.i, ti) }); }
        }
      }
      ops = [];
    });
    if (!edits.length) return { out: null, names: namesIn(toks) };
    edits.sort((a, c) => a.s - c.s);
    const parts = [];
    let at = 0;
    for (const ed of edits) { if (ed.s < at) continue; parts.push(b.subarray(at, ed.s), enc.encode(ed.text ? `\n${ed.text}\n` : ' ')); at = ed.e; }
    parts.push(b.subarray(at));
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return { out, names: namesIn(tokenize(out)) };
  };
  // Every stream that draws with a resource dictionary: the pages, forms (pictures and blocks),
  // tiling patterns, Type 3 font glyphs, soft-mask groups and markups' appearances. For each
  // resource dictionary: the property names its streams still use, or "unsafe" if one of its
  // streams couldn't be read (then nothing is taken out of it).
  // (kept by Properties dictionary, which several resource dictionaries can share)
  const propsOf = (res) => res?.lookupMaybe(N('Properties'), PDFDict) || null;
  const stillUsed = new Map(); // Properties dict → Set of names
  const unsafe = new Set(); // Properties dicts
  const note = (res, names) => { const pr = propsOf(res); if (!pr) return; if (!stillUsed.has(pr)) stillUsed.set(pr, new Set()); for (const n of names) stillUsed.get(pr).add(n); };
  const notSure = (res) => { const pr = propsOf(res); if (pr) unsafe.add(pr); };
  const empty = () => ctx.flateStream(new Uint8Array(), { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 0, 0] });
  const seen = new Set();
  const seenOC = new Set();
  let changed = 0;
  const allRes = new Set();
  // a content stream (a ref to it) drawing with res: flattened, and what it draws with looked into
  // A content stream (a ref to it) drawing with res: flattened. One with no resources of its own
  // (an old-style form, pattern or Type 3 font) draws with its caller's, which can differ from caller
  // to caller, so the same name may be a different layer in each: it's left as it is, and the names
  // it uses count as still used in every resource dictionary it's drawn with (so their layers stay).
  const stream = (ref, res, borrowed = false) => {
    const st = ctx.lookup(ref);
    if (!(st instanceof PDFStream)) return;
    let data;
    try { data = decodeStream(st); } catch { notSure(res); return; }
    if (borrowed) { note(res, namesIn(tokenize(data))); return; }
    const r = flattenStream(data, res);
    note(res, r.names);
    if (r.out) {
      const dict = {};
      for (const [k, v] of st.dict.entries()) if (!['Filter', 'Length', 'DecodeParms'].includes(k.decodeText())) dict[k.decodeText()] = v;
      ctx.assign(ref, ctx.flateStream(r.out, dict));
      changed++;
    }
  };
  // Every resource dictionary reachable, however deep, from a work list (no depth limit to stop short
  // of something): each stream once, or once for each dictionary it borrows.
  const resId = new Map();
  const idOf = (res) => { if (!resId.has(res)) resId.set(res, resId.size); return resId.get(res); };
  const queue = [];
  const walk = (res) => { if (res instanceof PDFDict && !allRes.has(res)) { allRes.add(res); queue.push(res); } };
  const visit = (ref, res, ownRes) => { // a content stream with its own resources (ownRes) or res's
    const key = ownRes ? String(ref) : `${ref}@${idOf(res)}`;
    if (seen.has(key)) return;
    seen.add(key);
    stream(ref, ownRes || res, !ownRes);
    walk(ownRes || res);
  };
  const drain = () => {
    while (queue.length) {
      const res = queue.shift();
      const xo = res.lookupMaybe(N('XObject'), PDFDict);
      if (xo) for (const [, ref] of xo.entries()) {
        if (!(ref instanceof PDFRef)) continue;
        const st = ctx.lookup(ref);
        if (!(st instanceof PDFStream)) continue;
        if (!seenOC.has(String(ref))) { // (its /OC is the stream's own, the same from any caller)
          seenOC.add(String(ref));
          const oc = st.dict.get(N('OC'));
          const r = oc ? evalOC(oc) : null;
          if (r === false) { ctx.assign(ref, empty()); changed++; continue; } // a whole picture or form never showing
          if (r === true) { st.dict.delete(N('OC')); changed++; }
          else if (oc && hasFlat(oc)) { st.dict.set(N('OC'), simplified(oc)); changed++; }
        }
        const now = ctx.lookup(ref);
        if (!(now instanceof PDFStream) || now.dict.lookupMaybe(N('Subtype'), PDFName)?.asString() !== '/Form') continue;
        visit(ref, res, now.dict.lookupMaybe(N('Resources'), PDFDict));
      }
      const pat = res.lookupMaybe(N('Pattern'), PDFDict);
      if (pat) for (const [, ref] of pat.entries()) {
        if (!(ref instanceof PDFRef) || !(ctx.lookup(ref) instanceof PDFStream)) continue; // (shadings: no content)
        visit(ref, res, ctx.lookup(ref).dict.lookupMaybe(N('Resources'), PDFDict));
      }
      const fonts = res.lookupMaybe(N('Font'), PDFDict);
      if (fonts) for (const [, fv] of fonts.entries()) {
        const f = resolve(fv);
        if (!(f instanceof PDFDict) || f.lookupMaybe(N('Subtype'), PDFName)?.asString() !== '/Type3') continue;
        const tres = f.lookupMaybe(N('Resources'), PDFDict);
        const procs = f.lookupMaybe(N('CharProcs'), PDFDict);
        if (procs) for (const [, ref] of procs.entries()) if (ref instanceof PDFRef) visit(ref, res, tres);
      }
      const gs = res.lookupMaybe(N('ExtGState'), PDFDict);
      if (gs) for (const [, gv] of gs.entries()) {
        const smask = resolve(resolve(gv)?.get?.(N('SMask')));
        const gref = smask instanceof PDFDict ? smask.get(N('G')) : null;
        if (!(gref instanceof PDFRef) || !(ctx.lookup(gref) instanceof PDFStream)) continue;
        visit(gref, res, ctx.lookup(gref).dict.lookupMaybe(N('Resources'), PDFDict));
      }
    }
  };
  for (const page of doc.getPages()) {
    const res = page.node.lookupMaybe(N('Resources'), PDFDict) || ctx.lookupMaybe(page.node.getInheritableAttribute(N('Resources')), PDFDict);
    const contents = page.node.lookup(N('Contents'));
    const sp = splitOwned(page.node);
    const streams = sp ? sp.mid.map((r) => ctx.lookup(r)) : contents instanceof PDFArray ? contents.asArray().map((r) => ctx.lookup(r)) : contents ? [contents] : [];
    let joined;
    try { joined = streams.map((st) => decodeStream(st)); } catch { notSure(res); joined = null; }
    if (joined) {
      const all = new Uint8Array(joined.reduce((a, c) => a + c.length + 1, 0));
      let o = 0;
      for (const j of joined) { all.set(j, o); o += j.length; all[o++] = 10; }
      const r = flattenStream(all, res);
      note(res, r.names);
      if (r.out) { const ref = ctx.register(ctx.flateStream(r.out)); page.node.set(N('Contents'), sp ? ctx.obj([...sp.pre, ref, ...sp.post]) : ref); changed++; }
      // (PlanMark's own streams before and after: their names count too)
      if (sp) for (const pr of [...sp.pre, ...sp.post]) { try { note(res, namesIn(tokenize(decodeStream(ctx.lookup(pr))))); } catch { notSure(res); } }
    }
    walk(res);
    drain();
    // markups' appearances
    const annots = page.node.lookupMaybe(N('Annots'), PDFArray);
    for (let i = 0; i < (annots?.size() || 0); i++) {
      const a = ctx.lookup(annots.get(i));
      const ap = a instanceof PDFDict ? a.lookupMaybe(N('AP'), PDFDict) : null;
      if (!ap) continue;
      for (const k of ['N', 'R', 'D']) {
        const v = ap.get(N(k));
        const looks = v instanceof PDFRef && ctx.lookup(v) instanceof PDFStream ? [v] : resolve(v) instanceof PDFDict ? [...resolve(v).values()] : [];
        for (const ref of looks) {
          if (!(ref instanceof PDFRef) || seen.has(String(ref))) continue;
          seen.add(String(ref));
          const st = ctx.lookup(ref);
          if (!(st instanceof PDFStream)) continue;
          const ares = st.dict.lookupMaybe(N('Resources'), PDFDict) || null;
          stream(ref, ares);
          walk(ares);
          drain();
        }
      }
    }
  }
  // The resources' names for the flattened layers go too, where no stream uses them any more: left
  // in, they'd still point at the layers, and the layer-list repair on saving (repairLayerList) would
  // put them back in the list. One still in use (or in resources PlanMark couldn't read all of) keeps
  // its layers in the list.
  const blocked = new Set();
  const prs = [...new Set([...allRes].map(propsOf).filter(Boolean))];
  for (const pr of prs) {
    const usedHere = stillUsed.get(pr) || new Set();
    for (const [k, v] of pr.entries()) {
      if (!hasFlat(v)) continue;
      const r = evalOC(v);
      if (r === null) { pr.set(k, simplified(v)); continue; }
      if (unsafe.has(pr) || usedHere.has(k.decodeText())) { for (const m of members(v)) blocked.add(nameByRef.get(m)); continue; }
      pr.delete(k);
    }
  }
  for (const res of allRes) { const pr = propsOf(res); if (pr && !pr.keys().length) res.delete(N('Properties')); }
  // Out of the layer list: the flattened layers the drawing used, and empty ones among those to
  // flatten (CAD exports often list layers with nothing drawn on them); not ones markups are on.
  const empties = new Set();
  for (let i = 0; i < (ocgs?.size() || 0); i++) {
    const name = ocgName(ocgs.get(i));
    if (name && only?.has(name) && !used.has(name)) empties.add(name);
  }
  // A layer that can't come out of everything using it is left exactly as it was: the whole job again
  // without it (once), so its drawing isn't half flattened.
  const want = new Set([...used, ...empties]);
  const stuck = [...blocked].filter((n) => n != null && want.has(n) && (!only || only.has(n)));
  // (Each time with fewer layers, so it ends.)
  if (stuck.length) {
    const all = only ? [...only] : [...new Set(nameByRef.values())];
    const fewer = new Set(all.filter((n) => !stuck.includes(n)));
    const left = [...(_left || []), ...stuck];
    return fewer.size ? flattenLayers(bytes, hidden, fewer, { markupLayers, markupKeys, asInFile, _left: left }) : { bytes, flattened: [], removed: [], left, onMarkups: [] };
  }
  const flattened = [...want].filter((n) => !byAnnots.has(n) && !blocked.has(n));
  const onMarkups = [...want].filter((n) => byAnnots.has(n));
  const usedNames = new Set(flattened);
  // (hidden drawing deleted: from layers that go and ones that stay for markups alike)
  const gone = [...want].filter((n) => hidden.has(n));
  // A group in the panel order (a sheet's heading with its layers, as CAD exports write them) that
  // this leaves with no layers goes too, heading and all: Bluebeam, Foxit and Acrobat would otherwise
  // still show the heading, empty, in their Layers panels. Returns whether arr was emptied so.
  // (an array used twice gets the same answer both times; one inside itself counts as not emptied)
  const stripped = new Map();
  const strip = (arr) => {
    if (!(arr instanceof PDFArray)) return false;
    if (stripped.has(arr)) return stripped.get(arr);
    stripped.set(arr, false);
    let took = false;
    for (let i = arr.size() - 1; i >= 0; i--) {
      const v = arr.get(i);
      if (v instanceof PDFRef && usedNames.has(ocgName(v))) { arr.remove(i); took = true; } else {
        const inner = resolve(v);
        if (inner instanceof PDFArray && strip(inner)) { arr.remove(i); took = true; }
      }
    }
    // (only a heading, or nothing, left: no layer and no group; a heading may be stored apart, by ref)
    const emptied = took && arr.asArray().every((v) => { const x = resolve(v); return !(x instanceof PDFDict) && !(x instanceof PDFArray); });
    stripped.set(arr, emptied);
    return emptied;
  };
  strip(ocgs);
  const d = props.lookupMaybe(N('D'), PDFDict);
  if (d) for (const k of ['Order', 'ON', 'OFF', 'Locked', 'RBGroups']) strip(d.lookupMaybe(N(k), PDFArray));
  const cfgs = props.lookupMaybe(N('Configs'), PDFArray);
  for (let i = 0; i < (cfgs?.size() || 0); i++) { const c = ctx.lookup(cfgs.get(i), PDFDict); if (c) for (const k of ['Order', 'ON', 'OFF', 'Locked', 'RBGroups']) strip(c.lookupMaybe(N(k), PDFArray)); }
  if (!ocgs || ocgs.size() === 0) doc.catalog.delete(N('OCProperties'));
  const left = _left || [];
  if (!changed && !flattened.length) return { bytes, flattened: [], removed: [], left, onMarkups };
  return { bytes: await doc.save({ objectsPerTick: 2000 }), flattened, removed: gone, left, onMarkups };
}
