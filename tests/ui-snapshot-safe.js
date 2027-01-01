// Snapshot (G) keeps only what's inside its area, wherever the snapshot ends up: pasted into another
// PDF and saved (at once, while it's still being trimmed, too), saved and opened again, flattened,
// several captures, a polygon area, a turned page, a page whose box doesn't start at 0, areas just
// under and over half the sheet, and a failed trim. Every saved file is taken apart: every stream
// (page content, Form XObjects, /PMAssets copies, PDFs stored inside it) is decoded and searched for
// the text, pictures and forms outside the area, which must not be there, and those inside, which must.
// Run with `python3 serve.py` going, then: node tests/ui-snapshot-safe.js. Exits 1 on a failure.
const { chromium } = require('playwright');

const URL = 'http://127.0.0.1:8765/index.html';
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  p.on('dialog', (d) => d.accept());
  p.on('console', (m) => { if (/Snapshot (not|picture)/.test(m.text())) console.log('  page:', m.text().slice(0, 200)); });
  const only = process.env.ONLY ? new RegExp(process.env.ONLY) : null; // (ONLY=regex: just those cases)
  await p.addInitScript(() => { localStorage.setItem('planmark.styleBar', JSON.stringify('top')); localStorage.setItem('planmark.snap', 'false'); }); // (no snapping: the outlines' corners go exactly where clicked)
  await p.goto(URL);
  await p.waitForTimeout(1500);

  // A sheet: INSIDE text, picture (41x19) and form (FORMKEEP) in the middle; OUTSIDE text, picture
  // (37x23) and form (FORMSECRET) along every edge and corner, within 4% of it; POLYKEEP / SECRETPOLY
  // for the L-shaped area. fx, fy: across and down as it lies unturned.
  const make = (opts) => p.evaluate(async ({ W = 2448, H = 1584, rotate = 0, origin = [0, 0], lines = 0, inline = false, far = false, hatch = 0, formImgs = false, maskPat = false, shapePat = false }) => {
    const { PDFDocument, StandardFonts, PDFName, degrees } = await import('/vendor/pdf-lib.esm.min.js');
    const d = await PDFDocument.create();
    const pg = d.addPage([W, H]);
    const [ox, oy] = origin;
    pg.setMediaBox(ox, oy, W, H);
    if (rotate) pg.setRotation(degrees(rotate));
    const f = await d.embedFont(StandardFonts.Helvetica);
    const at = (fx, fy) => [ox + fx * W, oy + (1 - fy) * H];
    const img = (w, h) => d.context.register(d.context.stream(new Uint8Array(w * h).map((_, i) => (i * 7) % 256), { Type: 'XObject', Subtype: 'Image', Width: w, Height: h, ColorSpace: 'DeviceGray', BitsPerComponent: 8 }));
    const form = (word) => d.context.register(d.context.stream(`BT /F1 12 Tf 2 4 Td (${word}) Tj ET 0 0 1 RG 0 0 120 20 re S`, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 120, 20], Resources: { Font: { F1: f.ref } } }));
    pg.node.setFontDictionary(PDFName.of('F1'), f.ref);
    // Forms that draw outside their own box (hidden by it, but in the file): FmLeak (text far outside),
    // FmNest (FmLeak inside another form that also draws outside), FmOld (an older crop-only
    // snapshot: a whole sheet of text behind a small box), FmImg (the outside picture far outside).
    const raw = (ops, bbox, res) => d.context.register(d.context.stream(ops, { Type: 'XObject', Subtype: 'Form', BBox: bbox, Resources: res }));
    const imOut = img(37, 23);
    const leak = raw('BT /F1 12 Tf 2 4 Td (LEAKKEEP) Tj ET BT /F1 12 Tf -950 4 Td (FORMLEAK) Tj ET BT /F1 12 Tf 1500 4 Td (FORMLEAK) Tj ET', [0, 0, 120, 20], { Font: { F1: f.ref } });
    const nest = raw('q 1 0 0 1 10 0 cm /L Do Q BT /F1 12 Tf 0 -700 Td (NESTLEAK) Tj ET', [0, -10, 200, 40], { Font: { F1: f.ref }, XObject: { L: leak } });
    let sheet = '';
    for (let i = 0; i < 12; i++) for (let j = 0; j < 8; j++) if (i !== 5 || j !== 4) sheet += `BT /F1 14 Tf ${-1000 + i * 200} ${-700 + j * 200} Td (OLDSECRET) Tj ET `;
    const old = raw(`${sheet}BT /F1 14 Tf 10 40 Td (OLDKEEP) Tj ET`, [0, 0, 200, 100], { Font: { F1: f.ref } });
    const fimg = raw('q 50 0 0 30 -2000 0 cm /O Do Q 0 0 1 rg 0 0 40 40 re f', [0, 0, 50, 50], { XObject: { O: imOut } });
    const edge = d.context.register(d.context.stream(new Uint8Array(30 * 10), { Type: 'XObject', Subtype: 'Image', Width: 30, Height: 10, ColorSpace: 'DeviceGray', BitsPerComponent: 8 }));
    // A form across the area's left side whose picture (40x10, black) reaches past the form's own box:
    // the part outside the area and the part outside the form's box must both be white.
    const pix = d.context.register(d.context.stream(new Uint8Array(40 * 10), { Type: 'XObject', Subtype: 'Image', Width: 40, Height: 10, ColorSpace: 'DeviceGray', BitsPerComponent: 8 }));
    const fpix = d.context.register(d.context.stream('q 200 0 0 20 0 0 cm /P Do Q', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 100, 20], Resources: { XObject: { P: pix } } }));
    // A soft mask whose group draws outside its own box: MASKSECRET inside the area, MASKLEAK
    // outside it, MASKKEEP inside the group's box.
    const grp = d.context.register(d.context.stream('1 g 0 0 300 60 re f 0 g BT /F1 12 Tf 10 20 Td (MASKKEEP) Tj ET BT /F1 12 Tf 10 200 Td (MASKSECRET) Tj ET BT /F1 12 Tf -1500 20 Td (MASKLEAK) Tj ET',
      { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 300, 60], Group: { S: 'Transparency', CS: 'DeviceGray' }, Resources: { Font: { F1: f.ref } } }));
    pg.node.Resources().set(PDFName.of('ExtGState'), d.context.obj({ GSm: d.context.obj({ Type: 'ExtGState', SMask: d.context.obj({ Type: 'Mask', S: 'Luminosity', G: grp }) }) }));
    // (far: a form drawing at 200,000 points and through a 1,000,000x scale, beyond the old reach)
    const farF = raw('BT /F1 12 Tf 200000 4 Td (FARSECRET) Tj ET q 1000000 0 0 1 0 0 cm BT /F1 12 Tf 1 4 Td (FARSECRET) Tj ET Q BT /F1 12 Tf 2 4 Td (FARKEEP) Tj ET', [0, 0, 120, 20], { Font: { F1: f.ref } });
    const xo = d.context.obj({ FmPix: fpix, FmFar: farF, ImIn: img(41, 19), ImOut: imOut, FmIn: form('FORMKEEP'), FmOut: form('FORMSECRET'), FmLeak: leak, FmNest: nest, FmOld: old, FmImg: fimg, ImEdge: edge });
    pg.node.Resources().set(PDFName.of('XObject'), xo);
    let ops = '';
    if (lines) { // (a busy sheet: trimming takes a moment)
      let seed = 7;
      const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
      ops += '0.3 w 0.5 G\n';
      for (let i = 0; i < lines; i++) { const [x, y] = at(rnd(), rnd()); ops += `${x.toFixed(1)} ${y.toFixed(1)} m ${(x + rnd() * 40 - 20).toFixed(1)} ${(y + rnd() * 40 - 20).toFixed(1)} l S\n`; }
    }
    const text = (word, fx, fy) => { const [x, y] = at(fx, fy); return `BT /F1 14 Tf 1 0 0 1 ${x.toFixed(1)} ${y.toFixed(1)} Tm (${word}) Tj ET\n`; };
    const put = (name, fx, fy, w, h) => { const [x, y] = at(fx, fy); return `q ${w} 0 0 ${h} ${x.toFixed(1)} ${y.toFixed(1)} cm /${name} Do Q\n`; };
    const putForm = (name, fx, fy) => { const [x, y] = at(fx, fy); return `q 1 0 0 1 ${x.toFixed(1)} ${y.toFixed(1)} cm /${name} Do Q\n`; };
    ops += text('INSIDEKEEP', 0.47, 0.5) + put('ImIn', 0.45, 0.45, 40, 20) + putForm('FmIn', 0.52, 0.55);
    for (const [fx, fy] of [[0.01, 0.03], [0.45, 0.03], [0.9, 0.03], [0.01, 0.5], [0.93, 0.5], [0.01, 0.98], [0.45, 0.98], [0.9, 0.98]]) ops += text('SECRETOUT', fx, fy);
    ops += put('ImOut', 0.005, 0.995, 50, 30) + put('ImOut', 0.975, 0.035, 50, 30) + putForm('FmOut', 0.92, 0.985) + putForm('FmOut', 0.005, 0.04);
    ops += text('SECRETPOLY', 0.66, 0.3) + text('POLYKEEP', 0.2, 0.8);
    // (for the slanted outlines: DIAGKEEP inside them, DIAGSECRET in their box but outside them)
    ops += text('DIAGKEEP', 0.25, 0.3) + text('DIAGSECRET', 0.7, 0.75) + text('DIAGSECRET', 0.48, 0.8);
    ops += putForm('FmLeak', 0.42, 0.62) + putForm('FmNest', 0.55, 0.40) + putForm('FmOld', 0.38, 0.40) + putForm('FmImg', 0.60, 0.62);
    // A picture across the area's left side (0.15), and lines inside and outside it.
    ops += put('ImEdge', 0.14, 0.52, 49, 12);
    { const [x, y] = at(0.15, 0.58); ops += `q 1 0 0 1 ${(x - 27.2).toFixed(1)} ${y.toFixed(1)} cm /FmPix Do Q\n`; }
    { const [x, y] = at(0.5, 0.36); ops += `q 1 0 0 1 ${x.toFixed(1)} ${y.toFixed(1)} cm /GSm gs 0 0 1 rg 0 0 300 60 re f Q\n`; }
    if (far) { const [x, y] = at(0.45, 0.66); ops += `q 1 0 0 1 ${x.toFixed(1)} ${y.toFixed(1)} cm /FmFar Do Q\nBT /F1 14 Tf 1 0 0 1 250000 300 Tm (FARSECRET) Tj ET\n`; }
    // (hatch: a tiling pattern of diagonal lines, step `hatch`, holding PATSECRET outside its own tile
    // box; a hatched box across the area's left side, and another wholly inside it with a second
    // pattern holding PATSECRET2 outside its tile)
    if (hatch) {
      const pat = (word) => d.context.register(d.context.stream(`0 g 1.5 w 0 0 m ${hatch} ${hatch} l S BT /F1 12 Tf ${hatch * 3} 4 Td (${word}) Tj ET`,
        { Type: 'Pattern', PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, hatch, hatch], XStep: hatch, YStep: hatch, Resources: { Font: { F1: f.ref } } }));
      pg.node.Resources().set(PDFName.of('Pattern'), d.context.obj({ P1: pat('PATSECRET'), P2: pat('PATSECRET2') }));
      { const [x, y] = at(0.10, 0.80); ops += `q /Pattern cs /P1 scn ${x.toFixed(1)} ${y.toFixed(1)} 300 120 re f Q\n`; }
      { const [x, y] = at(0.60, 0.80); ops += `q /Pattern cs /P2 scn ${x.toFixed(1)} ${y.toFixed(1)} 200 120 re f Q\n`; }
    }
    // (maskPat: a stencil mask (40x40, all painted) and an inline one, painted with a dark pattern,
    // at 0.30 and 0.36 across, 0.40 down; no patterned box anywhere)
    if (maskPat) {
      const pat = d.context.register(d.context.stream('0 g 0 0 10 10 re f BT /F1 8 Tf 2 2 Td (TILESECRET) Tj ET', { Type: 'Pattern', PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 10, 10], XStep: 10, YStep: 10, Resources: { Font: { F1: f.ref } } }));
      pg.node.Resources().set(PDFName.of('Pattern'), d.context.obj({ PM: pat }));
      pg.node.Resources().lookup(PDFName.of('XObject')).set(PDFName.of('Mk'), d.context.register(d.context.stream(new Uint8Array(5 * 40), { Type: 'XObject', Subtype: 'Image', Width: 40, Height: 40, ImageMask: true, BitsPerComponent: 1 })));
      { const [x, y] = at(0.30, 0.40); ops += `q /Pattern cs /PM scn 80 0 0 80 ${x.toFixed(1)} ${y.toFixed(1)} cm /Mk Do Q\n`; }
      { const [x, y] = at(0.36, 0.40); ops += `q /Pattern cs /PM scn 80 0 0 80 ${x.toFixed(1)} ${y.toFixed(1)} cm BI /W 8 /H 8 /IM true ID ${'\x00'.repeat(8)} EI Q\n`; }
      // (inline stencils whose /IM true a quick look would miss: a comment between, a long header)
      { const [x, y] = at(0.42, 0.40); ops += `q /Pattern cs /PM scn 80 0 0 80 ${x.toFixed(1)} ${y.toFixed(1)} cm BI /W 8 /H 8 /IM % a comment\n true ID ${'\x00'.repeat(8)} EI Q\n`; }
      { const [x, y] = at(0.48, 0.40); ops += `q /Pattern cs /PM scn 80 0 0 80 ${x.toFixed(1)} ${y.toFixed(1)} cm BI /W 8 /H 8 /Pad (${'x'.repeat(600)}) /IM true ID ${'\x00'.repeat(8)} EI Q\n`; }
    }
    // (shapePat: shapes painted with a pattern (10x10 tile holding TILESECRET) whose points sit on a
    // box's corners but aren't a box: a triangle, a bow tie, a box with a repeated point and no
    // fourth corner, and a big box clipped to a triangle; 80 pt, at 0.30/0.38/0.46/0.54 across, 0.60 down)
    if (shapePat) {
      const pat = d.context.register(d.context.stream('0 g 0 0 10 10 re f BT /F1 8 Tf 2 2 Td (TILESECRET) Tj ET', { Type: 'Pattern', PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 10, 10], XStep: 10, YStep: 10, Resources: { Font: { F1: f.ref } } }));
      pg.node.Resources().set(PDFName.of('Pattern'), d.context.obj({ PS: pat }));
      const sh = (fx, path) => { const [x, y] = at(fx, 0.60); return path(x, y); };
      ops += sh(0.30, (x, y) => `q /Pattern cs /PS scn ${x} ${y} m ${x + 80} ${y} l ${x + 80} ${y + 80} l ${x} ${y} l h f Q\n`);
      ops += sh(0.38, (x, y) => `q /Pattern cs /PS scn ${x} ${y} m ${x + 80} ${y + 80} l ${x + 80} ${y} l ${x} ${y + 80} l h f Q\n`);
      ops += sh(0.46, (x, y) => `q /Pattern cs /PS scn ${x} ${y} m ${x + 80} ${y} l ${x + 80} ${y + 80} l ${x + 80} ${y + 80} l h f Q\n`);
      ops += sh(0.54, (x, y) => `q ${x} ${y} m ${x + 80} ${y} l ${x + 80} ${y + 80} l ${x} ${y} l h W n /Pattern cs /PS scn ${x - 40} ${y - 40} 160 160 re f Q\n`);
    }
    // (formImgs: a form in the middle holding two pictures (23x17, 19x13), a line and FORMTXT)
    if (formImgs) {
      const pic = (w, h) => d.context.register(d.context.stream(new Uint8Array(w * h).fill(64), { Type: 'XObject', Subtype: 'Image', Width: w, Height: h, ColorSpace: 'DeviceGray', BitsPerComponent: 8 }));
      const two = d.context.register(d.context.stream('q 46 0 0 34 0 0 cm /A Do Q q 38 0 0 26 60 0 cm /B Do Q 0 G 2 w 0 40 m 100 40 l S BT /F1 10 Tf 0 50 Td (FORMTXT) Tj ET', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 120, 70], Resources: { XObject: { A: pic(23, 17), B: pic(19, 13) }, Font: { F1: f.ref } } }));
      pg.node.Resources().lookup(PDFName.of('XObject')).set(PDFName.of('FmTwo'), two);
      const [x, y] = at(0.4, 0.5);
      ops += `q 1 0 0 1 ${x.toFixed(1)} ${y.toFixed(1)} cm /FmTwo Do Q\n`;
    }
    // (inline: a small black picture written into the drawing, across the area's top side at 0.2 across)
    if (inline) { const [x, y] = at(0.2, 0.1); ops += `q 40 0 0 30 ${x.toFixed(1)} ${(y - 15).toFixed(1)} cm BI /W 40 /H 30 /CS /G /BPC 8 ID ${'\x00'.repeat(1200)} EI Q\n`; }
    ops += `0 0 0 RG 3 w ${(ox + 47.25).toFixed(2)} ${(oy + 1263.75).toFixed(2)} m ${(ox + 58.5).toFixed(2)} ${(oy + 1285.5).toFixed(2)} l S\n`; // (outside)
    ops += `0 0 0 RG 3 w ${(ox + 1468.75).toFixed(2)} ${(oy + 475.25).toFixed(2)} m ${(ox + 1481.5).toFixed(2)} ${(oy + 499.5).toFixed(2)} l S\n`; // (inside)
    pg.node.set(PDFName.of('Contents'), d.context.register(d.context.flateStream(ops)));
    return Array.from(await d.save());
  }, opts);
  const blank = await p.evaluate(async () => {
    const { PDFDocument } = await import('/vendor/pdf-lib.esm.min.js');
    const d = await PDFDocument.create();
    d.addPage([2448, 1584]);
    return Array.from(await d.save());
  });

  // Every stream of a saved file decoded, PDFs stored inside it taken apart too.
  const installInspect = () => p.evaluate(() => {
    window.__inspect = async (arr) => {
      const { PDFDocument, PDFRawStream, decodePDFRawStream, PDFName } = await import('/vendor/pdf-lib.esm.min.js');
      const out = { text: '', imgs: [], forms: 0, nested: 0, pmassets: false, res: [], badRefs: [], imgVal: {}, dicts: '' };
      const walk = async (bytes) => {
        const d = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true });
        if (d.catalog.has(PDFName.of('PMAssets')) || [...d.context.enumerateIndirectObjects()].some(([, o]) => o?.has?.(PDFName.of('PMAssets')))) out.pmassets = true;
        for (const [, o] of d.context.enumerateIndirectObjects()) {
          // (resource dictionaries too: no name left pointing at what was taken out)
          const dict = o instanceof PDFRawStream ? o.dict : o;
          if (o instanceof PDFRawStream) out.dicts += `${o.dict.toString()}\n`;
          const res = dict?.get?.(PDFName.of('Resources'));
          const rd = res && d.context.lookup(res);
          const xd = rd?.get?.(PDFName.of('XObject')) && d.context.lookup(rd.get(PDFName.of('XObject')));
          if (xd?.keys) out.res.push(...xd.keys().map(String));
          if (!(o instanceof PDFRawStream)) continue;
          let data;
          try { data = decodePDFRawStream(o).decode(); } catch { data = o.contents; }
          const sub = String(o.dict.get(PDFName.of('Subtype')));
          if (sub === '/Image') {
            const w = Number(String(o.dict.get(PDFName.of('Width'))));
            const h = Number(String(o.dict.get(PDFName.of('Height'))));
            out.imgs.push(`${w}x${h}`);
            if (w * h < 1000 && data.length === w * h) { let v = 0; for (const x of data) v += x; out.imgVal[`${w}x${h}`] = Math.min(out.imgVal[`${w}x${h}`] ?? 255, Math.round(v / data.length)); }
            // (the picture across the area's side: its left and right columns' average gray)
            // (the form's picture reaching past its box: columns 0, 10 and 30 of 40)
            if (w === 40 && h === 10 && data.length === 400) {
              const col = (c) => { let v = 0; for (let y = 0; y < 10; y++) v += data[y * 40 + c]; return Math.round(v / 10); };
              out.pix = (out.pix || []).concat([[col(0), col(10), col(30)]]);
            }
            if (w === 30 && h === 10 && data.length === 300) {
              let l = 0, r = 0;
              for (let y = 0; y < 10; y++) { l += data[y * 30]; r += data[y * 30 + 29]; }
              out.edge = (out.edge || []).concat([[Math.round(l / 10), Math.round(r / 10)]]);
            }
            continue;
          }
          if (sub === '/Form') out.forms++;
          let head = ''; for (let i = 0; i < 5 && i < data.length; i++) head += String.fromCharCode(data[i]);
          if (head === '%PDF-') {
            out.nested++;
            // (every name a stored snapshot's drawing uses is there: PlanMark's own check)
            try { const { checkRefs } = await import('/src/content.js'); checkRefs(await PDFDocument.load(data, { updateMetadata: false })); } catch (err) { out.badRefs.push(String(err.message || err)); }
            await walk(data);
            continue;
          }
          let t = ''; for (let i = 0; i < data.length; i += 0x8000) t += String.fromCharCode.apply(null, data.subarray(i, i + 0x8000));
          out.text += `${t}\n`;
        }
      };
      await walk(arr);
      return out;
    };
  });
  await installInspect();
  // Pixels: each file's first page drawn (as shown); per box (fractions across and down), the dark
  // pixels in it, and (with a second file) how different the two look there.
  await p.evaluate(() => {
    window.__look = async (b64s, boxes) => {
      const pdfjs = await import('/vendor/pdf.min.mjs');
      const draw = async (b64) => {
        const doc = await pdfjs.getDocument({ data: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), isEvalSupported: false }).promise;
        const pg = await doc.getPage(1);
        const vp = pg.getViewport({ scale: 0.5 });
        const c = document.createElement('canvas');
        c.width = Math.round(vp.width); c.height = Math.round(vp.height);
        const ctx = c.getContext('2d', { willReadFrequently: true });
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
        await pg.render({ canvasContext: ctx, viewport: vp }).promise;
        const d = ctx.getImageData(0, 0, c.width, c.height);
        doc.destroy();
        return d;
      };
      const imgs = [];
      for (const b of b64s) imgs.push(await draw(b));
      return boxes.map(([x0, y0, x1, y1]) => {
        const res = { ink: [], diff: 0 };
        const W = imgs[0].width, H = imgs[0].height;
        let n = 0;
        imgs.forEach((im, k) => {
          let ink = 0;
          for (let y = Math.floor(y0 * H); y < Math.ceil(y1 * H); y++) for (let x = Math.floor(x0 * W); x < Math.ceil(x1 * W); x++) {
            const i = (y * W + x) * 4;
            if (im.data[i] + im.data[i + 1] + im.data[i + 2] < 384) ink++;
            if (k === 1) { res.diff += Math.abs(im.data[i] - imgs[0].data[i]) + Math.abs(im.data[i + 1] - imgs[0].data[i + 1]) + Math.abs(im.data[i + 2] - imgs[0].data[i + 2]); n++; }
          }
          res.ink.push(ink);
        });
        if (n) res.diff /= n * 3;
        return res;
      });
    };
  });
  const look = (files, boxes) => p.evaluate(([f, bx]) => window.__look(f, bx), [files.map((x) => Buffer.from(x).toString('base64')), boxes]);
  const word = (fx, fy) => [fx - 0.002, fy - 14 / 1584, fx + 0.04, fy + 0.003]; // (a word's place: see text() above)
  const hex = (w) => Buffer.from(w).toString('hex');
  const has = (r, w) => r.text.includes(w) || r.text.toLowerCase().includes(hex(w));

  const open = async (bytes, name) => {
    const n = await p.locator('.page').count().catch(() => 0);
    await p.setInputFiles('#fileInput', { name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
    await p.waitForFunction(() => document.querySelector('.page canvas')?.width > 0, null, { timeout: 30000 });
    await p.waitForTimeout(1200);
    const later = p.locator('button[value=later]');
    if (await later.isVisible()) { await later.click(); await p.waitForTimeout(300); }
    await p.evaluate(() => document.activeElement?.blur());
    return n;
  };
  const report = async () => {
    const t = await p.evaluate(() => { window.planmarkHost.command('drawReport'); return document.querySelector('#drawRepText').value; });
    await p.keyboard.press('Escape');
    return t.split('\n').filter((l) => /snapshot=/.test(l)).pop() || '';
  };
  const waitCopied = () => p.waitForFunction(() => /Snapshot copied|picture this time/.test(document.querySelector('#hint')?.textContent || ''), null, { timeout: 60000 });
  // A box over the shown page: fractions across and down the page as shown.
  const box = async (fx0, fy0, fx1, fy1) => {
    const pg = await p.locator('.page >> visible=true').first().boundingBox();
    await p.keyboard.press('g');
    await p.mouse.move(pg.x + pg.width * fx0, pg.y + pg.height * fy0); await p.mouse.down();
    await p.mouse.move(pg.x + pg.width * fx1, pg.y + pg.height * fy1, { steps: 8 });
    await p.mouse.up();
    await waitCopied();
  };
  const polygon = async (pts) => {
    const pg = await p.locator('.page >> visible=true').first().boundingBox();
    await p.keyboard.press('g');
    for (const [fx, fy] of pts) { await p.mouse.click(pg.x + pg.width * fx, pg.y + pg.height * fy); await p.waitForTimeout(80); }
    await p.keyboard.press('Enter');
    await waitCopied();
  };
  const paste = async () => {
    const before = await p.locator('g.item').count();
    await p.keyboard.press('Control+Shift+v'); await p.waitForTimeout(80);
    if (await p.locator('g.item').count() === before) await p.keyboard.press('Meta+Shift+v');
    await p.waitForFunction((n) => document.querySelectorAll('g.item').length > n, before, { timeout: 5000 });
  };
  // (Save: the bytes taken as they're written; a flattened copy: Save As)
  const saveAs = async (format = 'pdf') => {
    await p.evaluate(() => {
      window.__saved = null;
      const b64 = (u8) => { let t = ''; for (let i = 0; i < u8.length; i += 0x8000) t += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(t); };
      window.__exportSink = (bytes, name) => { window.__saved = { name, b64: b64(bytes) }; };
      window.__tamperSave = async (bytes) => { window.__saved = { b64: b64(bytes) }; return bytes; };
      window.showSaveFilePicker = undefined;
    });
    const t = Date.now();
    if (format === 'pdf') await p.evaluate(() => { planmarkHost.command('save'); });
    else {
      await p.evaluate(() => { planmarkHost.command('saveAs'); });
      await p.waitForSelector('#saveAsDlg[open]');
      await p.selectOption('#saFormat', format);
      await p.click('#saOk');
    }
    await p.waitForFunction(() => window.__saved, null, { timeout: 120000 });
    return { bytes: Buffer.from(await p.evaluate(() => window.__saved.b64), 'base64'), ms: Date.now() - t };
  };
  const inspect = (bytes) => p.evaluate((b) => window.__inspect(Uint8Array.from(atob(b), (c) => c.charCodeAt(0))), Buffer.from(bytes).toString('base64'));
  // What a saved destination file must (not) hold.
  const OUT = ['SECRETOUT', 'FORMSECRET', 'FORMLEAK', 'NESTLEAK', 'OLDSECRET', 'MASKSECRET', 'MASKLEAK', 'FARSECRET', 'PATSECRET'];
  const clean = (r, label, { keep = ['INSIDEKEEP', 'FORMKEEP', 'LEAKKEEP', 'OLDKEEP', 'MASKKEEP'], keepImg = true, out = OUT } = {}) => {
    const leaked = out.filter((w) => has(r, w));
    check(!leaked.length && !r.imgs.includes('37x23'), `${label}: nothing from outside the area in the file`, leaked.length || r.imgs.includes('37x23') ? `found ${[...leaked, ...(r.imgs.includes('37x23') ? ['outside picture'] : [])].join(', ')}` : `${r.nested} stored PDF(s), ${r.forms} forms, pictures ${[...new Set(r.imgs)].join(' ') || 'none'}`);
    check(!r.badRefs.length, `${label}: every picture, form, font and state the kept drawing names is there`, r.badRefs.join('; '));
    if (r.pix) check(r.pix.every((c) => c[2] === 255), `${label}: a form's picture keeps nothing past the form's own box (white there)`, JSON.stringify(r.pix));
    const lost = keep.filter((w) => !has(r, w));
    check(!lost.length && (!keepImg || r.imgs.includes('41x19')), `${label}: what's inside is there, as the drawing`, lost.length ? `missing ${lost.join(', ')}` : '');
  };
  // One case: open the source, take the snapshot, open a blank PDF, paste, save, check.
  const run = async (label, srcOpts, take, { saveFormat = 'pdf', keep, keepImg, out, before, same, blankAt, picture, vector } = {}) => {
    if (only && !only.test(label)) return { r: {} };
    const src = await make(srcOpts);
    await open(src, `${label}.pdf`);
    if (before) await before();
    await take();
    await open(blank, `${label} - into.pdf`);
    await paste();
    const s = await saveAs(saveFormat);
    if (process.env.KEEP) require('fs').writeFileSync(`/tmp/${label}.pdf`, Buffer.from(s.bytes));
    const r = await inspect(s.bytes);
    clean(r, label, { keep, keepImg, out });
    if (vector) check(!r.imgs.some((x) => /^\d{4}x/.test(x)), `${label}: kept as the drawing (cut exactly, not a picture)`, `pictures ${r.imgs.join(' ') || 'none'}`);
    if (picture) check(r.imgs.length > 0 && !/ Tj| TJ/.test(r.text) && !has(r, 'DIAGKEEP'), `${label}: kept as a picture cut to the outline (no drawing from the sheet)`, `pictures ${r.imgs.join(' ')}`);
    // What shows: inside, the same as the sheet; outside the outline (in its box), nothing.
    if (same) {
      const res = await look([src, s.bytes], same);
      // (a picture: its letters drawn from 200 dpi pixels come out a little lighter at the edges)
      const bad = res.filter((x) => x.ink[0] < 5 || (picture ? x.ink[1] < x.ink[0] * 0.5 || x.diff > 25 : x.diff > 6));
      check(!bad.length, `${label}: what's inside looks as it does on the sheet${picture ? ' (as a picture)' : ''}`, res.map((x) => `ink ${x.ink.join('/')} diff ${x.diff.toFixed(1)}`).join('; '));
    }
    if (blankAt) {
      const src0 = await look([src], blankAt);
      const res = await look([s.bytes], blankAt);
      check(src0.every((x) => x.ink[0] > 5) && res.every((x) => x.ink[0] === 0), `${label}: nothing shows outside the outline`, `sheet ${src0.map((x) => x.ink[0]).join('/')}, pasted ${res.map((x) => x.ink[0]).join('/')}`);
    }
    return { ...s, r };
  };

  // Areas just under and just over half the sheet, and most of it.
  {
    const s49 = await run('49% of the sheet', {}, () => box(0.15, 0.15, 0.85, 0.85), { same: [[0.2, 0.2, 0.8, 0.8], word(0.47, 0.5)] });
    const e = s49.r.edge || [];
    if (s49.r.text != null) check(e.length >= 1 && e.every(([l, r]) => l === 255 && r === 0), '49%: the picture across the area\'s side keeps only its inside part (outside half white)', JSON.stringify(e));
    if (s49.r.text != null) check(s49.r.pix?.length >= 1 && s49.r.pix.every((c) => c[0] === 255 && c[1] < 128 && c[2] === 255), '49%: the form\'s picture across the side: outside the area white, inside kept, past its box white', JSON.stringify(s49.r.pix));
    if (s49.r.text != null) check(!s49.r.text.includes('47.25 1263.75 m') && !s49.r.text.includes('58.5 1285.5 l'), '49%: a line outside is not in the file');
    if (s49.r.text != null) check(!s49.r.res.includes('/ImOut') && !s49.r.res.includes('/FmOut'), '49%: no resource name left for what was taken out', [...new Set(s49.r.res)].join(' '));
  }
  await run('51% of the sheet', {}, () => box(0.143, 0.143, 0.857, 0.857));
  const most = await run('92% of the sheet', {}, () => box(0.04, 0.04, 0.96, 0.96));
  // A turned page, and one whose box doesn't start at 0, 0.
  await run('turned page', { rotate: 90 }, () => box(0.15, 0.15, 0.85, 0.85));
  await run('page box at 100, 200', { origin: [100, 200] }, () => box(0.15, 0.15, 0.85, 0.85));
  // An L-shaped area: what's in the notch (inside its box, outside the L) isn't kept either.
  const L = [[0.1, 0.1], [0.4, 0.1], [0.4, 0.6], [0.9, 0.6], [0.9, 0.9], [0.1, 0.9]];
  const lOut = { keep: ['POLYKEEP'], keepImg: false, out: [...OUT, 'SECRETPOLY', 'INSIDEKEEP', 'FORMKEEP'] };
  await run('L-shaped area', {}, () => polygon(L), { ...lOut, vector: true, same: [word(0.2, 0.8), [0.12, 0.12, 0.38, 0.58]], blankAt: [word(0.66, 0.3), word(0.47, 0.5)] });
  await run('L-shaped area, turned page', { rotate: 90 }, () => polygon(L), { keep: [], keepImg: false, out: OUT, vector: true });
  await run('L-shaped area, page box at 100, 200', { origin: [100, 200] }, () => polygon(L), { ...lOut, vector: true });
  // Slanted outlines (a triangle; a concave arrow shape): cut exactly along their sides, as the drawing.
  const tri = [[0.1, 0.1], [0.9, 0.1], [0.1, 0.9]];
  const slanted = { keep: ['DIAGKEEP'], keepImg: false, out: [...OUT, 'DIAGSECRET', 'SECRETPOLY', 'INSIDEKEEP'], vector: true };
  await run('slanted triangle', {}, () => polygon(tri), { ...slanted, same: [word(0.25, 0.3), [0.12, 0.12, 0.45, 0.45]], blankAt: [word(0.7, 0.75), word(0.48, 0.8)] });
  await run('concave slanted shape', {}, () => polygon([[0.1, 0.1], [0.9, 0.1], [0.9, 0.9], [0.5, 0.45], [0.1, 0.9]]), { ...slanted, keep: ['DIAGKEEP', 'SECRETPOLY'], out: [...OUT, 'DIAGSECRET'], same: [word(0.25, 0.3), word(0.66, 0.3)], blankAt: [word(0.48, 0.8)] });
  await run('slanted triangle, turned page', { rotate: 90 }, () => polygon(tri), { ...slanted, keep: ['DIAGKEEP', 'DIAGSECRET'], out: [...OUT, 'INSIDEKEEP'] }); // (turned, other words are in it)
  await run('slanted triangle, page box at 100, 200', { origin: [100, 200] }, () => polygon(tri), slanted);
  // A small picture written into the drawing (inline) across the outline's box: what shows of it
  // inside the outline is kept (made a picture of its own, its outside part white).
  await run('slanted triangle, inline picture across its box', { inline: true }, () => polygon(tri), { ...slanted, blankAt: [word(0.7, 0.75)], same: [[0.201, 0.102, 0.214, 0.108]] });
  // An outline that crosses itself can't be cut exactly: a picture of what's inside it.
  await run('slanted outline that crosses itself', {}, () => polygon([[0.1, 0.1], [0.9, 0.9], [0.9, 0.1], [0.1, 0.9]]), { keep: [], keepImg: false, out: [...OUT, 'DIAGSECRET', 'DIAGKEEP', 'SECRETPOLY', 'INSIDEKEEP'], picture: true });
  // ...and across a box's side: made a picture of its own with its outside part white (the rest
  // stays the drawing).
  {
    const s = await run('box with an inline picture across its side', { inline: true }, () => box(0.15, 0.1, 0.85, 0.85), { vector: true, same: [[0.201, 0.102, 0.214, 0.108], [0.3, 0.3, 0.7, 0.7]] });
    if (s.r.imgs) check(s.r.imgs.includes('40x30'), 'box with an inline picture across its side: the inline picture is kept (as a picture of its own)', s.r.imgs.join(' '));
  }
  // Drawing far out (200,000 points; a 1,000,000x scale): beyond what can be checked, so a picture.
  await run('drawing far out', { far: true }, () => box(0.15, 0.15, 0.85, 0.85), { keep: [], keepImg: false, picture: true, same: [[0.3, 0.3, 0.7, 0.7]] });
  // Hatching (tiling patterns): across the area's side it still shows inside (the tile isn't cut, the
  // shape is); what a pattern's drawing holds beyond its own tile goes, for one across the side and
  // one wholly inside. (hatched boxes: 0.10-0.22 across at 0.80-0.72 down, and 0.60-0.68)
  const hatched = [[0.16, 0.73, 0.21, 0.79], [0.61, 0.73, 0.67, 0.79]];
  await run('hatched', { hatch: 20 }, () => box(0.15, 0.15, 0.85, 0.85), { same: hatched, vector: true });
  await run('hatched, flattened copy', { hatch: 20 }, () => box(0.15, 0.15, 0.85, 0.85), { saveFormat: 'flat', same: hatched });
  await run('hatched, turned page', { hatch: 20, rotate: 90 }, () => box(0.15, 0.15, 0.85, 0.85));
  // A hatch too coarse for the area (its tile doesn't show whole inside): a picture, hatching kept.
  await run('coarse hatch', { hatch: 1300 }, () => box(0.15, 0.15, 0.85, 0.85), { keep: [], keepImg: false, picture: true, same: [[0.3, 0.3, 0.7, 0.7]] });
  // Stencil masks painted with a pattern: still show (as a picture: where the tile shows can't be told).
  for (const fmt of ['pdf', 'flat']) await run(`pattern-painted masks${fmt === 'flat' ? ', flattened' : ''}`, { maskPat: true }, () => box(0.15, 0.15, 0.85, 0.85), { saveFormat: fmt, keep: [], keepImg: false, picture: true, out: [...OUT, 'TILESECRET'], same: [[0.302, 0.352, 0.328, 0.398], [0.362, 0.352, 0.388, 0.398], [0.422, 0.352, 0.448, 0.398], [0.482, 0.352, 0.508, 0.398]] });
  // Shapes that only look like boxes by their points (triangle, bow tie, repeated point, triangle clip)
  // painted with a pattern, big enough to show its whole tile: kept as the drawing (the tile's text
  // shows there, so it's kept too). Ones too small for that: see the patterns below.
  for (const fmt of ['pdf', 'flat']) await run(`pattern-painted non-box shapes${fmt === 'flat' ? ', flattened' : ''}`, { shapePat: true }, () => box(0.15, 0.15, 0.85, 0.85), { saveFormat: fmt, vector: true, same: [0.30, 0.38, 0.46, 0.54].map((fx) => [fx + 0.002, 0.552, fx + 0.031, 0.598]) });
  // Flattened copy of the 49% case (Save As › flattened).
  await run('49%, flattened copy', {}, () => box(0.15, 0.15, 0.85, 0.85), { saveFormat: 'flat' });

  // Saved at once, while it's still being trimmed (a busy sheet), then opened again and saved again.
  if (!only) {
    await open(await make({ lines: 150000 }), 'busy.pdf');
    await box(0.04, 0.04, 0.96, 0.96);
    await open(blank, 'busy - into.pdf');
    await paste();
    const still = await report();
    check(/snapshot=trimming/.test(still), 'saved while still being trimmed', still.replace(/^\d+ /, ''));
    const s = await saveAs('pdf');
    clean(await inspect(s.bytes), 'saved at once');
    await open(s.bytes, 'busy - reopened.pdf');
    check(await p.locator('g.item').count() >= 1, 'opened again: the snapshot is there');
    const s2 = await saveAs('pdf');
    clean(await inspect(s2.bytes), 'opened again and saved');
    // Flattened in the file (Flatten), and as a flattened copy (Save As).
    const flatCopy = await saveAs('flat');
    clean(await inspect(flatCopy.bytes), 'flattened copy');
    const archive = await saveAs('pdfa');
    clean(await inspect(archive.bytes), 'Save As PDF/A copy');
    await p.evaluate(() => window.planmarkHost.command('selectAll'));
    await p.evaluate(() => window.planmarkHost.command('flatten'));
    const dlg = await p.waitForSelector('#flatDlg[open]', { timeout: 3000 }).catch(() => null);
    if (dlg) {
      await p.click('#flatDlg input[name=fScope][value=all]').catch(() => {});
      await p.click('#flatDlg button[value=ok]');
      await p.waitForFunction(() => !document.querySelectorAll('g.item').length, null, { timeout: 20000 }).catch(() => {});
      const flat = await saveAs('pdf');
      clean(await inspect(flat.bytes), 'flattened');
    } else check(false, 'Flatten window opened');
  }

  // Three separate captures (each its own artwork) pasted into one PDF: each holds only its area.
  if (!only) {
    const srcBytes = await make({ lines: 20000 });
    const src = srcBytes.length;
    await open(srcBytes, 'repeat.pdf');
    await open(blank, 'repeat - into.pdf');
    const one = (await saveAs('pdf')).bytes.length;
    const tab = (name) => p.click(`.tab:has(.tname:text-is("${name}"))`).then(() => p.waitForTimeout(800)).then(() => p.evaluate(() => document.activeElement?.blur()));
    for (const a of [[0.3, 0.3, 0.7, 0.7], [0.32, 0.31, 0.69, 0.68], [0.35, 0.35, 0.65, 0.65]]) {
      await tab('repeat.pdf');
      await box(...a);
      await tab('repeat - into.pdf');
      await paste();
      await p.keyboard.press('Escape');
    }
    const s = await saveAs('pdf');
    const r = await inspect(s.bytes);
    clean(r, 'repeated captures');
    check(r.nested === 3, 'repeated captures: three separate artworks kept', `${r.nested}`);
    // (each is kept twice, as drawn and as /PMAssets' copy to take back out: about 2 x its share of the
    // sheet, 2 x 39% for these three; the whole sheet in each would be 6 x the sheet)
    check(s.bytes.length - one < 1.5 * src, 'repeated captures: each only its own area', `${Math.round((s.bytes.length - one) / 1024)} KB for 3, source sheet ${Math.round(src / 1024)} KB`);
  }

  // Snapshot Content with filters (Content › only some kinds) where an inline picture crosses the
  // area's side: works, keeps only the kinds asked for, and never keeps the picture's outside part.
  if (!only || only.test('filtered')) {
    const src = await make({ inline: true });
    const res = await p.evaluate(async (b64) => {
      const { snapshotContent } = await import('/src/content.js');
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const W = 2448, H = 1584;
      const r = [0.15 * W, 0.15 * H, 0.85 * W, 0.9 * H]; // (top side at 0.1 down: across the inline picture)
      const out = {};
      const b64o = (u8) => { let t = ''; for (let i = 0; i < u8.length; i += 0x8000) t += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(t); };
      for (const [k, kinds] of Object.entries({ all: null, noImages: { text: true, graphics: true, images: false }, onlyImages: { text: false, graphics: false, images: true } })) {
        try { out[k] = { b64: b64o(await snapshotContent(bytes, 0, r, undefined, kinds)) }; } catch (err) { out[k] = { error: String(err.message || err) }; }
      }
      return out;
    }, Buffer.from(src).toString('base64'));
    // (the inline picture is 40x30, black: its top row is outside the area, its bottom row inside)
    const inlinePix = async (b64) => p.evaluate(async (x) => {
      const { PDFDocument, PDFRawStream, decodePDFRawStream, PDFName } = await import('/vendor/pdf-lib.esm.min.js');
      const d = await PDFDocument.load(Uint8Array.from(atob(x), (c) => c.charCodeAt(0)));
      const rows = [];
      for (const [, o] of d.context.enumerateIndirectObjects()) {
        if (!(o instanceof PDFRawStream) || String(o.dict.get(PDFName.of('Subtype'))) !== '/Image') continue;
        if (String(o.dict.get(PDFName.of('Width'))) !== '40' || String(o.dict.get(PDFName.of('Height'))) !== '30') continue;
        const data = decodePDFRawStream(o).decode();
        rows.push([data[0], data[14 * 40], data[29 * 40]]); // (top row, the row at the side, bottom row)
      }
      return rows;
    }, b64);
    for (const [k, v] of Object.entries(res)) {
      check(!v.error, `Snapshot Content (${k}): copies with an inline picture across the side`, v.error || '');
      if (v.error) continue;
      const bytes = Buffer.from(v.b64, 'base64');
      const r = await inspect(bytes);
      const pix = await inlinePix(v.b64);
      const leaked = OUT.filter((w) => has(r, w));
      check(!leaked.length && !r.imgs.includes('37x23'), `Snapshot Content (${k}): nothing from outside the area`, leaked.join(', '));
      if (k === 'noImages') check(!pix.length && !r.imgs.length && has(r, 'INSIDEKEEP'), 'Snapshot Content without pictures: no pictures (inline one too), text kept', `pictures ${r.imgs.join(' ') || 'none'}`);
      if (k === 'onlyImages') check(!has(r, 'INSIDEKEEP') && pix.length === 1, 'Snapshot Content of pictures only: no text, the inline picture kept', `${pix.length} inline pictures`);
      if (k !== 'noImages') check(pix.length === 1 && pix[0][0] === 255 && pix[0][2] === 0, `Snapshot Content (${k}): the inline picture's outside row white, inside row kept`, JSON.stringify(pix));
    }
  }

  // Patterns judged on what's kept of the painted shape (80x80 tile with TILETEXT at 6,10; area
  // 50,50-150,150): a box only 10 pt of which is kept can't be sure to show the whole tile (stops: a
  // picture); a box wholly outside takes its pattern with it; a box over the whole area keeps it.
  if (!only || only.test('pattern')) {
    const res = await p.evaluate(async () => {
      const { PDFDocument, StandardFonts, PDFName } = await import('/vendor/pdf-lib.esm.min.js');
      const { snapshotContent } = await import('/src/content.js');
      const b64o = (u8) => { let t = ''; for (let i = 0; i < u8.length; i += 0x8000) t += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(t); };
      const out = {};
      const box = (r) => `/Pattern cs /P scn ${r[0]} ${r[1]} ${r[2] - r[0]} ${r[3] - r[1]} re f`;
      const cases = {
        partly: box([0, 80, 60, 120]), outside: box([0, 80, 40, 120]), over: box([0, 0, 200, 200]),
        // (none of these shows the whole tile: TILETEXT is never seen in the area)
        outline: '/Pattern CS /P SCN 4 w 55 55 90 90 re S', // (a box outline, stroked)
        clipped: 'q 100 100 10 10 re W n /Pattern cs /P scn 0 0 200 200 re f Q', // (a big fill clipped small)
        small: box([60, 60, 80, 80]), // (a small box wholly inside)
        mask: '/Pattern cs /P scn q 80 0 0 80 60 60 cm /M Do Q', // (a stencil mask painted with it)
        inlineMask: `/Pattern cs /P scn q 80 0 0 80 60 60 cm BI /W 8 /H 8 /IM true ID ${'\x00'.repeat(8)} EI Q`,
        inlineComment: `/Pattern cs /P scn q 80 0 0 80 60 60 cm BI /W 8 /H 8 /IM % note\n true ID ${'\x00'.repeat(8)} EI Q`, // (a comment inside its header)
        inlineLong: `/Pattern cs /P scn q 80 0 0 80 60 60 cm BI /W 8 /H 8 /Pad (${'x'.repeat(600)}) /IM true ID ${'\x00'.repeat(8)} EI Q`, // (a long header)
        triangle: '/Pattern cs /P scn 0 0 m 200 0 l 200 200 l 0 0 l h f', // (points on a box's corners, a triangle)
        bowtie: '/Pattern cs /P scn 0 0 m 200 200 l 200 0 l 0 200 l h f', // (crossing itself)
        repeated: '/Pattern cs /P scn 0 0 m 200 0 l 200 200 l 200 200 l h f', // (a point twice, no fourth corner)
        triClip: 'q 0 0 m 200 0 l 200 200 l 0 0 l h W n /Pattern cs /P scn 0 0 200 200 re f Q', // (a whole box clipped to a triangle)
      };
      for (const [k, ops] of Object.entries(cases)) {
        const d = await PDFDocument.create();
        const pg = d.addPage([200, 200]);
        const f = await d.embedFont(StandardFonts.Helvetica);
        const pat = d.context.register(d.context.stream('0 g 1 w 0 0 m 80 80 l S BT /F1 8 Tf 6 10 Td (TILETEXT) Tj ET', { Type: 'Pattern', PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 80, 80], XStep: 80, YStep: 80, Resources: { Font: { F1: f.ref } } }));
        pg.node.Resources().set(PDFName.of('Pattern'), d.context.obj({ P: pat }));
        pg.node.Resources().set(PDFName.of('XObject'), d.context.obj({ M: d.context.register(d.context.stream(new Uint8Array(8), { Type: 'XObject', Subtype: 'Image', Width: 8, Height: 8, ImageMask: true, BitsPerComponent: 1 })) }));
        pg.node.set(PDFName.of('Contents'), d.context.register(d.context.flateStream(`q ${ops} Q 0 g 100 100 m 120 120 l S`)));
        try { out[k] = { b64: b64o(await snapshotContent(await d.save(), 0, [50, 50, 150, 150], undefined, null)) }; } catch (err) { out[k] = { error: String(err.message || err) }; }
      }
      return out;
    });
    const hasPat = (r) => /\/Pattern\b[\s\S]*\/PatternType|\/PatternType/.test(r.text) || r.res.includes('/P');
    {
      const v = res.partly;
      const r = v.b64 && await inspect(Buffer.from(v.b64, 'base64'));
      check(v.error ? /pattern/.test(v.error) : !has(r, 'TILETEXT'), 'pattern box only partly kept: stops (made a picture) or keeps nothing of the tile unseen', v.error || 'vector');
    }
    {
      const v = res.outside;
      const r = v.b64 && await inspect(Buffer.from(v.b64, 'base64'));
      check(!v.error && !has(r, 'TILETEXT') && !/PatternType/.test(r.dicts || ''), 'pattern box wholly outside: its pattern and text go', v.error || `TILETEXT ${has(r, 'TILETEXT')}`);
    }
    {
      const v = res.over;
      const r = v.b64 && await inspect(Buffer.from(v.b64, 'base64'));
      check(!v.error && has(r, 'TILETEXT'), 'pattern box over the whole area: kept as the drawing, the tile with it', v.error || '');
    }
    // (stops, so the snapshot is a picture of what shows; or, if kept, nothing of the tile unseen)
    for (const [k, what] of Object.entries({ outline: 'a patterned box outline', clipped: 'a patterned fill clipped small', small: 'a small patterned box inside', mask: 'a stencil mask painted with a pattern', inlineMask: 'an inline stencil mask painted with a pattern', inlineComment: 'an inline stencil mask with a comment in its header', inlineLong: 'an inline stencil mask with a long header', triangle: 'a patterned triangle with points on box corners', bowtie: 'a patterned bow tie (crossing itself)', repeated: 'a patterned path with a repeated point', triClip: 'a patterned box clipped to a triangle' })) {
      const v = res[k];
      const r = v.b64 && await inspect(Buffer.from(v.b64, 'base64'));
      // (kept as the drawing, it either holds unseen tile text or, its pattern gone, loses what shows)
      check(!!v.error && /pattern/.test(v.error), `${what}: made a picture (no unseen tile text kept, nothing lost)`, v.error || `kept as the drawing, TILETEXT ${has(r, 'TILETEXT') ? 'kept' : 'gone (artwork lost)'}`);
    }
  }

  // Cut Content and Snapshot Content with only graphics and pictures (no text): a form holding two
  // pictures inside the area keeps both in the copy; the source keeps its text after the cut.
  if (!only || only.test('cut')) {
    await p.evaluate(() => { localStorage.setItem('planmark.contentKinds', JSON.stringify({ text: false, graphics: true, images: true })); });
    await p.reload();
    await p.waitForTimeout(1500);
    await p.locator('#recoverDlg button[value=later]').click({ timeout: 1000 }).catch(() => {});
    await installInspect();
    const src = await make({ formImgs: true });
    const pics = (r) => ['23x17', '19x13'].filter((x) => r.imgs.includes(x) && (r.imgVal?.[x] ?? 255) < 200);
    for (const tool of ['snapcontent', 'cutcontent']) {
      await open(src, `${tool}.pdf`);
      await p.evaluate((t) => window.planmarkHost.command(`tool:${t}`), tool);
      const pg = await p.locator('.page >> visible=true').first().boundingBox();
      await p.mouse.move(pg.x + pg.width * 0.15, pg.y + pg.height * 0.15); await p.mouse.down();
      await p.mouse.move(pg.x + pg.width * 0.85, pg.y + pg.height * 0.85, { steps: 8 }); await p.mouse.up();
      await p.waitForFunction(() => /Content (copied|cut)|Click to place it/.test(document.querySelector('#hint')?.textContent || ''), null, { timeout: 60000 }).catch(async () => console.log('  hint:', await p.evaluate(() => [document.querySelector('#hint')?.textContent, document.querySelector('dialog[open]')?.id, document.body.className].join(' / '))));
      await p.keyboard.press('Escape');
      const label = tool === 'cutcontent' ? 'Cut Content' : 'Snapshot Content';
      if (tool === 'cutcontent') {
        const after = await inspect((await saveAs('pdf')).bytes);
        check(has(after, 'INSIDEKEEP') && has(after, 'FORMTXT'), `${label}, no text: the source keeps its text after the cut`);
        check(!pics(after).length, `${label}: the cut pictures are gone from the source`, pics(after).join(' '));
      }
      await open(blank, `${tool} - into.pdf`);
      await paste();
      for (const fmt of ['pdf', 'flat']) {
        const r = await inspect((await saveAs(fmt)).bytes);
        const where = `${label}, no text${fmt === 'flat' ? ', flattened' : ', saved'}`;
        check(pics(r).length === 2, `${where}: both pictures in the form are in the copy`, `pictures ${r.imgs.join(' ')}`);
        check(!has(r, 'INSIDEKEEP') && !has(r, 'FORMTXT'), `${where}: no text in the copy`);
        check(!OUT.filter((w) => has(r, w)).length && !r.imgs.includes('37x23'), `${where}: nothing from outside the area`, OUT.filter((w) => has(r, w)).join(', '));
      }
    }
    await p.evaluate(() => { localStorage.removeItem('planmark.contentKinds'); });
  }

  // Trimming fails: a picture of the area takes its place; nothing from outside is kept.
  await run('trim fails', {}, () => box(0.15, 0.15, 0.85, 0.85), {
    before: () => p.evaluate(() => { window.__planmarkTest = { failTrim: true }; }),
    keep: [], keepImg: false,
  });
  let failLine = '';
  if (!only) for (let i = 0; i < 30 && !/trimmed=failed/.test(failLine); i++) { failLine = await report(); await p.waitForTimeout(500); }
  if (!only) check(/trimmed=failed/.test(failLine) && /snapshot=picture/.test(failLine), 'trim failed: kept as a picture, and the report says so', failLine.replace(/^\d+ /, ''));
  await p.evaluate(() => { delete window.__planmarkTest; });

  if (most.bytes) console.log(`(92% area saved in ${most.ms} ms, ${Math.round(most.bytes.length / 1024)} KB)`);
  await b.close();
  console.log(failed ? `${failed} failed` : 'all ok');
  process.exit(failed ? 1 : 0);
})();
