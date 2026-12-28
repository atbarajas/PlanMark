// Takeoff assemblies: measure once, get the materials and the cost.
//
// An assembly is a recipe for one kind of measurement (a length, an area, a count or a volume):
// inputs with defaults (wall height, stud spacing, slab thickness…), which a markup can change for
// itself, and parts. Each part is a material with a formula for its quantity, a unit, a waste
// allowance, a "round up to" (whole sheets, 10-ft sticks, half yards of concrete) and a unit cost.
//
// Formulas use the markup's measurement and the inputs by name: {Length}, {Area}, {Perimeter},
// {Volume}, {Depth}, {Count}, {Height}… (braces optional for one-word names), numbers, + - * / ^,
// parentheses and ceil(), floor(), round(), roundup(x, step), rounddown(x, step), min(), max(),
// abs(), sqrt(). No eval: a small parser of its own.
//
// Totals add the parts' quantities over every markup with that assembly, then add the waste, then
// round up, so rounding happens once on the order, not per markup (use ceil() in the formula for
// something that rounds per run, like the posts of each fence).

const FUNCS = {
  ceil: [1, (x) => Math.ceil(x - 1e-9)],
  floor: [1, (x) => Math.floor(x + 1e-9)],
  round: [1, (x) => Math.round(x)],
  roundup: [2, (x, m) => (m > 0 ? Math.ceil(x / m - 1e-9) * m : x)],
  rounddown: [2, (x, m) => (m > 0 ? Math.floor(x / m + 1e-9) * m : x)],
  min: [-1, (...a) => Math.min(...a)],
  max: [-1, (...a) => Math.max(...a)],
  abs: [1, Math.abs],
  sqrt: [1, Math.sqrt],
};

const norm = (s) => String(s).trim().toLowerCase().replace(/\s+/g, ' ');

// { value } or { error } (a plain-English reason).
export function evalExpr(expr, vars = {}) {
  const v = new Map(Object.entries(vars).map(([k, x]) => [norm(k), x]));
  const toks = String(expr ?? '').match(/\{[^}]*\}|\d*\.?\d+(?:e[+-]?\d+)?|[A-Za-z_][A-Za-z0-9_]*|[-+*/^(),]|\S/gi) || [];
  if (!toks.length) return { error: 'Empty formula' };
  let i = 0;
  const fail = (m) => { throw new Error(m); };
  const name = (n) => {
    const k = norm(n);
    if (!v.has(k)) fail(`Unknown name “${n.trim()}”`);
    const x = Number(v.get(k));
    if (!Number.isFinite(x)) fail(`“${n.trim()}” has no value`);
    return x;
  };
  const prim = () => {
    const t = toks[i++];
    if (t === undefined) fail('The formula ends too soon');
    if (t === '(') { const x = sum(); if (toks[i++] !== ')') fail('A “(” is missing its “)”'); return x; }
    if (t === '-') return -power();
    if (t === '+') return power();
    if (t.startsWith('{')) return name(t.slice(1, -1));
    if (/^[a-z_]/i.test(t)) {
      const f = FUNCS[t.toLowerCase()];
      if (f && toks[i] === '(') {
        i++;
        const args = [];
        if (toks[i] !== ')') { args.push(sum()); while (toks[i] === ',') { i++; args.push(sum()); } }
        if (toks[i++] !== ')') fail(`${t}( is missing its “)”`);
        if (f[0] >= 0 && args.length !== f[0]) fail(`${t}() takes ${f[0] === 1 ? 'one number' : `${f[0]} numbers`}`);
        if (!args.length) fail(`${t}() needs numbers`);
        return f[1](...args);
      }
      return name(t);
    }
    const x = parseFloat(t);
    if (!Number.isFinite(x)) fail(`“${t}” isn't understood`);
    return x;
  };
  const power = () => { const b = prim(); if (toks[i] === '^') { i++; return b ** power(); } return b; };
  const prod = () => { let x = power(); while (toks[i] === '*' || toks[i] === '/') { const op = toks[i++]; const r = power(); x = op === '*' ? x * r : x / r; } return x; };
  const sum = () => { let x = prod(); while (toks[i] === '+' || toks[i] === '-') { const op = toks[i++]; const r = prod(); x = op === '+' ? x + r : x - r; } return x; };
  try {
    const x = sum();
    if (i < toks.length) fail(`“${toks[i]}” isn't expected there`);
    if (!Number.isFinite(x)) fail('The result isn\'t a number (dividing by zero?)');
    return { value: x };
  } catch (err) { return { error: err.message }; }
}

// What each kind of assembly measures, which markups it goes on, and the names its formulas get.
export const KINDS = {
  length: { name: 'Length', types: ['measure', 'polylength'], vars: ['Length'] },
  area: { name: 'Area', types: ['area', 'volume'], vars: ['Area', 'Perimeter'] },
  volume: { name: 'Volume', types: ['volume'], vars: ['Volume', 'Area', 'Perimeter', 'Depth'] },
  count: { name: 'Count', types: ['count'], vars: ['Count'] },
};
export const kindsFor = (type) => Object.keys(KINDS).filter((k) => KINDS[k].types.includes(type));
// The measurement's names in the drawing's units.
export const varUnits = (metric) => (metric
  ? { Length: 'm', Perimeter: 'm', Depth: 'm', Area: 'm²', Volume: 'm³', Count: 'each' }
  : { Length: 'ft', Perimeter: 'ft', Depth: 'ft', Area: 'sq ft', Volume: 'cu ft', Count: 'each' });

// Inputs: the assembly's defaults, with the markup's own values over them.
export function inputVars(asm, own = {}) {
  const out = {};
  for (const inp of asm.inputs || []) {
    if (!inp.name) continue;
    const o = own?.[inp.name];
    const x = o !== undefined && o !== '' && Number.isFinite(Number(o)) ? Number(o) : Number(inp.value);
    out[inp.name] = Number.isFinite(x) ? x : NaN;
  }
  return out;
}

// One markup's parts: [{ part, qty (before waste), error }].
export function markupParts(asm, measured, own) {
  const vars = { ...measured, ...inputVars(asm, own) };
  return (asm.parts || []).map((part) => {
    const r = evalExpr(part.formula, vars);
    return { part, qty: r.error ? NaN : r.value, error: r.error || null };
  });
}

const num = (x) => (Number.isFinite(Number(x)) && String(x ?? '').trim() !== '' ? Number(x) : 0);
export const withWaste = (q, part) => q * (1 + num(part.waste) / 100);
export const roundUp = (q, part) => { const m = num(part.roundTo); return m > 0 ? Math.ceil(q / m - 1e-9) * m : q; };

// Totals for every assembly used: entries are { asm, measured, own } (one per markup).
// Returns [{ asm, markups, parts: [{ part, qty, waste, order, cost, errors }], cost }].
export function assemblyTotals(entries) {
  const by = new Map();
  for (const e of entries) {
    if (!by.has(e.asm.id)) by.set(e.asm.id, { asm: e.asm, markups: 0, parts: (e.asm.parts || []).map((part) => ({ part, qty: 0, errors: 0 })) });
    const t = by.get(e.asm.id);
    t.markups++;
    markupParts(e.asm, e.measured, e.own).forEach((r, k) => { if (r.error) t.parts[k].errors++; else t.parts[k].qty += r.qty; });
  }
  for (const t of by.values()) {
    t.cost = 0;
    for (const p of t.parts) {
      p.waste = withWaste(p.qty, p.part);
      p.order = roundUp(p.waste, p.part);
      p.cost = p.order * num(p.part.price);
      t.cost += p.cost;
    }
  }
  return [...by.values()];
}

// Problems with an assembly's formulas, found by trying them on a sample measurement.
export function checkAssembly(asm) {
  const sample = Object.fromEntries((KINDS[asm.kind]?.vars || []).map((v) => [v, 10]));
  sample.Count = sample.Count ?? 1;
  return markupParts(asm, sample, {}).map((r) => r.error);
}

const id = () => Math.random().toString(36).slice(2, 10);

// Starting points, for the "Add from a template" menu. Prices are placeholders to be replaced.
export const STARTERS = [
  {
    name: 'Stud wall (2×4 @ 16", drywall both sides)', kind: 'length',
    inputs: [{ name: 'Height', value: 9, note: 'ft' }, { name: 'Spacing', value: 16, note: 'in, stud spacing' }],
    parts: [
      { name: '2×4 studs', formula: 'ceil({Length} * 12 / {Spacing}) + 1', unit: 'EA', waste: 10, roundTo: 1, price: 4.5 },
      { name: '2×4 plates (1 bottom, 2 top)', formula: '{Length} * 3', unit: 'LF', waste: 5, roundTo: 16, price: 0.6 },
      { name: '5/8" drywall, 4×8 sheets', formula: '{Length} * {Height} * 2 / 32', unit: 'EA', waste: 10, roundTo: 1, price: 16 },
      { name: 'Drywall screws (1 box per 10 sheets)', formula: '{Length} * {Height} * 2 / 320', unit: 'BOX', waste: 0, roundTo: 1, price: 12 },
    ],
  },
  {
    name: 'Concrete slab on grade', kind: 'area',
    inputs: [{ name: 'Thickness', value: 4, note: 'in' }],
    parts: [
      { name: 'Ready-mix concrete', formula: '{Area} * {Thickness} / 12 / 27', unit: 'CY', waste: 5, roundTo: 0.5, price: 165 },
      { name: 'Welded wire mesh', formula: '{Area}', unit: 'SF', waste: 10, roundTo: '', price: 0.35 },
      { name: '10-mil vapor barrier', formula: '{Area}', unit: 'SF', waste: 10, roundTo: '', price: 0.12 },
      { name: 'Edge form', formula: '{Perimeter}', unit: 'LF', waste: 0, roundTo: '', price: 2.25 },
    ],
  },
  {
    name: 'Chain-link fence', kind: 'length',
    inputs: [{ name: 'Post spacing', value: 10, note: 'ft' }],
    parts: [
      { name: 'Line posts', formula: 'ceil({Length} / {Post spacing}) - 1', unit: 'EA', waste: 0, roundTo: '', price: 28 },
      { name: 'End posts', formula: '2', unit: 'EA', waste: 0, roundTo: '', price: 45 },
      { name: 'Fabric', formula: '{Length}', unit: 'LF', waste: 5, roundTo: 50, price: 3.1 },
      { name: 'Top rail', formula: '{Length}', unit: 'LF', waste: 5, roundTo: 21, price: 1.9 },
    ],
  },
  {
    name: 'Paint walls (2 coats)', kind: 'area',
    inputs: [{ name: 'Coats', value: 2, note: '' }, { name: 'Coverage', value: 350, note: 'sq ft per gallon' }],
    parts: [
      { name: 'Paint', formula: '{Area} * {Coats} / {Coverage}', unit: 'GAL', waste: 5, roundTo: 1, price: 42 },
      { name: 'Primer', formula: '{Area} / {Coverage}', unit: 'GAL', waste: 5, roundTo: 1, price: 30 },
    ],
  },
  {
    name: 'Light fixtures', kind: 'count',
    inputs: [],
    parts: [
      { name: 'Fixture', formula: '{Count}', unit: 'EA', waste: 0, roundTo: '', price: 120 },
      { name: 'Wire nuts (box of 100)', formula: '{Count} * 3 / 100', unit: 'BOX', waste: 0, roundTo: 1, price: 9 },
    ],
  },
];
export const fromStarter = (s) => ({ id: id(), name: s.name, kind: s.kind, inputs: s.inputs.map((x) => ({ ...x })), parts: s.parts.map((x) => ({ ...x })) });
export const blankAssembly = (kind = 'length') => ({ id: id(), name: 'New assembly', kind, inputs: [], parts: [{ name: '', formula: `{${KINDS[kind].vars[0]}}`, unit: '', waste: 0, roundTo: '', price: '' }] });
