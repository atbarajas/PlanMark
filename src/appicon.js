// The PlanMark app icon, the Angular Split P, in any accent color: a white tile, a dark stem (an angled
// head, a pointed lower bar) and an accent-colored bowl, apart by 45° gaps. The shape is in appicon-shape.json, which the Mac app
// (mac/appicon.swift) and the Windows app (win/AppIcon.cs) read too, so all of them draw the same icon.
// Here it makes the logos on the start screen and in the top bar, and the browser tab's icon.

let shapeLoad = null;
// The shape, read once (appicon-shape.json, beside this file).
export function appIconShape() {
  shapeLoad ??= fetch(new URL('./appicon-shape.json', import.meta.url)).then((r) => {
    if (!r.ok) throw new Error(`appicon-shape.json: ${r.status}`);
    return r.json();
  }).catch((e) => { shapeLoad = null; throw e; }); // tried again next time
  return shapeLoad;
}

// '#rrggbb' (or 'rrggbb', any case) as '#RRGGBB'; null for anything else. Only a color checked this way
// is sent to the Mac or Windows app.
export function iconHex(s) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(s ?? '').trim());
  return m ? `#${m[1].toUpperCase()}` : null;
}

// The two pieces of the P: { accent, stem }, each a list of polygons (the wider-gapped ones when tiny).
export function appIconPieces(shape, small = false) {
  return small ? shape.smallPieces : shape.pieces;
}

const num = (v) => String(Math.round(v * 100) / 100);
const pathOf = (polys) => polys.map((p) => `M${p.map((q) => `${num(q[0])} ${num(q[1])}`).join('L')}Z`).join('');

// The icon as an SVG document. platform 'mac' (padded tile, soft shadow) or 'win' (nearly full-bleed);
// px: the size it will be shown at, so tiny icons get the wider gap.
export function appIconSvg(shape, color, { platform = 'mac', px = 1024 } = {}) {
  const accent = iconHex(color) || shape.default;
  const small = platform !== 'mac' && px <= shape.small;
  const t = platform === 'mac' ? shape.mac : small ? shape.winSmall : shape.win;
  const [x, y, w, hgt] = t.rect;
  const pieces = appIconPieces(shape, small);
  let defs = '';
  let tileExtra = '';
  if (t.shadow) {
    defs = `<defs><filter id="pmShadow" x="-20%" y="-20%" width="140%" height="150%"><feDropShadow dx="0" dy="${t.shadow.y}" stdDeviation="${t.shadow.blur / 2}" flood-color="#000" flood-opacity="${t.shadow.alpha}"/></filter></defs>`;
  }
  if (t.edge) tileExtra = `<rect x="${x + 1}" y="${y + 1}" width="${w - 2}" height="${hgt - 2}" rx="${t.radius - 1}" fill="none" stroke="#000" stroke-opacity="${t.edge}" stroke-width="2"/>`;
  const s = t.scale;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="${px}" height="${px}">${defs}`
    + `<rect x="${x}" y="${y}" width="${w}" height="${hgt}" rx="${t.radius}" fill="${shape.tile}"${t.shadow ? ' filter="url(#pmShadow)"' : ''}/>${tileExtra}`
    + `<g transform="translate(512 512) scale(${s}) translate(-512 -512)">`
    + `<path fill="${shape.stem}" d="${pathOf(pieces.stem)}"/><path fill="${accent}" d="${pathOf(pieces.accent)}"/></g></svg>`;
}

// The same, as a data: address for an <img> or a <link rel="icon">.
export function appIconUrl(shape, color, opts) {
  return `data:image/svg+xml,${encodeURIComponent(appIconSvg(shape, color, opts))}`;
}
