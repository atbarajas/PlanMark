// Symbol library: PlanMark's own line drawings of common civil symbols (traffic control, survey,
// utilities), after the usual drafting conventions and the MUTCD's temporary traffic control devices.
//
// Each symbol is drawn in a box `box: [w, h]` (y down) with simple parts:
//   ['l', x1, y1, x2, y2, ...]        a line through the points
//   ['p', 'M x y L x y C ... Z', fill] a path (absolute M / L / C / Z); fill: true = filled
//   ['c', cx, cy, r, fill]            a circle
//   ['r', x, y, w, h, fill]           a rectangle
//   ['t', cx, baseline, size, 'TEXT', bold]  centered text
//   ['s', x, y, w, h, step]           diagonal stripes (barricade sheeting, hatching), inside the rect
// `pt`: the symbol's longest side on paper, in points, at "By symbol" size.
// A placed symbol is a markup { type: 'symbol', sym, rect, color }: it's drawn into its own appearance,
// so it looks the same in other PDF apps, and it counts and lists in legends by its name.
import { textWidth } from './fonts.js';
import { frame, frameMatrix, applyM } from './geometry.js';

const K = 0.5523;

// Diagonal stripes clipped to a rectangle (lines x + y = c, every `step`).
function stripes(x, y, w, h, step) {
  const out = [];
  for (let c = x + y + step / 2; c < x + w + y + h; c += step) {
    const a = [Math.max(x, c - (y + h)), 0];
    a[1] = c - a[0];
    const b = [Math.min(x + w, c - y), 0];
    b[1] = c - b[0];
    if (b[0] - a[0] > 0.5) out.push(['l', a[0], a[1], b[0], b[1]]);
  }
  return out;
}

// A scalloped outline (tree canopy, shrub): n bumps around a circle.
function scallop(cx, cy, r, n) {
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI * 2;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  let d = `M ${pts[0][0]} ${pts[0][1]}`;
  for (let i = 1; i <= n; i++) {
    const a0 = ((i - 1) / n) * Math.PI * 2;
    const a1 = (i / n) * Math.PI * 2;
    const am = (a0 + a1) / 2;
    const out = r * 1.28;
    const c1 = [cx + out * Math.cos(a0 + (am - a0) * 0.35), cy + out * Math.sin(a0 + (am - a0) * 0.35)];
    const c2 = [cx + out * Math.cos(a1 - (a1 - am) * 0.35), cy + out * Math.sin(a1 - (a1 - am) * 0.35)];
    d += ` C ${c1[0]} ${c1[1]} ${c2[0]} ${c2[1]} ${pts[i][0]} ${pts[i][1]}`;
  }
  return ['p', `${d} Z`];
}

// A diamond warning sign; the text shrinks to stay inside the diamond.
const diamond = (lines) => {
  const fs = Math.min(11, 50 / (Math.max(...lines.map((s) => s.length)) * 0.68), 34 / lines.length);
  const gap = fs * 1.2;
  return [['p', 'M 50 3 L 97 50 L 50 97 L 3 50 Z'], ...lines.map((s, i) => ['t', 50, 50 - ((lines.length - 1) * gap) / 2 + i * gap + fs * 0.36, fs, s, true])];
};
const panel = (w, h, lines, size = 14) => [['r', 3, 3, w - 6, h - 6], ...lines.map((s, i) => ['t', w / 2, h / 2 - ((lines.length - 1) * size * 1.15) / 2 + i * size * 1.15 + size * 0.36, size, s, true])];
const ringed = (label, size = 22) => [['c', 50, 50, 40], ['t', 50, 50 + size * 0.36, size, label, true]];
const boxed = (label, size = 22) => [['r', 12, 25, 76, 50], ['t', 50, 50 + size * 0.36, size, label, true]];
const trailer = (y) => [['l', 8, y, 92, y], ['l', 8, y, 0, y + 6], ['c', 28, y + 9, 7], ['c', 72, y + 9, 7]];

export const SYMBOL_CATS = ['Traffic control', 'Survey', 'Utilities'];

export const SYMBOLS = [
  // ---- Traffic control ----
  { id: 'cone', name: 'Traffic cone', cat: 'Traffic control', box: [60, 100], pt: 26, els: [
    ['p', 'M 30 6 L 49 84 L 11 84 Z'], ['p', 'M 23 34 L 37 34 L 40 46 L 20 46 Z', true], ['p', 'M 18 56 L 42 56 L 44 66 L 16 66 Z', true], ['r', 3, 84, 54, 10]] },
  { id: 'drum', name: 'Channelizing drum', cat: 'Traffic control', box: [70, 100], pt: 28, els: [
    ['r', 12, 6, 46, 82], ['r', 12, 18, 46, 10, true], ['r', 12, 40, 46, 10, true], ['r', 12, 62, 46, 10, true], ['r', 5, 88, 60, 8]] },
  { id: 'tubular', name: 'Tubular marker', cat: 'Traffic control', box: [40, 100], pt: 26, els: [
    ['r', 14, 4, 12, 82], ['r', 14, 16, 12, 8, true], ['r', 14, 34, 12, 8, true], ['r', 4, 86, 32, 10]] },
  { id: 'vpanel', name: 'Vertical panel', cat: 'Traffic control', box: [40, 100], pt: 28, els: [
    ['r', 8, 4, 24, 56], ...stripes(8, 4, 24, 56, 10), ['l', 20, 60, 20, 94], ['l', 6, 94, 34, 94]] },
  { id: 'barr1', name: 'Type I barricade', cat: 'Traffic control', box: [100, 70], pt: 36, els: [
    ['r', 5, 8, 90, 18], ...stripes(5, 8, 90, 18, 12), ['l', 22, 26, 12, 64], ['l', 22, 26, 32, 64], ['l', 78, 26, 68, 64], ['l', 78, 26, 88, 64]] },
  { id: 'barr2', name: 'Type II barricade', cat: 'Traffic control', box: [100, 75], pt: 36, els: [
    ['r', 5, 6, 90, 16], ...stripes(5, 6, 90, 16, 12), ['r', 5, 30, 90, 16], ...stripes(5, 30, 90, 16, 12),
    ['l', 22, 46, 12, 70], ['l', 22, 46, 32, 70], ['l', 78, 46, 68, 70], ['l', 78, 46, 88, 70]] },
  { id: 'barr3', name: 'Type III barricade', cat: 'Traffic control', box: [100, 100], pt: 40, els: [
    ['r', 4, 8, 92, 15], ...stripes(4, 8, 92, 15, 12), ['r', 4, 31, 92, 15], ...stripes(4, 31, 92, 15, 12), ['r', 4, 54, 92, 15], ...stripes(4, 54, 92, 15, 12),
    ['l', 16, 2, 16, 94], ['l', 84, 2, 84, 94], ['l', 6, 94, 26, 94], ['l', 74, 94, 94, 94]] },
  { id: 'krail', name: 'Concrete barrier (plan)', cat: 'Traffic control', box: [100, 28], pt: 48, els: [
    ['r', 2, 4, 96, 20], ['l', 34, 4, 34, 24], ['l', 66, 4, 66, 24], ['l', 2, 14, 98, 14]] },
  { id: 'cushion', name: 'Crash cushion (plan)', cat: 'Traffic control', box: [100, 40], pt: 44, els: [
    ['r', 2, 4, 96, 32], ['l', 14, 4, 26, 20, 14, 36], ['l', 38, 4, 50, 20, 38, 36], ['l', 62, 4, 74, 20, 62, 36], ['l', 86, 4, 96, 17]] },
  { id: 'workarea', name: 'Work area', cat: 'Traffic control', box: [100, 100], pt: 40, els: [
    ['r', 4, 4, 92, 92], ...stripes(4, 4, 92, 92, 12)] },
  { id: 'flagger', name: 'Flagger', cat: 'Traffic control', box: [80, 100], pt: 34, els: [
    ['c', 28, 14, 8], ['l', 28, 22, 28, 58], ['l', 28, 32, 12, 48], ['l', 28, 32, 52, 30], ['l', 28, 58, 18, 92], ['l', 28, 58, 38, 92],
    ['l', 54, 30, 54, 58], ['p', 'M 49 6 L 59 6 L 66 13 L 66 23 L 59 30 L 49 30 L 42 23 L 42 13 Z']] },
  { id: 'paddle', name: 'STOP / SLOW paddle', cat: 'Traffic control', box: [60, 100], pt: 30, els: [
    ['p', 'M 20 4 L 40 4 L 54 18 L 54 38 L 40 52 L 20 52 L 6 38 L 6 18 Z'], ['t', 30, 32, 13, 'STOP', true], ['l', 30, 52, 30, 96]] },
  { id: 'arrowboard', name: 'Arrow board', cat: 'Traffic control', box: [100, 80], pt: 44, els: [
    ['r', 6, 4, 88, 46], ['l', 18, 27, 70, 27], ['l', 58, 15, 74, 27, 58, 39], ...trailer(60)] },
  { id: 'pcms', name: 'Portable message sign', cat: 'Traffic control', box: [100, 80], pt: 44, els: [
    ['r', 6, 4, 88, 46], ['l', 18, 16, 82, 16], ['l', 18, 27, 82, 27], ['l', 18, 38, 62, 38], ...trailer(60)] },
  { id: 'tma', name: 'Truck-mounted attenuator', cat: 'Traffic control', box: [70, 100], pt: 40, els: [
    ['r', 12, 4, 46, 56], ['l', 12, 20, 58, 20], ['r', 6, 10, 6, 12, true], ['r', 58, 10, 6, 12, true], ['r', 6, 42, 6, 12, true], ['r', 58, 42, 6, 12, true],
    ['r', 8, 62, 54, 32], ['l', 8, 94, 35, 66, 62, 94]] },
  { id: 'signal', name: 'Temporary traffic signal', cat: 'Traffic control', box: [60, 100], pt: 34, els: [
    ['r', 18, 4, 24, 48], ['c', 30, 14, 6], ['c', 30, 28, 6], ['c', 30, 42, 6], ['l', 30, 52, 30, 88], ['l', 12, 98, 30, 88, 48, 98]] },
  { id: 'lighttower', name: 'Light tower', cat: 'Traffic control', box: [80, 100], pt: 36, els: [
    ['r', 14, 4, 52, 14], ['l', 27, 4, 27, 18], ['l', 40, 4, 40, 18], ['l', 53, 4, 53, 18], ['l', 40, 18, 40, 78], ['l', 6, 80, 74, 80], ['c', 22, 89, 7], ['c', 58, 89, 7]] },
  { id: 'signpost', name: 'Sign on post', cat: 'Traffic control', box: [40, 100], pt: 28, els: [
    ['r', 4, 4, 32, 32], ['l', 20, 36, 20, 96], ['l', 10, 96, 30, 96]] },
  { id: 'rwa', name: 'ROAD WORK AHEAD', cat: 'Traffic control', box: [100, 100], pt: 44, els: diamond(['ROAD', 'WORK', 'AHEAD']) },
  { id: 'faa', name: 'FLAGGER AHEAD', cat: 'Traffic control', box: [100, 100], pt: 44, els: diamond(['FLAGGER', 'AHEAD']) },
  { id: 'lca', name: 'LANE CLOSED AHEAD', cat: 'Traffic control', box: [100, 100], pt: 44, els: diamond(['LANE', 'CLOSED', 'AHEAD']) },
  { id: 'shw', name: 'SHOULDER WORK', cat: 'Traffic control', box: [100, 100], pt: 44, els: diamond(['SHOULDER', 'WORK']) },
  { id: 'bpts', name: 'BE PREPARED TO STOP', cat: 'Traffic control', box: [100, 100], pt: 44, els: diamond(['BE', 'PREPARED', 'TO STOP']) },
  { id: 'onelane', name: 'ONE LANE ROAD AHEAD', cat: 'Traffic control', box: [100, 100], pt: 44, els: diamond(['ONE LANE', 'ROAD', 'AHEAD']) },
  { id: 'rc', name: 'ROAD CLOSED', cat: 'Traffic control', box: [100, 60], pt: 46, els: panel(100, 60, ['ROAD', 'CLOSED']) },
  { id: 'rcto', name: 'ROAD CLOSED TO THRU TRAFFIC', cat: 'Traffic control', box: [100, 60], pt: 50, els: panel(100, 60, ['ROAD CLOSED', 'TO', 'THRU TRAFFIC'], 11) },
  { id: 'detour', name: 'DETOUR', cat: 'Traffic control', box: [100, 50], pt: 44, els: [...panel(100, 50, ['DETOUR'], 15), ['l', 64, 40, 84, 40], ['l', 78, 35, 84, 40, 78, 45]] },
  { id: 'erw', name: 'END ROAD WORK', cat: 'Traffic control', box: [100, 50], pt: 46, els: panel(100, 50, ['END', 'ROAD WORK'], 13) },
  { id: 'sidewalk', name: 'SIDEWALK CLOSED', cat: 'Traffic control', box: [100, 60], pt: 44, els: panel(100, 60, ['SIDEWALK', 'CLOSED'], 13) },

  // ---- Survey ----
  { id: 'cp', name: 'Control point', cat: 'Survey', box: [100, 100], pt: 22, els: [['c', 50, 50, 42], ['p', 'M 50 16 L 82 72 L 18 72 Z'], ['c', 50, 53, 5, true]] },
  { id: 'bm', name: 'Benchmark', cat: 'Survey', box: [100, 100], pt: 22, els: [['c', 50, 50, 32], ['l', 50, 6, 50, 94], ['l', 6, 50, 94, 50], ['p', 'M 50 50 L 50 18 C 67.7 18 82 32.3 82 50 Z', true]] },
  { id: 'monf', name: 'Monument found', cat: 'Survey', box: [100, 100], pt: 18, els: [['c', 50, 50, 40], ['c', 50, 50, 24, true]] },
  { id: 'mons', name: 'Monument set', cat: 'Survey', box: [100, 100], pt: 18, els: [['c', 50, 50, 40], ['c', 50, 50, 24], ['c', 50, 50, 7, true]] },
  { id: 'pinf', name: 'Iron pin / rebar found', cat: 'Survey', box: [100, 100], pt: 14, els: [['c', 50, 50, 34, true]] },
  { id: 'pins', name: 'Iron pin / rebar set', cat: 'Survey', box: [100, 100], pt: 14, els: [['c', 50, 50, 34]] },
  { id: 'nail', name: 'Nail / PK nail', cat: 'Survey', box: [100, 100], pt: 14, els: [['p', 'M 50 14 L 86 80 L 14 80 Z', true]] },
  { id: 'hub', name: 'Hub & tack', cat: 'Survey', box: [100, 100], pt: 14, els: [['r', 18, 18, 64, 64], ['c', 50, 50, 8, true]] },
  { id: 'seccor', name: 'Section corner', cat: 'Survey', box: [100, 100], pt: 20, els: [['r', 14, 14, 72, 72], ['l', 14, 14, 86, 86], ['l', 86, 14, 14, 86]] },
  { id: 'propcor', name: 'Property corner', cat: 'Survey', box: [100, 100], pt: 16, els: [['r', 22, 22, 56, 56], ['c', 50, 50, 10, true]] },
  { id: 'trav', name: 'Traverse point', cat: 'Survey', box: [100, 100], pt: 18, els: [['p', 'M 50 10 L 90 82 L 10 82 Z'], ['c', 50, 60, 6, true]] },
  { id: 'gnss', name: 'GNSS base / station', cat: 'Survey', box: [100, 100], pt: 22, els: [['p', 'M 50 30 L 86 92 L 14 92 Z'], ['l', 50, 30, 50, 8], ['l', 36, 8, 64, 8], ['c', 50, 70, 6, true]] },
  { id: 'spot', name: 'Spot elevation', cat: 'Survey', box: [100, 100], pt: 12, els: [['l', 18, 18, 82, 82], ['l', 82, 18, 18, 82]] },
  { id: 'wc', name: 'Witness corner', cat: 'Survey', box: [100, 100], pt: 22, els: ringed('WC', 30) },
  { id: 'treed', name: 'Tree (deciduous)', cat: 'Survey', box: [100, 100], pt: 30, els: [scallop(50, 50, 36, 9), ['c', 50, 50, 4, true]] },
  { id: 'treec', name: 'Tree (conifer)', cat: 'Survey', box: [100, 100], pt: 30, els: [
    ['l', 50, 6, 50, 94], ['l', 6, 50, 94, 50], ['l', 19, 19, 81, 81], ['l', 81, 19, 19, 81], ['c', 50, 50, 4, true]] },
  { id: 'shrub', name: 'Shrub', cat: 'Survey', box: [100, 100], pt: 18, els: [scallop(50, 50, 32, 7)] },

  // ---- Utilities ----
  { id: 'ssmh', name: 'Sanitary sewer manhole', cat: 'Utilities', box: [100, 100], pt: 22, els: ringed('S', 38) },
  { id: 'sdmh', name: 'Storm drain manhole', cat: 'Utilities', box: [100, 100], pt: 22, els: ringed('D', 38) },
  { id: 'co', name: 'Cleanout', cat: 'Utilities', box: [100, 100], pt: 16, els: ringed('CO', 30) },
  { id: 'cb', name: 'Catch basin / drop inlet', cat: 'Utilities', box: [100, 100], pt: 24, els: [['r', 10, 10, 80, 80], ['r', 24, 24, 52, 52], ['l', 37, 24, 37, 76], ['l', 50, 24, 50, 76], ['l', 63, 24, 63, 76]] },
  { id: 'ci', name: 'Curb inlet', cat: 'Utilities', box: [100, 50], pt: 34, els: [['r', 3, 8, 94, 34], ['l', 3, 18, 97, 18], ['l', 20, 18, 20, 42], ['l', 40, 18, 40, 42], ['l', 60, 18, 60, 42], ['l', 80, 18, 80, 42]] },
  { id: 'wv', name: 'Water valve', cat: 'Utilities', box: [100, 100], pt: 18, els: [['c', 50, 50, 40], ['p', 'M 24 32 L 76 68 L 76 32 L 24 68 Z', true]] },
  { id: 'fh', name: 'Fire hydrant', cat: 'Utilities', box: [100, 100], pt: 24, els: [['c', 50, 56, 22], ['l', 10, 56, 28, 56], ['l', 72, 56, 90, 56], ['l', 50, 34, 50, 14], ['l', 38, 14, 62, 14], ['c', 50, 56, 6, true]] },
  { id: 'wm', name: 'Water meter', cat: 'Utilities', box: [100, 100], pt: 20, els: boxed('WM') },
  { id: 'bfp', name: 'Backflow preventer', cat: 'Utilities', box: [100, 100], pt: 22, els: boxed('BFP', 20) },
  { id: 'piv', name: 'Post indicator valve', cat: 'Utilities', box: [100, 100], pt: 20, els: ringed('PIV', 24) },
  { id: 'arv', name: 'Air release valve', cat: 'Utilities', box: [100, 100], pt: 20, els: ringed('ARV', 24) },
  { id: 'icv', name: 'Irrigation control valve', cat: 'Utilities', box: [100, 100], pt: 18, els: ringed('ICV', 24) },
  { id: 'gv', name: 'Gas valve', cat: 'Utilities', box: [100, 100], pt: 18, els: ringed('GV', 28) },
  { id: 'gm', name: 'Gas meter', cat: 'Utilities', box: [100, 100], pt: 20, els: boxed('GM') },
  { id: 'em', name: 'Electric meter', cat: 'Utilities', box: [100, 100], pt: 18, els: ringed('EM', 28) },
  { id: 'pp', name: 'Power / utility pole', cat: 'Utilities', box: [100, 100], pt: 20, els: [['c', 50, 50, 22], ['c', 50, 50, 7, true], ['l', 6, 50, 28, 50], ['l', 72, 50, 94, 50]] },
  { id: 'lp', name: 'Light pole', cat: 'Utilities', box: [100, 100], pt: 24, els: [['c', 40, 70, 14], ['c', 40, 70, 4, true], ['l', 40, 56, 40, 20], ['l', 40, 20, 78, 20], ['p', 'M 70 20 L 90 20 L 80 32 Z', true]] },
  { id: 'guy', name: 'Guy anchor', cat: 'Utilities', box: [100, 100], pt: 20, els: [['c', 20, 80, 8], ['l', 26, 74, 82, 18], ['p', 'M 88 12 L 66 22 L 78 34 Z', true]] },
  { id: 'epb', name: 'Electric pull box', cat: 'Utilities', box: [100, 100], pt: 20, els: boxed('E', 30) },
  { id: 'xfmr', name: 'Transformer', cat: 'Utilities', box: [100, 100], pt: 24, els: boxed('XFMR', 18) },
  { id: 'comm', name: 'Communications pedestal', cat: 'Utilities', box: [100, 100], pt: 18, els: [['r', 22, 22, 56, 56], ['t', 50, 61, 30, 'T', true]] },
  { id: 'vault', name: 'Utility vault', cat: 'Utilities', box: [100, 100], pt: 26, els: [['r', 8, 18, 84, 64], ['l', 8, 18, 92, 82], ['l', 92, 18, 8, 82]] },
  { id: 'mw', name: 'Monitoring well', cat: 'Utilities', box: [100, 100], pt: 18, els: ringed('MW', 28) },
];

const BY_ID = new Map(SYMBOLS.map((s) => [s.id, s]));
// More symbols looked up by id, kept elsewhere (quickmarks.js): asked only for ids not listed above.
const sources = [];
export const addSymbolSource = (fn) => { sources.push(fn); };
export const symbolById = (id) => BY_ID.get(id) || sources.reduce((s, f) => s || f(id), null) || undefined;

// Size on paper (points) for a symbol at a size choice: 'auto' (its own), or a multiple.
export const SYMBOL_SIZES = [['auto', 'By symbol'], ['0.6', 'Small'], ['1', 'Medium'], ['1.6', 'Large'], ['2.5', 'Extra large']];
export function symbolSize(sym, choice) {
  const k = choice === 'auto' || !choice ? 1 : +choice;
  const L = (choice === 'auto' || !choice ? sym.pt : 30) * k;
  const [bw, bh] = sym.box;
  const s = L / Math.max(bw, bh);
  return [bw * s, bh * s];
}

// Path string → commands in box units.
function parsePath(d) {
  const t = d.trim().split(/[\s,]+/);
  const out = [];
  let i = 0;
  const num = () => +t[i++];
  while (i < t.length) {
    const op = t[i++];
    if (op === 'M' || op === 'L') out.push([op, [num(), num()]]);
    else if (op === 'C') out.push(['C', [num(), num()], [num(), num()], [num(), num()]]);
    else if (op === 'Z') out.push(['Z']);
  }
  return out;
}

const circleCmds = (cx, cy, r) => [
  ['M', [cx + r, cy]],
  ['C', [cx + r, cy + r * K], [cx + r * K, cy + r], [cx, cy + r]],
  ['C', [cx - r * K, cy + r], [cx - r, cy + r * K], [cx - r, cy]],
  ['C', [cx - r, cy - r * K], [cx - r * K, cy - r], [cx, cy - r]],
  ['C', [cx + r * K, cy - r], [cx + r, cy - r * K], [cx + r, cy]],
  ['Z'],
];

// Drawing primitives for a placed symbol (see shapes.js): upright on screen on rotated sheets.
export function symbolPrims(it, rot) {
  const sym = symbolById(it.sym);
  const f = frame(it.rect, rot);
  const M = frameMatrix(f.o, rot);
  const color = it.color || '#000000';
  if (!sym) return [{ k: 'path', cmds: [['M', applyM(M, [0, 0])], ['L', applyM(M, [f.w, 0])], ['L', applyM(M, [f.w, -f.h])], ['L', applyM(M, [0, -f.h])], ['Z']], stroke: color, width: 1, hitFill: true }];
  const [bw, bh] = sym.box;
  const sx = f.w / bw;
  const sy = f.h / bh;
  const at = (x, y) => applyM(M, [x * sx, -y * sy]);
  const map = (cmds) => cmds.map(([op, ...pts]) => [op, ...pts.map((p) => at(p[0], p[1]))]);
  const width = Math.max(0.35, Math.max(f.w, f.h) * 0.03) * (it.width ?? 1);
  const stroke = { stroke: color, width };
  const solid = { fill: color, fillOpacity: 1 };
  // An invisible box behind it, so a click anywhere on the symbol picks it.
  const P = [{ k: 'path', cmds: map([['M', [0, 0]], ['L', [bw, 0]], ['L', [bw, bh]], ['L', [0, bh]], ['Z']]), hitFill: true, fill: '#ffffff', fillOpacity: 0 }];
  for (const e of sym.els) {
    const [k] = e;
    if (k === 'l') {
      const pts = [];
      for (let i = 1; i < e.length; i += 2) pts.push([e[i], e[i + 1]]);
      P.push({ k: 'path', cmds: map(pts.map((p, i) => [i ? 'L' : 'M', p])), ...stroke });
    } else if (k === 'p') P.push({ k: 'path', cmds: map(parsePath(e[1])), ...stroke, ...(e[2] ? solid : {}) });
    else if (k === 'c') P.push({ k: 'path', cmds: map(circleCmds(e[1], e[2], e[3])), ...stroke, ...(e[4] ? solid : {}) });
    else if (k === 'r') P.push({ k: 'path', cmds: map([['M', [e[1], e[2]]], ['L', [e[1] + e[3], e[2]]], ['L', [e[1] + e[3], e[2] + e[4]]], ['L', [e[1], e[2] + e[4]]], ['Z']]), ...stroke, ...(e[5] ? solid : {}) });
    else if (k === 't') {
      const fs = e[3] * sy;
      P.push({ k: 'text', M, fs, color, bold: !!e[5], bg: null, lines: [{ u: e[1] * sx - textWidth(e[4], fs, !!e[5]) / 2, v: -e[2] * sy, s: e[4] }] });
    } else if (k === 's') {
      for (const l of stripes(e[1], e[2], e[3], e[4], e[5])) P.push({ k: 'path', cmds: map([['M', [l[1], l[2]]], ['L', [l[3], l[4]]]]), ...stroke });
    }
  }
  return P;
}

// A small SVG of a symbol for the panel (24–40 px), in the current text color.
export function symbolSvg(sym, px = 40) {
  const [bw, bh] = sym.box;
  const sw = Math.max(bw, bh) * 0.035;
  let s = '';
  for (const e of sym.els) {
    const [k] = e;
    if (k === 'l') { let d = ''; for (let i = 1; i < e.length; i += 2) d += `${i > 1 ? 'L' : 'M'}${e[i]} ${e[i + 1]}`; s += `<path d="${d}"/>`; }
    else if (k === 'p') s += `<path d="${e[1]}"${e[2] ? ' class="f"' : ''}/>`;
    else if (k === 'c') s += `<circle cx="${e[1]}" cy="${e[2]}" r="${e[3]}"${e[4] ? ' class="f"' : ''}/>`;
    else if (k === 'r') s += `<rect x="${e[1]}" y="${e[2]}" width="${e[3]}" height="${e[4]}"${e[5] ? ' class="f"' : ''}/>`;
    else if (k === 't') s += `<text x="${e[1]}" y="${e[2]}" font-size="${e[3]}" text-anchor="middle"${e[5] ? ' font-weight="700"' : ''}>${e[4].replace(/&/g, '&amp;').replace(/</g, '&lt;')}</text>`;
    else if (k === 's') for (const l of stripes(e[1], e[2], e[3], e[4], e[5])) s += `<path d="M${l[1]} ${l[2]}L${l[3]} ${l[4]}"/>`;
  }
  return `<svg viewBox="-3 -3 ${bw + 6} ${bh + 6}" width="${px}" height="${px}" style="stroke-width:${sw}">${s}</svg>`;
}
