// Length units, scale presets, and parsing/formatting of real-world lengths.
// Internally every scale is stored as "real inches per PDF point" (1 pt = 1/72 in on paper).

export const UNIT_IN = { in: 1, ft: 12, yd: 36, mm: 1 / 25.4, cm: 1 / 2.54, m: 1 / 0.0254 };

export const DISPLAY_UNITS = [
  ['ft-in', `Feet & inches (12'-6")`],
  ['ft', `Decimal feet (12.50')`],
  ['in', 'Inches'],
  ['yd', 'Yards'],
  ['m', 'Meters'],
  ['cm', 'Centimeters'],
  ['mm', 'Millimeters'],
];

export const displayBaseUnit = (d) => (d === 'ft-in' ? 'ft' : d);
export const isMetric = (d) => d === 'm' || d === 'cm' || d === 'mm';

function parseFraction(s) {
  return s.split(' ').reduce((sum, part) => {
    const [n, d] = part.split('/');
    return sum + (d ? +n / +d : +n);
  }, 0);
}

const ARCH = ['1/32', '1/16', '3/32', '1/8', '3/16', '1/4', '3/8', '1/2', '3/4', '1', '1 1/2', '3'];
const ENG = [2, 4, 5, 10, 20, 30, 40, 50, 60, 100, 200]; // 2' and 4': profiles' vertical scales
const METRIC = [5, 10, 20, 25, 50, 100, 200, 500, 1000];

// ratio = real length / paper length
export const SCALE_PRESETS = [
  ...ARCH.map((a) => ({ group: 'Architectural', label: `${a}" = 1'-0"`, ratio: 12 / parseFraction(a), display: 'ft-in' })),
  ...ENG.map((n) => ({ group: 'Engineering', label: `1" = ${n}'`, ratio: 12 * n, display: 'ft' })),
  ...METRIC.map((n) => ({ group: 'Metric', label: `1:${n}`, ratio: n, display: n <= 20 ? 'mm' : 'm' })),
  { group: 'Other', label: '1:1 (full size)', ratio: 1, display: 'in' },
];

// Real inches per unit of the page's own space, for a scale (ratio) on the printed sheet. That unit is a
// point, 1/72 inch, unless the page says it's `unit` points (/UserUnit).
export const ratioToInchesPerPt = (ratio, unit = 1) => (ratio * unit) / 72;
export const inchesPerPtToRatio = (ipp, unit = 1) => (ipp * 72) / unit;

// How many decimals (or, feet & inches, the finest fraction of an inch) measurements show:
// Preferences › Units › Precision. Only what's shown: values, totals and exports keep every digit.
export const PRECISION_DEFAULTS = { ft: 2, ftin: 16, area: 2, vol: 2, sta: 2, slope: 2 };
export const PRECISION_LIMITS = { ft: 4, area: 4, vol: 4, sta: 3, slope: 3 };
export const FTIN_STEPS = [1, 2, 4, 8, 16, 32]; // 1: whole inches; 32: to 1/32"
export const FTIN_DENOMS = new Set([1, 2, 4, 8, 16, 32, 64, 10, 100, 1000]); // (what a scale from another app may round to)
const P = { ...PRECISION_DEFAULTS };
export function setPrecision(p = {}) {
  for (const k of Object.keys(PRECISION_DEFAULTS)) {
    const v = Math.round(+p[k]);
    if (k === 'ftin') P.ftin = FTIN_STEPS.includes(v) ? v : PRECISION_DEFAULTS.ftin;
    else P[k] = Number.isFinite(v) && v >= 0 && v <= PRECISION_LIMITS[k] ? v : PRECISION_DEFAULTS[k];
  }
}
export const precision = () => ({ ...P });

// `exact`: the usual precision, whatever the preference (a value put into a box to be edited, or
// written out for another program).
// `denom`: the fraction of an inch the scale rounds to, for a scale that came from Bluebeam with its own.
function formatFtIn(inches, exact = false, denom = 0) {
  const sign = inches < 0 ? '-' : '';
  const q = FTIN_DENOMS.has(denom) ? denom : exact ? 16 : P.ftin; // parts of an inch
  let t = Math.round(Math.abs(inches) * q); // nearest 1/q"
  const ft = Math.floor(t / (12 * q));
  t -= ft * 12 * q;
  const whole = Math.floor(t / q);
  let n = t - whole * q;
  let d = q;
  for (let a = n, b = d; n && a;) { [a, b] = [b % a, a]; if (!a) { n /= b; d /= b; } } // (in its lowest terms: 1/2, 17/25)
  const frac = n ? `${n}/${d}` : '';
  const inPart = whole && frac ? `${whole} ${frac}` : frac || `${whole}`;
  return `${sign}${ft}'-${inPart}"`;
}

export function formatLength(inches, display, exact = false, denom = 0) {
  switch (display) {
    case 'ft-in': return formatFtIn(inches, exact, denom);
    case 'ft': return `${(inches / 12).toFixed(exact ? 2 : P.ft)}'`;
    case 'in': return `${inches.toFixed(2)}"`;
    case 'yd': return `${(inches / 36).toFixed(2)} yd`;
    case 'm': return `${(inches * 0.0254).toFixed(3)} m`;
    case 'cm': return `${(inches * 2.54).toFixed(1)} cm`;
    case 'mm': return `${Math.round(inches * 25.4)} mm`;
    default: return `${inches.toFixed(2)} in`;
  }
}

// Accepts 12'-6 1/2", 12' 6", 12', 6", 1/2", 12.5 ft, 3.5 m, 350mm, or a bare number (in defaultUnit).
export function parseLength(str, defaultUnit = 'ft') {
  let s = String(str).trim().toLowerCase()
    .replace(/[′’‘]/g, "'").replace(/[″“”]/g, '"').replace(/''/g, '"');
  if (!s) return NaN;
  let m = s.match(/^(\d*\.?\d+)\s*(mm|cm|m|in|inch|inches|ft|feet|foot|yd)$/);
  if (m) {
    const u = { inch: 'in', inches: 'in', feet: 'ft', foot: 'ft' }[m[2]] || m[2];
    return +m[1] * UNIT_IN[u];
  }
  let total = 0;
  let hadFeet = false;
  m = s.match(/^(\d*\.?\d+)\s*'/);
  if (m) {
    total += +m[1] * 12;
    hadFeet = true;
    s = s.slice(m[0].length).replace(/^[\s-]+/, '');
    if (!s) return total;
  }
  const hasInchMark = s.endsWith('"');
  // A whole number and a fraction ("1 5/16", "1-5/16"), a fraction alone ("15/16") or a number. The
  // whole number must be set apart from the fraction, or "15/16" would read as 1 5/16.
  m = s.match(/^(?:(\d+)(?:\s+|\s*-\s*)(\d+)\s*\/\s*(\d+)|(\d+)\s*\/\s*(\d+)|(\d*\.?\d+))\s*"?$/);
  if (!m) return NaN;
  let v;
  if (m[1] !== undefined) { if (!+m[3]) return NaN; v = +m[1] + +m[2] / +m[3]; }
  else if (m[4] !== undefined) { if (!+m[5]) return NaN; v = +m[4] / +m[5]; }
  else v = +m[6];
  if (!hadFeet && !hasInchMark) return v * (UNIT_IN[displayBaseUnit(defaultUnit)] || 12);
  return total + v;
}

// Human label for a scale that didn't come from a preset (custom / calibrated).
// `unit`: the points in one unit of its page.
export function scaleLabel(inchesPerPt, display, unit = 1) {
  const realPerPaperInch = inchesPerPtToRatio(inchesPerPt, unit);
  // (the scale's own name: as precise as the calibration, to four places, whatever measurements
  // show; a round scale reads as one: 1" = 20', not 1" = 20.0000')
  const d = (v, n = 4) => String(+v.toFixed(n));
  if (isMetric(display)) return `1:${d(realPerPaperInch, 2)}`;
  switch (display) {
    case 'ft-in': {
      // whole sixteenths of an inch read as feet and inches; anything finer as decimal feet
      const s16 = realPerPaperInch * 16;
      return `1" = ${Math.abs(s16 - Math.round(s16)) < 1e-6 ? formatLength(realPerPaperInch, 'ft-in', true) : `${d(realPerPaperInch / 12)}'`}`;
    }
    case 'ft': return `1" = ${d(realPerPaperInch / 12)}'`;
    case 'yd': return `1" = ${d(realPerPaperInch / 36)} yd`;
    default: return `1" = ${d(realPerPaperInch)}"`;
  }
}

// The scale a name says (real length / paper length), with how far off the name's own rounding can
// make it: { ratio, within }. Reads what scaleLabel writes, the presets' names and other apps' "1 in =
// 20 ft"; null for anything else (never a guess).
export function parseScaleLabel(label) {
  const t = String(label ?? '').trim().replace(/[′’‘]/g, "'").replace(/[″“”]/g, '"').replace(/\s+/g, ' ');
  const NUM = '\\d*\\.?\\d+';
  let m = new RegExp(`^1 ?: ?(${NUM})( \\(full size\\))?$`).exec(t);
  if (m) return +m[1] > 0 ? { ratio: +m[1], within: 0.005 / +m[1] } : null; // (to two places)
  m = new RegExp(`^(\\d+ \\d+/\\d+|\\d+/\\d+|${NUM}) ?(?:"|in\\b\\.?) ?= ?(.+)$`).exec(t);
  if (!m) return null;
  const paper = parseFraction(m[1]);
  const said = m[2];
  let real = null; let within = 0;
  const one = new RegExp(`^(${NUM}) ?('|"|ft|in|yd|m|cm|mm)$`).exec(said);
  if (one) {
    const u = { "'": 'ft', '"': 'in' }[one[2]] || one[2];
    real = +one[1] * UNIT_IN[u];
    within = +one[1] > 0 ? 0.00005 / +one[1] : 0; // (to four)
  } else if (/^\d+'[ -]*(?:\d+(?: \d+\/\d+)?|\d+\/\d+)"$/.test(said)) real = parseLength(said, 'ft');
  return paper > 0 && Number.isFinite(paper) && real > 0 && Number.isFinite(real) ? { ratio: real / paper, within } : null;
}

// Areas: input is real square inches.
const nfd = (n, d) => n.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d });

// Area units, each with its size in real square inches. `per` (a markup's own choice) picks one;
// otherwise it follows the scale's length unit (feet -> sq ft, meters -> m², inches -> sq in…).
export const AREA_UNITS = {
  sf: ['sq ft', 144], sy: ['sq yd', 1296], si: ['sq in', 1], ac: ['acres', 6272640],
  m2: ['m²', 1550.0031], cm2: ['cm²', 0.15500031], mm2: ['mm²', 0.0015500031], ha: ['hectares', 15500031],
};
export const AREA_UNIT_NAMES = {
  sf: 'Square feet', sy: 'Square yards', si: 'Square inches', ac: 'Acres',
  m2: 'Square meters', cm2: 'Square centimeters', mm2: 'Square millimeters', ha: 'Hectares',
};
const DEFAULT_AREA = { 'ft-in': 'sf', ft: 'sf', yd: 'sy', in: 'si', m: 'm2', cm: 'cm2', mm: 'm2' };
export const areaKey = (display, per) => (AREA_UNITS[per] ? per : DEFAULT_AREA[display] || 'sf');
export const areaUnit = (display, per) => AREA_UNITS[areaKey(display, per)][0];
export const areaValue = (sqIn, display, per) => sqIn / AREA_UNITS[areaKey(display, per)][1];
// (square feet worded "sf", as Bluebeam labels its areas; the unit's own name stays "sq ft" elsewhere)
export const formatArea = (sqIn, display, per) => `${nfd(areaValue(sqIn, display, per), P.area)} ${areaUnit(display, per).replace(/^sq ft$/, 'sf')}`;

// Numeric length for spreadsheets (ft-in exports as decimal feet).
export function lengthValue(inches, display) {
  const base = displayBaseUnit(display);
  return { value: inches / UNIT_IN[base], unit: base };
}

// Volumes: input is real cubic inches. Imperial volumes show in cubic feet (as Bluebeam's do) or
// cubic yards (earthwork, concrete); metric drawings always use cubic meters.
export const VOLUME_UNITS = { cy: ['cu yd', 46656], cf: ['cu ft', 1728], m3: ['m³', 61023.744] };
export function volumeValue(cuIn, display, volUnit = 'cf') {
  if (isMetric(display)) return { value: cuIn / VOLUME_UNITS.m3[1], unit: 'm³' };
  const [unit, div] = VOLUME_UNITS[volUnit] || VOLUME_UNITS.cf;
  return { value: cuIn / div, unit };
}
export function formatVolume(cuIn, display, volUnit) {
  const { value, unit } = volumeValue(cuIn, display, volUnit);
  return `${nfd(value, P.vol)} ${unit}`;
}

// ---------- pay item units ----------
// Pay units as bid schedules write them (LF, SY, CY, EA…) and the units PlanMark measures in,
// each as [kind, size in inches / square inches / cubic inches / each]. Quantities convert when the
// kinds match (an area measured in sq ft pays out in SY); otherwise they don't count.
const PAY_UNITS = {
  LF: ['len', 12], FT: ['len', 12], LFT: ['len', 12], 'LIN FT': ['len', 12], LNFT: ['len', 12], YD: ['len', 36], LY: ['len', 36], MI: ['len', 63360], M: ['len', 39.37008], LM: ['len', 39.37008], KM: ['len', 39370.08], IN: ['len', 1],
  SF: ['area', 144], SQFT: ['area', 144], FT2: ['area', 144], SY: ['area', 1296], SQYD: ['area', 1296], YD2: ['area', 1296], AC: ['area', 6272640], ACRE: ['area', 6272640], SM: ['area', 1550.0031], M2: ['area', 1550.0031], SQM: ['area', 1550.0031], HA: ['area', 15500031],
  CY: ['vol', 46656], CYD: ['vol', 46656], YD3: ['vol', 46656], CF: ['vol', 1728], FT3: ['vol', 1728], M3: ['vol', 61023.744], CM: ['vol', 61023.744],
  EA: ['count', 1], EACH: ['count', 1], NO: ['count', 1], UNIT: ['count', 1],
  // as bid schedules also write them (looked up with and without spaces)
  LINFT: ['len', 12], LINEALFT: ['len', 12], LINEARFT: ['len', 12], CUYD: ['vol', 46656], CUFT: ['vol', 1728], CUM: ['vol', 61023.744], SQYDS: ['area', 1296],
  ACRES: ['area', 6272640], AC2: ['area', 6272640], SQIN: ['area', 1], EAS: ['count', 1],
};
const MEASURED_UNITS = {
  ft: ['len', 12], in: ['len', 1], yd: ['len', 36], m: ['len', 39.37008], cm: ['len', 0.3937008], mm: ['len', 0.03937008],
  'sq ft': ['area', 144], 'sq yd': ['area', 1296], 'sq in': ['area', 1], acres: ['area', 6272640], 'm²': ['area', 1550.0031], 'cm²': ['area', 0.15500031], 'mm²': ['area', 0.0015500031], hectares: ['area', 15500031],
  'cu yd': ['vol', 46656], 'cu ft': ['vol', 1728], 'm³': ['vol', 61023.744],
  ea: ['count', 1],
};
// The kind of quantity a PlanMark unit is: 'len', 'area', 'vol' or 'count' (null if unknown).
export const unitKind = (u) => MEASURED_UNITS[u]?.[0] || null;
// "LIN. FT.", "Lin Ft", "LF" … : upper case, ² and ³ as 2 and 3, dots as spaces, spaces single.
export const payUnitKey = (u) => String(u || '').toUpperCase().replace(/²/g, '2').replace(/³/g, '3').replace(/\./g, ' ').replace(/\s+/g, ' ').trim();
export const payUnitKnown = (u) => !!PAY_UNITS[payUnitKey(u)] || !!PAY_UNITS[payUnitKey(u).replace(/\s+/g, '')];
// What a pay unit pays for: 'len', 'area', 'vol', 'count' (EA…), 'lump' (LS, lump sum) or null.
// A markup that isn't a measurement (a cloud, a stamp, a text box…) counts as 1 of an each or
// lump sum item; for other units its quantity is typed in.
export function payUnitKind(u) {
  const k = payUnitKey(u);
  if (/^(LS|L S|LUMP ?SUM|LSUM)$/.test(k)) return 'lump';
  return (PAY_UNITS[k] || PAY_UNITS[k.replace(/\s+/g, '')])?.[0] || null;
}
// A measured value (with PlanMark's unit name) in a pay unit, or null when they can't convert.
export function toPayUnit(value, unit, payUnit) {
  const m = MEASURED_UNITS[unit];
  const k = payUnitKey(payUnit);
  const p = PAY_UNITS[k] || PAY_UNITS[k.replace(/\s+/g, '')];
  if (!m || !p || m[0] !== p[0] || !Number.isFinite(value)) return null;
  return (value * m[1]) / p[1];
}

// A quantity in one pay unit, in another: null when they can't convert (LF and SF, or a unit not known here).
export function betweenPayUnits(value, from, to) {
  const key = (u) => payUnitKey(u).replace(/\s+/g, '');
  if (!Number.isFinite(value)) return null;
  if (key(from) === key(to)) return value;
  const [a, b] = [from, to].map((u) => PAY_UNITS[payUnitKey(u)] || PAY_UNITS[key(u)]);
  if (a && b) return a[0] === b[0] ? (value * a[1]) / b[1] : null;
  return payUnitKind(from) && payUnitKind(from) === payUnitKind(to) ? value : null; // (LS and LUMP SUM)
}

// Decimals a total in this unit shows (the Markups List's totals), as its measurements do.
export function unitDigits(u) {
  if (u === 'ea') return 0; // (a count is whole)
  if (u === 'paper sq in') return P.area; // (as an area off any scale shows)
  if (u === 'paper in') return 2;
  const kind = unitKind(u);
  if (kind === 'area') return P.area;
  if (kind === 'vol') return P.vol;
  if (u === 'ft') return P.ft;
  if (u === '%') return P.slope;
  return { m: 3, cm: 1, mm: 0 }[u] ?? 2; // (as those lengths show)
}
