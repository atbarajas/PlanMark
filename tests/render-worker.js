// The page pictures of a built Mac app show signatures, push buttons and read-only form fields, and none
// of the fields people fill in (the page lays its own over those), hidden ones or ones for paper only (No View). Needs a Mac; opens no window.
//   mac/build.sh
//   node tests/render-worker.js dist/PlanMark.app
// The same check for the Windows code runs with win/pdfium-check (see its Program.cs, --forms).
// tests/fixtures/form-boxes.pdf: what must be drawn is red, what mustn't is blue. Page 1 has every kind;
// pages 2 to 8 a signature each, further along each time (more pages than a helper keeps open).
const { spawn } = require('child_process');
const path = require('path');

const app = process.argv[2];
if (!app) { console.log('Which app? node tests/render-worker.js dist/PlanMark.app'); process.exit(1); }
const pdf = path.join(__dirname, 'fixtures', 'form-boxes.pdf');
const proc = spawn(app.endsWith('.app') ? path.join(app, 'Contents/MacOS/PlanMark') : app, ['--render-worker'], { stdio: ['pipe', 'pipe', 'inherit'] });
proc.on('error', (e) => { console.log(`Couldn't start it: ${e.message}`); process.exit(1); });

let buf = Buffer.alloc(0);
let wake = () => {};
proc.stdout.on('data', (d) => { buf = Buffer.concat([buf, d]); wake(); });
proc.on('exit', (code) => { if (!finished) { console.log(`FAIL the helper stopped (${code})`); process.exit(1); } });
let finished = false;
const more = () => new Promise((ok) => { wake = ok; });
async function ask(req) {
  proc.stdin.write(`${JSON.stringify(req)}\n`);
  let nl;
  while ((nl = buf.indexOf(10)) < 0) await more();
  const head = JSON.parse(buf.subarray(0, nl));
  while (buf.length < nl + 1 + head.len) await more();
  const body = buf.subarray(nl + 1, nl + 1 + head.len);
  buf = buf.subarray(nl + 1 + head.len);
  return { ...head, body };
}

let bad = 0;
const check = (name, ok, got) => { if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `: ${got}`}`); };
const BOX = 40 * 40;
function count(px) {
  const n = { red: 0, blue: 0 };
  for (let i = 0; i < px.length; i += 4) {
    if (px[i] > 200 && px[i + 1] < 60 && px[i + 2] < 60) n.red++;
    if (px[i + 2] > 200 && px[i] < 60 && px[i + 1] < 60) n.blue++;
  }
  return n;
}
const isRed = (px, w, x, y) => { const i = (y * w + x) * 4; return px[i] > 200 && px[i + 1] < 60 && px[i + 2] < 60; };

(async () => {
  const open = await ask({ op: 'open', id: 'a', path: pdf });
  check('opens', open.ok && open.pages === 8, JSON.stringify(open.err || open.pages));
  // Two rounds: the second draws pages that were closed and opened again.
  for (const round of [1, 2]) {
    for (let p = 0; p < 8; p++) {
      const turned = p === 2; // (page 3 lies on its side)
      const [w, h] = turned ? [100, 360] : [360, 100];
      const r = await ask({ op: 'page', id: 'a', p, W: w, H: h, x: 0, y: 0, w, h });
      const n = count(r.body);
      const want = (p === 0 ? 4 : 1) * BOX;
      const spots = p === 0 ? [30, 80, 180, 230] : [10 + 30 * p + 20];
      const there = r.ok && spots.every((x) => (turned ? isRed(r.body, w, 30, x) : isRed(r.body, w, x, 70)));
      check(`round ${round}, page ${p + 1}`, there && Math.abs(n.red - want) < 200 && n.blue === 0, JSON.stringify({ ok: r.ok, there, ...n, want }));
    }
  }
  // Zoomed in, a page is asked for in pieces: a piece has to match the same part of the whole.
  const whole = await ask({ op: 'page', id: 'a', p: 0, W: 720, H: 200, x: 0, y: 0, w: 720, h: 200 });
  const piece = await ask({ op: 'page', id: 'a', p: 0, W: 720, H: 200, x: 50, y: 110, w: 90, h: 60 });
  let off = 0;
  for (let y = 0; y < 60; y++) for (let x = 0; x < 360; x++) if (Math.abs(piece.body[y * 360 + x] - whole.body[(y + 110) * 2880 + 200 + x]) > 2) off++;
  check('a piece matches the whole page', off === 0 && count(piece.body).red > 0, `${off} different`);
  check('closes', (await ask({ op: 'close', id: 'a' })).ok, 'no');
  finished = true;
  proc.stdin.end();
  console.log(bad ? `${bad} failed` : 'All passed');
  process.exit(bad ? 1 : 0);
})();
