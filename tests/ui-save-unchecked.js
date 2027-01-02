// UI check: Save never replaces a file whose version PlanMark couldn't check, whichever question went unanswered
// (when it was opened, after the last save, or now), and the copy it offers instead doesn't replace it either.
// Real files, through serve.py. Run with serve.py running: node tests/ui-save-unchecked.js
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const sample = fs.readFileSync(path.join(__dirname, '../samples/sample-plan.pdf'));
const theirs = Buffer.concat([sample, Buffer.from('\n% a coworker\'s newer version')]);
(async () => {
  let failed = 0;
  const check = (ok, what, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${!ok && info ? ` (${info})` : ''}`); if (!ok) failed++; };
  const dir = fs.mkdtempSync(path.join(__dirname, '.tmp-unchecked-'));
  const browser = await chromium.launch();
  // info, why: what the app answers ('fail': the question fails; undefined: the truth). ok: the answer to PlanMark's questions.
  const start = async (name, set = {}) => {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    page.setDefaultTimeout(20000);
    const s = { page, file: path.join(dir, `${name}.pdf`), pick: null, said: [], saves: [], looks: 0, ok: true, ...set };
    await page.route('**/__host', async (route) => {
      const b = route.request().postDataJSON();
      const say = (v) => (v === 'fail' ? route.abort() : route.fulfill({ json: { result: v } }));
      if (b.cmd === 'fileInfo' && b.path === s.file) { s.looks++; const v = typeof s.info === 'function' ? s.info(s.looks) : s.info; if (v !== undefined) return say(v); }
      if (b.cmd === 'fileWhy' && s.why !== undefined) return say(s.why);
      if (b.cmd === 'save') {
        s.saves.push(b);
        s.before?.();
        const to = b.path || s.pick;
        // (as both apps do with what a Save window picked)
        if (!b.path && [b.keep, ...(b.keepToo || [])].includes(to)) return route.fulfill({ json: { error: `“${path.basename(to)}” is the signed PDF itself, so the copy wasn't saved over it. Give the copy another name.` } });
        const res = await route.fetch({ postData: JSON.stringify({ ...b, path: to }) });
        const r = await res.json();
        s.after?.();
        if (s.noStamp && r.result) { delete r.result.mtime; delete r.result.size; }
        return route.fulfill({ json: r });
      }
      return route.continue();
    });
    page.on('dialog', (d) => { s.said.push(d.message()); return s.ok ? d.accept() : d.dismiss(); });
    // (as in the apps: without them there's no Save window, only a download)
    if (s.app) await page.addInitScript(() => {
      const ours = ['save', 'fileInfo', 'fileWhy', 'fileToken'];
      window.planmarkWinHost = { postMessage: async (m) => {
        if (!ours.includes(m.cmd)) return m.cmd === 'recoveryList' ? [] : undefined;
        const r = await (await fetch('/__host', { method: 'POST', body: JSON.stringify(m) })).json();
        if (r.error) throw new Error(r.error);
        return r.result;
      } };
    });
    await page.goto('http://127.0.0.1:8765/index.html');
    await page.waitForFunction(() => window.planmark);
    await page.waitForTimeout(600);
    if (await page.$('#recoverDlg[open]')) await page.click('#recoverDlg button[value=later]');
    fs.writeFileSync(s.file, sample);
    await page.evaluate(([x, f]) => window.planmark.openBytes(new Uint8Array(x), f.split('/').pop(), { path: f }), [[...sample], s.file]);
    await page.waitForTimeout(500);
    s.mark = (id) => page.evaluate((id) => { window.planmark.addItemForTest({ id, type: 'rect', page: 0, rect: [100, 100, 200, 160], color: '#ff0000', width: 2, opacity: 1, layer: '' }); window.planmark.state.dirty = true; }, id);
    s.save = async (answer) => { // (answer: to the window about another version, if it comes up)
      await page.evaluate(() => { window.__done = null; window.planmark.save().then((v) => { window.__done = { v }; }); });
      await page.waitForFunction(() => window.__done || document.querySelector('#conflictDlg[open]'));
      const asked = await page.evaluate(() => (document.querySelector('#conflictDlg[open]') ? document.querySelector('#cfText').textContent : ''));
      if (asked) await page.click(`#conflictDlg button[value="${answer}"]`);
      await page.waitForFunction(() => window.__done);
      return asked;
    };
    s.dirty = () => page.evaluate(() => !!window.planmark.state.dirty);
    s.is = (b) => fs.readFileSync(s.file).equals(b);
    s.theirs = () => fs.writeFileSync(s.file, theirs);
    await s.mark('mine');
    return s;
  };
  const cases = {
    opened: async () => {
      for (const [what, info] of [['the question fails', 'fail'], ['the answer makes no sense', { mtime: 'x' }], ['no file is seen', null]]) {
        const s = await start(`opened ${what}`, { info });
        s.theirs(); s.info = undefined;
        const asked = await s.save('cancel');
        check(/couldn't check/.test(asked) && s.is(theirs) && await s.dirty() && !s.saves.length, `its version wasn't known when it was opened (${what}): asked, and Cancel leaves both as they are`, `${asked} ${s.said}`);
        await s.save('overwrite');
        check(!s.is(theirs) && !await s.dirty() && s.saves[0].expect?.size === theirs.length, '...and Replace replaces only the version that was asked about');
      }
    },
    // Not known when the PDF was read, but a moment later, when a coworker had saved theirs: not taken for the one that's shown.
    late: async () => {
      const s = await start('late', { info: (n) => { if (n > 1) return undefined; fs.writeFileSync(path.join(dir, 'late.pdf'), theirs); return 'fail'; } });
      const asked = await s.save('cancel');
      check(/couldn't check/.test(asked) && s.is(theirs) && await s.dirty() && !s.saves.length, 'changed while it was being opened, its version only known after that: asked, and Cancel leaves both as they are', `${asked} ${s.said}`);
    },
    saved: async () => {
      const s = await start('saved');
      s.noStamp = true;
      s.after = () => s.theirs(); // (a coworker's, right after it)
      await s.save();
      check(!await s.dirty(), 'saved, and the app can\'t say which version that made');
      s.after = null; await s.mark('two');
      check(/couldn't check/.test(await s.save('cancel')) && s.is(theirs) && await s.dirty(), '...the next Save asks before it replaces the file');
    },
    now: async () => {
      for (const [what, info, why] of [['both questions fail', 'fail', 'fail'], ['no file is seen, and why can\'t be told', null, 'fail'], ['no reason comes', null, null], ['out of reach', null, 'unreachable']]) {
        const s = await start(`now ${what}`);
        Object.assign(s, { info, why, ok: false });
        s.theirs();
        await s.save('cancel');
        check(s.said.length === 1 && /can't reach/.test(s.said[0]) && !s.saves.length && s.is(theirs) && await s.dirty(), `at Save, ${what}: said so, and Cancel writes nothing`, s.said.join(' | '));
      }
    },
    copy: async () => {
      for (const [what, from] of [['', 1], [' only once the PDF is made', 2]]) {
        const s = await start(`copy${from}`, { app: true });
        const was = s.looks;
        Object.assign(s, { info: (n) => (n - was >= from ? null : undefined), why: 'unreachable', pick: s.file });
        s.before = () => s.theirs(); // (back while the Save window is open, with a coworker's version)
        await s.save('cancel');
        check(s.saves.length === 1 && s.saves[0].path === null && s.is(theirs) && await s.dirty() && /is the file these changes came from/.test(s.said.at(-1)), `out of reach${what}, saved as another file, and the file itself is picked: not replaced`, s.said.join(' | '));
        check(/ - copy\.pdf$/.test(s.saves[0].name), '...the Save window offers another name', s.saves[0].name);
        Object.assign(s, { pick: path.join(dir, `copy${from} mine.pdf`), info: null });
        await s.save('cancel');
        check(s.is(theirs) && fs.existsSync(s.pick) && !await s.dirty(), '...another file is fine');
      }
      const s = await start('copy of changed', { app: true });
      s.theirs(); s.pick = s.file;
      await s.save('copy');
      check(s.is(theirs) && await s.dirty(), 'changed by a coworker, Save a copy, and the file itself is picked: not replaced', s.said.join(' | '));
    },
    gone: async () => {
      for (const known of [true, false]) {
        const s = await start(`gone ${known}`, known ? {} : { info: 'fail' });
        s.info = undefined;
        fs.rmSync(s.file);
        s.before = () => s.theirs(); // (it's back by the time the app writes)
        await s.save('cancel');
        const e = s.saves[0]?.expect;
        check(s.said.some((x) => /no longer where/.test(x)) && (known ? e?.size === sample.length : e?.absent === true) && s.is(theirs) && await s.dirty(), `gone, its version ${known ? '' : 'not '}known, and back while it's saved: not replaced`, JSON.stringify([e, s.said]));
        s.before = null; fs.rmSync(s.file);
        await s.save('cancel');
        check(fs.existsSync(s.file) && !await s.dirty(), '...really gone: saved there again');
      }
    },
  };
  const only = process.argv.slice(2);
  try {
    await Promise.all(Object.entries(cases).filter(([k]) => !only.length || only.includes(k)).map(async ([k, f]) => { try { await f(); } catch (e) { failed++; console.log(`FAIL ${k}: ${e.message}`); } }));
  } finally { await browser.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  console.log(failed ? `${failed} failed` : 'All passed.');
  process.exit(failed ? 1 : 0);
})();
