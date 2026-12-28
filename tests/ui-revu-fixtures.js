// Real Bluebeam Revu 21 files (tests/fixtures/revu/, drawn in Revu on a generated 17x11 sheet at
// 1/8" = 1'-0", author renamed "Revu tester"): what Revu wrote, how PlanMark reads it, and what PlanMark
// writes back when it saves the file.
// - read: text, callouts, clouds, Cloud+, lengths, areas and counts come in with Revu's own values
// - saved back: Revu's keys kept (subject, /IT, ids, labels, arrowheads, count symbol, groups)
// Differences PlanMark still has are printed as GAP lines (known, listed in the Bluebeam matrix); with
// STRICT=1 they fail too. Run with `python3 serve.py` going, then: node tests/ui-revu-fixtures.js
const { chromium } = require('playwright');
const path = require('path');

const URL = process.env.PM_URL || 'http://127.0.0.1:8765/index.html';
const DIR = path.join(__dirname, 'fixtures', 'revu');
const STRICT = !!process.env.STRICT;
let failed = 0;
let gaps = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };
// Where PlanMark differs on purpose (written down here, so a change is noticed): printed, never failing.
const note = (name, info) => console.log(`note ${name}${info ? ` (${info})` : ''}`);
const gap = (ok, name, info) => {
  if (ok) { console.log(`ok   ${name}`); return; }
  console.log(`${STRICT ? 'FAIL' : 'GAP '} ${name}${info ? ` (${info})` : ''}`);
  gaps++;
  if (STRICT) failed++;
};

// The annotations of page 1, as plain values (in the page: pdf-lib from the app's own copy).
const ANNOTS = async (bytes) => {
  const { PDFDocument, PDFName, PDFDict, PDFArray, PDFString, PDFHexString, PDFNumber } = await import('/vendor/pdf-lib.esm.min.js');
  const d = await PDFDocument.load(new Uint8Array(bytes), { updateMetadata: false });
  const val = (v, depth = 0) => {
    if (!v || depth > 3) return null;
    if (v instanceof PDFString || v instanceof PDFHexString) return v.decodeText();
    if (v instanceof PDFNumber) return v.asNumber();
    if (v instanceof PDFName) return v.asString().slice(1);
    if (v instanceof PDFArray) return v.asArray().map((x) => val(d.context.lookup(x), depth + 1));
    if (v instanceof PDFDict) { const o = {}; for (const [k, x] of v.entries()) { const key = k.asString().slice(1); if (!['AP', 'P', 'Popup', 'Parent', 'IRT', 'RC', 'PMData', 'PMSig'].includes(key)) o[key] = val(d.context.lookup(x), depth + 1); } return o; }
    return String(v);
  };
  const an = d.getPage(0).node.lookup(PDFName.of('Annots'));
  return an ? an.asArray().map((r) => val(d.context.lookup(r))) : [];
};

async function open(b, file) {
  const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  p.on('pageerror', (e) => { console.log(`${file}: page error:`, e.message); failed++; });
  await p.goto(URL);
  await p.setInputFiles('#fileInput', path.join(DIR, file));
  await p.waitForFunction(() => window.planmark?.state?.pages?.length === 1);
  await p.waitForTimeout(1500);
  await p.evaluate(() => window.planmarkMCP.handle(JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-ai', version: '1' } } }), '1'));
  const call = (name, args = {}) => p.evaluate(async ([name, args]) => {
    const r = JSON.parse(await window.planmarkMCP.handle(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }), '1'));
    return JSON.parse(r.result.content[0].text);
  }, [name, args]);
  const revu = await p.evaluate(async ([f, fn]) => (0, eval)(fn)(await (await fetch(`/tests/fixtures/revu/${f}`)).arrayBuffer()), [file, ANNOTS.toString()]);
  const saved = await p.evaluate(async (fn) => (0, eval)(fn)(await window.planmark.buildPdf()), ANNOTS.toString());
  const markups = (await call('list_markups', { points: false })).markups;
  const totals = (await call('get_totals')).totals;
  // Saved by PlanMark and opened again: the same markups come back as they were.
  const look = () => p.evaluate(() => window.planmark.state.items.filter((it) => it.type !== 'viewport').map((it) => ({ id: it.id, type: it.type, ends: it.ends, off: it.off, countStyle: it.countStyle, marker: it.marker?.length, boxH: it.boxH, noBox: it.noBox, text: it.text })));
  const before = await look();
  await p.evaluate(async () => { const pm = window.planmark; await pm.openBytes(await pm.buildPdf(), 'again.pdf', null); });
  await p.waitForTimeout(1200);
  const again = await look();
  await p.close();
  // (every annotation saved under a name of its own; a group's list names exactly its members)
  const nms = saved.map((a) => a.NM).filter(Boolean);
  check(nms.length === saved.length && new Set(nms).size === nms.length, `${file}: every saved annotation has a name (/NM) of its own`, JSON.stringify(nms));
  return { revu, saved, markups, totals, before, again };
}

// Revu's keys on each of its markups, kept on PlanMark's copy (matched by position in the list,
// then by subject).
function keptKeys(tag, revu, saved, keys) {
  gap(revu.length === saved.length, `${tag}: as many annotations saved back as Revu wrote`, `${revu.length} -> ${saved.length}`);
  revu.forEach((a, i) => {
    const s = saved.find((x) => x.NM === a.NM) || saved.filter((x) => x.Subtype === a.Subtype && x.Subj === a.Subj)[revu.filter((y, j) => j < i && y.Subtype === a.Subtype && y.Subj === a.Subj).length];
    if (!s) { gap(false, `${tag}: Revu's ${a.Subj} saved back`); return; }
    check(s.Subj === a.Subj, `${tag}: ${a.Subj}: subject kept`, s.Subj);
    for (const k of keys) {
      if (a[k] === undefined) continue;
      gap(JSON.stringify(s[k]) === JSON.stringify(a[k]), `${tag}: ${a.Subj}: /${k} kept`, `Revu ${JSON.stringify(a[k])}, PlanMark ${JSON.stringify(s[k])}`);
    }
  });
}

const reopened = (tag, r) => check(JSON.stringify(r.again) === JSON.stringify(r.before), `${tag}: saved by PlanMark and opened again, the same (ids, ends, offset, marker, box)`, JSON.stringify({ before: r.before, again: r.again }).slice(0, 600));

(async () => {
  const b = await chromium.launch();
  let r;

  r = await open(b, '01-text.pdf');
  check(r.markups.length === 1 && r.markups[0].type === 'text' && r.markups[0].text === 'Fixture text box 12pt', 'text box: read as a text box with its text', JSON.stringify(r.markups));
  check(r.markups[0]?.color === '#ff0000', 'text box: red text', r.markups[0]?.color);
  keptKeys('text box', r.revu, r.saved, ['NM', 'Contents', 'IT']);
  reopened('text box', r);
  // (Bluebeam draws a plain text box's line just inside /Rect, whatever its /RD says)
  const at = (a) => JSON.stringify(a?.Rect?.map((v) => +v.toFixed(1)));
  check(at(r.saved[0]) === at(r.revu[0]), 'text box: its box keeps Revu\'s place and height (taller than its text)', `Revu ${at(r.revu[0])}, PlanMark ${at(r.saved[0])}`);

  r = await open(b, '02-callout.pdf');
  const co = r.markups.find((m) => m.type === 'callout');
  const cp = r.markups.find((m) => m.type === 'cloudplus');
  check(co?.text === 'Fixture text box 12pt' && co.subject === 'Callout', 'callout: read as a callout with its text', JSON.stringify(co));
  check(!!cp && cp.subject === 'Cloud+', 'Cloud+: read as a Cloud+ (cloud and its text box as one)', JSON.stringify(cp));
  keptKeys('callout', r.revu, r.saved, ['NM', 'IT', 'LE', 'Contents', 'BE']);
  // (Revu's Cloud+ note has no border, /BS /W 0: it comes in with Box border off, so PlanMark's
  // saved look has no empty box at the leader's end, as Bluebeam drew it)
  const bsW = (list, it) => list.find((a) => a.IT === it && a.ITEx === 'PolyText')?.BS?.W;
  check(bsW(r.revu, 'FreeTextCallout') === 0 && r.before.find((it) => it.type === 'cloudplus')?.noBox === true && r.again.find((it) => it.type === 'cloudplus')?.noBox === true, 'Cloud+: its note comes in with no border, as Revu\'s', `Revu W ${bsW(r.revu, 'FreeTextCallout')}`);
  reopened('callout', r);
  {
    // The Cloud+ as a group: its list names exactly its text and its cloud, each by the name (/NM) the
    // annotation itself is saved under, as in Revu's file.
    const names = (list) => { const g = list.find((x) => x.ITEx === 'PolyText' && x.GroupNesting)?.GroupNesting || []; return g.slice(1).map((n) => String(n).replace(/^\//, '')).sort(); };
    const mine = r.saved.filter((x) => x.ITEx === 'PolyText').map((x) => x.NM).sort();
    check(JSON.stringify(names(r.saved)) === JSON.stringify(mine) && mine.length === 2, 'Cloud+: its group lists exactly its own two annotations, by their saved names', `list ${JSON.stringify(names(r.saved))}, annotations ${JSON.stringify(mine)}`);
    check(JSON.stringify(names(r.saved)) === JSON.stringify(names(r.revu)), 'Cloud+: the same group members as Revu wrote', `Revu ${JSON.stringify(names(r.revu))}, PlanMark ${JSON.stringify(names(r.saved))}`);
  }

  r = await open(b, '03-cloud.pdf');
  check(r.markups.length === 1 && r.markups[0].type === 'cloud', 'cloud: read as a cloud', JSON.stringify(r.markups));
  keptKeys('cloud', r.revu, r.saved, ['NM', 'IT', 'BE', 'Vertices']);
  reopened('cloud', r);

  r = await open(b, '04-length.pdf');
  const len = r.markups.find((m) => m.type === 'measure');
  const pl = r.markups.find((m) => m.type === 'polylength');
  check(len?.measurement?.label === '80\'-0"' && Math.abs(len.measurement.value - 80) < 0.01, 'length: 80\'-0" as Revu measured it', JSON.stringify(len?.measurement));
  check(pl?.measurement?.label === '125\'-11"' && Math.abs(pl.measurement.value - 125.92) < 0.01, 'polylength: 125\'-11" as Revu measured it', JSON.stringify(pl?.measurement));
  check(r.totals.some((t) => t.kind === 'length' && Math.abs(t.quantity - 80) < 0.01), 'length: in the takeoff totals', JSON.stringify(r.totals));
  keptKeys('length', r.revu, r.saved, ['NM', 'IT', 'LE', 'LL', 'LLE', 'LLO', 'L']);
  {
    // Its line where Revu drew it: /LL 10 puts it 10 points above the measured points here (the line
    // runs left to right), the leader lines ending /LLE 2 past it: the saved box reaches as far, on
    // that side only.
    const a = r.revu.find((x) => x.Subtype === 'Line');
    const sv = r.saved.find((x) => x.NM === a.NM);
    check(JSON.stringify(sv?.IC) === JSON.stringify(a.IC), 'length: its arrowheads filled, as Revu\'s (/IC)', JSON.stringify(sv?.IC));
    check(a.LL === 10 && a.LLE === 2 && a.LLO === undefined, 'length: the Revu file has /LL 10, /LLE 2 and no /LLO', JSON.stringify([a.LL, a.LLE, a.LLO]));
    check(sv && sv.LLO === undefined, 'length: no /LLO made up on the way back', JSON.stringify(sv?.LLO));
    const y = a.L[1];
    check(sv && sv.Rect[3] >= y + 12 - 0.01 && sv.Rect[3] <= a.Rect[3] + 6 && sv.Rect[1] >= y - 8, 'length: its line drawn on Revu\'s side of the points, as far off (saved box)', `Revu ${JSON.stringify(a.Rect)}, PlanMark ${JSON.stringify(sv?.Rect)}`);
  }
  reopened('length', r);
  // (PlanMark's text starts with the plain number, "80.00 ft": Foxit works a changed measurement out
  // from that number. Bluebeam measures again from /Measure, so it shows 80'-0" all the same.)
  check(r.saved.map((a) => a.Contents).join('|') === '80.00 ft|125.92 ft', 'length: saved text starts with the plain value (for Foxit)', r.saved.map((a) => a.Contents).join('|'));
  note('length: text', `Revu ${r.revu.map((a) => a.Contents).join(', ')}; PlanMark ${r.saved.map((a) => a.Contents).join(', ')} (Foxit needs the number)`);
  note('length: scale wording', `Revu ${JSON.stringify(r.revu[0].Measure?.R)}, PlanMark ${JSON.stringify(r.saved[0]?.Measure?.R)} (same numbers)`);

  r = await open(b, '05-area.pdf');
  const ar = r.markups.find((m) => m.type === 'area');
  check(ar && Math.abs(ar.measurement.value - 2000) < 0.01, 'area: 2,000 sf as Revu measured it', JSON.stringify(ar?.measurement));
  note('area: label shown', `Revu ${JSON.stringify(r.revu[0].Contents)}, PlanMark ${JSON.stringify(ar?.measurement?.label)} (PlanMark's decimal places setting)`);
  keptKeys('area', r.revu, r.saved, ['NM', 'IT']);
  reopened('area', r);
  check(r.saved[0]?.Contents === '2000.00 sq ft', 'area: saved text starts with the plain value (for Foxit)', r.saved[0]?.Contents);

  r = await open(b, '06-count.pdf');
  check(r.markups.length === 6 && r.markups.every((m) => m.type === 'count' && m.subject === 'Count Measurement'), 'count: six count marks under Revu\'s subject', `${r.markups.length}`);
  check(r.totals.some((t) => t.kind === 'count' && t.quantity === 6), 'count: totals 6', JSON.stringify(r.totals));
  keptKeys('count', r.revu, r.saved, ['NM', 'IT', 'CountStyle', 'NumCounts', 'Contents']);
  reopened('count', r);
  gap(r.saved.filter((a) => a.GroupNesting).length >= 1, 'count: kept as one group (/GroupNesting), as Revu wrote it', `${r.saved.filter((a) => a.GroupNesting).length} with it`);


  // Revu files written a little differently (as another app or a hand edit may): the same markups.
  const odd = await b.newPage({ viewport: { width: 1400, height: 900 } });
  odd.on('pageerror', (e) => { console.log('edge cases: page error:', e.message); failed++; });
  await odd.goto(URL);
  await odd.waitForFunction(() => !!window.planmark);
  // Opens a fixture with its page 1 annotations changed as fix names; gives its markups and,
  // after resize (a factor for every count's Size), the saved /Vertices span of each count.
  const edited = (file, fix, resize = 0) => odd.evaluate(async ([file, fix, resize]) => {
    const lib = await import('/vendor/pdf-lib.esm.min.js');
    const doc = await lib.PDFDocument.load(await (await fetch(`/tests/fixtures/revu/${file}`)).arrayBuffer(), { updateMetadata: false });
    const N = (n) => lib.PDFName.of(n), ctx = doc.context;
    let k = 0;
    for (const r of doc.getPage(0).node.lookup(N('Annots')).asArray()) {
      const d = ctx.lookup(r);
      if (fix === 'startArrow' && String(d.get(N('Subtype'))) === '/Line') d.set(N('LE'), ctx.obj([ctx.register(N('ClosedArrow')), ctx.register(N('None'))]));
      if (fix === 'oddStyle' && d.has(N('CountStyle'))) d.set(N('CountStyle'), k++ % 2 ? lib.PDFNull : ctx.register(N('Checkmark')));
    }
    const pm = window.planmark;
    await pm.openBytes(await doc.save(), file, null);
    await new Promise((res) => setTimeout(res, 1500));
    const items = pm.state.items.filter((it) => it.type !== 'viewport').map((it) => ({ type: it.type, ends: it.ends, endPair: it.endPair, countStyle: it.countStyle, marker: it.marker?.length || 0, size: it.size }));
    let spans = [];
    if (resize) {
      for (const it of pm.state.items) if (it.type === 'count') it.size *= resize;
      const out = await lib.PDFDocument.load(await pm.buildPdf(), { updateMetadata: false });
      spans = out.getPage(0).node.lookup(lib.PDFName.of('Annots')).asArray().map((r) => out.context.lookup(r))
        .filter((d) => String(d.get(lib.PDFName.of('IT'))) === '/PolygonCount')
        .map((d) => { const v = d.lookup(lib.PDFName.of('Vertices')).asArray().map((n) => n.asNumber()); const xs = v.filter((_, i) => i % 2 === 0); return Math.max(...xs) - Math.min(...xs); });
    }
    return { items, spans };
  }, [file, fix, resize]);
  // A length with its arrowhead on the start only ([/ClosedArrow /None]), its names held by reference.
  let e = await edited('04-length.pdf', 'startArrow');
  check(JSON.stringify(e.items.find((it) => it.type === 'measure')?.endPair) === '["arrow","none"]', 'length: an arrowhead on the start only (and /LE names by reference) comes in on the start only', JSON.stringify(e.items));
  // /CountStyle held by reference (read through it) or null (no style: nothing odd saved back).
  e = await edited('06-count.pdf', 'oddStyle');
  check(e.items.length === 6 && e.items.every((it, i) => it.type === 'count' && (i % 2 ? !it.countStyle && !it.marker : it.countStyle === 'Checkmark' && it.marker > 2)),
    'count: /CountStyle by reference read through; null is no style (PlanMark\'s own marker)', JSON.stringify(e.items.map((it) => it.countStyle || '-')));
  // A Revu checkmark count made twice as big in PlanMark: its saved shape twice as big too.
  const base = await edited('06-count.pdf', '', 1);
  e = await edited('06-count.pdf', '', 2);
  check(e.spans.length === 6 && e.spans.every((w, i) => Math.abs(w - 2 * base.spans[i]) < 0.01), 'count: a checkmark made bigger is saved bigger', `${base.spans.map((w) => w.toFixed(2))} -> ${e.spans.map((w) => w.toFixed(2))}`);

  // ---------- the same files after another app (or PlanMark) changed them ----------
  // In the page: the fixture as a pdf-lib document, annotations found by their /NM, a document saved
  // and opened in PlanMark, and what PlanMark then saves, as plain values.
  await odd.evaluate(async () => {
    const lib = await import('/vendor/pdf-lib.esm.min.js');
    const N = (n) => lib.PDFName.of(n);
    const pm = window.planmark;
    const T = (window.__t = { lib, N });
    T.load = async (src) => lib.PDFDocument.load(typeof src === 'string' ? await (await fetch(`/tests/fixtures/revu/${src}`)).arrayBuffer() : src, { updateMetadata: false });
    T.annots = (doc) => doc.getPage(0).node.lookup(N('Annots')).asArray().map((r) => ({ ref: String(r), d: doc.context.lookup(r) }));
    T.nm = (d) => d.lookup(N('NM'))?.decodeText?.() || '';
    T.nums = (d, k) => d.lookup(N(k))?.asArray?.().map((n) => n.asNumber());
    T.plain = (doc) => T.annots(doc).map(({ d }) => {
      const le = d.lookup(N('LE'));
      const num = (k) => d.lookup(N(k))?.asNumber?.();
      const gn = d.lookup(N('GroupNesting'));
      return {
        NM: T.nm(d), IT: String(d.get(N('IT')) || '').slice(1), sub: String(d.get(N('Subtype')) || '').slice(1), PM: d.has(N('PMData')),
        LE: le instanceof lib.PDFArray ? le.asArray().map((x) => String(doc.context.lookup(x)).slice(1)) : null, IC: (T.nums(d, 'IC') || []).length > 0,
        LL: num('LL'), LLE: num('LLE'), LLO: num('LLO'), L: T.nums(d, 'L'), V: T.nums(d, 'Vertices'), Rect: T.nums(d, 'Rect'),
        CS: String(d.lookup(N('CountStyle')) || '').slice(1),
        GN: gn instanceof lib.PDFArray ? gn.asArray().slice(1).map((x) => { const v = doc.context.lookup(x); return (v.decodeText ? v.decodeText() : String(v)).replace(/^\//, ''); }) : null,
      };
    });
    T.open = async (bytes, name = 'edited.pdf') => { window.__holdAutoTake = false; await pm.openBytes(bytes, name, null); await new Promise((res) => setTimeout(res, 1500)); };
    T.items = () => pm.state.items.filter((it) => it.type !== 'viewport');
    T.saved = async () => { const bytes = await pm.buildPdf(); return { bytes, list: T.plain(await T.load(bytes)) }; };
    T.span = (v) => { const xs = v.filter((_, i) => i % 2 === 0); const ys = v.filter((_, i) => i % 2); return [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)]; };
  });
  // (a part that throws, as on a PlanMark without what it tests, fails by name instead of ending the run)
  const part = async (name, fn) => { if (process.env.ONLY && !name.includes(process.env.ONLY)) return; try { await fn(); } catch (err) { check(false, `${name}: ran`, String(err.message || err).split('\n').slice(0, 3).join(' | ').slice(0, 400)); } };

  // M-01. A length's two end marks, each its own: read, drawn, saved and read again as they were.
  await part('length ends', async () => {
    const cases = [
      [['OpenArrow', 'Butt'], true, ['open', 'tick'], false],
      [['RClosedArrow', 'ROpenArrow'], true, ['rarrow', 'ropen'], false],
      [['ClosedArrow', 'None'], true, ['arrow', 'none'], false],
      [['Slash', 'Diamond'], true, ['slash', 'diamond'], false],
      [['Circle', 'ClosedArrow'], false, ['circle', 'arrow'], true], // (no /IC: an open ring, an unfilled arrowhead)
      [['None', 'Square'], false, ['none', 'square'], true],
      [['Circle', 'Circle'], false, ['circle', 'circle'], false],
      [['Circle', 'Circle'], true, ['dot', 'dot'], false],
      [['ClosedArrow', 'ClosedArrow'], true, ['arrow', 'arrow'], false],
    ];
    for (const [le, ic, want, open] of cases) {
      const got = await odd.evaluate(async ([le, ic]) => {
        const T = window.__t; const { N } = T;
        const shapes = await import('/src/shapes.js');
        const doc = await T.load('04-length.pdf');
        const line = T.annots(doc).find((a) => String(a.d.get(N('Subtype'))) === '/Line').d;
        line.set(N('LE'), doc.context.obj(le.map((n) => N(n))));
        if (!ic) line.delete(N('IC'));
        await T.open(await doc.save());
        const read = () => { const it = T.items().find((x) => x.type === 'measure'); return { pair: shapes.measureEnds(it), open: !!it.endsOpen, ends: it.ends }; };
        const first = read();
        const it = T.items().find((x) => x.type === 'measure');
        // (drawn: start and end swapped draw differently, unless they're the same mark)
        const draw = (x) => JSON.stringify(shapes.primitives(x, { rot: 0, items: window.planmark.state.items }));
        const swapped = shapes.setMeasureEnds({ ...it }, first.pair[1], first.pair[0]);
        const drawnOwn = first.pair[0] === first.pair[1] || draw(it) !== draw(swapped);
        it.width = 2; it.color = '#0000ff'; // (edited in PlanMark: its ends stay)
        const s1 = await T.saved();
        const a1 = s1.list.find((a) => a.sub === 'Line');
        await T.open(s1.bytes);
        const again = read();
        const a2 = (await T.saved()).list.find((a) => a.sub === 'Line');
        return { first, again, drawnOwn, saved: [a1.LE, a1.IC], savedAgain: [a2.LE, a2.IC] };
      }, [le, ic]);
      const tag = `length ends ${le.join(' / ')}${ic ? '' : ' (unfilled)'}`;
      // (/IC fills closed marks only, but Bluebeam writes it with any, so it goes back)
      const fill = ic;
      check(JSON.stringify(got.first.pair) === JSON.stringify(want) && got.first.open === open, `${tag}: read as ${want.join(' / ')}`, JSON.stringify(got.first));
      check(got.drawnOwn, `${tag}: each end drawn as its own mark`, '');
      check(JSON.stringify(got.saved) === JSON.stringify([le, fill]), `${tag}: saved back the same after an edit (/LE, and /IC ${fill ? 'kept' : 'none'})`, JSON.stringify(got.saved));
      check(JSON.stringify(got.again) === JSON.stringify(got.first) && JSON.stringify(got.savedAgain) === JSON.stringify([le, fill]), `${tag}: opened and saved again, the same`, JSON.stringify([got.again, got.savedAgain]));
    }
    // PlanMark's own lengths from before (one mark for both ends, or none named): saved as they were.
    const old = await odd.evaluate(async () => {
      const T = window.__t;
      await T.open(await (await fetch('/tests/fixtures/revu/04-length.pdf')).arrayBuffer());
      const it = T.items().find((x) => x.type === 'measure');
      const out = {};
      for (const e of ['tick', 'slash', 'arrow', 'dot', 'none', '']) {
        delete it.endPair; delete it.endsOpen; delete it.fillKept;
        if (e) it.ends = e; else delete it.ends;
        const a = (await T.saved()).list.find((x) => x.sub === 'Line');
        out[e || 'unset'] = [a.LE.join(','), a.IC];
      }
      return out;
    });
    check(JSON.stringify(old) === JSON.stringify({ tick: ['Butt,Butt', false], slash: ['Slash,Slash', false], arrow: ['ClosedArrow,ClosedArrow', true], dot: ['Circle,Circle', true], none: ['None,None', false], unset: ['Butt,Butt', false] }),
      'length ends: PlanMark\'s own (one mark for both ends) saved as before', JSON.stringify(old));
  });

  // M-01, M-02. A length PlanMark saved, changed in another app (its end marks, its leader lines),
  // opened again: the change is taken, and saved back as the other app left it.
  await part('length changed elsewhere', async () => {
    const got = await odd.evaluate(async () => {
      const T = window.__t; const { N } = T;
      await T.open(await (await fetch('/tests/fixtures/revu/04-length.pdf')).arrayBuffer());
      const s0 = await T.saved();
      const doc = await T.load(s0.bytes);
      const line = T.annots(doc).find((a) => String(a.d.get(N('Subtype'))) === '/Line').d;
      const own = line.has(N('PMData')) && line.has(N('PMSig'));
      line.set(N('LE'), doc.context.obj([N('Slash'), N('OpenArrow')]));
      line.set(N('LL'), doc.context.obj(-14)); line.set(N('LLE'), doc.context.obj(5)); line.set(N('LLO'), doc.context.obj(1.5));
      await T.open(await doc.save());
      const it = T.items().find((x) => x.type === 'measure');
      const read = { pair: it.endPair, off: it.off, ext: it.offExt, gap: it.offGap };
      const a = (await T.saved()).list.find((x) => x.sub === 'Line');
      // (and its leader lines taken off there: back on its points)
      const doc2 = await T.load(s0.bytes);
      const l2 = T.annots(doc2).find((x) => String(x.d.get(N('Subtype'))) === '/Line').d;
      for (const k of ['LL', 'LLE', 'LLO']) l2.delete(N(k));
      await T.open(await doc2.save());
      const it2 = T.items().find((x) => x.type === 'measure');
      const b = (await T.saved()).list.find((x) => x.sub === 'Line');
      return { own, before: s0.list.find((x) => x.sub === 'Line'), read, a, off2: it2.off ?? null, b: [b.LL ?? null, b.LLE ?? null, b.LLO ?? null] };
    });
    check(got.own && got.before.LL === 10 && got.before.LLE === 2 && got.before.LLO === undefined, 'length: saved by PlanMark with Revu\'s leader lines (/LL 10, /LLE 2, no /LLO)', JSON.stringify([got.before.LL, got.before.LLE, got.before.LLO]));
    check(JSON.stringify(got.read) === JSON.stringify({ pair: ['slash', 'open'], off: -14, ext: 5, gap: 1.5 }), 'length changed elsewhere: its new end marks and leader lines are read', JSON.stringify(got.read));
    check(JSON.stringify([got.a.LE, got.a.LL, got.a.LLE, got.a.LLO]) === JSON.stringify([['Slash', 'OpenArrow'], -14, 5, 1.5]), 'length changed elsewhere: saved back as the other app left it (/LE, /LL, /LLE, /LLO)', JSON.stringify([got.a.LE, got.a.LL, got.a.LLE, got.a.LLO]));
    check(got.off2 === null && JSON.stringify(got.b) === '[null,null,null]', 'length changed elsewhere: leader lines taken off there are off here too', JSON.stringify([got.off2, got.b]));
  });

  // Lengths PlanMark saved (each end its own, lines off their points both ways), then really changed in
  // Bluebeam Revu 21 and saved there (07-lengths-edited-in-revu.pdf): one's line width changed and put
  // back (so Revu drew it again), one given another End. Revu drew those two again, with a new box and its points a hair off (149.9976 for
  // 150). Nothing was moved, so every length is still where it was, 80 ft, with Revu's changes read.
  await part('lengths edited in Revu', async () => {
    const got = await odd.evaluate(async () => {
      const T = window.__t;
      await T.open(await (await fetch('/tests/fixtures/revu/07-lengths-edited-in-revu.pdf')).arrayBuffer());
      const file = T.plain(await T.load('07-lengths-edited-in-revu.pdf')).filter((a) => a.sub === 'Line');
      const items = T.items().filter((x) => x.type === 'measure').map((x) => ({ id: x.id, pts: x.pts, pair: x.endPair || [x.ends, x.ends], open: !!x.endsOpen, off: x.off ?? null, width: x.width }));
      const saved = (await T.saved()).list.filter((a) => a.sub === 'Line');
      return { file, items, saved: saved.map((a) => [a.NM, a.LE, a.L.map((n) => Math.round(n * 100) / 100), a.LL ?? null]) };
    });
    const by = (id) => got.items.find((x) => x.id === id);
    const ys = { MKKEKIACVCLUBLPS: 150, hfmvebox: 210, lx2yfd0f: 270, '1qbxd6sf': 330, gbztrkln: 390 };
    check(got.file.find((a) => a.NM === 'gbztrkln')?.LE.join() === 'Slash,ROpenArrow' && Math.abs(got.file.find((a) => a.NM === 'lx2yfd0f').L[0] - 149.9976) < 1e-6, 'lengths edited in Revu: the file is as Revu left it (/LE Slash ROpenArrow; /L a hair off)', JSON.stringify(got.file.map((a) => [a.NM, a.LE, a.L])));
    check(got.items.length === 5 && Object.entries(ys).every(([id, y]) => { const p = by(id)?.pts; return p && Math.abs(p[0][0] - 150) < 0.01 && Math.abs(p[1][0] - 870) < 0.01 && Math.abs(p[0][1] - y) < 0.01 && Math.abs(p[1][1] - y) < 0.01; }),
      'lengths edited in Revu: every length still on its own points (a new box there moves nothing)', JSON.stringify(got.items.map((x) => [x.id, x.pts])));
    check(by('lx2yfd0f')?.width === 1 && by('lx2yfd0f').pair.join() === 'rarrow,ropen' && by('lx2yfd0f').off === -14, 'lengths edited in Revu: the one Revu drew again (its width changed and put back) has its ends and offset as they were', JSON.stringify(by('lx2yfd0f')));
    check(by('gbztrkln')?.pair.join() === 'slash,ropen', 'lengths edited in Revu: the End changed there is read, the start as it was', JSON.stringify(by('gbztrkln')));
    check(by('1qbxd6sf')?.pair.join() === 'circle,diamond' && by('1qbxd6sf').open && by('hfmvebox')?.pair.join() === 'open,tick' && by('hfmvebox').off === 14, 'lengths edited in Revu: the ones not touched there are as PlanMark saved them', JSON.stringify([by('1qbxd6sf'), by('hfmvebox')]));
    check(got.saved.find((a) => a[0] === 'gbztrkln')?.[1].join() === 'Slash,ROpenArrow' && got.saved.find((a) => a[0] === 'lx2yfd0f')?.[1].join() === 'RClosedArrow,ROpenArrow' && got.saved.find((a) => a[0] === 'lx2yfd0f')[3] === -14, 'lengths edited in Revu: saved back with Revu\'s ends and the same leader lines', JSON.stringify(got.saved));
  });

  // M-03, M-04. A Cloud+'s clouds keep the names they're saved under while clouds are added and taken
  // off, and its group always lists exactly its own annotations.
  await part('Cloud+ clouds', async () => {
    const got = await odd.evaluate(async () => {
      const T = window.__t; const pm = window.planmark;
      const sets = await import('/src/sets.js');
      await T.open(await (await fetch('/tests/fixtures/revu/02-callout.pdf')).arrayBuffer());
      const cp = () => T.items().find((x) => x.type === 'cloudplus');
      const A = [[100, 100], [160, 100], [160, 150], [100, 150]];
      const B = [[200, 100], [260, 100], [260, 150], [200, 150]];
      const C = [[300, 100], [360, 100], [360, 150], [300, 150]];
      const snap = async () => {
        const list = (await T.saved()).list;
        const note = list.find((a) => a.GN && a.IT === 'FreeTextCallout' && a.PM);
        const clouds = list.filter((a) => a.IT === 'PolygonCloud' && !a.PM);
        return { clouds: clouds.map((a) => [a.NM, Math.round(a.V[0])]), group: [...note.GN].sort(), members: [note.NM, ...clouds.map((a) => a.NM)].sort() };
      };
      const out = { first: await snap() };
      pm.addCloudForTest(cp().id, A);
      pm.addCloudForTest(cp().id, B);
      out.added = await snap();
      pm.deleteCloudForTest(cp().id, 1); // (cloud A goes)
      out.minusA = await snap();
      // (saved, opened again: the names stay)
      await T.open((await T.saved()).bytes);
      out.reopened = await snap();
      pm.addCloudForTest(cp().id, C);
      out.plusC = await snap();
      pm.deleteCloudForTest(cp().id, 0); // (Revu's own cloud goes)
      out.minusFirst = await snap();
      // A copy names its clouds afresh.
      const copy = sets.moveItem(cp(), (p) => [p[0] + 40, p[1] + 40], 0);
      pm.state.items.push(copy);
      out.copied = await (async () => { const list = (await T.saved()).list; return list.filter((a) => a.IT === 'PolygonCloud' && !a.PM).map((a) => a.NM); })();
      out.copyId = copy.id;
      return out;
    });
    const names = (s) => s.clouds.map((c) => c[0]);
    const revu = 'NRRZWIBVUEXCKFQM';
    const [nA, nB] = [names(got.added)[1], names(got.added)[2]];
    check(JSON.stringify(names(got.first)) === JSON.stringify([revu]), 'Cloud+: its cloud saved under Revu\'s name', JSON.stringify(got.first.clouds));
    check(names(got.added).length === 3 && names(got.added)[0] === revu && new Set(names(got.added)).size === 3, 'Cloud+: clouds added get names of their own, the first keeps Revu\'s', JSON.stringify(got.added.clouds));
    check(JSON.stringify(got.minusA.clouds) === JSON.stringify([[revu, 210], [nB, 200]]), 'Cloud+: a cloud taken off: the ones that stay keep their names (and shapes)', JSON.stringify(got.minusA.clouds));
    check(JSON.stringify(got.reopened.clouds) === JSON.stringify(got.minusA.clouds), 'Cloud+: saved and opened again, the same names', JSON.stringify(got.reopened.clouds));
    check(names(got.plusC).length === 3 && names(got.plusC)[1] === nB && ![revu, nA, nB].includes(names(got.plusC)[2]), 'Cloud+: a cloud added later gets a name no cloud of it has or had just before', JSON.stringify(got.plusC.clouds));
    check(JSON.stringify(got.minusFirst.clouds) === JSON.stringify(got.plusC.clouds.slice(1)), 'Cloud+: Revu\'s own cloud taken off: the others keep their names', JSON.stringify(got.minusFirst.clouds));
    for (const [k, s] of Object.entries(got)) if (s?.group) check(JSON.stringify(s.group) === JSON.stringify(s.members), `Cloud+ (${k}): its group lists exactly its text and clouds, by their saved names`, `list ${JSON.stringify(s.group)}, annotations ${JSON.stringify(s.members)}`);
    check(got.copied.length === 4 && new Set(got.copied).size === 4 && got.copied.filter((n) => n.startsWith(`${got.copyId}-c`)).length === 2, 'Cloud+: a copy\'s clouds are named after the copy (no name used twice)', JSON.stringify(got.copied));
  });

  // M-05. A markup brought in keeps the other app's name only when nothing else has it: not an
  // annotation that stays in the PDF, not a Cloud+'s cloud, not a markup of an earlier batch; and a
  // new id made instead is one not in use either.
  await part('ids', async () => {
    const got = await odd.evaluate(async () => {
      const T = window.__t; const { N, lib } = T; const pm = window.planmark;
      const io = await import('/src/pdfio.js');
      const cloudDoc = async (nm, twice) => {
        const doc = await T.load('03-cloud.pdf');
        const a = T.annots(doc)[0];
        if (nm) a.d.set(N('NM'), lib.PDFString.of(nm));
        if (twice) { const c = doc.context.obj({}); for (const [k, v] of a.d.entries()) if (k.asString() !== '/Popup') c.set(k, v); doc.getPage(0).node.lookup(N('Annots')).push(doc.context.register(c)); }
        return { bytes: await doc.save(), ref: a.ref, nm: T.nm(a.d) };
      };
      const out = {};
      // An annotation that stays in the PDF has the same name.
      let c = await cloudDoc('', true);
      let r = await io.takeForeign(c.bytes, [c.ref], { keep: true });
      out.stays = [c.nm, r.items[0]?.id];
      // (both brought in: one keeps it, one doesn't)
      const both = T.annots(await T.load(c.bytes)).map((a) => a.ref);
      r = await io.takeForeign(c.bytes, both, { keep: true });
      out.both = [c.nm, ...r.items.map((it) => it.id)];
      // A Cloud+'s cloud in the document has the name.
      await T.open(await (await fetch('/tests/fixtures/revu/02-callout.pdf')).arrayBuffer());
      const child = 'NRRZWIBVUEXCKFQM';
      out.inUse = [...(io.idsInUse ? io.idsInUse(pm.state.items) : [])].includes(child);
      c = await cloudDoc(child, false);
      r = await io.takeForeign(c.bytes, [c.ref], { keep: true, taken: io.idsInUse(pm.state.items) });
      out.child = [child, r.items[0]?.id];
      // Two batches: the second's markup has the name the first's took.
      c = await cloudDoc('BATCHNAME1', false);
      const first = await io.takeForeign(c.bytes, [c.ref], { keep: true, taken: io.idsInUse([]) });
      const second = await io.takeForeign(c.bytes, [c.ref], { keep: true, taken: io.idsInUse(first.items) });
      out.batches = [first.items[0]?.id, second.items[0]?.id];
      // A new id made instead of an unusable name: not one in use.
      const rnd = Math.random;
      const seq = [0.5, 0.5, 0.5, 0.25];
      const idOf = (x) => x.toString(36).slice(2, 10);
      c = await cloudDoc('not a plain name', false);
      Math.random = () => (seq.length ? seq.shift() : rnd());
      try { r = await io.takeForeign(c.bytes, [c.ref], { keep: true, taken: new Set([idOf(0.5)]) }); } finally { Math.random = rnd; }
      out.fallback = [idOf(0.5), r.items[0]?.id];
      return out;
    });
    check(got.stays[1] && got.stays[1] !== got.stays[0], 'ids: a name an annotation staying in the PDF has isn\'t taken', JSON.stringify(got.stays));
    // (a name two annotations of the PDF share is nobody's: either may yet stay behind under it)
    check(got.both.length === 3 && !got.both.slice(1).includes(got.both[0]) && got.both[1] !== got.both[2], 'ids: two annotations with one name brought in together: each gets an id of its own, neither the shared name', JSON.stringify(got.both));
    check(got.inUse && got.child[1] && got.child[1] !== got.child[0], 'ids: a name a Cloud+\'s cloud is saved under isn\'t taken', JSON.stringify([got.inUse, got.child]));
    check(got.batches[0] === 'BATCHNAME1' && got.batches[1] && got.batches[1] !== 'BATCHNAME1', 'ids: a later batch doesn\'t take a name an earlier batch\'s markup has', JSON.stringify(got.batches));
    check(got.fallback[1] && got.fallback[1] !== got.fallback[0], 'ids: a new id made up is not one in use', JSON.stringify(got.fallback));
  });

  // M-06. Count marks PlanMark saved, changed in another app: one made bigger, one only moved, one
  // given another style. Opened again each is as the other app left it, and stays so when saved.
  await part('counts changed elsewhere', async () => {
    const got = await odd.evaluate(async () => {
      const T = window.__t; const { N, lib } = T; const pm = window.planmark;
      await T.open(await (await fetch('/tests/fixtures/revu/06-count.pdf')).arrayBuffer());
      const before = T.items().filter((x) => x.type === 'count').map((x) => ({ id: x.id, size: x.size, at: x.pts[0], style: x.countStyle, marker: x.marker }));
      const s0 = await T.saved();
      const doc = await T.load(s0.bytes);
      const counts = T.annots(doc).filter((a) => String(a.d.get(N('IT'))) === '/PolygonCount');
      const own = counts.every((a) => a.d.has(N('PMData')) && a.d.has(N('PMSig')));
      const setV = (d, fn) => {
        const v = T.nums(d, 'Vertices'); const p = []; for (let i = 0; i < v.length; i += 2) p.push([v[i], v[i + 1]]);
        const xs = p.map((q) => q[0]); const ys = p.map((q) => q[1]);
        const c = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
        const q = fn(p, c);
        d.set(N('Vertices'), doc.context.obj(q.flat()));
        const X = q.map((z) => z[0]); const Y = q.map((z) => z[1]);
        d.set(N('Rect'), doc.context.obj([Math.min(...X) - 4, Math.min(...Y) - 4, Math.max(...X) + 4, Math.max(...Y) + 4]));
      };
      const ids = counts.map((a) => T.nm(a.d));
      setV(counts[0].d, (p, c) => p.map(([x, y]) => [c[0] + (x - c[0]) * 1.5, c[1] + (y - c[1]) * 1.5])); // bigger
      setV(counts[1].d, (p) => p.map(([x, y]) => [x + 20, y + 10])); // only moved
      setV(counts[2].d, (p, c) => [[-12, -12], [12, -12], [12, 12], [-12, 12]].map(([x, y]) => [c[0] + x, c[1] + y])); // another style
      counts[2].d.set(N('CountStyle'), N('Square'));
      await T.open(await doc.save());
      const read = () => ids.slice(0, 3).map((id) => { const x = T.items().find((it) => it.id === id); return x && { size: x.size, at: x.pts[0].map((n) => Math.round(n * 100) / 100), style: x.countStyle, n: x.marker?.length, span: T.span(x.marker.flat()).map((n) => Math.round(n * 100) / 100), markerSize: x.markerSize }; });
      const after = read();
      const total = T.items().filter((x) => x.type === 'count').length;
      const s1 = await T.saved();
      const spans = (s) => ids.slice(0, 3).map((id) => T.span(s.list.find((a) => a.NM === id).V).map((n) => Math.round(n * 100) / 100));
      await T.open(s1.bytes);
      const again = read();
      const s2 = await T.saved();
      return { own, ids, before: before.filter((b) => ids.slice(0, 3).includes(b.id)).sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)).map((b) => ({ size: b.size, at: b.at.map((n) => Math.round(n * 100) / 100), span: T.span(b.marker.flat()).map((n) => Math.round(n * 100) / 100) })), after, again, total, spans0: spans(s0), spans1: spans(s1), spans2: spans(s2), styles: ids.slice(0, 3).map((id) => s1.list.find((a) => a.NM === id).CS) };
    });
    const near = (a, b, tol = 0.06) => Math.abs(a - b) <= tol;
    const [b0, b1, b2] = got.before; const [a0, a1, a2] = got.after;
    check(got.own && got.total === 6, 'counts changed elsewhere: still six marks', `${got.total}`);
    check(a0 && near(a0.size, b0.size * 1.5, 0.11) && near(a0.span[0], b0.span[0] * 1.5) && near(a0.span[1], b0.span[1] * 1.5), 'count made bigger elsewhere: read at its new size', JSON.stringify([b0, a0]));
    check(near(got.spans1[0][0], got.spans0[0][0] * 1.5) && near(got.spans2[0][0], got.spans0[0][0] * 1.5), 'count made bigger elsewhere: saved (and saved again) at its new size, not back at the old one', JSON.stringify([got.spans0[0], got.spans1[0], got.spans2[0]]));
    check(a1 && a1.size === b1.size && near(a1.at[0], b1.at[0] + 20) && near(a1.at[1], b1.at[1] + 10) && JSON.stringify(a1.span) === JSON.stringify(b1.span) && near(got.spans1[1][0], got.spans0[1][0]), 'count only moved elsewhere: moved, the same size and shape', JSON.stringify([b1, a1]));
    check(a2 && a2.style === 'Square' && a2.n === 4 && near(a2.size, 12) && got.styles[2] === 'Square' && near(got.spans1[2][0], 24), 'count given another style elsewhere: its new style and shape are read and saved', JSON.stringify([a2, got.styles, got.spans1[2]]));
    check(JSON.stringify(got.again) === JSON.stringify(got.after), 'counts changed elsewhere: saved and opened again, the same', JSON.stringify(got.again));
  });

  // L-01. A count mark with another app's shape, copied onto a sheet turned another way: its shape
  // turns as its place does (it looks the same on screen), at the same size.
  await part('count copied to a turned sheet', async () => {
    const got = await odd.evaluate(async () => {
      const T = window.__t;
      const pc = await import('/src/pastecal.js');
      await T.open(await (await fetch('/tests/fixtures/revu/06-count.pdf')).arrayBuffer());
      const it = T.items().find((x) => x.type === 'count' && x.marker?.length > 2);
      const base = it.pts[0];
      const run = (rot) => {
        const pt = [300, 300];
        const map = pc.pasteMap(0, base, rot, pt);
        const c = pc.pasteGeometry({ items: [it], base, rot: 0 }, 0, rot, pt)[0];
        const want = it.marker.map(([x, y]) => { const q = map([base[0] + x, base[1] + y]); return [q[0] - pt[0], q[1] - pt[1]]; });
        return { off: Math.max(...c.marker.map((m, i) => Math.hypot(m[0] - want[i][0], m[1] - want[i][1]))), moved: Math.max(...c.marker.map((m, i) => Math.hypot(m[0] - it.marker[i][0], m[1] - it.marker[i][1]))), size: c.size === it.size && c.markerSize === it.markerSize };
      };
      return { same: run(0), quarter: run(90), half: run(180) };
    });
    check(got.same.off < 0.01 && got.same.moved < 0.01, 'count copied to a sheet turned the same way: its shape as it was', JSON.stringify(got.same));
    check(got.quarter.off < 0.01 && got.quarter.moved > 1 && got.quarter.size, 'count copied to a sheet a quarter turn round: its shape turned with it, same size', JSON.stringify(got.quarter));
    check(got.half.off < 0.01 && got.half.moved > 1, 'count copied to a sheet half a turn round: its shape turned with it', JSON.stringify(got.half));
  });

  // ---------- review of 1a90271 ----------
  await odd.evaluate(() => {
    const T = window.__t; const { N, lib } = T; const pm = window.planmark;
    T.ap = (d) => { try { return new TextDecoder().decode(lib.decodePDFRawStream(d.lookup(N('AP')).lookup(N('N'))).decode()); } catch { return ''; } };
    // (the straight strokes of a drawing, as [x0, y0, x1, y1], rounded to 0.01)
    T.segs = (ap) => {
      const t = ap.split(/\s+/); const out = []; let at = null;
      for (let i = 2; i < t.length; i++) {
        if (t[i] === 'm') at = [+t[i - 2], +t[i - 1]];
        else if (t[i] === 'l' && at) { const to = [+t[i - 2], +t[i - 1]]; out.push([...at, ...to].map((n) => Math.round(n * 100) / 100)); at = to; }
      }
      return out;
    };
    T.text = (d, k) => d.lookup(N(k))?.decodeText?.() ?? null;
    T.sig = (d) => JSON.parse(d.lookup(N('PMSig')).decodeText());
    T.setSig = (d, o) => d.set(N('PMSig'), lib.PDFHexString.fromText(JSON.stringify(o)));
    // Opened with its other apps' markups left as they are (to be picked one at a time).
    T.openHeld = async (bytes) => {
      window.__holdAutoTake = true;
      await pm.openBytes(bytes, 'held.pdf', null);
      for (let i = 0; i < 40 && !(pm.state.foreign || []).flat().length; i++) await new Promise((res) => setTimeout(res, 100));
      await new Promise((res) => setTimeout(res, 300));
    };
    // Revu's Cloud+ (02-callout.pdf) given a second cloud, as Revu saves one: order = where the text
    // and the two clouds stand in the page's list ('1' Revu's cloud, '2' the new one, 't' the text).
    T.twoClouds = async (order) => {
      const doc = await T.load('02-callout.pdf');
      const all = T.annots(doc);
      const c1 = all.find((a) => String(a.d.get(N('IT'))) === '/PolygonCloud');
      const tx = all.find((a) => String(a.d.get(N('IT'))) === '/FreeTextCallout');
      const c2 = doc.context.obj({});
      for (const [k, v] of c1.d.entries()) if (!['/Popup', '/AP'].includes(k.asString())) c2.set(k, v);
      c2.set(N('NM'), lib.PDFString.of('SECONDCLOUDABCDE'));
      c2.set(N('Vertices'), doc.context.obj([100, 100, 220, 100, 220, 180, 100, 180]));
      c2.set(N('Rect'), doc.context.obj([90, 90, 230, 190]));
      const r2 = doc.context.register(c2);
      tx.d.set(N('GroupNesting'), doc.context.obj([lib.PDFString.of('Cloud+'), N(T.nm(tx.d)), N(T.nm(c1.d)), N('SECONDCLOUDABCDE')]));
      const refs = { 1: doc.context.getObjectRef(c1.d), 2: r2, t: doc.context.getObjectRef(tx.d) };
      const others = doc.getPage(0).node.lookup(N('Annots')).asArray().filter((r) => ![String(refs[1]), String(refs.t)].includes(String(r)));
      doc.getPage(0).node.set(N('Annots'), doc.context.obj([...others, ...order.split('').map((k) => refs[k])]));
      return { bytes: await doc.save(), c1: String(refs[1]), c2: String(r2), text: String(refs.t), names: [T.nm(tx.d), T.nm(c1.d), 'SECONDCLOUDABCDE'], v1: T.nums(c1.d, 'Vertices') };
    };
  });

  // H-01. A Cloud+ with two clouds, picked by its last cloud: the whole Cloud+ becomes one markup,
  // wherever its parts stand in the page's list; the PDF tidied in the background, saved and opened
  // again still has both clouds, where they were, under Revu's names, in one group.
  await part('Cloud+ picked by one cloud', async () => {
    for (const order of ['12t', '1t2', '21t', 't12', '2t1']) {
      const got = await odd.evaluate(async (order) => {
        const T = window.__t; const pm = window.planmark; const { N } = T;
        const io = await import('/src/pdfio.js');
        const f = await T.twoClouds(order);
        await T.openHeld(f.bytes);
        const listed = (pm.state.foreign || []).flat().map((x) => x.ref);
        await pm.convertForeignForTest([f.c2]);
        const cps = () => T.items().filter((x) => x.type === 'cloudplus');
        const made = cps().map((x) => ({ id: x.id, n: 1 + (x.clouds || []).length, names: x.cloudNms?.list }));
        const loose = T.items().filter((x) => ['cloud', 'polygon', 'callout'].includes(x.type)).length;
        const s = await T.saved(); // (the queued removal runs first: see settleTaking)
        const left = (pm.state.foreign || []).flat().length - (listed.length - 3); // (of its three parts)
        const clouds = s.list.filter((a) => a.IT === 'PolygonCloud');
        const note = s.list.find((a) => a.GN);
        window.__holdAutoTake = false;
        await T.open(s.bytes);
        const again = cps().map((x) => ({ id: x.id, n: 1 + (x.clouds || []).length, names: x.cloudNms?.list, pts: [x.pts, ...(x.clouds || [])].map((c) => c.flat().map((n) => Math.round(n))) }));
        const s2 = await T.saved();
        // (the tidying on its own: told to take out the picked cloud and the text only, it leaves the other cloud)
        const tidy = await io.takeForeign(f.bytes, [f.c2, f.text], { exact: true });
        const kept = T.annots(await T.load(tidy.bytes)).map((a) => T.nm(a.d));
        return { f: { names: f.names, v1: f.v1.map((n) => Math.round(n)) }, listed: listed.length, made, loose, left, clouds: clouds.map((a) => [a.NM, a.V.map((n) => Math.round(n))]), group: note && [note.NM, ...note.GN], again, clouds2: s2.list.filter((a) => a.IT === 'PolygonCloud').map((a) => a.NM), kept };
      }, order);
      const tag = `Cloud+ picked by its last cloud (list order ${order})`;
      const [tn, n1, n2] = got.f.names;
      const v2 = [100, 100, 220, 100, 220, 180, 100, 180];
      check(got.made.length === 1 && got.made[0].n === 2 && got.loose === 0 && got.made[0].id === tn, `${tag}: one Cloud Callout with both clouds`, JSON.stringify([got.made, got.loose]));
      check(got.left === 0, `${tag}: nothing of it left as another app's markup`, String(got.left));
      check(got.clouds.length === 2 && JSON.stringify(got.clouds.find((c) => c[0] === n1)?.[1]) === JSON.stringify(got.f.v1) && JSON.stringify(got.clouds.find((c) => c[0] === n2)?.[1]) === JSON.stringify(v2), `${tag}: saved with both clouds, their shapes, under Revu's names`, JSON.stringify(got.clouds));
      check(got.group && JSON.stringify([...got.group.slice(1)].sort()) === JSON.stringify([tn, n1, n2].sort()) && got.group[0] === tn, `${tag}: one group of exactly the text and both clouds`, JSON.stringify(got.group));
      check(got.again.length === 1 && got.again[0].n === 2 && JSON.stringify([...got.again[0].names].sort()) === JSON.stringify([n1, n2].sort()) && got.again[0].pts.some((p) => JSON.stringify(p) === JSON.stringify(v2)) && got.again[0].pts.some((p) => JSON.stringify(p) === JSON.stringify(got.f.v1)) && JSON.stringify([...got.clouds2].sort()) === JSON.stringify([n1, n2].sort()),
        `${tag}: opened again, both clouds there, same shapes and names`, JSON.stringify([got.again, got.clouds2]));
      check(got.kept.includes(n1) && !got.kept.includes(n2), `${tag}: tidying takes out only what it is told to (the other cloud stays in the PDF)`, JSON.stringify(got.kept));
    }
  });

  // M-01. A length from another app with no /LE has no end marks (the PDF standard's None None), when
  // it comes in and when another app takes the /LE off a length PlanMark saved. A PlanMark length of
  // its own keeps its tick marks.
  await part('length with no /LE', async () => {
    const got = await odd.evaluate(async () => {
      const T = window.__t; const { N } = T;
      const shapes = await import('/src/shapes.js');
      const pair = () => { const it = T.items().find((x) => x.type === 'measure'); return [shapes.measureEnds(it), it.ends]; };
      const line = (doc) => T.annots(doc).find((a) => String(a.d.get(N('Subtype'))) === '/Line').d;
      const out = {};
      let doc = await T.load('04-length.pdf');
      line(doc).delete(N('LE'));
      await T.open(await doc.save());
      out.foreign = pair();
      out.foreignSaved = (await T.saved()).list.find((a) => a.sub === 'Line').LE;
      // (PlanMark's saved copy of Revu's length, its /LE taken off elsewhere)
      await T.open(await (await fetch('/tests/fixtures/revu/04-length.pdf')).arrayBuffer());
      const s0 = await T.saved();
      doc = await T.load(s0.bytes);
      line(doc).delete(N('LE'));
      await T.open(await doc.save());
      out.edited = pair();
      out.editedSaved = (await T.saved()).list.find((a) => a.sub === 'Line').LE;
      // (a length saved before end marks were recorded, nothing changed: as PlanMark has it)
      doc = await T.load(s0.bytes);
      const sig = T.sig(line(doc)); delete sig.ME; T.setSig(line(doc), sig);
      line(doc).delete(N('LE'));
      await T.open(await doc.save());
      out.older = pair();
      // (PlanMark's own, no mark named: its tick marks)
      const it = T.items().find((x) => x.type === 'measure');
      delete it.ends; delete it.endPair; delete it.endsOpen; delete it.fillKept;
      out.own = [shapes.measureEnds(it), (await T.saved()).list.find((a) => a.sub === 'Line').LE];
      return out;
    });
    check(JSON.stringify(got.foreign) === '[["none","none"],"none"]' && got.foreignSaved.join() === 'None,None', 'length with no /LE from another app: no end marks, saved None None', JSON.stringify([got.foreign, got.foreignSaved]));
    check(JSON.stringify(got.edited[0]) === '["none","none"]' && got.editedSaved.join() === 'None,None', 'length PlanMark saved, its /LE taken off elsewhere: no end marks', JSON.stringify([got.edited, got.editedSaved]));
    check(JSON.stringify(got.older[0]) === '["arrow","arrow"]', 'length saved before end marks were recorded: kept as PlanMark has it', JSON.stringify(got.older));
    check(JSON.stringify(got.own) === '[["tick","tick"],["Butt","Butt"]]', 'PlanMark\'s own length with no mark named: its ticks', JSON.stringify(got.own));
  });

  // M-03. Leader lines another app left out (/LLE, /LLO) are none (0), not PlanMark's own 3 pt and 2 pt,
  // and are left out again on saving; a 0 written is kept. What PlanMark draws for Revu's own length
  // has Revu's leader lines (from the points to 2 pt past the line, the line 10 pt off).
  await part('leader lines left out', async () => {
    const got = await odd.evaluate(async () => {
      const T = window.__t; const { N } = T;
      const line = (doc) => T.annots(doc).find((a) => String(a.d.get(N('Subtype'))) === '/Line').d;
      const read = () => { const it = T.items().find((x) => x.type === 'measure'); return [it.off ?? null, it.offExt ?? null, it.offGap ?? null]; };
      const savedLL = async () => { const a = (await T.saved()).list.find((x) => x.sub === 'Line'); return [a.LL ?? null, a.LLE ?? null, a.LLO ?? null]; };
      const out = {};
      // Revu's own: /LL 10, /LLE 2, no /LLO.
      const revu = await T.load('04-length.pdf');
      out.revuSegs = T.segs(T.ap(line(revu)));
      await T.open(await revu.save());
      out.revu = read();
      const s0 = await T.saved();
      out.mine = T.segs(T.ap(line(await T.load(s0.bytes))));
      out.revuSaved = await savedLL();
      await T.open(s0.bytes);
      out.revuAgain = [read(), await savedLL()];
      // /LLE left out as well.
      let doc = await T.load('04-length.pdf'); line(doc).delete(N('LLE'));
      await T.open(await doc.save());
      out.bare = [read(), await savedLL()];
      // 0 written for both.
      doc = await T.load('04-length.pdf'); line(doc).set(N('LLE'), doc.context.obj(0)); line(doc).set(N('LLO'), doc.context.obj(0));
      await T.open(await doc.save());
      out.zero = [read(), await savedLL()];
      await T.open((await T.saved()).bytes);
      out.zeroAgain = [read(), await savedLL()];
      // PlanMark's own length, drawn here with a line off its points: its own look, saved as before.
      const it = T.items().find((x) => x.type === 'measure');
      delete it.offExt; delete it.offGap; delete it.offBare; it.off = 12;
      out.own = await savedLL();
      out.ownSegs = T.segs(T.ap(line(await T.load((await T.saved()).bytes))));
      // (only /LL changed elsewhere on that one: its own gap and overshoot stay)
      doc = await T.load((await T.saved()).bytes); line(doc).set(N('LL'), doc.context.obj(20));
      await T.open(await doc.save());
      out.ownMoved = read();
      return out;
    });
    const upright = (segs) => segs.filter((s) => s[0] === s[2] && s[1] !== s[3] && [150, 870].includes(s[0])).map((s) => [s[0], Math.min(s[1], s[3]), Math.max(s[1], s[3])]).sort((a, b) => a[0] - b[0]);
    const level = (segs) => segs.filter((s) => s[1] === s[3] && Math.abs(s[2] - s[0]) > 100).map((s) => s[1]);
    check(JSON.stringify(got.revu) === '[10,2,0]', 'Revu\'s length (/LL 10, /LLE 2, no /LLO): no gap at its points', JSON.stringify(got.revu));
    check(JSON.stringify(upright(got.mine)) === JSON.stringify(upright(got.revuSegs)) && upright(got.mine).length === 2, 'Revu\'s length: PlanMark draws the leader lines Revu draws (same start and end)', `Revu ${JSON.stringify(upright(got.revuSegs))}, PlanMark ${JSON.stringify(upright(got.mine))}`);
    check(level(got.mine).length > 0 && level(got.mine).every((y) => y === 160) && level(got.revuSegs).every((y) => y === 160), 'Revu\'s length: its line drawn where Revu draws it (10 pt off the points, Revu\'s side)', JSON.stringify([level(got.revuSegs), level(got.mine)]));
    check(JSON.stringify(got.revuSaved) === '[10,2,null]' && JSON.stringify(got.revuAgain) === '[[10,2,0],[10,2,null]]', 'Revu\'s length: saved without an /LLO, opened and saved again the same', JSON.stringify([got.revuSaved, got.revuAgain]));
    check(JSON.stringify(got.bare) === '[[10,0,0],[10,null,null]]', 'length with /LLE and /LLO left out: none drawn, none written', JSON.stringify(got.bare));
    check(JSON.stringify(got.zero) === '[[10,0,0],[10,0,0]]' && JSON.stringify(got.zeroAgain) === '[[10,0,0],[10,0,0]]', 'length with /LLE 0 and /LLO 0 written: kept as 0, written as 0', JSON.stringify([got.zero, got.zeroAgain]));
    check(JSON.stringify(got.own) === '[12,3,null]' && upright(got.ownSegs).every((s) => Math.abs((s[2] - s[1]) - 15) < 0.01), 'PlanMark\'s own length: from its points (Revu leaves no gap) to 3 pt past the line, saved /LLE 3 as before', JSON.stringify([got.own, upright(got.ownSegs)]));
    check(JSON.stringify(got.ownMoved) === '[20,null,null]', 'PlanMark\'s own length, only /LL changed elsewhere: its own gap and overshoot stay', JSON.stringify(got.ownMoved));
  });

  // M-02. Names that stay in the PDF (a markup that doesn't convert), a reply's id, and every name
  // PlanMark writes: none is given to a markup brought in, and a saved PDF has no name twice.
  await part('ids kept apart', async () => {
    const got = await odd.evaluate(async () => {
      const T = window.__t; const { N, lib } = T; const pm = window.planmark;
      const io = await import('/src/pdfio.js');
      const out = {};
      // Two annotations named alike; the first can't be converted and stays.
      const twin = async () => {
        const doc = await T.load('03-cloud.pdf');
        const a = T.annots(doc)[0];
        const c = doc.context.obj({});
        for (const [k, v] of a.d.entries()) if (k.asString() !== '/Popup') c.set(k, v);
        const good = doc.context.register(c);
        doc.getPage(0).node.lookup(N('Annots')).push(good);
        a.d.set(N('Subtype'), N('Caret')); // (a kind PlanMark doesn't convert)
        return { bytes: await doc.save(), bad: a.ref, good: String(good), nm: T.nm(a.d) };
      };
      const t = await twin();
      const r = await io.takeForeign(t.bytes, [t.bad, t.good], { keep: true });
      out.failed = { nm: t.nm, from: r.from.map((f) => f[0]), ids: r.items.map((it) => it.id), badTaken: r.from.some((f) => f[0] === t.bad) };
      // (in the app: converted, saved; every name in the saved PDF is there once)
      await T.openHeld(t.bytes);
      await pm.convertForeignForTest([t.bad, t.good]);
      const s = await T.saved();
      window.__holdAutoTake = false;
      const all = T.annots(await T.load(s.bytes)).map((a) => T.nm(a.d)).filter(Boolean);
      out.saved = { all, items: T.items().map((x) => x.id) };
      // A reply of a markup in the document has the name.
      await T.open(await (await fetch('/tests/fixtures/revu/03-cloud.pdf')).arrayBuffer());
      const host = T.items()[0];
      host.replies = [{ id: 'REPLYNAME0001', author: 'Revu tester', date: new Date().toISOString(), text: 'A reply' }];
      out.replyInUse = [...io.idsInUse(pm.state.items)].includes('REPLYNAME0001');
      const doc = await T.load('03-cloud.pdf');
      const a = T.annots(doc)[0];
      a.d.set(N('NM'), lib.PDFString.of('REPLYNAME0001'));
      const r2 = await io.takeForeign(await doc.save(), [a.ref], { keep: true, taken: io.idsInUse(pm.state.items) });
      out.reply = r2.items.map((it) => it.id);
      pm.state.items.push(...r2.items);
      const names = T.annots(await T.load((await T.saved()).bytes)).map((x) => T.nm(x.d)).filter(Boolean);
      out.replySaved = names;
      // A new id made up: not a name an annotation in the PDF has.
      const rnd = Math.random; const idOf = (x) => x.toString(36).slice(2, 10);
      const d3 = await T.load('03-cloud.pdf');
      const [x] = T.annots(d3);
      const c = d3.context.obj({});
      for (const [k, v] of x.d.entries()) if (k.asString() !== '/Popup') c.set(k, v);
      c.set(N('NM'), lib.PDFString.of(idOf(0.5))); // (stays in the PDF, named what the next made-up id would be)
      d3.getPage(0).node.lookup(N('Annots')).push(d3.context.register(c));
      x.d.set(N('NM'), lib.PDFString.of('not a plain name'));
      const seq = [0.5, 0.5, 0.25];
      Math.random = () => (seq.length ? seq.shift() : rnd());
      let r3; try { r3 = await io.takeForeign(await d3.save(), [x.ref], { keep: true }); } finally { Math.random = rnd; }
      out.madeUp = [idOf(0.5), r3.items[0]?.id];
      return out;
    });
    check(!got.failed.badTaken && got.failed.ids.length === 1 && got.failed.ids[0] !== got.failed.nm, 'ids: a markup that doesn\'t convert keeps its name in the PDF; its namesake brought in gets a new id', JSON.stringify(got.failed));
    check(got.saved.all.length >= 2 && new Set(got.saved.all).size === got.saved.all.length, 'ids: saved after that, no name is in the PDF twice', JSON.stringify(got.saved));
    check(got.replyInUse && got.reply.length === 1 && got.reply[0] !== 'REPLYNAME0001', 'ids: a name a reply is saved under isn\'t taken', JSON.stringify([got.replyInUse, got.reply]));
    check(got.replySaved.includes('REPLYNAME0001') && new Set(got.replySaved).size === got.replySaved.length, 'ids: saved with the reply, no name twice', JSON.stringify(got.replySaved));
    check(got.madeUp[1] && got.madeUp[1] !== got.madeUp[0], 'ids: a made-up id is not a name an annotation in the PDF has', JSON.stringify(got.madeUp));
  });

  // L-01. A cloud's name goes with it: after the last cloud is taken off, saved and opened again, a
  // cloud added gets a name the Cloud+ never used.
  await part('Cloud+ names not used again', async () => {
    const got = await odd.evaluate(async () => {
      const T = window.__t; const pm = window.planmark;
      await T.open(await (await fetch('/tests/fixtures/revu/02-callout.pdf')).arrayBuffer());
      const cp = () => T.items().find((x) => x.type === 'cloudplus');
      const names = async () => (await T.saved()).list.filter((a) => a.IT === 'PolygonCloud' && !a.PM).map((a) => a.NM);
      const out = {};
      pm.addCloudForTest(cp().id, [[100, 100], [160, 100], [160, 150], [100, 150]]);
      out.added = await names();
      pm.deleteCloudForTest(cp().id, 1);
      await T.open((await T.saved()).bytes);
      out.afterDelete = await names();
      pm.addCloudForTest(cp().id, [[300, 100], [360, 100], [360, 150], [300, 150]]);
      out.addedAgain = await names();
      // (and once more round: taken off, saved, opened, added)
      pm.deleteCloudForTest(cp().id, 1);
      await T.open((await T.saved()).bytes);
      pm.addCloudForTest(cp().id, [[300, 200], [360, 200], [360, 250], [300, 250]]);
      await T.open((await T.saved()).bytes);
      out.third = await names();
      return out;
    });
    const all = [got.added[1], got.addedAgain[1], got.third[1]];
    check(got.added.length === 2 && got.afterDelete.length === 1 && got.addedAgain.length === 2 && got.third.length === 2 && got.added[0] === got.third[0], 'Cloud+: clouds added and taken off, Revu\'s own cloud keeps its name', JSON.stringify(got));
    check(all.every(Boolean) && new Set(all).size === 3, 'Cloud+: a cloud added after one was taken off (saved and opened in between) never gets the old one\'s name', JSON.stringify(all));
  });

  // The drift guard, on sheets turned each way. Revu's calibrated 80 ft length, saved by PlanMark, then
  // changed as another app would: only its drawing and box (nothing moved: still 80 ft on its points),
  // moved whole (still 80 ft, at the new place), its end marks changed, and one end really pulled out
  // to 90 ft (read as 90 ft).
  await part('length drift guard', async () => {
    for (const turn of [0, 90, 180, 270]) {
      const got = await odd.evaluate(async (turn) => {
        const T = window.__t; const { N, lib } = T;
        const shapes = await import('/src/shapes.js');
        const src = await T.load('04-length.pdf');
        src.getPage(0).setRotation(lib.degrees(turn));
        await T.open(await src.save());
        const s0 = await T.saved();
        const line = (doc) => T.annots(doc).find((a) => String(a.d.get(N('Subtype'))) === '/Line').d;
        const L0 = T.nums(line(await T.load(s0.bytes)), 'L');
        const state = async () => {
          const it = T.items().find((x) => x.type === 'measure');
          const d = line(await T.load((await T.saved()).bytes));
          return { n: T.items().filter((x) => x.type === 'measure').length, L: T.nums(d, 'L').map((n) => Math.round(n * 1000) / 1000), text: T.text(d, 'Contents'), pair: shapes.measureEnds(it) };
        };
        const edit = async (fn) => { const doc = await T.load(s0.bytes); const d = line(doc); fn(d, doc); await T.open(await doc.save()); return state(); };
        const setNums = (d, doc, k, v) => d.set(N(k), doc.context.obj(v));
        const out = { L0, first: await (async () => { await T.open(s0.bytes); return state(); })() };
        // Its box redrawn (bigger all round), nothing else.
        out.box = await edit((d, doc) => { const r = T.nums(d, 'Rect'); setNums(d, doc, 'Rect', [r[0] - 9, r[1] - 6, r[2] + 9, r[3] + 6]); d.delete(N('AP')); });
        // Its box and width redrawn, its points a hair off (as Revu leaves them).
        out.hair = await edit((d, doc) => { const r = T.nums(d, 'Rect'); setNums(d, doc, 'Rect', [r[0] - 17.6, r[1] - 3, r[2] + 17.6, r[3] + 9]); setNums(d, doc, 'L', L0.map((n, i) => n - (i % 2 ? 0 : 0.0024))); d.lookup(N('BS')).set(N('W'), doc.context.obj(2)); });
        // Moved whole.
        out.moved = await edit((d, doc) => { const r = T.nums(d, 'Rect'); setNums(d, doc, 'Rect', r.map((n, i) => n + (i % 2 ? 20 : 30))); setNums(d, doc, 'L', L0.map((n, i) => n + (i % 2 ? 20 : 30))); });
        // Its end marks changed.
        out.ends = await edit((d, doc) => { d.set(N('LE'), doc.context.obj([N('Slash'), N('ROpenArrow')])); });
        // One end pulled out: 80 ft to 90 ft (9 pt a foot at 1/8" = 1'-0").
        out.longer = await edit((d, doc) => { const r = T.nums(d, 'Rect'); setNums(d, doc, 'L', [L0[0], L0[1], L0[2] + 90, L0[3]]); setNums(d, doc, 'Rect', [r[0], r[1], r[2] + 90, r[3]]); });
        return out;
      }, turn);
      const tag = `length on a sheet turned ${turn}°`;
      const near = (a, b, tol = 0.01) => a.length === b.length && a.every((n, i) => Math.abs(n - b[i]) <= tol);
      const ft = (s) => parseFloat(s.text);
      check(got.first.n === 1 && near(got.first.L, got.L0) && ft(got.first) === 80, `${tag}: 80 ft as saved`, JSON.stringify(got.first));
      check(near(got.box.L, got.L0) && ft(got.box) === 80, `${tag}: only its box and drawing changed elsewhere: still on its points, 80 ft`, JSON.stringify(got.box));
      check(near(got.hair.L, got.L0) && ft(got.hair) === 80, `${tag}: redrawn a hair off with a new box (as Revu does): still 80 ft`, JSON.stringify(got.hair));
      check(near(got.moved.L, got.L0.map((n, i) => n + (i % 2 ? 20 : 30))) && ft(got.moved) === 80, `${tag}: moved elsewhere: at the new place, 80 ft`, JSON.stringify(got.moved));
      check(got.ends.pair.join() === 'slash,ropen' && near(got.ends.L, got.L0) && ft(got.ends) === 80, `${tag}: end marks changed elsewhere: read, 80 ft`, JSON.stringify(got.ends));
      check(near(got.longer.L, [got.L0[0], got.L0[1], got.L0[2] + 90, got.L0[3]]) && ft(got.longer) === 90, `${tag}: an end pulled out elsewhere: 90 ft`, JSON.stringify(got.longer));
    }
  });

  // The same lengths really changed in Foxit PDF Reader and saved there (08-lengths-edited-in-foxit.pdf):
  // one dragged to another place, one's end pulled out (Foxit showed 88.68 ft).
  await part('lengths edited in Foxit', async () => {
    const got = await odd.evaluate(async () => {
      const T = window.__t; const { N } = T;
      await T.open(await (await fetch('/tests/fixtures/revu/08-lengths-edited-in-foxit.pdf')).arrayBuffer());
      const items = T.items().filter((x) => x.type === 'measure').map((x) => ({ id: x.id, pts: x.pts.map((q) => q.map((n) => Math.round(n * 100) / 100)), pair: x.endPair || [x.ends, x.ends], open: !!x.endsOpen, off: x.off ?? null }));
      const doc = await T.load((await T.saved()).bytes);
      const text = Object.fromEntries(T.annots(doc).filter((a) => String(a.d.get(N('Subtype'))) === '/Line').map((a) => [T.nm(a.d), T.text(a.d, 'Contents')]));
      return { items, text };
    });
    const by = (id) => got.items.find((x) => x.id === id);
    const near = (a, b) => Math.abs(a - b) < 0.02;
    const m = by('1qbxd6sf'); const l = by('lx2yfd0f');
    check(got.items.length === 5 && m && near(m.pts[0][0], 176.59) && near(m.pts[0][1], 303.4) && near(m.pts[1][0], 896.59) && near(m.pts[1][1], 303.4) && parseFloat(got.text['1qbxd6sf']) === 80 && m.pair.join() === 'circle,diamond' && m.open,
      'lengths edited in Foxit: the one dragged there is at its new place, 80 ft, its ends as they were', JSON.stringify([m, got.text['1qbxd6sf']]));
    check(l && near(l.pts[0][0], 150) && near(l.pts[1][0], 948.09) && got.text.lx2yfd0f.startsWith('88.68') && l.pair.join() === 'rarrow,ropen' && l.off === -14,
      'lengths edited in Foxit: the one pulled longer there reads 88.68 ft (as Foxit showed), ends and offset as they were', JSON.stringify([l, got.text.lx2yfd0f]));
    check(['MKKEKIACVCLUBLPS', 'hfmvebox', 'gbztrkln'].every((id) => near(by(id)?.pts[0][0], 150) && near(by(id).pts[1][0], 870) && parseFloat(got.text[id]) === 80), 'lengths edited in Foxit: the ones not touched there are where they were, 80 ft', JSON.stringify(got.text));
  });


  // ---------- review of 187cbcb ----------
  // R2-M01. A PlanMark length with its line on its points, given leader lines (/LL) in another app:
  // their overshoot and gap come from the PDF too (none where it has none), not PlanMark's own look.
  await part('leader lines put on elsewhere', async () => {
    const got = await odd.evaluate(async () => {
      const T = window.__t; const { N } = T;
      const line = (doc) => T.annots(doc).find((a) => String(a.d.get(N('Subtype'))) === '/Line').d;
      const read = () => { const it = T.items().find((x) => x.type === 'measure'); return [it.off ?? null, it.offExt ?? null, it.offGap ?? null]; };
      const savedLL = async () => { const a = (await T.saved()).list.find((x) => x.sub === 'Line'); return [a.LL ?? null, a.LLE ?? null, a.LLO ?? null]; };
      await T.open(await (await fetch('/tests/fixtures/revu/04-length.pdf')).arrayBuffer());
      const it = T.items().find((x) => x.type === 'measure');
      delete it.off; delete it.offExt; delete it.offGap; delete it.offBare; // (PlanMark's own, on its points)
      const s0 = await T.saved();
      const out = { before: s0.list.filter((x) => x.sub === 'Line').map((a) => [a.LL ?? null, a.LLE ?? null, a.LLO ?? null])[0] };
      const edit = async (fn) => { const doc = await T.load(s0.bytes); fn(line(doc), doc); await T.open(await doc.save()); const r = [read(), await savedLL()]; await T.open((await T.saved()).bytes); return [...r, read(), await savedLL()]; };
      out.bare = await edit((d, doc) => { d.set(N('LL'), doc.context.obj(12)); });
      out.full = await edit((d, doc) => { d.set(N('LL'), doc.context.obj(12)); d.set(N('LLE'), doc.context.obj(4)); d.set(N('LLO'), doc.context.obj(1)); });
      out.zero = await edit((d, doc) => { d.set(N('LL'), doc.context.obj(-9)); d.set(N('LLE'), doc.context.obj(0)); d.set(N('LLO'), doc.context.obj(0)); });
      out.segs = await (async () => { const doc = await T.load(s0.bytes); line(doc).set(N('LL'), doc.context.obj(12)); await T.open(await doc.save()); return T.segs(T.ap(line(await T.load((await T.saved()).bytes)))); })();
      return out;
    });
    const upright = (segs) => segs.filter((s) => s[0] === s[2] && s[1] !== s[3] && [150, 870].includes(s[0])).map((s) => [Math.min(s[1], s[3]), Math.max(s[1], s[3])]);
    check(JSON.stringify(got.before) === '[null,null,null]', 'PlanMark\'s own length on its points: saved with no leader lines', JSON.stringify(got.before));
    check(JSON.stringify(got.bare) === '[[12,0,0],[12,null,null],[12,0,0],[12,null,null]]', 'only /LL put on elsewhere: no overshoot, no gap (the PDF\'s), saved and reopened the same', JSON.stringify(got.bare));
    check(upright(got.segs).length === 2 && upright(got.segs).every((s) => s[0] === 150 && s[1] === 162), 'only /LL put on elsewhere: drawn from its points to its line, no further', JSON.stringify(upright(got.segs)));
    check(JSON.stringify(got.full) === '[[12,4,1],[12,4,1],[12,4,1],[12,4,1]]', '/LL, /LLE and /LLO put on elsewhere: all three taken, saved and reopened the same', JSON.stringify(got.full));
    check(JSON.stringify(got.zero) === '[[-9,0,0],[-9,0,0],[-9,0,0],[-9,0,0]]', '/LL put on elsewhere with /LLE 0 and /LLO 0 written: kept as 0', JSON.stringify(got.zero));
  });

  // R2-M02. A callout with its box border off is saved as a text box and an arrow (a PolyLine) for its
  // leader. The arrow's /LE taken off in another app: the leader has no end mark, saved and reopened.
  await part('borderless callout arrow with no /LE', async () => {
    const got = await odd.evaluate(async () => {
      const T = window.__t; const { N } = T;
      await T.open(await (await fetch('/tests/fixtures/revu/02-callout.pdf')).arrayBuffer());
      const co = () => T.items().find((x) => x.type === 'callout');
      co().noBox = true;
      const s0 = await T.saved();
      const arrow = (doc) => T.annots(doc).find((a) => String(a.d.get(N('Subtype'))) === '/PolyLine' && T.nm(a.d).startsWith(`${co().id}-l`))?.d;
      const le = (d) => { const v = d?.lookup(N('LE')); return v ? v.asArray().map((x) => String(x).slice(1)) : null; };
      const out = { id: co().id, saved: le(arrow(await T.load(s0.bytes))), end0: co().leaderEnd ?? null };
      await T.open(s0.bytes);
      out.same = [co().leaderEnd ?? null, co().leaders?.length];
      const doc = await T.load(s0.bytes);
      arrow(doc).delete(N('LE'));
      await T.open(await doc.save());
      out.read = [co().leaderEnd ?? null, co().leaders?.length, !!co().noBox];
      const s1 = await T.saved();
      out.savedAfter = le(arrow(await T.load(s1.bytes)));
      await T.open(s1.bytes);
      out.again = [co().leaderEnd ?? null, co().leaders?.length, !!co().noBox];
      return out;
    });
    check(got.saved && got.saved[0] === 'None' && got.saved[1] !== 'None' && got.same[1] === 1 && got.same[0] === got.end0, 'borderless callout: its leader saved as an arrow with an end mark, reopened as it was', JSON.stringify([got.saved, got.end0, got.same]));
    check(JSON.stringify(got.read) === '["none",1,true]', 'borderless callout: the arrow\'s /LE taken off elsewhere: no end mark', JSON.stringify(got.read));
    check(got.savedAfter?.join() === 'None,None' && JSON.stringify(got.again) === '["none",1,true]', 'borderless callout: saved with no end mark and reopened the same', JSON.stringify([got.savedAfter, got.again]));
  });

  // R2-L01. Lengths saved by the earlier commit of this work (1a90271: end marks recorded as a string
  // under LE, no ME), then really changed in Revu 21 (10-lengths-saved-by-1a90271-edited-in-revu.pdf):
  // the End changed there is read.
  await part('lengths saved by 1a90271, edited in Revu', async () => {
    const got = await odd.evaluate(async () => {
      const T = window.__t; const { N } = T;
      const f = '10-lengths-saved-by-1a90271-edited-in-revu.pdf';
      const doc = await T.load(f);
      const sigs = T.annots(doc).filter((a) => String(a.d.get(N('IT'))) === '/LineDimension').map((a) => { const s = T.sig(a.d); return [T.nm(a.d), typeof s.LE, 'ME' in s]; });
      await T.open(await (await fetch(`/tests/fixtures/revu/${f}`)).arrayBuffer());
      const items = T.items().filter((x) => x.type === 'measure').map((x) => ({ id: x.id, pts: x.pts, pair: x.endPair || [x.ends, x.ends], open: !!x.endsOpen, off: x.off ?? null, width: x.width }));
      const s = await T.saved();
      const saved = s.list.filter((a) => a.sub === 'Line').map((a) => [a.NM, a.LE.join()]);
      await T.open(s.bytes);
      const again = T.items().filter((x) => x.type === 'measure').map((x) => [x.id, (x.endPair || [x.ends, x.ends]).join()]);
      return { sigs, items, saved, again };
    });
    const by = (id) => got.items.find((x) => x.id === id);
    check(got.sigs.length === 5 && got.sigs.every((x) => x[1] === 'string' && !x[2]), 'saved by 1a90271: the file records end marks the earlier way (a string under LE, no ME)', JSON.stringify(got.sigs));
    check(by('gbztrkln')?.pair.join() === 'slash,ropen', 'saved by 1a90271, End changed in Revu: read', JSON.stringify(by('gbztrkln')));
    check(by('lx2yfd0f')?.pair.join() === 'rarrow,ropen' && by('lx2yfd0f').width === 2 && by('lx2yfd0f').off === -14 && by('1qbxd6sf')?.pair.join() === 'circle,diamond' && by('1qbxd6sf').open && by('hfmvebox')?.pair.join() === 'open,tick',
      'saved by 1a90271: the other lengths as they were (one made 2 pt wide in Revu)', JSON.stringify(got.items.map((x) => [x.id, x.pair, x.width, x.off])));
    check(got.items.length === 5 && got.items.every((x) => Math.abs(x.pts[0][0] - 150) < 0.01 && Math.abs(x.pts[1][0] - 870) < 0.01), 'saved by 1a90271: every length still 80 ft on its points', JSON.stringify(got.items.map((x) => x.pts)));
    check(got.saved.find((a) => a[0] === 'gbztrkln')?.[1] === 'Slash,ROpenArrow' && got.again.find((a) => a[0] === 'gbztrkln')?.[1] === 'slash,ropen', 'saved by 1a90271: saved by this code and reopened, Revu\'s End stays', JSON.stringify([got.saved, got.again]));
  });
  await odd.close();

  await b.close();
  console.log(`\n${failed ? `${failed} failed` : 'all passed'}${gaps ? `, ${gaps} known gaps (GAP lines)` : ''}`);
  process.exit(failed ? 1 : 0);
})();
