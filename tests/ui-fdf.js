// FDF markup files, clicked through in the real app (main.js isn't covered by tests/index.html):
// export a rectangle as .fdf, import it again (nothing doubles), import it changed in another app
// (the change comes in), and import another app's FDF (its markup becomes a PlanMark markup).
// Run with `python3 serve.py` going, then: node tests/ui-fdf.js
// (needs Playwright: NODE_PATH=$(npm root -g) if it's installed globally). Exits 1 on a failure.
const { chromium } = require('playwright');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
const PDF = path.join(__dirname, '..', 'samples', 'sample-plan.pdf');
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

const OTHER_APP = `%FDF-1.2
1 0 obj<</FDF<</F(sample-plan.pdf)/Annots[2 0 R 3 0 R]>>/Type/Catalog>>
endobj
2 0 obj<</Type/Annot/Subtype/Circle/Subj(Ellipse)/C[0 0.5 0]/T(Bluebeam User)/NM(OTHERAPP1)/Rect[300 300 400 360]/BS<</W 2>>/Page 0/F 4>>
endobj
3 0 obj<</Type/Annot/Subtype/Text/T(Foxit User)/NM(OTHERAPP2)/IRT(OTHERAPP1)/Rect[300 340 318 358]/Contents(Looks good)/Page 0/F 28>>
endobj
trailer
<</Root 1 0 R>>
%%EOF
`;

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  const alerts = [];
  p.on('dialog', async (d) => { alerts.push(d.message()); await d.accept(); });
  await p.addInitScript(() => {
    localStorage.setItem('planmark.styleBar', JSON.stringify('top'));
    window.__exported = null;
    window.__exportSink = (bytes, name) => { window.__exported = { name, text: Array.from(bytes, (c) => String.fromCharCode(c)).join('') }; };
  });
  await p.goto(URL);
  await p.setInputFiles('#fileInput', PDF);
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]');
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(500); }
  await p.evaluate(() => document.activeElement?.blur());
  const box = await p.locator('#viewer').boundingBox();
  await p.keyboard.press('r');
  await p.mouse.move(box.x + 300, box.y + 200); await p.mouse.down();
  await p.mouse.move(box.x + 420, box.y + 280, { steps: 5 }); await p.mouse.up();
  await p.waitForTimeout(400);
  await p.keyboard.press('Escape');
  const items = () => p.evaluate(() => document.querySelectorAll('g.item').length);
  check(await items() === 1, 'a rectangle drawn');

  // Export.
  await p.evaluate(() => window.planmarkHost.command('exportFdf'));
  await p.waitForFunction(() => window.__exported, null, { timeout: 15000 });
  const out = await p.evaluate(() => window.__exported);
  check(/markups\.fdf$/.test(out.name), 'saved as an .fdf', out.name);
  check(out.text.startsWith('%FDF-1.2') && /\/Subtype \/Square/.test(out.text) && /\/Page 0/.test(out.text), 'an FDF with the rectangle on page 1');

  const importText = async (text, name) => {
    alerts.length = 0;
    const chooser = p.waitForEvent('filechooser');
    await p.evaluate(() => window.planmarkHost.command('importBax'));
    await (await chooser).setFiles({ name, mimeType: 'application/vnd.fdf', buffer: Buffer.from(text, 'latin1') });
    for (let i = 0; i < 60 && !alerts.length; i++) await p.waitForTimeout(250);
    await p.waitForTimeout(800);
    return alerts.join(' / ');
  };

  // The same file again: nothing doubles.
  let msg = await importText(out.text, 'mine.fdf');
  check(/already/.test(msg) && await items() === 1, 'importing it again adds nothing', msg);

  // Changed in another app (recolored to blue): the change comes in.
  const blue = out.text.replace(/\/C \[ [\d.]+ [\d.]+ [\d.]+ \]/, '/C [ 0 0 1 ]');
  check(blue !== out.text, '(recolored the rectangle in the file)');
  msg = await importText(blue, 'mine-edited.fdf');
  const stroke = await p.evaluate(() => [...document.querySelectorAll('g.item [stroke]')].map((e) => e.getAttribute('stroke')).find((s) => s && s !== 'none' && s !== 'transparent'));
  check(/Updated 1 markup/.test(msg) && await items() === 1, 'the edited rectangle updates the one here', msg);
  check(/^#0000ff$/i.test(stroke || ''), 'now blue', stroke);

  // A reply made in another app to the rectangle, in a file with just the reply.
  const id = /\/NM \(([^)]+)\)[^]*?\/Subtype \/Square|\/Subtype \/Square[^]*?\/NM \(([^)]+)\)/.exec(out.text);
  const rid = id && (id[1] || id[2]);
  const replyOnly = `%FDF-1.2\n1 0 obj<</FDF<</Annots[2 0 R]>>>>endobj\n2 0 obj<</Type/Annot/Subtype/Text/T(Foxit User)/NM(FXREPLY)/IRT(${rid})/Rect[0 0 18 18]/Contents(Agreed, fix it)/Page 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF`;
  msg = await importText(replyOnly, 'reply.fdf');
  check(/Added 1 reply to markups already here/.test(msg), 'a reply-only file puts the reply on the PlanMark rectangle', `${rid}: ${msg}`);
  msg = await importText(replyOnly, 'reply.fdf');
  check(/Nothing new/.test(msg), 'and only once', msg);

  // Another app's FDF: its ellipse becomes a PlanMark markup, its reply with it.
  msg = await importText(OTHER_APP, 'from-bluebeam.fdf');
  check(/Imported 1 markup/.test(msg), 'another app\'s markup comes in', msg);
  await p.waitForTimeout(1500);
  check(await items() === 2, 'and is a PlanMark markup', String(await items()));

  // One undo takes it back.
  await p.keyboard.press('Control+z'); await p.waitForTimeout(1200);
  check(await items() === 1, 'undo takes the import back', String(await items()));

  // Something that isn't an FDF.
  msg = await importText('%PDF-1.7\nnot really', 'odd.fdf');
  check(/Couldn.t read odd\.fdf/.test(msg), 'a file that isn\'t one: a clear message', msg);

  await b.close();
  process.exit(failed ? 1 : 0);
})();
