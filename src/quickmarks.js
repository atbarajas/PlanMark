// Quick marks: check marks and review symbols, and numbers and letters in a shape, placed with one
// click from the Markup tab (Symbols, Numbers, Letters). Each is a Symbol markup (sym "q:…"), drawn
// as linework (√, ≈ and ≠ aren't in the PDF's standard font), so it can be moved, turned, resized and
// recolored like any symbol. The library symbols in symbols.js are left as they are: these are
// looked up through addSymbolSource.

import { addSymbolSource } from './symbols.js';

// [id, name, box, elements]: the same elements as symbols.js (y down in the box).
const MARKS = [
  ['check', 'Checked', [100, 100], [['l', 12, 54, 40, 82, 90, 14]]],
  ['x', 'Not OK', [100, 100], [['l', 18, 18, 82, 82], ['l', 82, 18, 18, 82]]],
  ['question', 'Question', [100, 100], [['p', 'M 30 34 C 30 10 70 10 70 32 C 70 48 50 50 50 66'], ['c', 50, 84, 5, true]]],
  ['approx', 'Approximately', [100, 100], [['p', 'M 12 40 C 30 24 46 50 62 40 C 72 33 80 30 88 34'], ['p', 'M 12 64 C 30 48 46 74 62 64 C 72 57 80 54 88 58']]],
  ['equals', 'Equals', [100, 100], [['l', 16, 38, 84, 38], ['l', 16, 62, 84, 62]]],
  ['notequal', 'Not equal', [100, 100], [['l', 16, 38, 84, 38], ['l', 16, 62, 84, 62], ['l', 66, 16, 34, 84]]],
  ['greater', 'Greater than', [100, 100], [['l', 24, 16, 80, 50, 24, 84]]],
  ['less', 'Less than', [100, 100], [['l', 76, 16, 20, 50, 76, 84]]],
  ['recalc', 'Recalculated', [100, 100], [['p', 'M 80 50 C 80 68 66 82 50 82 C 32 82 18 68 18 50 C 18 32 32 18 50 18 C 60 18 69 22 74 29'], ['p', 'M 86 38 L 64 35 L 79 17 Z', true]]],
  ['star', 'Important', [100, 100], [['p', 'M 50 8 L 61 38 L 93 38 L 67 57 L 77 89 L 50 70 L 23 89 L 33 57 L 7 38 L 39 38 Z']]],
  ['delta', 'Revision (triangle)', [100, 100], [['p', 'M 50 10 L 92 86 L 8 86 Z']]],
  ['ok', 'Approved', 0, 'OK'],
  ['c', 'Confirmed', 0, 'C'],
  ['r', 'Reviewed', 0, 'R'],
  ['fv', 'Field verify', 0, 'FV'],
  ['vif', 'Verify in field', 0, 'VIF'],
  ['nic', 'Not in contract', 0, 'NIC'],
  ['na', 'Not applicable', 0, 'N/A'],
  ['tbd', 'To be determined', 0, 'TBD'],
  ['rfi', 'Request for information', 0, 'RFI'],
  ['dup', 'Duplicate', 0, 'DUP'],
];

// A text mark's box: as wide as its letters, the height the size picks.
const textMark = (label) => {
  const w = Math.max(100, 24 + label.length * 52);
  return { box: [w, 100], els: [['t', w / 2, 80, 76, label, true]] };
};

const SHAPES = {
  circle: { name: 'Circle', els: [['c', 50, 50, 44]] },
  square: { name: 'Square', els: [['r', 7, 7, 86, 86]] },
  hexagon: { name: 'Hexagon', els: [['p', 'M 28 10 L 72 10 L 94 50 L 72 90 L 28 90 L 6 50 Z']] },
  diamond: { name: 'Diamond', els: [['p', 'M 50 4 L 96 50 L 50 96 L 4 50 Z']] },
  triangle: { name: 'Triangle', els: [['p', 'M 50 6 L 96 90 L 4 90 Z']] },
  none: { name: 'No shape', els: [] },
};
export const QUICK_SHAPES = Object.entries(SHAPES).map(([id, s]) => [id, s.name]);

export const QUICK_MARKS = MARKS.map(([id, name]) => ({ id: `q:${id}`, name }));

// 'q:check' → the check mark; 'qs:circle:12' → 12 in a circle (numbers and letters).
export function quickMark(id) {
  let m = /^q:([a-z]+)$/.exec(id || '');
  if (m) {
    const d = MARKS.find((x) => x[0] === m[1]);
    if (!d) return null;
    const look = d[2] ? { box: d[2], els: d[3] } : textMark(d[3]);
    return { id, name: d[1], cat: 'Quick marks', pt: 18, ...look };
  }
  m = /^qs:([a-z]+):([A-Za-z0-9]{1,6})$/.exec(id || ''); // up to 999999 (or six letters)
  if (m && SHAPES[m[1]]) {
    const label = m[2];
    const fs = [54, 54, 46, 34, 26, 21, 18][label.length];
    const y = m[1] === 'triangle' ? 80 : 50 + fs * 0.36;
    const els = [...SHAPES[m[1]].els, ['t', 50, y, m[1] === 'triangle' ? fs * 0.8 : fs, label, true]];
    return { id, name: /^\d+$/.test(label) ? `Number ${label}` : `Letter ${label}`, cat: 'Quick marks', pt: 18, box: [100, 100], els };
  }
  return null;
}

// The size choices (1–10, as in the menus) → the mark's height in points.
export const quickHeight = (size) => 6 + 3 * Math.max(1, Math.min(10, Math.round(+size || 4)));

addSymbolSource(quickMark);
