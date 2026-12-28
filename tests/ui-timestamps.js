// Time stamps and PAdES, clicked through in the real app (main.js isn't covered by tests/index.html):
// sign (PAdES, with a contact) with a time stamp from a server, see it in the Signatures panel, add a
// document time stamp, then sign again invisibly.
// The app host is stood in for here (signing and time stamps go to serve.py, whose address
// http://tsa.test is a made-up time stamp authority), and the saved files are kept in the page.
// Run with `python3 serve.py` going, then: node tests/ui-timestamps.js
// (needs Playwright: NODE_PATH=$(npm root -g) if it's installed globally). Exits 1 on a failure.
const { chromium } = require('playwright');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
const PDF = path.join(__dirname, '..', 'samples', 'sample-plan.pdf');
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  const alerts = [];
  p.on('dialog', async (d) => { alerts.push(d.message()); await d.accept(); });
  await p.addInitScript(() => {
    localStorage.setItem('planmark.styleBar', JSON.stringify('top'));
    window.__saves = [];
    const dev = async (m) => { const r = await (await fetch('/__host', { method: 'POST', body: JSON.stringify(m) })).json(); if (r.error) throw new Error(r.error); return r.result; };
    window.planmarkWinHost = {
      postMessage: async (m) => {
        if (['idList', 'idCreate', 'sign', 'verifySig', 'tsa', 'certTrust', 'idCerts', 'signRaw'].includes(m.cmd)) return dev(m);
        if (m.cmd === 'save') { window.__saves.push(m.data); return { name: m.name, path: '/tmp/signed.pdf' }; }
        return undefined;
      },
    };
  });
  await p.goto(URL);
  await p.setInputFiles('#fileInput', PDF);
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]');
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(500); }
  // A digital ID to sign with.
  await p.evaluate(async () => { const ids = await window.planmarkWinHost.postMessage({ cmd: 'idList' }); if (!ids.length) await window.planmarkWinHost.postMessage({ cmd: 'idCreate', name: 'Test Engineer' }); });

  // Sign, with a time stamp.
  await p.evaluate(() => window.planmarkHost.command('sign'));
  const box = await p.locator('#viewer').boundingBox();
  await p.mouse.move(box.x + 400, box.y + 300); await p.mouse.down();
  await p.mouse.move(box.x + 600, box.y + 360, { steps: 5 }); await p.mouse.up();
  await p.waitForSelector('#signDlg[open]');
  const opts = await p.$$eval('#sgTsa option', (o) => o.map((x) => x.textContent));
  check(opts[0].startsWith('None') && opts[1] === 'DigiCert' && opts.at(-1) === 'Other server…', 'the time stamp menu', opts.join(', '));
  check(await p.$eval('#sgTsa', (s) => s.value) === 'digicert', 'DigiCert is picked to begin with');
  await p.selectOption('#sgTsa', 'custom');
  check(await p.isVisible('#sgTsaUrl'), 'Other server shows the address box');
  await p.fill('#sgTsaUrl', 'http://tsa.test');
  check(await p.$eval('#sgFormat', (s) => s.value) === 'pades', 'PAdES is the format to begin with');
  check(await p.isVisible('#sgInvisible') && !(await p.isChecked('#sgInvisible')), 'invisible is offered, and off');
  await p.fill('#sgContact', '555-0100');
  await p.click('#sgOk');
  await p.waitForFunction(() => window.__saves.length === 1, null, { timeout: 30000 });
  const r1 = await p.evaluate(async () => {
    const S = await import('/src/sign.js'); const T = await import('/src/tsa.js');
    const bytes = Uint8Array.from(atob(window.__saves[0]), (c) => c.charCodeAt(0));
    const [g] = await S.readSignatures(bytes);
    const ts = await T.signatureTimestamp(g.cms);
    return { signed: g.signed, ts: ts && { ok: ts.ok, tsa: ts.tsa }, sub: g.subFilter, contact: g.contact };
  });
  check(r1.sub === 'ETSI.CAdES.detached' && r1.contact === '555-0100', 'saved as PAdES, with the contact', JSON.stringify(r1));
  check(r1.signed && r1.ts?.ok && r1.ts.tsa === 'PlanMark Test TSA', 'the saved signature carries a time stamp that checks out', JSON.stringify(r1));
  check(!alerts.some((a) => /Couldn't/.test(a)), 'no errors', alerts.join(' | '));
  await p.waitForTimeout(2500);
  // The Signatures panel.
  await p.evaluate(() => window.planmarkHost.command('signatures')).catch(() => {});
  await p.waitForTimeout(500);
  const meta = await p.$eval('#sgList', (l) => l.textContent);
  check(/time stamp from PlanMark Test TSA/.test(meta), 'the panel says when, from the time stamp', meta.replace(/\s+/g, ' ').slice(0, 200));
  check(await p.evaluate(() => localStorage.getItem('planmark.tsaCustomUrl')) === '"http://tsa.test"', 'the other server is remembered');

  // A document time stamp.
  await p.click('#btnDocTs');
  await p.waitForSelector('#docTsDlg[open]');
  check(await p.$eval('#dtTsa', (s) => s.value) === 'custom' && await p.$eval('#dtTsaUrl', (s) => s.value) === 'http://tsa.test', 'it starts with the server used for signing');
  await p.click('#docTsDlg button[value=ok]');
  await p.waitForFunction(() => window.__saves.length === 2, null, { timeout: 30000 });
  await p.waitForTimeout(2500);
  const r2 = await p.evaluate(async () => {
    const S = await import('/src/sign.js'); const T = await import('/src/tsa.js');
    const bytes = Uint8Array.from(atob(window.__saves[1]), (c) => c.charCodeAt(0));
    const all = await S.readSignatures(bytes);
    const d = all.find((g) => g.docTimestamp);
    return { n: all.length, ok: d && (await T.documentTimestamp(d.cms, d.signedBytes)).ok, covers: d?.coversWhole };
  });
  check(r2.n === 2 && r2.ok && r2.covers, 'the saved file has the signature and a document time stamp over all of it', JSON.stringify(r2));
  const panel = await p.$eval('#sgList', (l) => l.textContent.replace(/\s+/g, ' '));
  check(/Document time stamp/.test(panel) && /By PlanMark Test TSA/.test(panel), 'the panel lists the document time stamp', panel.slice(0, 300));
  check(/Valid: the document is unchanged since it was time stamped/.test(panel), 'and shows it valid (the test authority is trusted by the dev host)');

  // Sign again, invisibly (the box drawn isn't used).
  await p.evaluate(() => window.planmarkHost.command('sign'));
  await p.mouse.move(box.x + 100, box.y + 300); await p.mouse.down();
  await p.mouse.move(box.x + 250, box.y + 360, { steps: 5 }); await p.mouse.up();
  await p.waitForSelector('#signDlg[open]');
  check(await p.$eval('#sgContact', (s) => s.value) === '555-0100', 'the contact is remembered');
  await p.check('#sgInvisible');
  check(!(await p.isVisible('#sgPreview')) && !(await p.isVisible('#sgShowName')), 'invisible hides the look settings');
  await p.selectOption('#sgTsa', 'none');
  await p.click('#sgOk');
  await p.waitForFunction(() => window.__saves.length === 3, null, { timeout: 30000 });
  await p.waitForTimeout(2500);
  const r3 = await p.evaluate(async () => {
    const S = await import('/src/sign.js');
    const all = await S.readSignatures(Uint8Array.from(atob(window.__saves[2]), (c) => c.charCodeAt(0)));
    return all.map((g) => [g.name, g.rect.join(' ')]);
  });
  check(r3.length === 3 && r3[2][1] === '0 0 0 0', 'a third, invisible signature', JSON.stringify(r3));
  const panel3 = await p.$eval('#sgList', (l) => l.textContent.replace(/\s+/g, ' '));
  check(/Not shown on the page/.test(panel3) && /Contact: 555-0100/.test(panel3) && /PAdES signature/.test(panel3), 'the panel says so', panel3.slice(-400));
  await p.screenshot({ path: '/tmp/ui-timestamps.png' });
  await b.close();
  process.exit(failed ? 1 : 0);
})();
