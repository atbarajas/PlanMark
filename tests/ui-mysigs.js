// My Signatures, clicked through in the real app: make a signature by drawing it, place it with a
// reason, and watch the panel's check turn to "changed" when a markup is added after signing (and
// back when that's undone). Run with `python3 serve.py` going, then: node tests/ui-mysigs.js
// (needs Playwright: NODE_PATH=$(npm root -g) if it's installed globally). Exits 1 on a failure.
const { chromium } = require('playwright');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
const PDF = path.join(__dirname, '..', 'samples', 'sample-plan.pdf');
const SHOT = process.env.SHOT || '';
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  await p.addInitScript(() => {
    localStorage.setItem('planmark.styleBar', JSON.stringify('top'));
    localStorage.setItem('planmark.authorName', JSON.stringify('Jane Smith'));
  });
  await p.goto(URL);
  await p.setInputFiles('#fileInput', PDF);
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]');
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(500); }
  await p.evaluate(() => document.activeElement?.blur());
  await p.locator('button[data-tab=sigs]').first().click();
  await p.waitForTimeout(300);

  // Draw a signature in the dialog.
  await p.click('#msNew');
  check(await p.locator('#msSave').isDisabled(), 'Save waits for some ink');
  const pad = await p.locator('#msPad').boundingBox();
  await p.mouse.move(pad.x + 60, pad.y + 120); await p.mouse.down();
  for (let i = 1; i <= 30; i++) await p.mouse.move(pad.x + 60 + i * 14, pad.y + 120 + Math.sin(i / 2) * 40);
  await p.mouse.up();
  await p.fill('#msName', 'My signature');
  if (SHOT) await p.locator('#mySigDlg').screenshot({ path: `${SHOT}/dialog-draw.png` });
  await p.click('#msSave');
  await p.waitForTimeout(300);
  check(await p.locator('#msCards .mscard[data-sig]').count() === 1, 'the signature is kept');
  const saved = await p.evaluate(() => JSON.parse(localStorage.getItem('planmark.mySigs')));
  check(saved.length === 1 && saved[0].kind === 'signature' && saved[0].b64.length > 100, 'on this computer, as a PNG');

  // Type initials too.
  await p.click('#msNew');
  await p.check('#mySigDlg input[name=msKind][value=initials]');
  await p.click('#mySigDlg .msmodes [data-m=type]');
  await p.fill('#msTyped', 'Jane Smith');
  await p.fill('#msName', 'Initials');
  if (SHOT) await p.locator('#mySigDlg').screenshot({ path: `${SHOT}/dialog-type.png` });
  check(!(await p.locator('#msSave').isDisabled()), 'typed initials can be saved');
  await p.press('#msName', 'Enter'); // Return saves (it isn't Cancel)
  await p.waitForTimeout(300);
  check(await p.locator('#msCards .mscard[data-sig]').count() === 2, 'initials kept too');

  // A tap is a dot; a right-click draws nothing; the dialog starts as a Signature again.
  await p.click('#msNew');
  check(await p.locator('#mySigDlg input[name=msKind][value=signature]').isChecked(), 'opens as a Signature again');
  await p.mouse.click(pad.x + 100, pad.y + 100, { button: 'right' });
  check(await p.locator('#msSave').isDisabled(), 'a right-click draws nothing');
  await p.mouse.click(pad.x + 100, pad.y + 100);
  check(!(await p.locator('#msSave').isDisabled()), 'a tap draws a dot');
  await p.click('#mySigDlg button[value=cancel]');
  check(await p.locator('#msCards .mscard[data-sig]').count() === 2, 'Cancel keeps nothing');

  // Place the signature with a reason.
  await p.fill('#msReason', 'Approved for construction');
  await p.locator('#msCards .mscard[data-sig]').first().click();
  const v = await p.locator('#viewer').boundingBox();
  await p.mouse.click(v.x + 500, v.y + 350);
  await p.waitForTimeout(1200);
  const it = await p.evaluate(() => JSON.parse(localStorage.getItem('planmark.mySigs')) && document.querySelectorAll('#msPlaced li').length);
  check(it === 1, 'one signature listed in the document');
  const title = await p.locator('#msPlaced li .sgtitle').first().textContent();
  check(title === 'Signed by Jane Smith', 'who signed', title);
  check((await p.locator('#msPlaced li .sgmeta').first().textContent()).includes('Approved for construction'), 'the reason');
  check(await p.locator('#msPlaced li.ok').count() === 1, 'unchanged since signing');
  check((await p.locator('#props h3').first().textContent()) === 'Signature', 'Details shows the signature');
  if (SHOT) await p.screenshot({ path: `${SHOT}/placed.png` });

  // A markup added afterwards: the check says so; undo puts it right.
  await p.keyboard.press('Escape');
  await p.keyboard.press('r');
  await p.mouse.move(v.x + 300, v.y + 200); await p.mouse.down();
  await p.mouse.move(v.x + 420, v.y + 280, { steps: 5 }); await p.mouse.up();
  await p.waitForTimeout(1200);
  check(await p.locator('#msPlaced li.warn').count() === 1, 'a markup added after: shown as changed');
  if (SHOT) await p.locator('section[data-panel=sigs]').screenshot({ path: `${SHOT}/changed.png` });
  await p.keyboard.press('Escape');
  await p.keyboard.press('Control+z');
  await p.waitForTimeout(1200);
  check(await p.locator('#msPlaced li.ok').count() === 1, 'undone: unchanged again');

  // Initials, then the click only places one.
  await p.locator('#msCards .mscard[data-sig]').nth(1).click();
  await p.mouse.click(v.x + 560, v.y + 420);
  if (SHOT) await p.screenshot({ path: `${SHOT}/initials.png` });
  await p.waitForTimeout(800);
  await p.mouse.click(v.x + 600, v.y + 470);
  await p.waitForTimeout(800);
  check(await p.locator('#msPlaced li').count() === 2, 'one click, one set of initials');
  check((await p.locator('#msPlaced li .sgtitle').nth(1).textContent()) === 'Initialed by Jane Smith', 'initials say so');
  check(await p.locator('#msPlaced li.ok').count() === 2, 'countersigning leaves the first one unchanged');

  // Saved and opened again (as a new tab): both still check out.
  await p.evaluate(async () => { const pm = window.planmark; const bytes = await pm.buildPdf(); await pm.openBytes(bytes, 'signed.pdf', null); });
  await p.waitForTimeout(3000);
  await p.locator('button[data-tab=sigs]').first().click();
  await p.waitForTimeout(1200);
  check(await p.locator('#msPlaced li').count() === 2 && await p.locator('#msPlaced li.ok').count() === 2, 'saved and opened again: both unchanged', await p.locator('#msPlaced').innerText());
  if (SHOT) await p.screenshot({ path: `${SHOT}/reopened.png` });

  await b.close();
  process.exit(failed ? 1 : 0);
})();
