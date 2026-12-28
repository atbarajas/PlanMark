#!/usr/bin/env node
// PlanMark rendering benchmark, from the command line: opens a PDF in PlanMark (the dev server,
// python3 serve.py) in headless Chromium and runs the same benchmark as ⌘K › Rendering benchmark on
// one of its pages. Good for checking a change to the drawing code didn't make it slower.
//
//   node tools/render-bench.js [file.pdf] [--page N] [--runs N] [--json out.json] [--baseline old.json] [--slack 25]
//
// file.pdf    a PDF under this folder (default samples/sample-plan.pdf); a busy sheet tells more
// --page      the page to time (default 1)
// --runs      runs to take the middle of (default 3, 1 to 20): timings vary a little from run to run
// --json      write the result there (to keep as a baseline)
// --baseline  compare with a result written before, taken the same way (same file, page, sizes,
//             window): any timing more than --slack percent slower (default 25, 1 to 500), or a
//             step that worked then and fails, times out or is missing now, is listed and the exit
//             code is 1. A baseline taken another way can't be compared: exit code 3.
// --url       where PlanMark is served (default http://127.0.0.1:8765)
//
// Exit codes: 0 all well · 1 slower than the baseline, or a step failed or timed out · 2 couldn't run
// (bad arguments, no server, errors on the page) · 3 the baseline isn't comparable.
//
// Headless Chromium draws with PDF.js only (there's no macOS or Windows engine here): the numbers say
// how PlanMark's own drawing does, and compare one change with another on the same computer. The
// document is open and drawn before it's timed: these are warm timings, not a first open.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { chromium } = require('playwright');

const fail = (code, msg) => { console.error(msg); process.exit(code); };
const args = process.argv.slice(2);
const opt = (k, d) => {
  const i = args.indexOf(`--${k}`);
  if (i < 0) return d;
  const v = args[i + 1];
  if (v == null || v.startsWith('--')) fail(2, `--${k} needs a value.`);
  args.splice(i, 2);
  return v;
};
const int = (k, d, lo, hi) => {
  const v = opt(k, null);
  if (v == null) return d;
  const n = Number(v);
  if (!Number.isInteger(n) || n < lo || n > hi) fail(2, `--${k} must be a whole number from ${lo} to ${hi} (got ${v}).`);
  return n;
};
const page = int('page', 1, 1, 100000);
const runs = int('runs', 3, 1, 20);
const slack = int('slack', 25, 1, 500);
const jsonOut = opt('json', null);
const baseline = opt('baseline', null);
const url = opt('url', 'http://127.0.0.1:8765');
const unknown = args.filter((a) => a.startsWith('--'));
if (unknown.length) fail(2, `Unknown option: ${unknown.join(' ')}`);
if (args.length > 1) fail(2, `One PDF at a time (got ${args.join(', ')}).`);
const file = args[0] || 'samples/sample-plan.pdf';
const root = path.resolve(__dirname, '..');
const rel = path.relative(root, path.resolve(file));
if (rel.startsWith('..') || !fs.existsSync(path.join(root, rel))) fail(2, `The PDF has to be in the PlanMark folder (the dev server serves only that): ${file}`);
const fileId = { name: rel.split(path.sep).join('/') };
const old = baseline ? (() => { try { return JSON.parse(fs.readFileSync(baseline, 'utf8')); } catch (e) { return fail(2, `Couldn't read the baseline ${baseline}: ${e.message}`); } })() : null;

const mid = (xs) => { const v = [...xs].sort((a, b) => a - b); return v[Math.floor(v.length / 2)]; };

(async () => {
  const browser = await chromium.launch();
  const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errs = [];
  p.on('pageerror', (e) => errs.push(String(e)));
  // The PDF, fetched once, here: those very bytes are hashed and handed to PlanMark to open, so the
  // fingerprint is of the document timed (whatever the server gives another time).
  let bytes;
  try {
    const r = await fetch(`${url}/${fileId.name.split('/').map(encodeURIComponent).join('/')}`, { cache: 'no-store' });
    if (!r.ok) fail(2, `The server at ${url} didn't give ${fileId.name} (HTTP ${r.status}).`);
    bytes = Buffer.from(await r.arrayBuffer());
  } catch (e) {
    fail(2, `PlanMark isn't being served at ${url}: start it with python3 serve.py (${String(e.cause?.message || e.message).split('\n')[0]})`);
  }
  Object.assign(fileId, { size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') });
  const local = fs.readFileSync(path.join(root, rel));
  if (!local.equals(bytes)) console.error(`(The server at ${url} gives a different ${fileId.name} from the one here: timing the one it gave.)`);
  try {
    await p.goto(`${url}/index.html`);
  } catch (e) {
    fail(2, `PlanMark isn't being served at ${url}: start it with python3 serve.py (${e.message.split('\n')[0]})`);
  }
  await p.waitForFunction(() => !!window.planmark?.openBytes, null, { timeout: 60000 });
  await p.waitForTimeout(500);
  if (await p.$('#recoverDlg[open]')) await p.click('#recoverDlg button[value=later]');
  await p.evaluate(async ({ b64, name }) => {
    const bin = atob(b64);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    await planmark.openBytes(u8, name);
  }, { b64: bytes.toString('base64'), name: path.basename(rel) });
  await p.waitForSelector('.page svg.overlay', { timeout: 60000 });
  await p.waitForTimeout(1500);
  if (await p.$('#recoverDlg[open]')) await p.click('#recoverDlg button[value=later]');
  // The page asked for, and made sure of: the benchmark times the current page.
  const count = await p.evaluate(() => planmark.state.pages.length);
  if (page > count) fail(2, `There's no page ${page}: the file has ${count}.`);
  await p.evaluate((n) => planmark.state.pages[n - 1].el.scrollIntoView({ block: 'start' }), page);
  let cur = 0;
  for (let i = 0; i < 40 && cur !== page; i++) { await p.waitForTimeout(100); cur = await p.evaluate(() => planmark.state.currentPage + 1); }
  if (cur !== page) fail(2, `Couldn't go to page ${page} (PlanMark is on page ${cur}).`);
  await p.waitForTimeout(1500);

  const all = [];
  for (let i = 0; i < runs; i++) {
    const r = await p.evaluate(() => planmark.renderBench());
    if (!r) fail(2, `Run ${i + 1} didn't complete (see the page's hint).`);
    if (r.page !== page) fail(2, `Run ${i + 1} timed page ${r.page}, not ${page}.`);
    all.push(r);
    process.stderr.write(`run ${i + 1} of ${runs} done\n`);
  }

  // Every run must have the same steps; each timing is the middle of the runs', matched by name.
  // A step that failed, timed out or was skipped in any run has no timing: it counts as failed.
  const ids = (r) => [...r.draws, ...r.parts].map((d) => d.id).join(',');
  if (all.some((r) => ids(r) !== ids(all[0]))) fail(1, 'The runs didn\'t time the same steps (one failed part-way?):\n  ' + all.map(ids).join('\n  '));
  const res = JSON.parse(JSON.stringify(all[0]));
  const failed = [];
  for (const key of ['draws', 'parts']) {
    for (const row of res[key]) {
      const rows = all.map((r) => r[key].find((d) => d.id === row.id));
      delete row.firstOver; delete row.againOver; delete row.error;
      const bad = rows.find((d) => d.error || d.firstOver || d.againOver || d.skipped || d.first == null || d.again == null);
      if (bad) {
        row.first = null; row.again = null; row.failed = bad.skipped ? 'not tried (a smaller size was too slow)' : bad.error || 'timed out';
        failed.push(`${row.id}: ${row.failed}`);
      } else {
        row.first = mid(rows.map((d) => d.first));
        row.again = mid(rows.map((d) => d.again));
      }
    }
  }
  const num = (f) => { const v = all.map(f); return v.every((x) => Number.isFinite(x)) ? mid(v) : null; };
  res.refreshMs = num((r) => r.refreshMs);
  res.opsMs = num((r) => r.opsMs);
  if (res.refreshMs == null) failed.push('screen refresh: not timed in every run');
  if (res.opsMs == null) failed.push('reading the page: failed or timed out');
  // Scrolling: the same in every run, timed in all or (the sheet fits) in none.
  const kind = (r) => (!r.scroll ? 'missing' : r.scroll.none ? 'none' : r.scroll.hidden ? 'hidden' : 'timed');
  const kinds = [...new Set(all.map(kind))];
  if (kinds.length > 1 || kinds[0] === 'missing' || kinds[0] === 'hidden') { failed.push(`scrolling: ${kinds.join(' / ')} across the runs`); res.scroll = { failed: true }; }
  else if (kinds[0] === 'timed') for (const f of ['fps', 'worstMs', 'slowFrames']) res.scroll[f] = mid(all.map((r) => r.scroll[f]));
  // Anything else the page says failed (the system engine not starting, say).
  for (const r of all) for (const f of r.failures || []) if (!/^(draw|part)\||^reading the page|^screen refresh|^scrolling/.test(f) && !failed.includes(f)) failed.push(f);
  if (all.some((r) => JSON.stringify(r.settings) !== JSON.stringify(all[0].settings))) failed.push('the view settings changed between runs');
  res.file = fileId;
  res.runs = runs;
  res.ok = !failed.length;
  console.log(await p.evaluate((r) => planmark.benchText({ ...r, draws: r.draws.map((d) => ({ ...d, error: d.failed })), parts: r.parts.map((d) => ({ ...d, error: d.failed })) }), res));
  if (jsonOut) fs.writeFileSync(jsonOut, `${JSON.stringify(res, null, 2)}\n`);
  await browser.close();

  let code = 0;
  if (errs.length) { console.error(`Errors on the page:\n  ${errs.join('\n  ')}`); code = 2; }
  if (failed.length) { console.log(`Steps that failed or timed out:\n  ${failed.join('\n  ')}`); code = Math.max(code, 1); }

  if (old) {
    // Only like with like: the same file (its bytes), page, sizes, limit, window and screen.
    const same = [
      ['schema', old.schema, res.schema],
      ['file', old.file?.sha256, res.file.sha256],
      ['page', old.page, res.page],
      ['page size', String(old.pageSize), String(res.pageSize)],
      ['sizes', String(old.config?.sizes), String(res.config.sizes)],
      ['time limit', old.config?.limitMs, res.config.limitMs],
      ['window', String(old.view), String(res.view)],
      ['screen scale', old.screenScale, res.screenScale],
      ['engines', String(old.engines), String(res.engines)],
      ['view settings (zoom, page mode, thin lines, fade, layers)', JSON.stringify(old.settings ?? null), JSON.stringify(res.settings)],
    ].filter(([, a, b]) => a !== b);
    if (same.length) {
      console.log(`The baseline can't be compared with this run: it was taken another way.\n  ${same.map(([k, a, b]) => `${k}: ${a ?? '(none)'} then, ${b} now`).join('\n  ')}`);
      process.exit(3);
    }
    const worse = [];
    const cmp = (what, a, b) => {
      if (a == null) return; // (it failed in the baseline too: nothing to compare)
      if (b == null) { worse.push(`${what}: ${a} ms then, failed or missing now`); return; }
      if (Math.max(a, b) < 20 || b - a < 10) return; // (a few milliseconds either way is noise, not a change)
      const pct = ((b - a) / a) * 100;
      if (pct > slack) worse.push(`${what}: ${a} → ${b} ms (${pct.toFixed(0)}% slower)`);
    };
    for (const key of ['draws', 'parts']) {
      for (const was of old[key] || []) {
        const now = res[key].find((d) => d.id === was.id);
        for (const f of ['first', 'again']) cmp(`${was.id} ${f === 'first' ? 'first' : 'repeat'}`, was[f], now ? now[f] : null);
      }
    }
    cmp('screen refresh', old.refreshMs, res.refreshMs);
    cmp('reading the page', old.opsMs, res.opsMs);
    if (old.scroll && Number.isFinite(old.scroll.fps)) {
      const s = res.scroll;
      if (!s || !Number.isFinite(s.fps)) worse.push('scrolling: timed then, not now');
      else {
        if (s.fps < old.scroll.fps * (1 - slack / 100)) worse.push(`scrolling: ${old.scroll.fps} → ${s.fps} frames a second`);
        cmp('slowest scrolling frame', old.scroll.worstMs, s.worstMs);
        if (s.slowFrames > old.scroll.slowFrames + 2 && s.slowFrames > old.scroll.slowFrames * (1 + slack / 100)) worse.push(`scrolling frames over 50 ms: ${old.scroll.slowFrames} → ${s.slowFrames}`);
      }
    }
    if (worse.length) { console.log(`Worse than the baseline (more than ${slack}% slower, or failing now):\n  ${worse.join('\n  ')}`); code = Math.max(code, 1); }
    else if (!code) console.log(`Nothing slower than the baseline by more than ${slack}%, and nothing failing.`);
  }
  process.exit(code);
})().catch((e) => fail(2, e?.stack || String(e)));
