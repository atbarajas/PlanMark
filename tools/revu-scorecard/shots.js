// PlanMark's half of the Bluebeam scorecard (see README.md here). For each PDF given: opens it in
// PlanMark, takes a picture of every page at 2 pixels per point, lists what became of each Bluebeam
// markup, saves the file with PlanMark, opens that copy again and lists it once more.
// Run with `python3 serve.py` going:
//   node tools/revu-scorecard/shots.js <out folder> <file.pdf> [more.pdf …]
//   node tools/revu-scorecard/shots.js --reopen <out folder>     (each bluebeam-resaved.pdf and
//     foxit-resaved.pdf there, opened in PlanMark: what became of each markup, for score.py)
const { chromium } = require('playwright');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const URL = process.env.PM_URL || 'http://127.0.0.1:8765/index.html';
const reopen = process.argv[2] === '--reopen';
const [out, ...files] = process.argv.slice(reopen ? 3 : 2);
if (!out || (!files.length && !reopen)) { console.error('usage: node shots.js <out folder> <file.pdf> …'); process.exit(2); }

// In the page: every markup as it now is, by the annotation's name (/NM), which PlanMark keeps as its id.
const LIST = async () => {
  const pm = window.planmark;
  const { measureInfo } = await import('/src/measure.js');
  const info = (it) => { try { const m = measureInfo(pm.state.items, it); return m ? { label: m.label, value: m.value, unit: m.unit } : null; } catch { return null; } };
  // (a hatch of the file's own: its lines, not the name PlanMark makes up from them)
  const hatch = (pattern, spec) => { if (!spec) return pattern || null; const { id, ...lines } = spec; return lines; };
  // (every other setting it has, whatever it is, so that a new one is compared too: not when it was made or
  // changed, nor ids made up afresh at each opening)
  const NAMED = ['id', 'page', 'type', 'created', 'modified', 'subject', 'text', 'rect', 'pts', 'rotation', 'angle', 'color', 'width', 'fill', 'fillOpacity', 'cloudFill', 'cloudFillOpacity', 'noBox', 'leaders', 'joins',
    'clouds', 'cutouts', 'startEnd', 'endEnd', 'leaderEnd', 'knees', 'font', 'fontSize', 'bold', 'italic', 'underline', 'textColor', 'textAlign', 'vAlign', 'pad', 'lh', 'typewriter', 'boxShape', 'fillPattern', 'hatchSpec',
    'cloudFillPattern', 'cloudHatchSpec', 'size', 'rich', 'linePattern', 'lineScale', 'lineDash', 'endFill', 'endSize', 'lineStyle', 'opacity', 'bend', 'arc', 'countSet', 'group'];
  const others = (it) => Object.fromEntries(Object.entries(it).filter(([k]) => !NAMED.includes(k) && !k.startsWith('_')));
  // (legs that leave the box together, by their place: leaders get new ids at each opening)
  const joins = (it) => {
    const at = (k) => { const i = (it.leaders || []).findIndex((l) => l.id === k); return i < 0 ? k : `leader:${i}`; };
    return it.joins ? Object.entries(it.joins).map(([a, b]) => [at(a), at(b)]).sort() : null;
  };
  return {
    items: pm.state.items.filter((it) => it.type !== 'viewport').map((it) => ({ id: it.id, type: it.type, page: it.page, subject: it.subject || '', text: it.text || '', rect: it.rect || null, pts: it.pts || null, rotation: it.rotation || it.angle || 0, color: it.color, width: it.width, value: info(it),
      fill: it.fill || null, fillOpacity: it.fill ? it.fillOpacity ?? 1 : null, cloudFill: it.cloudFill || null, cloudFillOpacity: it.cloudFill ? it.cloudFillOpacity ?? 1 : null, noBox: !!it.noBox,
      leaders: (it.leaders || []).map((l) => l.tip), clouds: it.clouds || null, cutouts: it.cutouts || null, ends: [it.startEnd, it.endEnd, it.leaderEnd].map((e) => e || null), leaderRuns: [...(it.leaders || []).map((l) => [l.knee || null, l.run || 0]), ...(it.knees || []).map((k) => [k || null, 0])],
      textStyle: it.text || it.fontSize || info(it) ? [it.font || 'helv', it.fontSize || null, !!it.bold, !!it.italic, !!it.underline, it.textColor || null, it.textAlign || 'left', it.vAlign || 'top', it.pad ?? null, it.lh ?? null, !!it.typewriter, it.boxShape || null] : null,
      hatch: [hatch(it.fillPattern, it.hatchSpec), hatch(it.cloudFillPattern, it.cloudHatchSpec)], size: it.size || null,
      rich: it.rich || null, dashes: [it.linePattern || null, it.lineScale ?? 1, it.lineDash || null],
      endFill: it.endFill || null, endSize: it.endSize || 1, lineStyle: it.lineStyle || 'solid', opacity: it.opacity ?? 1,
      bend: [(it.bend || []).some(Boolean) ? it.bend.map((b) => b || 0) : null, it.arc || null],
      countSet: it.type === 'count' ? it.countSet || null : null, group: it.group || null, joins: joins(it), others: others(it) })),
    scales: pm.state.items.filter((it) => it.type === 'viewport').map((it) => ({ page: it.page, rect: it.rect || null, inchesPerPt: it.scale?.inchesPerPt, yInchesPerPt: it.scale?.yInchesPerPt || null, display: it.scale?.display, denom: it.scale?.denom || null })),
    foreign: (pm.state.foreign || []).flatMap((l, page) => l.map((f) => ({ page, ref: f.ref, kind: f.kind, convertible: f.convertible, rect: f.rect }))),
    pages: pm.state.pages.length,
  };
};

async function openIn(p, bytes, name) {
  await p.evaluate(async ([b64, name]) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    await window.planmark.openBytes(bytes, name, null);
  }, [Buffer.from(bytes).toString('base64'), name]);
  // Other apps' markups become PlanMark's right after opening: wait until the list stops changing.
  let last = '';
  for (let same = 0, i = 0; same < 4 && i < 60; i++) {
    await p.waitForTimeout(400);
    const now = await p.evaluate(() => JSON.stringify([window.planmark.state.items.length, (window.planmark.state.foreign || []).map((l) => l.length)]));
    same = now === last ? same + 1 : 0;
    last = now;
  }
}

async function pictures(p, dir) {
  const n = await p.evaluate(() => window.planmark.state.pages.length);
  const big = await p.evaluate(() => window.planmark.state.pages.map((pv) => { const b = pv.el.getBoundingClientRect(); const z = window.planmark.state.zoom; return [b.width / z, b.height / z]; }));
  const size = { width: Math.ceil(Math.max(...big.map((b) => b[0])) + 1000), height: Math.ceil(Math.max(...big.map((b) => b[1])) + 700) };
  await p.setViewportSize(size); // (every sheet whole at 100%, with the panels beside it)
  await p.waitForTimeout(500);
  for (let i = 0; i < n; i++) {
    const at = { page: i, zoom: 1, clientX: size.width / 2 , clientY: size.height / 2 };
    await p.evaluate((a) => window.planmark.benchView(a), at);
    await p.waitForFunction(() => window.planmark.viewSettled().settled !== false && !(window.planmark.viewSettled().pending || []).length, null, { timeout: 20000 }).catch(() => console.log(`page ${i + 1}: still drawing after 20 s`));
    await p.waitForTimeout(250);
    const r = await p.evaluate((i) => { const b = window.planmark.state.pages[i].el.getBoundingClientRect(); return { x: b.left, y: b.top, width: b.width, height: b.height }; }, i);
    const clip = { x: Math.max(0, r.x), y: Math.max(0, r.y), width: r.width, height: r.height };
    if (clip.x !== r.x || clip.y !== r.y) throw new Error(`page ${i + 1} doesn't fit the window`);
    await p.screenshot({ path: path.join(dir, `page-${i + 1}.png`), clip });
  }
}

(async () => {
  const b = await chromium.launch();
  let bad = 0;
  if (reopen) {
    const todo = fs.readdirSync(out).flatMap((d) => ['bluebeam', 'foxit'].map((app) => path.join(out, d, `${app}-resaved.pdf`))).filter((f) => fs.existsSync(f));
    // (an earlier run's answers go first: a file that fails now must not keep them)
    for (const f of todo) fs.rmSync(f.replace(/pdf$/, 'json'), { force: true });
    const next = async () => {
      const f = todo.shift();
      if (!f) return;
      const ctx = await b.newContext({ locale: 'en-US', timezoneId: 'UTC' }); // (each its own storage: nothing shared between them)
      const p = await ctx.newPage();
      try {
        await p.goto(URL);
        await p.waitForFunction(() => !!window.planmark);
        const bytes = fs.readFileSync(f);
        await openIn(p, bytes, path.basename(f));
        const sha256 = crypto.createHash('sha256').update(bytes).digest('hex'); // (which file this is, for score.py)
        fs.writeFileSync(f.replace(/pdf$/, 'json'), JSON.stringify({ sha256, ...await p.evaluate(LIST) }, null, 1));
        console.log(`${path.relative(out, f)}: opened again`);
      } catch (e) { bad++; console.log(`${f}: FAILED ${e.message}`); }
      await ctx.close();
      await next();
    };
    await Promise.all([next(), next()]); // (two at a time: a big job file needs the memory)
  }
  for (const file of files) {
    const name = path.basename(file, '.pdf');
    const dir = path.join(out, name);
    fs.mkdirSync(dir, { recursive: true });
    for (const f of ['planmark.json', 'planmark-saved.pdf']) fs.rmSync(path.join(dir, f), { force: true }); // (nothing of an earlier run stays if this one fails)
    fs.copyFileSync(file, path.join(dir, 'bluebeam.pdf'));
    const errors = [];
    const p = await b.newPage({ viewport: { width: 2300, height: 1500 }, deviceScaleFactor: 2, locale: 'en-US', timezoneId: 'UTC' });
    p.on('pageerror', (e) => errors.push(e.message));
    try {
      await p.goto(URL);
      await p.waitForFunction(() => !!window.planmark);
      await openIn(p, fs.readFileSync(file), path.basename(file));
      // (another run's autosaved copy still in serve.py: its "Recover unsaved work?" would cover the page)
      const later = p.getByRole('button', { name: 'Not now' });
      if (await later.isVisible().catch(() => false)) await later.click();
      // (nothing over the page: no pop-ups, page numbers or link outlines in the pictures)
      await p.addStyleTag({ content: 'g.item.vp,.page-num,.toast,#toast{display:none!important}' });
      await pictures(p, dir);
      const first = await p.evaluate(LIST);
      const saved = Buffer.from(await p.evaluate(async () => { const u = new Uint8Array(await window.planmark.buildPdf()); let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768)); return btoa(s); }), 'base64');
      fs.writeFileSync(path.join(dir, 'planmark-saved.pdf'), saved);
      await openIn(p, saved, `${name} again.pdf`);
      const again = await p.evaluate(LIST);
      fs.writeFileSync(path.join(dir, 'planmark.json'), JSON.stringify({ file: path.basename(file), first, again, errors }, null, 1));
      console.log(`${name}: ${first.items.length} markups, ${first.foreign.length} kept as Bluebeam's, ${errors.length} errors`);
    } catch (e) { bad++; console.log(`${name}: FAILED ${e.message}`); }
    await p.close();
  }
  await b.close();
  process.exit(bad ? 1 : 0);
})();
