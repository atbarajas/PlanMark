// UI check: what the Mac/Windows app's page drawer gets when a PDF has signatures and form fields on layers
// (the app is faked here). Fields on a layer that's off are marked hidden in its copy, when the PDF opens
// and after a layer is switched, because the drawer doesn't look at a field's layer.
// Run with serve.py running: node tests/ui-form-layers.js [folder to keep the copies in, to draw them]
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

(async () => {
  let failed = 0;
  const check = (ok, what, got) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${got}`}`); if (!ok) failed++; };
  const b = await chromium.launch();
  try {
    const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
    p.on('pageerror', (e) => check(false, 'no page error', e.message));
    let sent = [];
    let wake = () => {};
    await p.route('**/__render/open**', (r) => { sent.push(r.request().postDataBuffer()); wake(); r.fulfill({ contentType: 'application/json', body: '{"lanes":1}' }); });
    await p.route('**/__render/close**', (r) => r.fulfill({ body: '' }));
    await p.route('**/__render/page**', (r) => {
      const q = new URL(r.request().url()).searchParams;
      r.fulfill({ contentType: 'application/octet-stream', body: Buffer.alloc(+q.get('w') * +q.get('h') * 4, 255) });
    });
    await p.addInitScript(() => { window.planmarkWinHost = { postMessage: async () => undefined }; });
    await p.goto('http://127.0.0.1:8765/index.html');
    await p.waitForFunction(() => window.planmark);
    // The copy the drawer got last, and which of its fields are marked hidden.
    const copy = async (name) => {
      if (!sent.length) await Promise.race([new Promise((r) => { wake = r; }), new Promise((r) => setTimeout(r, 8000))]);
      for (let n = -1; n !== sent.length;) { n = sent.length; await p.waitForTimeout(800); } // (opening sends a second one, without other apps' markups)
      const bytes = sent.pop();
      sent = [];
      if (!bytes) return ['nothing was sent'];
      if (process.argv[2]) fs.writeFileSync(path.join(process.argv[2], `${name}.pdf`), bytes);
      return p.evaluate(async (x) => {
        const { PDFDocument, PDFName: N } = await import('/vendor/pdf-lib.esm.min.js');
        const d = await PDFDocument.load(new Uint8Array(x));
        const at = (v) => d.context.lookup(v);
        return d.getPages()[0].node.Annots().asArray().map(at).filter((a) => a.has(N.of('T')) && (at(a.get(N.of('F'))).asNumber() & 2)).map((a) => at(a.get(N.of('T'))).decodeText());
      }, [...bytes]);
    };
    const same = (a, w) => JSON.stringify(a) === JSON.stringify(w);
    const pdf = fs.readFileSync(path.join(__dirname, 'fixtures/form-layers.pdf'));
    await p.evaluate((x) => window.planmark.openBytes(new Uint8Array(x), 'Layers.pdf'), [...pdf]);
    let got = await copy('opened');
    check(same(got, ['Hidden', 'Layer off', 'Layer off button', 'Policy off', 'Expression off']), 'opened: fields on the layer that\'s off are hidden', got);
    await p.waitForFunction(() => window.planmark.state.layers.length === 2);
    sent = [];
    await p.evaluate(() => document.querySelector('#lyAllOn').onclick());
    got = await copy('all on');
    check(same(got, ['Hidden', 'Expression off']), 'every layer switched on: they show', got);
    await p.evaluate(() => document.querySelector('#lyAllOff').onclick());
    got = await copy('all off');
    check(same(got, ['Hidden', 'Layer off', 'Layer off button', 'Layer on', 'Policy off']), 'every layer switched off: hidden, and the one for "layer off" shows', got);
  } catch (e) { check(false, 'ran', e.message); } finally { await b.close(); }
  console.log(failed ? `${failed} failed` : 'All passed');
  process.exit(failed ? 1 : 0);
})();
