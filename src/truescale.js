// True-scale symbols: parking stalls, design vehicles, site trailers, a crane's reach… drawn at their
// real size from the scale of the viewport they're placed in, so they answer "does it fit?" on the
// drawing itself. Change the scale and they change with it.
//
// A markup { type: 'tsym', kind, pts: [centre], angle (degrees, counter-clockwise as shown), p: {…} }
// where p holds its real sizes in feet (w, d, l, r…) and a few options. See TS_KINDS.

// Kinds, each with its parameters (feet) and presets.
export const TS_KINDS = [
  { id: 'parking', name: 'Parking stalls', fields: [['w', 'Stall width', 9], ['d', 'Stall depth', 18], ['n', 'Stalls in the row', 1, 'count']],
    presets: [['Standard 9′ × 18′', { w: 9, d: 18 }], ['Compact 8′ × 16′', { w: 8, d: 16 }], ['Wide 10′ × 20′', { w: 10, d: 20 }]] },
  { id: 'ada', name: 'Accessible stall + aisle', fields: [['w', 'Stall width', 11], ['a', 'Aisle width', 5], ['d', 'Depth', 18]],
    presets: [['Van: 11′ stall, 5′ aisle', { w: 11, a: 5, d: 18 }], ['Van: 8′ stall, 8′ aisle', { w: 8, a: 8, d: 18 }], ['Car: 8′ stall, 5′ aisle', { w: 8, a: 5, d: 18 }]] },
  { id: 'vehicle', name: 'Design vehicle', fields: [['w', 'Width', 7], ['l', 'Length', 19], ['label', 'Label', 'P', 'text']],
    presets: [['P: passenger car (7′ × 19′)', { w: 7, l: 19, label: 'P' }], ['Pickup truck (6.7′ × 19.5′)', { w: 6.7, l: 19.5, label: 'PICKUP' }],
      ['SU-30: single-unit truck (8′ × 30′)', { w: 8, l: 30, label: 'SU-30' }], ['SU-40 (8′ × 39.5′)', { w: 8, l: 39.5, label: 'SU-40' }],
      ['BUS-40 (8.5′ × 40′)', { w: 8.5, l: 40, label: 'BUS-40' }], ['WB-40 tractor-trailer (8′ × 45.5′)', { w: 8, l: 45.5, label: 'WB-40' }],
      ['WB-62 tractor-trailer (8.5′ × 69′)', { w: 8.5, l: 69, label: 'WB-62' }], ['Fire truck (8.5′ × 40′)', { w: 8.5, l: 40, label: 'FIRE' }]] },
  { id: 'box', name: 'Footprint', fields: [['w', 'Width', 10], ['l', 'Length', 20], ['label', 'Label', '', 'text']],
    presets: [['Site trailer (12′ × 60′)', { w: 12, l: 60, label: 'SITE TRAILER' }], ['Office trailer (10′ × 32′)', { w: 10, l: 32, label: 'OFFICE' }],
      ['Storage container 20′ (8′ × 20′)', { w: 8, l: 20, label: "20' CONTAINER" }], ['Storage container 40′ (8′ × 40′)', { w: 8, l: 40, label: "40' CONTAINER" }],
      ['Dumpster pad (12′ × 24′)', { w: 12, l: 24, label: 'DUMPSTER' }], ['Portable toilet (4′ × 4′)', { w: 4, l: 4, label: 'PT' }]] },
  { id: 'circle', name: 'Radius (reach, swing, setback)', fields: [['r', 'Radius', 25], ['label', 'Label', '', 'text']],
    presets: [['Crane reach 100′', { r: 100, label: 'CRANE REACH' }], ['Excavator swing 25′', { r: 25, label: 'SWING' }], ['Fire hydrant coverage 300′', { r: 300, label: "HYDRANT 300'" }]] },
  { id: 'scalebar', name: 'Scale bar', fields: [['title', 'Title', 'SCALE', 'text'], ['len', 'Bar length on paper', 3, 'num', 'in']],
    presets: [['Short (2″ bar)', { len: 2 }], ['Standard (3″ bar)', { len: 3 }], ['Long (4″ bar)', { len: 4 }], ['Extra long (6″ bar)', { len: 6 }], ['No title', { title: '' }]] },
  { id: 'tree', name: 'Tree (canopy)', fields: [['dia', 'Canopy diameter', 20], ['label', 'Label', '', 'text']],
    presets: [['Small tree (15′)', { dia: 15 }], ['Medium tree (25′)', { dia: 25 }], ['Large tree (40′)', { dia: 40 }]] },
];
export const tsKind = (id) => TS_KINDS.find((k) => k.id === id) || TS_KINDS[0];
export const tsDefaults = (id) => Object.fromEntries(tsKind(id).fields.map(([k, , v]) => [k, v]));

// Feet as shown on a label: 9', 8.5', 69'.
const ft = (v) => `${+(+v).toFixed(2)}'`;

// What it's called in lists and legends ("Parking stalls", "SU-30", "Site trailer").
export function tsName(it) {
  const p = it.p || {};
  if (it.kind === 'vehicle' || it.kind === 'box' || it.kind === 'circle' || it.kind === 'tree') if (p.label) return String(p.label);
  return tsKind(it.kind).name;
}

// What it draws, in its own frame (feet; x along its length/width as placed, y up), as
//   { lines: [[p, q, …]…] (open), shapes: [{ pts, closed, hatch?, fill? }], circles: [{ c, r, dash? }],
//     texts: [{ at, s, size (ft) }] }.
export function tsGeometry(it) {
  const p = { ...tsDefaults(it.kind), ...(it.p || {}) };
  const out = { lines: [], shapes: [], circles: [], texts: [] };
  const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  switch (it.kind) {
    case 'parking': {
      const n = Math.max(1, Math.min(200, Math.round(+p.n || 1)));
      const W = n * p.w;
      for (let i = 0; i <= n; i++) out.lines.push([[-W / 2 + i * p.w, -p.d / 2], [-W / 2 + i * p.w, p.d / 2]]); // stripes
      out.lines.push([[-W / 2, p.d / 2], [W / 2, p.d / 2]]); // the back of the stalls
      if (n === 1 || p.w >= 7) out.texts.push({ at: [0, -p.d / 2 + Math.min(3, p.d * 0.2)], s: `${n > 1 ? `${n} @ ` : ''}${ft(p.w)} × ${ft(p.d)}`, size: Math.min(1.6, p.w * 0.18) });
      break;
    }
    case 'ada': {
      const W = p.w + p.a;
      const x0 = -W / 2;
      out.lines.push([[x0, -p.d / 2], [x0, p.d / 2]], [[x0 + p.w, -p.d / 2], [x0 + p.w, p.d / 2]], [[W / 2, -p.d / 2], [W / 2, p.d / 2]], [[x0, p.d / 2], [W / 2, p.d / 2]]);
      out.shapes.push({ pts: rect(x0 + p.w, -p.d / 2, W / 2, p.d / 2), closed: true, hatch: true }); // the aisle, striped
      out.texts.push({ at: [x0 + p.w / 2, 0], s: 'ADA', size: Math.min(2.4, p.w * 0.25) });
      if (p.w >= 11 || p.a >= 8) out.texts.push({ at: [x0 + p.w / 2, -Math.min(3.2, p.w * 0.3)], s: 'VAN', size: Math.min(1.6, p.w * 0.16) });
      break;
    }
    case 'vehicle': {
      // Plan view, front to the right: the body, a windshield / cab line, and the wheels.
      const [L, Wd] = [p.l, p.w];
      const r = Math.min(1.2, Wd * 0.15);
      const body = [[-L / 2, -Wd / 2], [L / 2 - r, -Wd / 2], [L / 2, -Wd / 2 + r], [L / 2, Wd / 2 - r], [L / 2 - r, Wd / 2], [-L / 2, Wd / 2]];
      out.shapes.push({ pts: body, closed: true });
      const cab = L > 25 ? L / 2 - Math.min(9, L * 0.28) : L / 2 - L * 0.3; // where the cab ends / the windshield is
      out.lines.push([[cab, -Wd / 2], [cab, Wd / 2]]);
      const wl = Math.min(3.3, L * 0.12);
      const ww = Math.min(0.9, Wd * 0.12);
      const axles = L > 25 ? [L / 2 - Math.min(5, L * 0.12), -L / 2 + Math.min(5, L * 0.12), ...(L > 42 ? [-L / 2 + Math.min(9, L * 0.2)] : [])] : [L / 2 - L * 0.18, -L / 2 + L * 0.2];
      for (const ax of axles) for (const sy of [-1, 1]) out.shapes.push({ pts: rect(ax - wl / 2, sy * Wd / 2 - (sy > 0 ? ww : 0), ax + wl / 2, sy * Wd / 2 + (sy > 0 ? 0 : ww)), closed: true, fill: true });
      if (p.label) out.texts.push({ at: [(cab - L / 2) / 2, 0], s: String(p.label), size: Math.min(Wd * 0.32, 2.4) });
      break;
    }
    case 'box': {
      out.shapes.push({ pts: rect(-p.l / 2, -p.w / 2, p.l / 2, p.w / 2), closed: true });
      if (p.label) out.texts.push({ at: [0, Math.min(p.w * 0.12, 1.2)], s: String(p.label), size: Math.min(p.w * 0.28, 2.4) });
      out.texts.push({ at: [0, -Math.min(p.w * 0.25, 2)], s: `${ft(p.w)} × ${ft(p.l)}`, size: Math.min(p.w * 0.2, 1.6) });
      break;
    }
    case 'circle': {
      out.circles.push({ c: [0, 0], r: p.r, dash: true });
      const t = Math.min(p.r * 0.08, 1.5);
      out.lines.push([[-t, 0], [t, 0]], [[0, -t], [0, t]], [[0, 0], [p.r, 0]]);
      out.texts.push({ at: [p.r / 2, Math.min(p.r * 0.06, 1.5)], s: `R = ${ft(p.r)}`, size: Math.min(p.r * 0.07, 2.5) });
      if (p.label) out.texts.push({ at: [0, -p.r * 0.45], s: String(p.label), size: Math.min(p.r * 0.08, 3) });
      break;
    }
    case 'tree': {
      const R = p.dia / 2;
      out.circles.push({ c: [0, 0], r: R, scallop: true });
      out.circles.push({ c: [0, 0], r: Math.max(0.4, R * 0.06), fill: true });
      if (p.label) out.texts.push({ at: [0, -R * 0.45], s: String(p.label), size: Math.min(R * 0.18, 2.4) });
      break;
    }
    default:
  }
  return out;
}
