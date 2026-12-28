// Which text an Edit Text click takes, from PDF.js's text pieces ({ s, quad } in PDF space): the
// line under the point, or its paragraph. A list item (a bullet or "1." before its words) is a
// paragraph of its own, and its bullet stays as it is.
import { inQuad } from './textedit.js';

function textItemAt(items, p) {
  const area = (q) => Math.abs((q[1][0] - q[0][0]) * (q[3][1] - q[0][1]) - (q[1][1] - q[0][1]) * (q[3][0] - q[0][0]));
  return items.filter((it) => inQuad(p, it.quad)).sort((a, b) => area(a.quad) - area(b.quad))[0] || null;
}

// The whole line under `p`. PDF.js splits lines wherever the PDF moves the pen (kerned titles,
// CAD text written word by word), so pieces on the same baseline with at most a word-sized gap
// between them are joined. Returns { quad } in PDF space, or null.
const quadAxes = (q) => {
  const u = [q[1][0] - q[0][0], q[1][1] - q[0][1]];
  const v = [q[3][0] - q[0][0], q[3][1] - q[0][1]];
  const w = Math.hypot(...u) || 1;
  const h = Math.hypot(...v) || 1;
  return { u: [u[0] / w, u[1] / w], v: [v[0] / h, v[1] / h], h };
};

export function textLineAt(items, p) {
  const it = textItemAt(items, p);
  if (!it) return null;
  const axes = quadAxes;
  const A = axes(it.quad);
  const o = it.quad[0];
  const along = (q) => (q[0] - o[0]) * A.u[0] + (q[1] - o[1]) * A.u[1];
  const up = (q) => (q[0] - o[0]) * A.v[0] + (q[1] - o[1]) * A.v[1];
  const line = items.filter((x) => {
    const B = axes(x.quad);
    return B.u[0] * A.u[0] + B.u[1] * A.u[1] > 0.999 && Math.abs(B.h - A.h) < A.h * 0.25 && Math.abs(up(x.quad[0])) < A.h * 0.25;
  }).map((x) => ({ a: along(x.quad[0]), b: along(x.quad[1]), x })).sort((m, n) => m.a - n.a);
  const gap = A.h * 1.1;
  let lo = line.findIndex((m) => m.x === it);
  let hi = lo;
  let left = line[lo].a;
  let right = line[lo].b;
  while (hi + 1 < line.length && line[hi + 1].a - right < gap) right = Math.max(right, line[++hi].b);
  while (lo > 0 && left - line[lo - 1].b < gap) left = Math.min(left, line[--lo].a);
  // A bullet set off by a tab (as Word and most specs write lists) marks a list item, but stays as it
  // is: the edit is the words after it. A click on the bullet itself takes those words.
  const lone = (m) => m && (LIST_MARK.test(`${m.x.s.trim()} `) || /^[\uf000-\uf0ff]$/.test(m.x.s.trim())) && m.x.s.trim().length <= 5;
  // (PDF.js often puts a blank piece between the bullet and the words, for the tab: look past it.)
  const ink = (i, d) => { while (line[i] && !line[i].x.s.trim()) i += d; return i; };
  const onlyMark = lone(line[lo]) && line.slice(lo + 1, hi + 1).every((m) => !m.x.s.trim());
  if (onlyMark && line[ink(hi + 1, 1)] && line[ink(hi + 1, 1)].a - right < A.h * 5) {
    lo = hi = ink(hi + 1, 1);
    left = line[lo].a;
    right = line[lo].b;
    while (hi + 1 < line.length && line[hi + 1].a - right < gap) right = Math.max(right, line[++hi].b);
  }
  const prev = line[ink(lo - 1, -1)];
  let tabbed = !!prev && lone(prev) && !line[lo].x.s.match(/^\s/) && left - prev.b < A.h * 5;
  // The line starts with a bullet, then a tab (PDF.js often fills the gap with a blank piece): the
  // words start after the gap, and the bullet stays where it is.
  if (!tabbed && lone(line[lo]) && lo < hi) {
    let w = lo + 1;
    while (w <= hi && !line[w].x.s.trim()) w++;
    if (w <= hi && line[w].a - line[lo].b > A.h * 0.6) { lo = w; left = line[w].a; tabbed = true; }
  }
  const at = (a, h) => [o[0] + A.u[0] * a + A.v[0] * h, o[1] + A.u[1] * a + A.v[1] * h];
  // A line that starts a list item (a bullet, "1.", "a)" …) is the start of its own paragraph;
  // bodyAt is where its words begin, after the bullet, so the item's wrapped lines line up with it.
  const parts = line.slice(lo, hi + 1);
  const head = parts[0].x.s.replace(/^\s+/, '');
  const mk = tabbed ? null : head.match(LIST_MARK) || (parts.length > 1 && lone(parts[0]) ? [parts[0].x.s.trim()] : null);
  let bodyAt = tabbed ? at(left, 0) : null;
  if (mk) {
    const after = mk[0].length;
    if (!head.slice(after).trim() && parts[1]) bodyAt = at(parts[1].a, 0); // the bullet is a piece of its own
    else { const all = parts[0].x.s.length || 1; const lead = parts[0].x.s.length - head.length; bodyAt = at(parts[0].a + (parts[0].b - parts[0].a) * (lead + after) / all, 0); }
  }
  return { quad: [at(left, 0), at(right, 0), at(right, A.h), at(left, A.h)], marker: tabbed || !!mk, bodyAt };
}
// Bullets (including the symbol-font ones Word writes), "1." "1)" "(a)" "iv." and the like, then a space.
export const LIST_MARK = /^([•●○◦▪▫■□‣⁃∙◆◇►▶➢➤✓✔❖–—*\-\uf000-\uf0ff]|\(?\d{1,3}[.)]|\(?[A-Za-z][.)]|\(?[ivxIVX]{1,4}[.)])\s+/;

// The paragraph under `p`: the line there plus the lines above and below it that share its size,
// alignment (left, centre or right) and line spacing. Returns { quad (around it all), lines (each
// line's quad, top first, or null for a lone line) }.
export function textParagraphAt(items, p) {
  const first = textLineAt(items, p);
  if (!first) return null;
  const A = quadAxes(first.quad);
  const o = first.quad[0];
  const along = (q) => (q[0] - o[0]) * A.u[0] + (q[1] - o[1]) * A.u[1];
  const up = (q) => (q[0] - o[0]) * A.v[0] + (q[1] - o[1]) * A.v[1];
  const span = (L) => [along(L.quad[0]), along(L.quad[1])];
  const fits = (L, ref) => {
    const B = quadAxes(L.quad);
    if (B.u[0] * A.u[0] + B.u[1] * A.u[1] < 0.999 || Math.abs(B.h - A.h) > A.h * 0.15) return false;
    const [a1, b1] = span(L);
    const [a0, b0] = span(ref);
    const t = A.h * 0.6;
    // A list item's wrapped lines line up with its words, past the bullet.
    const hang = (ref.bodyAt && Math.abs(a1 - along(ref.bodyAt)) < t) || (L.bodyAt && Math.abs(along(L.bodyAt) - a0) < t);
    return hang || Math.abs(a1 - a0) < t || Math.abs((a1 + b1) / 2 - (a0 + b0) / 2) < t || Math.abs(b1 - b0) < t;
  };
  const lines = [first];
  let pitch = null;
  for (const dir of [-1, 1]) { // down, then up
    let ref = first;
    while (lines.length < 200) {
      const base = up(ref.quad[0]);
      const [a0, b0] = span(ref);
      // The nearest text on the next line, overlapping this one sideways.
      let best = null;
      let bd = Infinity;
      for (const it of items) {
        const d = (up(it.quad[0]) - base) * dir;
        if (d < A.h * 0.8 || d > A.h * 2.2 || d >= bd) continue;
        if (along(it.quad[1]) < a0 - A.h || along(it.quad[0]) > b0 + A.h) continue;
        bd = d;
        best = it;
      }
      if (!best) break;
      const c = best.quad.reduce((m, q) => [m[0] + q[0] / 4, m[1] + q[1] / 4], [0, 0]);
      const L = textLineAt(items, c);
      if (!L || !fits(L, ref)) break;
      // Each list item is a paragraph of its own: stop at the next bullet below, or above this one.
      if (dir < 0 ? L.marker : ref.marker) break;
      const gap = Math.abs(up(L.quad[0]) - base);
      if (pitch && Math.abs(gap - pitch) > pitch * 0.2) break;
      pitch ??= gap;
      if (dir < 0) lines.push(L); else lines.unshift(L);
      ref = L;
    }
  }
  if (lines.length === 1) return { quad: first.quad, lines: null };
  const as = lines.flatMap(span);
  const left = Math.min(...as);
  const right = Math.max(...as);
  const top = up(lines[0].quad[3]);
  const bottom = up(lines.at(-1).quad[0]);
  const at = (a, h) => [o[0] + A.u[0] * a + A.v[0] * h, o[1] + A.u[1] * a + A.v[1] * h];
  return { quad: [at(left, bottom), at(right, bottom), at(right, top), at(left, top)], lines: lines.map((L) => L.quad) };
}
