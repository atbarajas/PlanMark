// File › Security…, clicked through in the real app (main.js isn't covered by tests/index.html):
// set an open password and a permissions password with limits, save, reopen (asked for the password,
// padlock shown), check the saved file's settings, then remove the security and save again.
// Run with `python3 serve.py` going, then: node tests/ui-security.js
// (needs Playwright: NODE_PATH=$(npm root -g) if it's installed globally). Exits 1 on a failure.
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const os = require('os');

const URL = 'http://127.0.0.1:8765/index.html';
const PDF = path.join(__dirname, '..', 'samples', 'sample-plan.pdf');
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 900 }, acceptDownloads: true });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  const alerts = [];
  p.on('dialog', async (d) => { alerts.push(d.message()); await d.accept(); });
  await p.addInitScript(() => {
    localStorage.setItem('planmark.styleBar', JSON.stringify('top'));
    window.showSaveFilePicker = undefined; // (saves as a download, which the test catches)
  });
  await p.goto(URL);
  await p.setInputFiles('#fileInput', PDF);
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]');
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(500); }
  check(await p.locator('#btnSecurity').isHidden(), 'no padlock on an unprotected PDF');

  // Set: open password, permissions password, markups only, no copying, low-res printing.
  await p.evaluate(() => window.planmarkHost.command('security'));
  await p.waitForTimeout(300);
  check(await p.locator('#securityDlg').isVisible(), 'the Security window opens');
  check(await p.locator('#secRemove').isHidden(), 'no Remove button when there\'s nothing to remove');
  await p.check('#secOpenOn');
  await p.fill('#secOpenPw', 'open123');
  await p.fill('#secOpenPw2', 'open12'); // a typo first
  await p.check('#secPermOn');
  await p.fill('#secOwnerPw', 'owner456');
  await p.fill('#secOwnerPw2', 'owner456');
  await p.selectOption('#secPrint', 'low');
  await p.selectOption('#secChanges', 'comments');
  await p.uncheck('#secCopy');
  await p.click('#securityDlg button[value=ok]');
  await p.waitForTimeout(300);
  check(alerts.some((a) => /aren't the same/.test(a)), 'mismatched passwords are caught', alerts.at(-1));
  check(await p.locator('#securityDlg').isVisible(), 'and the window stays open with what was typed');
  await p.fill('#secOpenPw2', 'open123');
  await p.click('#securityDlg button[value=ok]');
  await p.waitForTimeout(1500);
  check(alerts.some((a) => /Done\. The new security/.test(a)), 'set', alerts.at(-1));
  check(await p.locator('#btnSecurity').isVisible(), 'the padlock shows');
  check(await p.evaluate(() => document.title.startsWith('•')), 'the document is marked as changed');

  // Save (a download in the browser) and look at the file.
  const save = async () => {
    const dl = p.waitForEvent('download', { timeout: 15000 });
    await p.evaluate(() => window.planmarkHost.command('save'));
    const d = await dl;
    const f = path.join(os.tmpdir(), `sec-${Date.now()}.pdf`);
    await d.saveAs(f);
    return f;
  };
  const f1 = await save();
  const s1 = fs.readFileSync(f1, 'latin1');
  check(/\/Encrypt/.test(s1) && /\/AESV3/.test(s1) && /\/R 6/.test(s1), 'saved with AES 256-bit');
  const info = await p.evaluate(async (b64) => {
    const { decryptPdf } = await import('/src/crypt.js');
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const none = await decryptPdf(bytes, '').then(() => 'opened', (e) => e.name);
    const u = await decryptPdf(bytes, 'open123');
    const o = await decryptPdf(bytes, 'owner456');
    return { none, uOwner: u.crypt.owner, perms: u.crypt.perms, oOwner: o.crypt.owner, P: u.crypt.P };
  }, fs.readFileSync(f1).toString('base64'));
  check(info.none === 'PasswordError', 'needs a password to open');
  check(info.uOwner === false && info.oOwner === true, 'open password restricted, permissions password full');
  check(info.perms.annotate && !info.perms.modify && !info.perms.copy && info.perms.print && !(info.P & (1 << 11)), 'markups allowed; no page changes, no copying; low-res printing', JSON.stringify(info.perms));

  // Reopen: asked for the password.
  await p.setInputFiles('#fileInput', f1);
  await p.waitForSelector('#pwDlg[open]', { timeout: 10000 });
  await p.fill('#pwInput', 'open123');
  await p.click('#pwDlg button[value=ok]');
  await p.waitForTimeout(2500);
  check(await p.locator('#btnSecurity').isVisible(), 'reopened: the padlock shows');

  // Remove it (needs the permissions password first).
  const before = alerts.length;
  const removing = p.evaluate(() => window.planmarkHost.command('security'));
  await p.waitForSelector('#pwDlg[open]', { timeout: 5000 });
  await p.fill('#pwInput', 'owner456');
  await p.click('#pwDlg button[value=ok]');
  await p.waitForSelector('#securityDlg[open]', { timeout: 5000 });
  check(await p.locator('#secOpenOn').isChecked(), 'the window shows the open password is on');
  check(await p.locator('#secPermOn').isChecked() && await p.inputValue('#secChanges') === 'comments' && await p.inputValue('#secPrint') === 'low', 'and the limits as set');
  await p.click('#secRemove');
  await removing;
  await p.waitForTimeout(800);
  check(alerts.slice(before).some((a) => /saved without passwords/.test(a)), 'removed', alerts.at(-1));
  const f2 = await save();
  check(!/\/Encrypt/.test(fs.readFileSync(f2, 'latin1')), 'saved without security');
  await b.close();
  console.log(failed ? `${failed} failed` : 'all ok');
  process.exit(failed ? 1 : 0);
})();
