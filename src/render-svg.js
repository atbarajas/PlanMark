// Turns drawing primitives (see shapes.js) into SVG for the on-screen overlay.
import { applyM, frameMatrix } from './geometry.js';
import { assetUrl, sharpAsset, beginSharpPass, endSharpPass, wantsSharp } from './stamps.js';

// A bold made by PlanMark (a family with no bold face): the letters outlined this much of the size.
const FAKE_BOLD = 0.03;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function pathD(cmds, S) {
  return cmds.map(([op, ...pts]) => op + pts.map((p) => S(p).map((n) => n.toFixed(2)).join(' ')).join(' ')).join('');
}

// The part of a page on screen while its markups are drawn (see setSharpView), so PDF stamp artwork
// shown bigger than its first picture can be drawn sharp there (stamps.js, sharpAsset).
let sharpView = null; // { rect: [x0, y0, x1, y1] in the drawing's pixels, pass: { key, no }, cropped: bool }
const sharpViews = []; // (one inside another: the outer one comes back after)
let clipNo = 0;

// rect: the visible part of the page (plus a margin) in the same pixels S gives; key: the page (an
// object), so a request from an older drawing of it is dropped. Every push is followed by a pop.
export function pushSharpView(key, rect) {
  sharpViews.push(sharpView);
  sharpView = key && rect ? { rect, pass: { key, no: beginSharpPass(key) }, cropped: false } : null;
}
// Returns whether a stamp was drawn sharp only in part (scrolling more of it into view then needs the
// page's markups drawn again).
export function popSharpView() {
  const was = sharpView;
  sharpView = sharpViews.pop() ?? null;
  if (was) endSharpPass(was.pass.key);
  return !!was?.cropped;
}

// The sharp picture over a stamp's artwork, if one is wanted: the artwork's box (W × H units, from its
// top left) is drawn on screen at O + u·ex + v·ey. Returns SVG (in the artwork's units), or ''.
function sharpOver(id, O, ex, ey, W, H, opacity) {
  if (!sharpView) return { s: '', whole: false };
  const lx = Math.hypot(ex[0], ex[1]);
  const ly = Math.hypot(ey[0], ey[1]);
  const det = ex[0] * ey[1] - ex[1] * ey[0];
  if (!lx || !ly || Math.abs(det) < 1e-12) return { s: '', whole: false };
  if (!wantsSharp(id, W * lx, H * ly)) return { s: '', whole: false }; // (the first picture is enough: not PDF, or not shown big)
  // The view's corners in the artwork's units, then as shares of it.
  const [x0, y0, x1, y1] = sharpView.rect;
  const us = [];
  const vs = [];
  for (const [qx, qy] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) {
    const dx = qx - O[0];
    const dy = qy - O[1];
    us.push((dx * ey[1] - dy * ey[0]) / det / W);
    vs.push((ex[0] * dy - ex[1] * dx) / det / H);
  }
  const crop = [Math.max(0, Math.min(...us)), Math.max(0, Math.min(...vs)), Math.min(1, Math.max(...us)), Math.min(1, Math.max(...vs))];
  // Not all of it on screen (or none of it): scrolling needs the page's markups drawn again.
  if (crop[0] > 0 || crop[1] > 0 || crop[2] < 1 || crop[3] < 1) sharpView.cropped = true;
  if (crop[2] <= crop[0] || crop[3] <= crop[1]) return { s: '', whole: false }; // not on screen
  const got = sharpAsset(id, W * lx, H * ly, crop, sharpView.pass);
  if (!got) return { s: '', whole: false };
  const [u0, v0, u1, v1] = got.crop;
  const whole = u0 <= 0 && v0 <= 0 && u1 >= 1 && v1 >= 1;
  return { whole, rect: [u0 * W, v0 * H, (u1 - u0) * W, (v1 - v0) * H], url: got.url, opacity };
}

// A stamp's artwork: its first picture, and over it the sharp one of the part on screen if there is
// one (the first picture is then left out under it, or its blur would show around the sharp lines).
// x, y, w, h: the box in the artwork's units; tf: the transform attribute ('' for none).
function artwork(url, id, x, y, w, h, opacity, tf, O, ex, ey) {
  const hi = sharpOver(id, O, ex, ey, w, h, opacity);
  const t = tf ? ` transform="${tf}"` : '';
  if (!hi.url) return `<image href="${url}" x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="none" opacity="${opacity}"${t}/>`;
  const [hx, hy, hw, hh] = hi.rect;
  const sharpImg = `<image href="${hi.url}" x="${x + hx}" y="${y + hy}" width="${hw}" height="${hh}" preserveAspectRatio="none"/>`;
  if (hi.whole) return `<g opacity="${opacity}"${t}>${sharpImg}</g>`;
  const id2 = `pmsharp${++clipNo}`;
  // (even-odd: the whole box less the sharp part)
  const clip = `<clipPath id="${id2}"><path clip-rule="evenodd" d="M${x} ${y}h${w}v${h}h${-w}z M${x + hx} ${y + hy}h${hw}v${hh}h${-hw}z"/></clipPath>`;
  return `<g opacity="${opacity}"${t}>${clip}<image href="${url}" x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="none" clip-path="url(#${id2})"/>${sharpImg}</g>`;
}

// S: PDF point -> screen point. z: zoom. With `hit`, adds wide invisible strokes for clicking.
// blendOut ({ s: '' }): a highlight's (multiply) paint goes there instead, for a layer that is itself
// blended with the page (its hit strokes stay here). WebKit drops multiply on a shape inside an SVG
// whenever the SVG is drawn as its own layer apart from the page picture (scrolling, zooming, the
// drawing preview's layer) or sits in a faded group: the shape then covers the text. Each shape keeps
// its own multiply inside that layer, so overlapping highlights multiply with each other there (all
// in one layer, nothing to drop); the layer then multiplies the page. That comes to the same as
// multiplying each highlight onto the page in turn, whichever layer a highlight is in.
export function primsToSvg(prims, S, z, { hit = true, hideText = false, blendOut = null } = {}) {
  let s = '';
  for (const p of prims) {
    if (p.k === 'path') {
      if (p.deco && hideText) continue; // an underline goes with its text
      const d = pathD(p.cmds, S);
      const w = Math.max(Math.min(0.75, p.width || 1), (p.width || 1) * z); // (never too thin to see zoomed out; a hairline no thicker than it is)
      const fill = p.fill ? `fill="${p.fill}" fill-opacity="${p.fillOpacity ?? 1}"` : 'fill="none"';
      const stroke = p.stroke ? `stroke="${p.stroke}" stroke-width="${w}"${p.strokeOpacity != null ? ` stroke-opacity="${p.strokeOpacity}"` : ''}` : '';
      const dash = p.stroke && p.dash ? `stroke-dasharray="${p.dash.map((n) => n * z).join(' ')}"` : '';
      const cap = p.cap === 'round' ? 'stroke-linecap="round"' : '';
      const blend = p.blend ? `style="mix-blend-mode:${p.blend}"` : '';
      const paint = p.hitOnly ? '' : `<path d="${d}" ${fill} ${stroke} ${dash} ${cap} ${blend} stroke-linejoin="round"/>`; // (hitOnly: only clicked, never drawn)
      if (p.blend && blendOut) blendOut.s += paint; else s += paint;
      if (hit && !p.glyphs) { // (a stamp's letters: its frame is what's clicked)
        if (p.fill || p.hitFill) s += `<path class="fhit" d="${d}"/>`;
        s += `<path class="hit" d="${d}"${p.leader ? ` data-leader="${p.leader}"` : ''}/>`;
      }
    } else if (p.k === 'xobj' && p.M) {
      // A turned stamp: map the picture's own box (x right, y down, in points) straight to the screen.
      const P0 = S(applyM(p.M, [0, 0]));
      const Px = S(applyM(p.M, [1, 0]));
      const Py = S(applyM(p.M, [0, -1]));
      const tf = `matrix(${[Px[0] - P0[0], Px[1] - P0[1], Py[0] - P0[0], Py[1] - P0[1], P0[0], P0[1]].map((n) => n.toFixed(4)).join(' ')})`;
      const url = assetUrl(p.asset);
      s += url
        ? artwork(url, p.asset, 0, 0, p.w, p.h, p.opacity ?? 1, tf, P0, [Px[0] - P0[0], Px[1] - P0[1]], [Py[0] - P0[0], Py[1] - P0[1]])
        : `<rect x="0" y="0" width="${p.w}" height="${p.h}" fill="none" stroke="#adb5bd" transform="${tf}"/>`;
      if (hit) s += `<rect class="fhit-vis" x="0" y="0" width="${p.w}" height="${p.h}" fill="transparent" transform="${tf}"/>`;
    } else if (p.k === 'xobj') {
      const M = frameMatrix(p.o, p.rot);
      const c = [[0, 0], [p.w, -p.h]].map((q) => S(applyM(M, q)));
      const x = Math.min(c[0][0], c[1][0]);
      const y = Math.min(c[0][1], c[1][1]);
      const w = Math.abs(c[0][0] - c[1][0]);
      const h = Math.abs(c[0][1] - c[1][1]);
      const url = assetUrl(p.asset);
      s += url
        ? artwork(url, p.asset, x, y, w, h, p.opacity ?? 1, '', [x, y], [1, 0], [0, 1])
        : `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="#adb5bd" stroke-dasharray="4 3"/>`;
      if (hit) s += `<rect class="fhit-vis" x="${x}" y="${y}" width="${w}" height="${h}" fill="transparent"/>`;
    } else if (p.k === 'text') {
      if (p.bg) {
        const [u1, v1, u2, v2] = p.bg.r;
        // All four corners: a label along a slanted line has a slanted backing.
        const c = [[u1, v1], [u2, v1], [u2, v2], [u1, v2]].map((q) => S(applyM(p.M, q)));
        s += `<polygon points="${c.map((q) => `${q[0]},${q[1]}`).join(' ')}" fill="${p.bg.color}" fill-opacity="${p.bg.opacity}" ${hit ? `class="fhit-vis${p.mlabel ? ' lblgrab' : ''}"${p.mlabel ? ' data-lbl="1"' : ''}` : ''}/>`;
      }
      if (hideText) continue;
      // Text runs along the frame's u axis; turn it when that isn't level on screen.
      const [o0, o1] = [S(applyM(p.M, [0, 0])), S(applyM(p.M, [1, 0]))];
      const deg = Math.atan2(o1[1] - o0[1], o1[0] - o0[0]) * 180 / Math.PI;
      const paint = p.outline
        ? `fill="none" stroke="${p.color}" stroke-width="${Math.max(0.75, p.outline * z)}" stroke-linejoin="round"`
        : `fill="${p.color}"`;
      // (a style, not the attribute: the overlay's Helvetica in styles.css would win over that)
      const fam = p.font === 'times' ? ' style="font-family:Times,\'Times New Roman\',serif"' : p.font === 'cour' ? ' style="font-family:Courier,\'Courier New\',monospace"'
        // (an installed font, or Arimo for letters it lacks: the very face file the PDF gets, once read)
        : p.face ? ` style="font-family:'${esc(p.face.replace(/['\\;]/g, ''))}'"`
          : p.font?.startsWith?.('fam:') ? ` style="font-family:'${esc(p.font.slice(4).replace(/['\\;]/g, ''))}',Helvetica,Arial,sans-serif"` : '';
      for (const l of p.lines) {
        const [x, y] = S(applyM(p.M, [l.u, l.v]));
        // (a bold or italic made by PlanMark, as the PDF draws it: outlined a little, slanted by 0.2)
        const tf = [Math.abs(deg) > 0.05 ? `rotate(${deg.toFixed(3)} ${x} ${y})` : '', p.fakeItalic ? `translate(${x} ${y}) skewX(-11.31) translate(${-x} ${-y})` : ''].filter(Boolean).join(' ');
        const turn = tf ? ` transform="${tf}"` : '';
        const thick = p.fakeBold && !p.outline ? ` stroke="${p.color}" stroke-width="${+(p.fs * z * FAKE_BOLD).toFixed(3)}" stroke-linejoin="round"` : '';
        s += `<text x="${x}" y="${y}" font-size="${p.fs * z}" ${paint}${thick}${p.opacity != null ? ` opacity="${p.opacity}"` : ''}${p.bold && !p.fakeBold && !p.face ? ' font-weight="700"' : ''}${p.italic && !p.fakeItalic && !p.face ? ' font-style="italic"' : ''}${fam}${turn}>${esc(l.s)}</text>`;
      }
    }
  }
  return s;
}
