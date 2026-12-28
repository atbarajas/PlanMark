// Bluebeam Revu settings files, clicked through in the real app: a tool set (.btx) through Tool
// Library › Import set…, and a line style set (.blx) and an AutoCAD line type file (.lin) through
// Line types › Import line styles….
// Run with `python3 serve.py` going, then: node tests/ui-revu-import.js
// (needs Playwright: NODE_PATH=$(npm root -g) if it's installed globally). Exits 1 on a failure.
const { chromium } = require('playwright');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
const PDF = path.join(__dirname, '..', 'samples', 'sample-plan.pdf');
const BTX = path.join(__dirname, 'fixtures', 'test.btx');
const BLX = path.join(__dirname, 'fixtures', 'test.blx');
const LIN = path.join(__dirname, 'fixtures', 'test.lin');
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  const alerts = [];
  p.on('dialog', async (d) => { alerts.push(d.message()); await d.accept(); });
  await p.addInitScript(() => localStorage.setItem('planmark.styleBar', JSON.stringify('top')));
  await p.goto(URL);
  await p.setInputFiles('#fileInput', PDF);
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]');
  if (await later.isVisible().catch(() => false)) await later.click();

  // -- the tool set --
  await p.setInputFiles('#setInput', BTX);
  await p.waitForFunction(() => JSON.parse(localStorage.getItem('planmark.toolChest') || '[]').some((s) => s.name === 'QA & Review'), null, { timeout: 15000 });
  const set = await p.evaluate(() => JSON.parse(localStorage.getItem('planmark.toolChest')).find((s) => s.name === 'QA & Review'));
  const byName = Object.fromEntries(set.tools.map((t) => [t.name, t]));
  check(set.tools.length === 9, '9 of 10 tools come in', set.tools.map((t) => t.name).join(', '));
  check(/9 of 10 tools/.test(alerts.at(-1) || '') && /Approved: stamps/.test(alerts.at(-1) || ''), 'the summary names the stamp left out', alerts.at(-1));
  const cloud = byName['Red cloud']?.item;
  check(cloud?.type === 'cloud' && cloud.color === '#ff0000' && cloud.width === 3 && cloud.fill === '#ffff00', 'a cloud keeps its colors and width', JSON.stringify(cloud));
  const box = byName['Green box']?.item;
  check(box?.type === 'rect' && JSON.stringify(box.lineDash) === '[6,3]' && box.subject === 'Green box', 'a Revu-named tool takes its subject, and keeps its dash', JSON.stringify(box));
  const water = byName['Water line']?.item;
  check(water?.linePattern?.name === 'Water' && water.linePattern.bb, 'a tool with a Revu line style keeps it', JSON.stringify(water?.linePattern));
  const plus = byName['Cloud+']?.item;
  check(plus?.type === 'cloudplus' && byName['Cloud+'].mode === 'draw', 'a Cloud+ tool becomes a Cloud Callout drawing tool', JSON.stringify(plus));
  check(byName['Callout text']?.item.type === 'callout', 'a callout tool is a callout');
  check(byName.Length?.item.type === 'measure' && byName.Area?.item.type === 'area' && byName.Area.item.subject === 'Concrete', 'measurement tools come in as measurements');
  const centered = [cloud, box].every((it) => { const xs = (it.pts || [[it.rect[0]], [it.rect[2]]]).map((q) => q[0]); return Math.abs(Math.min(...xs) + Math.max(...xs)) < 0.01; });
  check(centered, 'templates sit around (0, 0), as the Library keeps them');
  check(await p.locator('#chest .tset .tset-head span', { hasText: 'QA & Review' }).count() === 1, 'the set shows in the Library');

  // Draw with one: the Area tool's style is used.
  await p.evaluate(() => document.querySelector('#chest .ttile[title^="Area"]')?.click());
  await p.waitForTimeout(300);
  check(/Drawing with “Area”/.test(await p.locator('#hint').textContent()), 'picking a Revu tool draws with it', await p.locator('#hint').textContent());
  await p.keyboard.press('Escape');

  // -- the line style set --
  await p.evaluate(() => window.planmarkHost.command('lineTypes'));
  await p.waitForTimeout(300);
  const open = await p.evaluate(() => document.querySelector('#ltDlg')?.open);
  check(open, 'the Line types window opens');
  if (open) {
    await p.setInputFiles('#blxInput', BLX);
    await p.waitForFunction(() => JSON.parse(localStorage.getItem('planmark.lineTypes') || '[]').length >= 2, null, { timeout: 5000 });
    const lt = await p.evaluate(() => JSON.parse(localStorage.getItem('planmark.lineTypes')));
    check(lt.some((t) => t.name === 'Gas' && t.els.some((e) => e.k === 'text' && e.s === 'G')), 'Gas comes in with its letter', JSON.stringify(lt.map((t) => t.name)));
    check(lt.some((t) => t.name === 'Fence' && t.els.some((e) => e.k === 'vector')), 'Fence comes in with its symbol');
    check(/2 line types added/.test(alerts.at(-1) || '') && /no name/.test(alerts.at(-1) || ''), 'the summary says what was added and what wasn\'t', alerts.at(-1));
    const gasId = lt.find((t) => t.name === 'Gas')?.id;
    check(await p.locator(`#ltList .ltrow[data-lt="${gasId}"]`).count() === 1, 'Gas is listed under Mine');
    await p.setInputFiles('#blxInput', BLX);
    await p.waitForTimeout(500);
    const again = await p.evaluate(() => JSON.parse(localStorage.getItem('planmark.lineTypes')).length);
    check(again === lt.length && /already here/.test(alerts.at(-1) || ''), 'importing it twice adds nothing', alerts.at(-1));
    // -- an AutoCAD line type file --
    await p.setInputFiles('#blxInput', LIN);
    await p.waitForFunction((n) => JSON.parse(localStorage.getItem('planmark.lineTypes') || '[]').length >= n + 4, lt.length, { timeout: 5000 });
    const lt2 = await p.evaluate(() => JSON.parse(localStorage.getItem('planmark.lineTypes')));
    check(lt2.some((t) => t.name === 'GAS MAIN' && t.els.some((e) => e.k === 'text' && e.s === 'GAS')), 'an AutoCAD gas line comes in with its letters', JSON.stringify(lt2.map((t) => t.name)));
    check(lt2.some((t) => t.name === 'FENCE O' && t.els.some((e) => e.k === 'vector')), 'its circle comes in as a symbol');
    check(/“test”: 4 line types added/.test(alerts.at(-1) || '') && /CUSTOM ARROW: drawn without its ARROW symbol/.test(alerts.at(-1) || ''), 'the summary names the shape left out', alerts.at(-1));
    check(await p.locator('#ltImport').textContent() === 'Import line styles…', 'the button says what it does');
  }
  await b.close();
  process.exit(failed ? 1 : 0);
})();
