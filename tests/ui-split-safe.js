// Two PDFs open (split view, tabs): nothing done to one may reach the other. What the window shows and
// changes is always the PDF being worked in, selections stay with their own PDF, Save saves the one it
// was asked for (signing and time stamping too), synced sides show the same sheet and spot whatever their
// sizes, and splitting keeps what's being drawn. Then both PDFs are saved, read back, and compared mark by mark.
// The two PDFs are copies: their markups have the same ids, which is what let one PDF's selection work
// in the other. Run with `python3 serve.py` going, then: node tests/ui-split-safe.js [word]
// (word: only the parts with it in their name). Exits 1 on a failure.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const URL = 'http://127.0.0.1:8765/index.html';
let failed = 0;
const say = [];
const near = (a, b, tol) => Math.abs(a - b) <= tol;

// Runs in the page: a PDF with these sheets ([width, height, turned]) and markups, as bytes.
const makePdf = async ({ sheets, items }) => {
  const { exportPdf } = await import('/src/pdfio.js');
  const { PDFDocument, degrees } = await import('/vendor/pdf-lib.esm.min.js');
  const d = await PDFDocument.create();
  for (const [w, h, turn] of sheets) {
    const pg = d.addPage([w, h]);
    pg.drawRectangle({ x: 20, y: 20, width: w - 40, height: h - 40, borderWidth: 1 });
    pg.drawText('LINEWORK', { x: 100, y: 100, size: 30 });
    if (turn) pg.setRotation(degrees(turn));
  }
  return [...await exportPdf(await d.save(), items, {})];
};
const box = (id, page, x, y, more = {}) => ({ id, type: 'rect', page, rect: [x, y, x + 60, y + 40], color: '#ff0000', width: 2, opacity: 1, layer: '', subject: id, ...more });

// A coworker's version of this file that lands while PlanMark is writing its own: after the first look at
// the file (the backup is made then), before the swap. The half-made file is a pipe put there beforehand,
// so serve.py waits in the middle of writing it until it's read here. (mkfifo: a Mac or Linux.)
async function landsWhileWritten(file) {
  const theirs = '\n% a coworker\'s newer version';
  const pipe = `${file}.planmark-saving`;
  const real = fs.realpathSync(file);
  const backups = path.join(process.env.PLANMARK_SUPPORT || path.join(__dirname, '..', '.planmark-support'), 'Backups',
    `${path.basename(real, path.extname(real))} - ${crypto.createHash('sha256').update(real).digest('hex').slice(0, 10)}`);
  execFileSync('mkfifo', [pipe]);
  const started = () => fs.existsSync(backups) && fs.readdirSync(backups).some((f) => f.endsWith('.pdf'));
  for (let i = 0; i < 100 && !started(); i++) await new Promise((ok) => setTimeout(ok, 100));
  const reached = started();
  if (reached) {
    fs.appendFileSync(file, theirs);
    await fs.promises.readFile(pipe); // (lets the writing finish)
    await new Promise((ok) => setTimeout(ok, 500));
  } else fs.unlinkSync(pipe);
  // (written over, what's there is the pipe itself: not a file to read)
  return { reached, kept: () => fs.statSync(file).isFile() && fs.readFileSync(file).toString('latin1').endsWith(theirs) };
}

(async () => {
  const b = await chromium.launch();
  const root = fs.mkdtempSync(path.join(__dirname, '.tmp-split-'));

  // An app window with these PDFs open, the first one on the left, the second on the right.
  async function app(name, docs, { view = 'single', split = 'splitSide', sync = false, alike = false } = {}) {
    const ctx = await b.newContext({ viewport: { width: 1500, height: 900 } });
    await ctx.addInitScript(([v, s]) => {
      for (const [k, x] of Object.entries({ viewMode: v, openLayout: v, syncViews: s, toolbar: 'mac', styleBar: 'top' })) localStorage.setItem(`planmark.${k}`, JSON.stringify(x));
    }, [view, sync]);
    const p = await ctx.newPage();
    p.setDefaultTimeout(8000);
    p.check = (ok, what, info) => { say.push(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${what}${info !== undefined ? ` (${typeof info === 'string' ? info : JSON.stringify(info)})` : ''}`); if (!ok) failed++; };
    p.on('pageerror', (e) => p.check(false, 'page error', e.message));
    p.said = [];
    p.on('dialog', (d) => { p.said.push(d.message()); d.accept(); });
    await p.goto(URL);
    await p.waitForTimeout(700);
    if (await p.$('#recoverDlg[open]')) { await p.click('#recoverDlg button[value=later]'); await p.waitForTimeout(200); }
    p.wait = (ms = 250) => p.waitForTimeout(ms);
    p.cmd = async (c, ms) => { await p.evaluate((x) => { document.activeElement?.blur(); window.planmarkHost.command(x); }, c); await p.wait(ms); };
    p.st = (f, a) => p.evaluate(`(${f})(window.planmark.state, ${JSON.stringify(a ?? null)})`);
    p.key = async (k) => { await p.evaluate(() => document.activeElement?.blur()); await p.keyboard.press(k); await p.wait(); };
    p.ids = () => p.st((s) => s.items.filter((i) => !i.pageScale).map((i) => i.id).sort().join());
    // Works on a side: a click on its tab, as someone does who only wants to go there.
    p.side = async (k) => { await p.click(`#ptabs${k} .tab.active`); await p.wait(400); };
    p.mcp = (tool, args = {}) => p.evaluate(async ([t, a]) => { const r = JSON.parse(await window.planmarkMCP.handle(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: t, arguments: a } }))); return r.result.content[0].text; }, [tool, args]);
    // A spot on the sheet in front (PDF points) on screen.
    p.at = (x, y) => p.st((s, a) => { const pv = s.pages[s.currentPage]; const r = pv.el.getBoundingClientRect(); const q = pv.vp.convertToViewportPoint(a[0], a[1]); return { x: r.left + q[0], y: r.top + q[1] }; }, [x, y]);
    p.tap = async (x, y) => { const q = await p.at(x, y); await p.mouse.move(q.x, q.y); await p.mouse.down(); await p.mouse.up(); await p.wait(120); };
    // Each side: the sheet in the middle of its view, whether all of it is in view, and how far a
    // markup's middle is from the middle of the view.
    p.sides = (id) => p.evaluate((mark) => ['#viewer', '#viewer2'].map((q) => {
      const v = document.querySelector(q);
      const w = v.getBoundingClientRect();
      const mid = { x: w.left + v.clientWidth / 2, y: w.top + v.clientHeight / 2 };
      const pages = [...v.querySelectorAll('.pages:not([hidden]) .page')].filter((x) => x.offsetParent);
      const on = pages.find((x) => { const r = x.getBoundingClientRect(); return r.top <= mid.y + 2 && r.bottom >= mid.y - 2; });
      if (!on) return null;
      const r = on.getBoundingClientRect();
      const g = mark && v.querySelector(`.pages:not([hidden]) [data-id="${mark}"]`)?.getBoundingClientRect();
      return { sheet: +on.dataset.index + 1, whole: r.left >= w.left - 1 && r.right <= w.right + 1 && r.top >= w.top - 1 && r.bottom <= w.bottom + 1, width: Math.round(r.width), ...(g ? { off: [Math.round(g.left + g.width / 2 - mid.x), Math.round(g.top + g.height / 2 - mid.y)] } : {}) };
    }), id);
    p.files = [];
    for (const [i, d] of docs.entries()) {
      const file = path.join(root, `${name.replace(/\W+/g, '-')}-${i + 1}.pdf`);
      const bytes = await p.evaluate(makePdf, d);
      if (alike) while (bytes.length < 60000) bytes.push(10); // (the same size and date as the other: nothing but the name tells the files apart)
      fs.writeFileSync(file, Buffer.from(bytes));
      if (alike) fs.utimesSync(file, 1.7e9, 1.7e9);
      p.files.push(file);
      await p.evaluate(([x, f]) => window.planmark.openBytes(new Uint8Array(x), f.split('/').pop(), { path: f }), [bytes, file]);
      await p.wait(300);
      if (d.scale) await p.mcp('set_scale', { page: 1, scale: d.scale });
    }
    await p.cmd('prevTab');
    if (split) await p.cmd(split, 600);
    // What a saved file holds, read afresh from the disk.
    p.saved = (k) => p.evaluate(async (x) => { const { importPdf } = await import('/src/pdfio.js'); const r = await importPdf(new Uint8Array(x), () => '#000'); return r.items; }, [...fs.readFileSync(p.files[k])]);
    return p;
  }
  const shape = (items) => items.map((i) => [i.id, i.type, i.page, (i.rect || i.pts.flat()).map((n) => Math.round(n)).join(' '), i.text || '', i.pageScale ? i.scale.label : ''].join('|')).sort();

  const copyOf = (word, scale) => ({ sheets: [[792, 612], [792, 612]], scale, items: [
    box('m1', 0, 100, 300), box('m2', 0, 300, 300), box('m3', 1, 200, 200),
    { id: 'len', type: 'measure', page: 0, pts: [[100, 500], [244, 500]], color: '#1c62b9', width: 1.5, opacity: 1, layer: '' },
    { id: 'note', type: 'text', page: 0, rect: [450, 300, 600, 340], text: `Note in ${word}`, fontSize: 12, color: '#000000', textColor: '#000000', width: 0, leaders: [], opacity: 1, layer: '' },
  ] });

  const parts = {
    // The other side is laid out along with this one: nothing in the window may turn into the other PDF's.
    async 'scales and panels'() {
      for (const sync of [false, true]) {
        const p = await app(`panels, sync ${sync ? 'on' : 'off'}`, [copyOf('A', '1:100'), { ...copyOf('B', '1:50'), sheets: [[792, 612], [792, 612], [792, 612]] }], { sync });
        await p.cmd('panel:scales');
        const shown = () => p.evaluate(() => Object.fromEntries(['#psList', '#pgCount', '#pgNum', '#pgScale', '#zoomLabel', '#viewMode', '#thumbs', '#bmList', '#zoomPage', '#msScale'].map((q) => { const e = document.querySelector(q); return [q, q === '#thumbs' ? e.children.length : q === '#zoomPage' ? e.className : e.value ?? e.textContent.trim().replace(/\s+/g, ' ')]; })));
        const was = await shown();
        p.check(/1:100/.test(was['#psList']), 'the list shows this PDF\'s scale to start with', was['#psList']);
        for (const c of ['splitStack', 'splitSide', 'fit', 'fitPage']) {
          await p.cmd(c, 500);
          const now = await shown();
          const label = await p.st((s) => `${Math.round(s.zoom * 100)}%`);
          const bad = Object.keys(was).filter((k) => !['#zoomLabel', '#zoomPage'].includes(k) && now[k] !== was[k]);
          p.check(!bad.length && now['#zoomLabel'] === label, `after ${c} everything shown is still this PDF's`, bad.map((k) => `${k}: ${now[k]}`).join('; ') || now['#zoomLabel']);
        }
        const scales = () => p.st((s) => s.items.filter((i) => i.pageScale).map((i) => i.scale.label).join());
        await p.cmd('splitStack', 500);
        await p.click('#psList [data-clear]');
        await p.wait();
        p.check(await scales() === '' && /page 1/.test(p.said.join()), 'removing the scale shown removes this PDF\'s');
        await p.cmd('undo');
        p.check(await scales() === '1:100', 'and Undo brings it back', await scales());
        await p.side(2);
        p.check(await scales() === '1:50', 'the other PDF still has its own', await scales());
        await p.context().close();
      }
    },

    async 'several selected'() {
      const p = await app('several selected', [copyOf('A'), copyOf('B')]);
      const all = await p.ids();
      const pick = async () => { await p.cmd('selectAll'); return p.st((s) => (s.multi || []).length); };
      p.check(await pick() === 4, 'four markups selected on the left');
      await p.side(2);
      const drawn = await p.evaluate(() => document.querySelectorAll('#viewer2 .h, #viewer2 .sel').length);
      p.check(!drawn && !await p.st((s) => (s.multi || []).length), 'none of them selected in the copy on the right');
      for (const k of ['Delete', 'ArrowRight', 'Control+d']) await p.key(k);
      p.check(await p.ids() === all && !await p.st((s) => s.dirty), 'Delete, an arrow key and Duplicate change nothing there', await p.ids());
      await p.side(1);
      p.check(await p.st((s) => (s.multi || []).length) === 4, 'back on the left they\'re still selected');
      await p.key('Delete');
      p.check(await p.ids() === 'm3', 'and Delete takes them there', await p.ids());
      await p.cmd('undo');
      p.check(await p.ids() === all, 'Undo puts them back');
      await p.side(2);
      p.check(await p.ids() === all, 'the copy was never touched');
      // Tabs, without a split view, the same.
      await p.side(1); await p.cmd('unsplit', 400); await pick();
      await p.cmd('nextTab', 400); await p.key('Delete');
      p.check(await p.ids() === all, 'the same with tabs in one view', await p.ids());
      await p.context().close();
    },

    async 'part of the drawing selected'() {
      const p = await app('part of the drawing', [copyOf('A'), copyOf('B')]);
      const same = () => p.st((s) => { window.__was ||= new WeakMap(); if (!window.__was.has(s.pdf)) window.__was.set(s.pdf, s.baseBytes); return !s.dirty && window.__was.get(s.pdf) === s.baseBytes; });
      await p.side(2); await same(); await p.side(1);
      await p.cmd('tool:selcontent');
      const [q, r] = [await p.at(80, 80), await p.at(320, 150)];
      await p.mouse.move(q.x, q.y); await p.mouse.down(); await p.mouse.move(r.x, r.y, { steps: 5 }); await p.mouse.up(); await p.wait();
      p.check(await p.st((s) => !!s.csel), 'linework selected on the left');
      await p.side(2);
      p.check(!await p.evaluate(() => document.querySelector('#viewer2 .csel')), 'no such selection drawn on the right');
      await p.key('Delete'); await p.wait(700);
      p.check(await same(), 'Delete doesn\'t erase the drawing on the right');
      for (const a of ['move', 'rotl', 'markups']) await p.evaluate(() => 0).then(() => p.cmd(`tool:act:content:${a}`, 300));
      p.check(await same() && await p.ids() === 'len,m1,m2,m3,note', 'nor do the Content commands');
      await p.side(1);
      await p.key('Delete'); await p.wait(900);
      p.check(await p.st((s) => s.dirty), 'back on the left, Delete erases what was selected');
      await p.context().close();
    },

    // The check of the file on disk held back (a slow OneDrive) while the other PDF is clicked.
    async 'save'() {
      const p = await app('save', [copyOf('A'), copyOf('B')], { alike: true });
      const add = (id) => p.evaluate((it) => window.planmark.addItemForTest(it), box(id, 0, 500, 100));
      await p.side(2); await add('newB'); await p.side(1); await add('newA');
      let go; let held = false; let bPosts = 0;
      const gate = new Promise((ok) => { go = ok; });
      await p.route('**/__host', async (route) => {
        const m = route.request().postDataJSON();
        if (m.cmd === 'save' && m.path === p.files[1]) bPosts++;
        if (m.cmd === 'fileInfo' && !held) { held = true; await gate; }
        await route.continue();
      });
      const done = p.evaluate(() => window.planmark.save());
      await p.wait(200);
      p.check(held, 'the check of the file is under way');
      await p.click('#ptabs2 .tab.active'); await p.wait(300);
      p.check(/saving/i.test(await p.innerText('#hint')), 'the other tab says to wait a moment', await p.innerText('#hint'));
      go();
      const ok = await Promise.race([done, p.wait(8000)]); await p.wait(300);
      const [a, bb] = [await p.saved(0), await p.saved(1)];
      p.check(ok === true && a.some((i) => i.id === 'newA') && !a.some((i) => i.id === 'newB'), 'the PDF it was asked for is the one saved', shape(a).map((x) => x.split('|')[0]).join());
      p.check(!bPosts && !bb.some((i) => i.id === 'newB'), 'the other one\'s file isn\'t written');
      const dirty = await p.st((s) => [s.fileName, s.dirty]);
      p.check(/-1\.pdf/.test(dirty[0]) && !dirty[1], 'and it shows as saved', dirty);
      await p.side(2);
      p.check(await p.st((s) => s.dirty), 'the other still has its unsaved change');
      // Given up (Cancel when the file has changed): nothing stays locked.
      fs.appendFileSync(p.files[1], '\n% changed');
      const second = p.evaluate(() => window.planmark.save());
      await p.click('#conflictDlg button[value=cancel]');
      p.check(await second === false, 'a save cancelled is not a save');
      await p.side(1);
      p.check(/-1\.pdf/.test(await p.st((s) => s.fileName)), 'and the tabs can be changed again');
      await p.context().close();
    },

    // A coworker's version that lands while the new one is being written: not replaced either.
    'save, a coworker saves while it is written': async () => {
      const p = await app('save, a coworker saves while it is written', [copyOf('A'), copyOf('B')], { alike: true });
      await p.side(1);
      await p.evaluate((it) => window.planmark.addItemForTest(it), box('newA', 0, 500, 100));
      const landed = landsWhileWritten(p.files[0]);
      const saved = p.evaluate(() => window.planmark.save()).catch(() => false);
      const now = await landed;
      p.check(now.reached, 'the new file was being written when theirs came in');
      p.check(await saved !== true && now.kept(), 'their version is the one in the file');
      await p.wait(500);
      p.check(p.said.some((x) => /changed on disk just now/.test(x)), 'and that\'s said', p.said.at(-1));
      p.check(!fs.existsSync(`${p.files[0]}.planmark-saving`), 'no half-made file is left behind');
      p.check(await p.st((s) => s.dirty && s.items.some((i) => i.id === 'newA')), 'yours is still open, with its unsaved change');
      if (now.kept()) {
        const again = p.evaluate(() => window.planmark.save());
        await p.click('#conflictDlg button[value=overwrite]');
        p.check(await again === true && (await p.saved(0)).some((i) => i.id === 'newA'), 'saving again asks, and Overwrite saves it');
      }
      await p.context().close();
    },

    // Signing and time stamping write over the file as Save does: held to the PDF they were started on.
    ...Object.fromEntries([['sign', 'box', '#sgOk'], ['time stamp', 'stamp', '#docTsDlg button[value=ok]'], ['sign all open']].map(([what, ask, ok]) => [`${what} (held to its PDF)`, async () => {
      const start = async (name) => {
        const p = await app(name, [copyOf('A'), copyOf('B')], { alike: true });
        await p.evaluate(async () => {
          const dev = async (m) => (await (await fetch('/__host', { method: 'POST', body: JSON.stringify(m) })).json()).result;
          if (!(await dev({ cmd: 'idList' })).length) await dev({ cmd: 'idCreate', name: 'Test Engineer' });
        });
        await p.evaluate(() => localStorage.setItem('planmark.signLast', JSON.stringify({ tsa: 'none' })));
        const add = (id) => p.evaluate((it) => window.planmark.addItemForTest(it), box(id, 0, 500, 100));
        await p.side(2); await add('newB'); await p.side(1); await add('newA');
        // The first check of a file on disk waits for go() (a slow OneDrive).
        let go; p.held = false; p.bPosts = 0;
        const gate = new Promise((ok) => { go = ok; });
        await p.route('**/__host', async (route) => {
          const m = route.request().postDataJSON();
          if (m.cmd === 'save' && m.path === p.files[1]) p.bPosts++;
          if (p.coworker?.(m)) fs.appendFileSync(p.files[0], '\n% a coworker\'s newer version'); // (saved on another computer just now)
          if (m.cmd === 'fileInfo' && !p.held && p.arm) { p.held = true; await gate; }
          await route.continue();
        });
        p.go = go;
        p.box = async () => {
          await p.cmd('sign');
          const [x, y] = [await p.at(100, 200), await p.at(260, 140)];
          await p.mouse.move(x.x, x.y); await p.mouse.down(); await p.mouse.move(y.x, y.y, { steps: 5 }); await p.mouse.up();
          await p.waitForSelector('#signDlg[open]');
          await p.selectOption('#sgTsa', 'none');
        };
        p.stamp = async () => {
          await p.cmd('signatures');
          await p.evaluate(() => document.querySelector('#btnDocTs').click());
          await p.waitForSelector('#docTsDlg[open]');
          await p.selectOption('#dtTsa', 'custom');
          await p.fill('#dtTsaUrl', 'http://tsa.test');
        };
        p.sigs = (k) => p.evaluate(async (x) => (await (await import('/src/sign.js')).readSignatures(new Uint8Array(x))).filter((g) => g.signed).length, [...fs.readFileSync(p.files[k])]);
        p.until = async (f) => { for (let i = 0; i < 100 && !(await f()); i++) await p.wait(100); await p.wait(500); };
        // Both files as they should be: A signed, with its own new markup; B as it was.
        p.result = async (what, posts = 0) => {
          const [a, bb] = [await p.saved(0), await p.saved(1)];
          p.check(await p.sigs(0) === 1 && a.some((i) => i.id === 'newA') && a.some((i) => i.text === 'Note in A') && !a.some((i) => i.id === 'newB'), `${what}: the PDF it was started on is the one in its file, signed`, shape(a).map((x) => x.split('|')[0]).join());
          if (!posts) p.check(!p.bPosts && await p.sigs(1) === 0 && !bb.some((i) => i.id === 'newB'), `${what}: the other one's file isn't written`);
        };
        return p;
      };
      if (ask) {
        let p = await start(`${what}, other side clicked`);
        await p[ask]();
        p.arm = true;
        await p.click(ok);
        await p.until(() => p.held);
        await p.click('#ptabs2 .tab.active'); await p.wait(300);
        p.check(/signing/i.test(await p.innerText('#hint')), 'the other tab says to wait a moment', await p.innerText('#hint'));
        p.go();
        await p.until(() => p.sigs(0));
        await p.result(what);
        await p.wait(1000);
        const now = await p.st((s) => [s.fileName, s.dirty, s.sigs.length]);
        p.check(/-1\.pdf/.test(now[0]) && !now[1] && now[2] === 1, 'it\'s open again with its signature', now);
        await p.side(2);
        p.check(await p.st((s) => s.dirty && s.items.some((i) => i.id === 'newB')), 'the other still has its unsaved change, and can be gone to');
        await p.context().close();

        // Another PDF opened (from Finder) while the window is up.
        p = await start(`${what}, another PDF opened meanwhile`);
        await p[ask]();
        const third = path.join(root, `${what.replace(' ', '-')}-third.pdf`);
        const bytes = await p.evaluate(makePdf, copyOf('C'));
        fs.writeFileSync(third, Buffer.from(bytes));
        await p.evaluate(([x, f]) => window.planmark.openBytes(new Uint8Array(x), f.split('/').pop(), { path: f }), [bytes, third]);
        await p.wait(500);
        const was = fs.readFileSync(third);
        await p.click(ok);
        await p.until(() => p.sigs(0));
        await p.result(what);
        p.check(was.equals(fs.readFileSync(third)), 'the one just opened isn\'t signed');
        await p.context().close();

        // The same PDF opened again (from Finder) while it's being signed: its bytes are the old ones.
        p = await start(`${what}, opened again meanwhile`);
        await p[ask]();
        p.arm = true;
        await p.click(ok);
        await p.until(() => p.held);
        const old = [...fs.readFileSync(p.files[0])];
        const opened = p.evaluate(([x, f]) => window.planmark.openBytes(new Uint8Array(x), f.split('/').pop(), { path: f }).then(() => true), [old, p.files[0]]);
        p.go();
        await p.until(() => p.sigs(0));
        await opened; await p.wait(1200);
        const front = await p.st((s) => [s.fileName, s.sigs.length, s.items.some((i) => i.id === 'newA')]);
        p.check(/-1\.pdf/.test(front[0]) && front[1] === 1 && front[2], 'the signed one is what\'s open', front);
        await p.evaluate((it) => window.planmark.addItemForTest(it), box('later', 0, 600, 200));
        await p.evaluate(() => window.planmark.save()); await p.wait(300);
        const after = await p.saved(0);
        p.check(await p.sigs(0) === 1 && ['newA', 'later'].every((id) => after.some((i) => i.id === id)), 'a save after that keeps the signature and every markup', shape(after).map((x) => x.split('|')[0]).join());
        await p.context().close();

        // A coworker saves the file while it's being signed: asked, never just written over.
        p = await start(`${what}, a coworker saves meanwhile`);
        const slow = ask === 'box' ? 'signRaw' : 'tsa';
        let n = 0;
        p.coworker = (m) => m.cmd === slow && !n++;
        await p[ask]();
        await p.click(ok);
        await p.waitForSelector('#conflictDlg[open]').then(() => p.check(true, 'it asks'), () => p.check(false, 'it asks'));
        if (await p.$('#conflictDlg[open]')) await p.click('#conflictDlg button[value=cancel]');
        await p.wait(1200);
        const theirs = () => fs.readFileSync(p.files[0]).toString('latin1').endsWith('% a coworker\'s newer version');
        p.check(theirs() && await p.sigs(0) === 0, 'Cancel leaves their version as it is');
        p.check(await p.st((s) => s.dirty && s.items.some((i) => i.id === 'newA')), 'and yours is still open, with its unsaved change');
        // The same, right at the moment it's written.
        n = 0;
        p.coworker = (m) => m.cmd === 'save' && !n++;
        fs.utimesSync(p.files[0], 1.7e9, 1.7e9);
        await p.st((s, f) => { s.fileStamp = f; }, { mtime: 1.7e12, size: fs.statSync(p.files[0]).size }).catch(() => {});
        await p[ask]();
        await p.click(ok);
        await p.until(() => n || p.said.some((x) => /changed on disk/.test(x)));
        await p.wait(1200);
        p.check(theirs() && await p.sigs(0) === 0 && p.said.some((x) => /changed on disk just now/.test(x)), 'nor is it written over at the last moment, and that\'s said', p.said.at(-1));
        // Overwrite, when asked for, signs it.
        p.coworker = null;
        await p[ask]();
        await p.click(ok);
        await p.click('#conflictDlg button[value=overwrite]');
        await p.until(() => p.sigs(0));
        await p.result(what);
        await p.context().close();

        // And while the signed file is being written, after the first look at theirs.
        p = await start(`${what}, a coworker saves while it's written`);
        await p[ask]();
        const landed = landsWhileWritten(p.files[0]);
        await p.click(ok);
        const mid = await landed;
        await p.until(() => p.said.some((x) => /changed on disk/.test(x)) || !mid.kept());
        p.check(mid.reached, 'the signed file was being written when theirs came in');
        p.check(mid.kept() && await p.sigs(0) === 0, 'a version that lands while the signed one is written is kept');
        p.check(p.said.some((x) => /changed on disk just now/.test(x)), 'and that\'s said', p.said.at(-1));
        p.check(!fs.existsSync(`${p.files[0]}.planmark-saving`) && await p.st((s) => s.dirty && s.items.some((i) => i.id === 'newA')), 'nothing is left behind, and yours is still open');
        await p.context().close();

        // Cancelled when the file has changed: nothing is written, nothing stays locked.
        p = await start(`${what}, cancelled`);
        fs.appendFileSync(p.files[0], '\n% changed');
        const disk = fs.readFileSync(p.files[0]);
        await p[ask]();
        await p.click(ok);
        await p.click('#conflictDlg button[value=cancel]'); await p.wait(400);
        p.check(disk.equals(fs.readFileSync(p.files[0])) && await p.st((s) => s.dirty), 'nothing is written, and the change is still there');
        await p.side(2);
        p.check(/-2\.pdf/.test(await p.st((s) => s.fileName)), 'the tabs can be changed again');
        await p.context().close();
        return;
      }
      // Every open PDF, one after another: each in its own file.
      const p = await start('sign all open');
      await p.box();
      await p.selectOption('#sgScope', 'tabs');
      p.arm = true;
      await p.click('#sgOk');
      await p.until(() => p.held);
      await p.evaluate(() => { const t = document.querySelector('#ptabs2 .tab.active'); for (const e of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) t.dispatchEvent(new MouseEvent(e, { bubbles: true, button: 0 })); }); // (the busy box is over it: as a menu or shortcut would)
      await p.wait(300);
      p.go();
      await p.until(() => p.said.some((x) => /^Sealed and signed/.test(x)));
      await p.result('all', 1);
      const bb = await p.saved(1);
      p.check(await p.sigs(1) === 1 && bb.some((i) => i.id === 'newB') && bb.some((i) => i.text === 'Note in B') && !bb.some((i) => i.id === 'newA'), 'the other is signed in its own file', shape(bb).map((x) => x.split('|')[0]).join());
      p.check(/signed 2 of 2/.test(p.said.at(-1)), 'both are said to be signed', p.said.at(-1));
      await p.context().close();
    }])),

    // Signing a drawing set: the set the window named, and each file's signed version afterwards.
    ...Object.fromEntries(['with a bad file', 'another set opened meanwhile', 'this PDF only, another set opened meanwhile', 'time stamp, another set opened meanwhile', 'another set still loading', 'another set opened before the window came up', 'a recovery copy made meanwhile', 'another PDF saved just before', 'its set changed and opened again', 'a Bluebeam set, just opened', 'a file opened again meanwhile', 'another PDF opened meanwhile'].map((what) => [`sign a set (${what})`, async () => {
      const paid = (word) => { const c = copyOf(word); c.items[0].payItem = '101'; return c; };
      const p = await app(`set, ${what}`, [paid('A'), copyOf('B')]);
      const dir = fs.mkdtempSync(path.join(root, 'set-'));
      const file = async (n, word) => { const f = path.join(dir, `${n}.pdf`); fs.writeFileSync(f, word ? Buffer.from(await p.evaluate(makePdf, paid(word))) : 'not a PDF'); return f; };
      // (the second file's sheet is its second page: it opens at the first, which isn't in the set)
      const setOf = (name, files, nos) => {
        const f = path.join(dir, `${name}.planmarkset`);
        fs.writeFileSync(f, JSON.stringify({ planmarkSet: 1, name, payItems: nos.map((no) => ({ no, desc: `Item ${no}`, unit: 'EA', price: 1 })), sheets: files.map((q, i) => ({ id: `${name}${i}`, number: `C-${i + 1}`, title: '', versions: [{ id: `v${name}${i}`, file: path.relative(dir, q), page: i, rev: '0' }] })) }));
        return f;
      };
      const [early, copying, saving] = ['before the window', 'recovery copy', 'saved just before'].map((x) => what.includes(x));
      const second = await file('second', what === 'with a bad file' ? '' : 'C');
      const third = await file('third', 'D');
      const [setA, setB] = [setOf('Bridge', [p.files[0], second], ['101', '102']), setOf('Culvert', [third, second], ['101', '900'])];
      const openHost = (f) => p.evaluate(async (q) => { const r = await (await fetch('/__host', { method: 'POST', body: JSON.stringify({ cmd: 'fileToken', path: q }) })).json(); await window.planmarkHost.open(r.result); }, f);
      const saves = []; let again;
      let go; const gate = new Promise((ok) => { go = ok; });
      let bex; const tokens = new Set();
      if (/Bluebeam set/.test(what)) {
        bex = path.join(dir, 'Bridge.bex');
        fs.writeFileSync(bex, await p.evaluate(async ([f, q]) => {
          const S = await import('/src/sets.js');
          return S.serializeBex(S.parseSet(f), { setPath: q, bexPath: q });
        }, [fs.readFileSync(setA, 'utf8'), bex]));
        // Writing the sheet tags a Bluebeam set puts in its PDFs: the file read before it's signed, written after.
        await p.route('**/__file/*', async (route) => {
          const res = await route.fetch();
          if (p.slow && !p.slowed && (await res.body()).equals(p.slow)) { p.slowed = true; await gate; }
          await route.fulfill({ response: res });
        });
      }
      await p.route('**/__host', async (route) => {
        const m = route.request().postDataJSON();
        if (early && m.cmd === 'idList' && p.arm) { p.loading = true; await gate; }
        if (copying && m.cmd === 'recoverySave' && m.meta.name === 'third.pdf' && p.arm) p.copy = Buffer.from(m.data, 'base64');
        if (saving && m.cmd === 'fileInfo' && m.path === p.files[0] && p.arm && !p.loading) { p.loading = true; await gate; }
        if (what === 'another set still loading' && m.cmd === 'fileToken' && m.path === setB) { p.loading = true; await gate; }
        if (m.cmd === 'save' && what === 'its set changed and opened again' && !saves.length) {
          const j = JSON.parse(fs.readFileSync(setA, 'utf8'));
          j.payItems = [{ no: '101', unit: 'EA', price: 1 }, { no: '950', unit: 'EA', price: 1 }];
          fs.writeFileSync(setA, JSON.stringify(j));
          openHost(setA); await p.wait(600);
        }
        if (m.cmd === 'save') {
          saves.push(path.basename(m.path || 'none'));
          if (what === 'a file opened again meanwhile' && m.path === second && !again) {
            again = p.evaluate(([x, f]) => window.planmark.openBytes(new Uint8Array(x), 'second.pdf', { path: f }).then(() => true), [[...fs.readFileSync(second)], second]);
            await p.wait(200);
          }
        }
        await route.continue();
      });
      await p.evaluate(async () => {
        const dev = async (m) => (await (await fetch('/__host', { method: 'POST', body: JSON.stringify(m) })).json()).result;
        if (!(await dev({ cmd: 'idList' })).length) await dev({ cmd: 'idCreate', name: 'Test Engineer' });
        localStorage.setItem('planmark.signLast', JSON.stringify({ tsa: 'none' }));
        localStorage.setItem('planmark.recoveryPause', '0');
      });
      if (copying) { // (a PDF of the other set, with a change not saved yet)
        await openHost(third); await p.wait(600);
        await p.evaluate((it) => window.planmark.addItemForTest(it), box('later', 0, 600, 200));
      }
      if (bex) p.slow = fs.readFileSync(second);
      await openHost(bex || setA); await p.wait(bex ? 1200 : 500);
      if (bex) p.check(p.slowed, 'its tags are being worked out');
      await p.side(1);
      if (what === 'another set still loading') { p.evaluate((t) => window.planmarkHost.open({ path: t, name: 'Culvert' }), setB); await p.wait(400); p.check(p.loading, 'the other set is being read'); }
      // Bluebeam's Pay Item list in a saved file.
      const choices = (f) => p.evaluate(async (b) => {
        const { PDFDocument, PDFName } = await import('/vendor/pdf-lib.esm.min.js');
        const d = await PDFDocument.load(new Uint8Array(b)); const N = PDFName.of;
        for (const e of d.catalog.lookup(N('BSIAnnotColumns'))?.asArray() || []) { const c = d.context.lookup(e); if (c.lookup(N('Name')).decodeText() === 'Pay Item') return c.lookup(N('Items')).asArray().map((o) => o.decodeText()).join(); }
        return 'none';
      }, [...(Buffer.isBuffer(f) ? f : fs.readFileSync(f))]);
      const setShown = () => p.evaluate(() => document.querySelector('[data-lpanel="sets"]')?.innerText || document.body.innerText).then((t) => (/Culvert/.test(t) ? 'Culvert' : /Bridge/.test(t) ? 'Bridge' : ''));
      const alone = /this PDF only/.test(what);
      if (/^time stamp/.test(what) || alone) {
        if (alone) {
          await p.cmd('sign');
          const [x, y] = [await p.at(100, 200), await p.at(260, 140)];
          await p.mouse.move(x.x, x.y); await p.mouse.down(); await p.mouse.move(y.x, y.y, { steps: 5 }); await p.mouse.up();
          await p.waitForSelector('#signDlg[open]');
          await p.selectOption('#sgTsa', 'none');
        } else {
          await p.cmd('signatures');
          await p.evaluate(() => document.querySelector('#btnDocTs').click());
          await p.waitForSelector('#docTsDlg[open]');
          await p.selectOption('#dtTsa', 'custom');
          await p.fill('#dtTsaUrl', 'http://tsa.test');
        }
        openHost(setB); await p.wait(700);
        await p.click(alone ? '#sgOk' : '#docTsDlg button[value=ok]');
        for (let i = 0; i < 100 && !saves.length; i++) await p.wait(100);
        await p.wait(1500);
        p.check(await choices(p.files[0]) === '101,102', 'the file keeps its own set\'s pay items to pick from', await choices(p.files[0]));
        p.check(await setShown() === 'Culvert', 'the other set is open', await setShown());
        await p.context().close();
        return;
      }
      if (saving) { // (its save asks about the file while another set is opened)
        await p.evaluate((it) => window.planmark.addItemForTest(it), box('later', 0, 600, 200));
        p.arm = true;
        const done = p.evaluate(() => window.planmark.save());
        for (let i = 0; i < 50 && !p.loading; i++) await p.wait(100);
        await openHost(setB); await p.wait(400);
        go();
        p.check(await done === true && await choices(p.files[0]) === '101,102', 'the PDF saved has the pay items of the set open when it was saved', await choices(p.files[0]));
        await p.context().close();
        return;
      }
      if (copying) { await p.evaluate((f) => window.planmark.openBytes(new Uint8Array(1), 'x.pdf', { path: f }), p.files[0]); await p.wait(400); }
      p.arm = early;
      await p.cmd('sign');
      const [x, y] = [await p.at(100, 200), await p.at(260, 140)];
      await p.mouse.move(x.x, x.y); await p.mouse.down(); await p.mouse.move(y.x, y.y, { steps: 5 }); await p.mouse.up();
      if (early) { // (as when it first asks for a password)
        for (let i = 0; i < 50 && !p.loading; i++) await p.wait(100);
        await openHost(setB); await p.wait(400);
        go();
      }
      await p.waitForSelector('#signDlg[open]');
      if (copying) {
        await openHost(setB); await p.wait(300);
        p.arm = true;
        await p.evaluate(() => localStorage.setItem('planmark.recoveryPause', '500'));
        for (let i = 0; i < 150 && !p.copy; i++) await p.wait(100);
        p.check(!!p.copy && await choices(p.copy) === '101,900', 'the other PDF\'s recovery copy has its own set\'s pay items', p.copy && await choices(p.copy));
        await p.click('#signDlg button[value=cancel]');
        await p.context().close();
        return;
      }
      await p.selectOption('#sgTsa', 'none');
      const tabs = what === 'another PDF opened meanwhile';
      await p.selectOption('#sgScope', tabs ? 'tabs' : 'set');
      if (what === 'another set still loading') { go(); await p.wait(700); } else if (/another set/.test(what) && !early) { openHost(setB); await p.wait(700); }
      if (tabs) { await openHost(second); await p.wait(500); }
      await p.click('#sgOk');
      for (let i = 0; i < 200 && !p.said.some((t) => /^Sealed and signed/.test(t)); i++) await p.wait(100);
      const asked = p.said.find((t) => /^Seal and sign/.test(t)) || '';
      const want = tabs ? p.files.map((f) => path.basename(f)) : early ? ['third.pdf', 'second.pdf'] : what === 'with a bad file' ? [path.basename(p.files[0])] : [path.basename(p.files[0]), 'second.pdf'];
      p.check(saves.join() === want.join(), 'only the files the window offered are written', saves);
      p.check(tabs ? want.every((f) => asked.includes(f)) && !asked.includes('second.pdf') : asked.includes(early ? '“Culvert”' : '“Bridge”') && asked.includes('second.pdf'), 'the question before it says which files', asked.replace(/\n+/g, ' / '));
      p.check(p.said.at(-1).includes(`signed ${want.length} of 2`) && (what !== 'with a bad file' || /bad|second\.pdf/.test(p.said.at(-1))), 'and what was done is said', p.said.at(-1).replace(/\n+/g, ' / '));
      if (bex) {
        go(); await p.wait(1500);
        const n = await p.evaluate(async (b) => (await (await import('/src/sign.js')).readSignatures(new Uint8Array(b))).filter((g) => g.signed).length, [...fs.readFileSync(second)]);
        p.check(n === 1, 'the signed file isn\'t written over with the tags', n);
      }
      if (!tabs) for (const f of saves.map((n) => (n === 'second.pdf' ? second : n === 'third.pdf' ? third : p.files[0]))) p.check(await choices(f) === (early ? '101,900' : '101,102'), `${path.basename(f)} keeps its own set's pay items to pick from`, await choices(f));
      if (/another set/.test(what)) { await p.wait(800); p.check(await setShown() === 'Culvert', 'the other set is open', await setShown()); }
      if (again) {
        await again; await p.wait(1200);
        await p.evaluate((f) => window.planmark.openBytes(new Uint8Array(1), 'second.pdf', { path: f }), second); // (open already: comes to the front)
        const front = await p.st((s) => [s.fileName, s.sigs.length]);
        p.check(front.join() === 'second.pdf,1', 'the file opened again shows its signature', front);
        await p.evaluate((it) => window.planmark.addItemForTest(it), box('later', 0, 600, 200));
        await p.evaluate(() => window.planmark.save()); await p.wait(300);
        const n = await p.evaluate(async (b) => (await (await import('/src/sign.js')).readSignatures(new Uint8Array(b))).filter((g) => g.signed).length, [...fs.readFileSync(second)]);
        p.check(n === 1, 'and a save after that keeps it', n);
      }
      await p.context().close();
    }])),

    async 'sizes'() {
      const small = { sheets: [[1224, 792]], items: [] };
      const large = { sheets: [[2448, 1584]], items: [] };
      const tall = { sheets: [[612, 792]], items: [] };
      for (const [what, docs] of [['a half-size sheet', [small, large]], ['a tall sheet', [tall, small]], ['a turned sheet', [small, { sheets: [[1224, 792, 90]], items: [] }]]]) {
        for (const sync of [true, false]) {
          const p = await app(`${what}, sync ${sync ? 'on' : 'off'}`, docs, { sync });
          for (const k of [1, 2]) {
            await p.side(k);
            for (const c of ['splitStack', 'splitSide', 'fitPage']) {
              await p.cmd(c, 500);
              const s = await p.sides();
              const alone = !sync && c === 'fitPage';
              p.check(alone ? s[k - 1].whole : s[0].whole && s[1].whole, `${c} from side ${k}: whole sheets`, s);
            }
            // The window made smaller and bigger again: still whole, and still one zoom with Sync on.
            await p.setViewportSize({ width: 1200, height: 800 }); await p.wait(400);
            let s = await p.sides();
            p.check(s[k - 1].whole && (!sync || s[2 - k].whole), `a smaller window, side ${k} in use`, s);
            await p.setViewportSize({ width: 1500, height: 900 }); await p.wait(400);
            s = await p.sides();
            const z = await p.st((x) => x.zoom);
            await p.side(3 - k);
            const z2 = await p.st((x) => x.zoom);
            p.check(s[k - 1].whole && (!sync || (s[2 - k].whole && near(z, z2, 1e-3))), `and bigger again${sync ? ', one zoom' : ''}`, [z, z2]);
          }
          await p.context().close();
        }
      }
    },

    async 'synced place'() {
      const w = 792, h = 612;
      const mark = (n) => [...Array(n).keys()].map((i) => box(`p${i + 1}`, i, 500, 400));
      const plain = { sheets: Array(4).fill([w, h]), items: mark(4) };
      const others = {
        'other heights': { sheets: [[w, 1000], [w, 300], [w, 700], [w, h]], items: [...mark(1), box('p2', 1, 500, 200), ...mark(4).slice(2)] },
        'turned 90': { sheets: Array(4).fill([w, h, 90]), items: mark(4) },
        'turned 180': { sheets: Array(4).fill([w, h, 180]), items: mark(4) },
        'turned 270': { sheets: Array(4).fill([w, h, 270]), items: mark(4) },
        'twice the size': { sheets: Array(4).fill([w * 2, h * 2]), items: mark(4).map((i) => ({ ...i, rect: i.rect.map((n) => n * 2) })) },
        'fewer sheets': { sheets: Array(2).fill([w, h]), items: mark(2) },
      };
      for (const [what, other] of Object.entries(others)) for (const view of ['continuous', 'single']) {
        const p = await app(`${what}, ${view}`, [plain, other], { view, sync: true });
        // (continuous view: the middle of the view on a markup; the zoom big enough that every spot can be reached)
        const go = async (n) => {
          await p.evaluate((i) => { const s = window.planmark.state; document.querySelector('#pgNum').value = i; document.querySelector('#pgNum').dispatchEvent(new Event('change', { bubbles: true })); void s; }, n);
          await p.wait(200);
          await p.st((s, id) => { const v = document.querySelector('#viewer'); const g = v.querySelector(`[data-id="${id}"]`).getBoundingClientRect(); const r = v.getBoundingClientRect(); v.scrollLeft += g.left + g.width / 2 - r.left - v.clientWidth / 2; v.scrollTop += g.top + g.height / 2 - r.top - v.clientHeight / 2; }, `p${n}`);
          await p.wait(350);
        };
        for (let i = 0; i < 12; i++) await p.cmd('zoomIn', 40);
        const many = other.sheets.length;
        for (const n of [2, 3, 1]) {
          await go(n);
          const s = await p.sides(`p${n}`);
          if (what === 'other heights' && n === 2) { p.check(s[1]?.sheet === 2, 'sheet 2 on both sides', s); continue; } // (its mark is elsewhere on that short sheet)
          if (n > many) { p.check(s[0].sheet === n && s[1].sheet === 2, 'a sheet it doesn\'t have: it stays where it was', s); continue; }
          p.check(s[0].sheet === n && s[1].sheet === n && s[1].off && s[1].off.every((x, i) => near(x, s[0].off[i], 3)), `sheet ${n}: the same spot in the middle on both sides`, s);
        }
        if (what === 'turned 90') {
          const place = () => p.evaluate(() => ['#viewer', '#viewer2'].map((q) => { const v = document.querySelector(q); return [v.scrollLeft, v.scrollTop].join(); }).join(' '));
          const was = await place(); await p.wait(500);
          p.check(await place() === was, 'and neither side drifts afterwards', was);
        }
        await p.context().close();
      }
    },

    async 'unfinished work'() {
      const p = await app('unfinished work', [copyOf('A', '1:100'), copyOf('B', '1:50')]);
      const flips = [['splitStack', 'side by side to top and bottom'], ['splitSide', 'and back'], ['unsplit', 'one view'], ['splitStack', 'split again']];
      const flip = (i) => p.cmd(flips[i % 4][0], 500);
      let n = 0;
      for (const [tool, type] of [['polylength', 'polylength'], ['area', 'area'], ['polyline', 'polyline']]) {
        const had = await p.st((s) => s.items.length);
        await p.cmd(`tool:${tool}`);
        const pts = [[120, 120], [300, 120], [300, 220], [180, 260]];
        for (const [i, q] of pts.entries()) { await p.tap(...q); if (i < 3) await flip(n++); }
        p.check(await p.st((s) => s.draft?.pts?.length >= 4), `${tool}: every point clicked is still there after changing the split`, await p.st((s) => s.draft?.pts));
        await p.key('Enter');
        const it = await p.st((s) => s.items[s.items.length - 1]);
        p.check(await p.st((s) => s.items.length) === had + 1 && it.type === type && pts.every((q, i) => near(it.pts[i][0], q[0], 3) && near(it.pts[i][1], q[1], 3)), `${tool}: finished with those points`, it.pts?.map((q) => q.map(Math.round)));
        await p.cmd('undo');
        p.check(await p.st((s) => s.items.length) === had, `${tool}: one Undo takes it away`);
        await flip(n++);
      }
      await p.cmd('splitSide', 400);
      // A calibration (two clicks) and an offset, half done.
      await p.cmd('tool:select');
      await p.evaluate(() => localStorage.setItem('planmark.cad.offset', '"1\\""'));
      await p.cmd('tool:act:modify:cadoffset');
      await p.click('#cadDlg button[value=ok]'); await p.wait();
      await p.tap(172, 500);
      p.check(await p.st((s) => s.mod?.step) !== 'pick', 'Offset: the markup is picked');
      await flip(0);
      p.check(await p.st((s) => s.mod?.cmd) === 'offset' && /^Offset/.test(await p.innerText('#hint')), 'Offset is still under way after changing the split', await p.innerText('#hint'));
      const had = await p.st((s) => s.items.length);
      await p.tap(172, 540);
      p.check(await p.st((s) => s.items.length) === had + 1, 'and the click on a side makes the copy');
      await p.key('Escape'); await p.cmd('undo');
      await p.cmd('tool:act:modify:cadtrim'); await flip(1);
      p.check(await p.st((s) => s.mod?.cmd) === 'trim', 'Trim is still under way too');
      await p.key('Escape');
      // A count, dot by dot.
      await p.cmd('tool:count');
      await p.tap(150, 200); await flip(0); await p.tap(200, 200); await flip(2); await p.tap(250, 200); await p.key('Escape');
      const counts = await p.st((s) => s.items.filter((i) => i.type === 'count').map((i) => i.name || 'Count'));
      p.check(counts.length === 3 && new Set(counts).size === 1, 'counting goes on under the same name', counts);
      await p.context().close();
    },

    async 'typing'() {
      const p = await app('typing', [copyOf('A'), copyOf('B')]);
      const q = await p.at(480, 332);
      await p.mouse.dblclick(q.x, q.y); await p.wait(400);
      await p.keyboard.press('Control+a'); await p.keyboard.type('Ø 8" < 6 & “same”');
      await p.click('#splitGrp [data-split=stack]'); await p.wait(500);
      const text = () => p.st((s) => s.items.find((i) => i.id === 'note').text);
      p.check(await text() === 'Ø 8" < 6 & “same”', 'the words being typed go in, letter for letter', await text());
      await p.cmd('undo');
      p.check(await text() === 'Note in A', 'as one step to undo', await text());
      await p.side(2);
      p.check(await text() === 'Note in B', 'the copy keeps its own', await text());
      await p.context().close();
    },

    async 'paste to the other PDF'() {
      const p = await app('paste', [copyOf('A'), copyOf('B')]);
      await p.st((s) => { s.sel = { id: 'm1' }; window.planmark.renderAll(); });
      await p.evaluate(() => window.planmarkHost.command('copyBase')); await p.wait();
      if (!await p.st((s) => s.mod?.cmd === 'copybase')) { p.check(false, 'Copy with Base Point starts', await p.st((s) => s.mod?.cmd)); }
      await p.tap(100, 300);
      await p.key('Control+v');
      p.check(await p.st((s) => s.mod?.cmd) === 'pastebase', 'the paste waits for a click');
      await p.cmd('splitStack', 500);
      p.check(await p.st((s) => s.mod?.cmd) === 'pastebase', 'also after changing the split');
      await p.side(2);
      const had = await p.st((s) => s.items.length);
      await p.tap(200, 420);
      const it = await p.st((s) => s.items[s.items.length - 1]);
      p.check(await p.st((s) => s.items.length) === had + 1 && near(it.rect[0], 200, 3) && near(it.rect[1], 420, 3) && it.id !== 'm1', 'and lands where it\'s clicked in the other PDF', it.rect);
      await p.context().close();
    },

    // Work in both, the split changed all the while; undo and redo each; save both and read them back.
    async 'both saved and read back'() {
      const p = await app('read back', [copyOf('A', '1:100'), { ...copyOf('B', '1:50'), sheets: [[1224, 792], [792, 612, 90], [612, 792]] }], { sync: true });
      const add = (it) => p.evaluate((x) => window.planmark.addItemForTest(x), it);
      const want = {};
      // (splitting puts the PDF being worked in on the left, so a PDF is asked for by its name)
      const pdf = async (k) => { await p.click(`#panes .tab:has-text("-${k}.pdf")`); await p.wait(350); };
      for (const [round, c] of ['splitStack', 'splitSide', 'splitStack', 'unsplit', 'splitSide'].entries()) {
        await p.cmd(c, 400);
        for (const k of c === 'unsplit' ? [] : [1, 2]) {
          await pdf(k);
          await add(box(`own${k}-${round}`, (round + k) % 2, 50 * round + 40, 60 * k));
          await add(box(`gone${k}-${round}`, 0, 10, 10));
          await p.cmd('undo');
        }
      }
      for (const k of [1, 2]) {
        await pdf(k);
        const before = await p.ids();
        await p.cmd('undo'); await p.cmd('undo'); const less = await p.ids();
        await p.cmd('redo'); await p.cmd('redo');
        const now = await p.ids();
        p.check(now === before && less !== before && !now.includes(`own${3 - k}`), `PDF ${k}: Undo and Redo go through its own changes only`, now);
      }
      const len = {};
      for (const k of [1, 2]) {
        await pdf(k);
        want[k] = shape(await p.st((s) => s.items));
        len[k] = JSON.parse(await p.mcp('list_markups', { points: false })).markups.find((m) => m.id === 'len');
        p.check(await p.evaluate(() => window.planmark.save()) === true, `PDF ${k} saves`);
      }
      const val = (m) => JSON.stringify(m.measurement ?? m.value ?? m.length ?? m);
      p.check(val(len[1]) !== val(len[2]), 'the same line measures by its own PDF\'s scale', `${val(len[1])} / ${val(len[2])}`);
      for (const k of [1, 2]) {
        const got = shape(await p.saved(k - 1));
        const diff = [...got.filter((x) => !want[k].includes(x)), ...want[k].filter((x) => !got.includes(x))];
        p.check(!diff.length && got.length > 6, `PDF ${k} read back: the same markups, sheets, places, words and scale`, diff.length ? diff : `${got.length} markups`);
      }
      // Opened again in PlanMark: the measurements read the same.
      const bytes = [0, 1].map((i) => [...fs.readFileSync(p.files[i])]);
      for (const k of [1, 2]) {
        await p.evaluate((x) => window.planmark.openBytes(new Uint8Array(x), 'again.pdf', null), bytes[k - 1]); await p.wait(500);
        const again = JSON.parse(await p.mcp('list_markups', { points: false })).markups.find((m) => m.id === 'len');
        p.check(val(again) === val(len[k]), `PDF ${k} opened again: the measurement reads the same`, val(again));
      }
      await p.context().close();
    },
  };

  try {
    const only = process.argv[2];
    const todo = Object.entries(parts).filter(([k]) => !only || k.includes(only));
    // (a few at a time: each has a window of its own)
    await Promise.all([0, 1, 2, 3].map(async () => {
      while (todo.length) {
        const [k, run] = todo.shift();
        try { await run(); } catch (e) { say.push(`FAIL ${k}: stopped (${e.message.split('\n')[0]}) ${(e.stack.match(/ui-split-safe\.js:\d+/) || [])[0]}`); failed++; }
      }
    }));
  } finally {
    await b.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
  console.log(say.sort((x, y) => x.slice(5).localeCompare(y.slice(5), 'en', { numeric: true })).join('\n'));
  console.log(failed ? `${failed} failed` : 'all ok');
  process.exit(failed ? 1 : 0);
})();
