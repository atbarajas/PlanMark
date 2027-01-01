// Stamp artwork (imported PDF / PNG / JPG) and the built-in stamp library.
//
// Imported artwork is an "asset" with an id. Stamp markups reference it by id; the bytes are kept
// in the Tool Library (this computer) and also saved inside every PDF that uses them, so a
// stamped file still shows its stamps anywhere.
import * as pdfjsLib from '../vendor/pdf.min.mjs';

// pending: a promise while the bytes are still being made smaller (a Snapshot's trimming, which
// looks the same). Its picture is drawn from the first copy straight away (a pasted snapshot must
// show at once: waiting for the trim left it blank for seconds on a big sheet on the Mac); only the
// sharper close-ups (drawPart) wait for the trimmed copy.
const assets = new Map(); // id -> { id, kind: 'pdf'|'png'|'jpg', name, bytes, w, h, url, pending }
let onAssetReady = () => {};

export const setAssetListener = (fn) => { onAssetReady = fn; };
export const getAsset = (id) => assets.get(id);
export const allAssets = () => [...assets.values()];

export function addAsset({ id, kind, name, bytes }) {
  if (!assets.has(id)) assets.set(id, { id, kind, name, bytes });
  return assets.get(id);
}

export const toBase64Bytes = (bytes) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
export const fromBase64Bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

// Natural size (pt) and a rendered image for on-screen display.
export async function prepareAsset(a) {
  if (a.url) return a;
  if (a.quick) { await a.quick; if (a.url) return a; } // (a Snapshot's screen picture being made: it's quicker)
  // (a Snapshot being trimmed is drawn from its quick copy, a.draft: shown only, never kept)
  const cur = () => a.bytes || a.draft;
  if (!cur()) throw new Error('No artwork'); // (a Snapshot that couldn't be kept at all)
  const bytes = cur();
  // (its bytes swapped meanwhile, or a picture put in: this one is out of date, so it's not kept;
  // new bytes are drawn instead, so whoever waits on this still gets a picture)
  const stale = () => cur() !== bytes || a.url;
  const again = () => (a.url || !cur() ? a : prepareAsset(a));
  if (a.kind === 'pdf') {
    const doc = await pdfjsLib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
    try {
      const page = await doc.getPage(1);
      const vp1 = page.getViewport({ scale: 1 });
      const scale = Math.min(4, 1400 / Math.max(vp1.width, vp1.height));
      const vp = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(vp.width);
      canvas.height = Math.ceil(vp.height);
      const ctx = canvas.getContext('2d');
      await page.render({ canvasContext: ctx, viewport: vp, background: 'rgba(0,0,0,0)' }).promise;
      if (stale()) return again();
      if (fastEngine) a.solid = isSolid(ctx, Math.floor(vp.width), Math.floor(vp.height));
      a.w = vp1.width;
      a.h = vp1.height;
      a.baseScale = scale; // (a sharper picture of the part on screen is drawn when it's shown bigger: see sharpAsset)
      a.url = canvas.toDataURL('image/png');
    } finally { doc.destroy(); }
  } else {
    const url = URL.createObjectURL(new Blob([bytes], { type: a.kind === 'png' ? 'image/png' : 'image/jpeg' }));
    const img = await new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = () => reject(new Error('Unreadable image'));
      im.src = url;
    }).catch((err) => { URL.revokeObjectURL(url); throw err; });
    if (stale()) { URL.revokeObjectURL(url); return again(); }
    a.w = img.naturalWidth * 0.75; // treat image pixels as 96 dpi
    a.h = img.naturalHeight * 0.75;
    a.url = url;
  }
  return a;
}

// Whether a picture lets nothing of what's under it through (its last, part-covered dots aside).
function isSolid(ctx, w, h) {
  const d = new Uint32Array(ctx.getImageData(0, 0, Math.max(1, w), Math.max(1, h)).data.buffer);
  for (let i = 0; i < d.length; i++) if (d[i] >>> 24 < 255) return false;
  return true;
}

// Image URL for drawing on screen, or null while the asset is still being prepared.
export function assetUrl(id) {
  const a = assets.get(id);
  if (!a) return null;
  if (a.url) return a.url;
  if (!a.preparing) a.preparing = prepareAsset(a).then(() => onAssetReady(a)).catch(() => {});
  return null;
}

// Waits until these assets have a picture (or can't get one), for a drawing that's made once and not
// again when they're ready, as the screen is.
export async function assetsReady(ids) {
  await Promise.all([...new Set(ids)].map((id) => (assetUrl(id) ? null : assets.get(id)?.preparing)));
}

// ---------- PDF artwork, sharp at any size ----------
// A PDF stamp (a pasted Snapshot or Snapshot Content, a signature saved as a PDF…) is lines and text,
// so like the page under it, it should stay sharp however big it's made or however far you zoom in.
// The picture made above is only good to about its own size. When a stamp is shown bigger than that,
// the part of it on screen (plus a margin) is drawn again from the PDF at the size it's shown, the way
// the page itself is drawn, and put over the first picture.
//
// Every request is planned the same way (plan()), for looking up what's drawn and for drawing it, so
// a picture drawn for a request always answers it (else the page would ask again and again).
// Who uses a picture: each layer of markups on screen (a page's base layer, its top layer) holds the
// pictures its newest drawing shows; a new drawing of the layer replaces them, and a layer let go
// (its page scrolled away or rebuilt, its tab hidden or closed: releaseSharp) holds none. A picture
// held is never taken away: one replaced by a sharper one is only retired (no longer handed out) and
// goes once nothing holds it. Pictures not held go, oldest first, when they all add up to more than
// the budget. When even the ones held don't fit, a new one is drawn less sharp and marked as the
// best there is for now, so it isn't asked for again until room may have been made (a picture let
// go, dropped or freed: `room` moves on). It's then drawn again only if it can be sharper, so that
// can't go round and round.
const IS_WEBKIT = typeof navigator !== 'undefined' && /Apple/.test(navigator.vendor) && !/Chrome|Edg/.test(navigator.userAgent);
const MAX_PX = 16e6; // one picture (about 64 MB; WebKit can't draw a bigger canvas)
const MAX_SIDE = 8192; // nor a longer side
const BUDGET_PX = IS_WEBKIT ? 32e6 : 48e6; // all the sharp pictures together (the pages have their own)
let budgetPx = BUDGET_PX;
const KEEP_DOCS = 3; // PDF.js copies of the artwork kept open between drawings
let sharp = []; // { a, s, crop: [u0, v0, u1, v1] (shares of the artwork, from its top left), url, px, best, room, at, of: the bytes drawn }
let retired = []; // replaced but still held: kept (and counted) until nothing holds them
let wants = []; // { a, s, crop, key, pass }
const latestPass = new WeakMap(); // key (a layer of markups) -> its newest drawing pass
const holders = new Map(); // key -> { pass, held: Set of pictures its newest drawing shows, prev: the drawing before's }
let passNo = 0;
let room = 0; // moves on whenever room may have been made
let wantTimer = null;
let working = false;
let drawingFor = null; // the layer whose request is being drawn now
// The apps' own engine (macOS, PDFium), which draws a part of a busy drawing many times quicker than
// PDF.js, as it does the sheet's: open(bytes) gives { draw({ W, H, x, y, w, h }): the picture's rows as
// [{ buf, h }], top to bottom (see __render in mac/main.swift), or throws; close() }, or null if it's not used.
let fastEngine = null;
export const setFastEngine = (open) => { fastEngine = open; };
const FAST_WAIT = 6000; // ms (then PDF.js draws it instead)
const openDocs = []; // assets whose PDF.js copy is open (a.pdfDoc), least recently used first

const covers = (c, d) => c[0] <= d[0] + 1e-6 && c[1] <= d[1] + 1e-6 && c[2] >= d[2] - 1e-6 && c[3] >= d[3] - 1e-6;
const total = () => [...sharp, ...retired].reduce((n, e) => n + e.px, 0);
const inUse = (e) => [...holders.values()].some((h) => h.held.has(e));

// The part to draw and how sharp, for wanting the part `crop` of the artwork at `s` device pixels a
// point: out to a grid (so a small scroll finds the same picture again), in steps 2^¼ apart (so zooming a
// little doesn't draw it again each time), no bigger than one picture may be. The grid is sixteenths of
// the artwork, or finer where that's more than half of what's on screen: with sixteenths only, the
// piece of a snapshot of nearly a whole sheet was many screens big deep in, and so couldn't be sharp.
function plan(a, s, crop) {
  const [gx, gy] = [0, 1].map((k) => { let g = 16; while (g < 4096 && 2 / g > crop[k + 2] - crop[k]) g *= 2; return g; });
  const c = [Math.floor(crop[0] * gx) / gx, Math.floor(crop[1] * gy) / gy, Math.ceil(crop[2] * gx) / gx, Math.ceil(crop[3] * gy) / gy];
  const W = (c[2] - c[0]) * a.w;
  const H = (c[3] - c[1]) * a.h;
  const cap = Math.min(Math.sqrt(MAX_PX / Math.max(1e-6, W * H)), (MAX_SIDE - 2) / Math.max(1e-6, W), (MAX_SIDE - 2) / Math.max(1e-6, H));
  return { crop: c, s: Math.min(2 ** (Math.ceil(Math.log2(s) * 4) / 4), cap), need: Math.min(s, cap) };
}
// A picture that answers the request: it covers the part on screen and is as sharp as the plan for
// it, or is the best there was room for when the plan was the same.
// (one drawn from a Snapshot's quick copy only answers while that's still what there is)
const answers = (e, crop, p) => e.of === (e.a.bytes || e.a.draft) && covers(e.crop, crop) && (e.s >= p.need * 0.98 || (e.best >= p.need * 0.98 && e.room === room));

// A new drawing pass of the markups of `key` (a page's layer). Returns the pass number.
export function beginSharpPass(key) {
  passNo += 1;
  latestPass.set(key, passNo);
  holders.set(key, { pass: passNo, held: new Set(), prev: holders.get(key)?.held || null });
  return passNo;
}

// The drawing pass of `key` is over: pictures its drawing before held and nothing holds now may go,
// so room may have been made (only then: moving `room` on every drawing would have pictures drawn
// again and again).
export function endSharpPass(key) {
  const h = holders.get(key);
  if (!h?.prev) return;
  const freed = [...h.prev].some((e) => !h.held.has(e) && !inUse(e));
  h.prev = null;
  if (freed) room += 1;
  freeRetired();
}

// Retired pictures nothing holds any more go now.
function freeRetired() {
  const gone = retired.filter((e) => !inUse(e));
  if (!gone.length) return;
  retired = retired.filter((e) => !gone.includes(e));
  for (const e of gone) URL.revokeObjectURL(e.url);
  room += 1;
}

// A layer of markups no longer on screen (its page scrolled away, its tab hidden or closed): it holds
// no pictures now, and what it asked for and hasn't got is dropped. Returns whether it held any (the
// layer must then be drawn again before it's seen, as its pictures may go).
// Also when it had asked for one not drawn yet: it must be drawn again to ask again.
export function releaseSharp(key) {
  if (!key) return false;
  const asked = wants.some((w) => w.key === key && latestPass.get(key) === w.pass) || drawingFor === key;
  passNo += 1;
  latestPass.set(key, passNo);
  const h = holders.get(key);
  holders.delete(key);
  const held = !!h?.held.size;
  if (held) room += 1;
  freeRetired();
  return held || asked;
}

// Whether a stamp's artwork shown `sw` × `sh` screen pixels (CSS) would be drawn sharper than its
// first picture (only PDF artwork is).
export function wantsSharp(id, sw, sh) {
  const a = assets.get(id);
  if (!a?.url || a.kind !== 'pdf' || !a.w || !a.h) return false;
  const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
  return Math.max(sw / a.w, sh / a.h) * dpr > (a.baseScale || 1) * 1.05;
}

// What to draw over the artwork's first picture, for a stamp shown `sw` × `sh` screen pixels (CSS),
// of which `crop` (shares of the artwork) is on screen: { url, crop } or null (the first picture is
// enough, or nothing better is ready yet; one is then drawn and onAssetReady says so).
// pass: { key, no } from beginSharpPass, so a request from an older drawing of the page is dropped.
export function sharpAsset(id, sw, sh, crop, pass) {
  if (!wantsSharp(id, sw, sh) || !crop) return null;
  const a = assets.get(id);
  const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
  const s = Math.max(sw / a.w, sh / a.h) * dpr; // device pixels per point of the artwork
  const p = plan(a, s, crop);
  if (p.need <= (a.baseScale || 1) * 1.05) return null;
  const mine = sharp.filter((e) => e.a === a);
  const use = (e) => {
    e.at = performance.now();
    const h = pass && holders.get(pass.key);
    if (h?.pass === pass.no) h.held.add(e);
    return { url: e.url, crop: e.crop };
  };
  const good = mine.filter((e) => answers(e, crop, p)).sort((x, y) => x.px - y.px)[0];
  if (good) return use(good);
  if (pass) {
    // (requests from older drawings of the page go now, so they don't pile up while zooming)
    if (wants.length > 32) wants = wants.filter((w) => latestPass.get(w.key) === w.pass);
    wants.push({ a, s, crop, key: pass.key, pass: pass.no });
    clearTimeout(wantTimer);
    wantTimer = setTimeout(drawWanted, 150); // once zooming or scrolling settles
  }
  // Meanwhile, the sharpest one there is over the part on screen (better than the first picture).
  const some = mine.filter((e) => e.crop[0] < crop[2] && e.crop[2] > crop[0] && e.crop[1] < crop[3] && e.crop[3] > crop[1] && e.s > (a.baseScale || 1)).sort((x, y) => y.s - x.s)[0];
  return some ? use(some) : null;
}

// Lets go of a picture (its URL a little later: a page may still be showing it until it's drawn again).
// (only pictures no layer holds are dropped)
function drop(e) {
  sharp = sharp.filter((x) => x !== e);
  room += 1;
  setTimeout(() => URL.revokeObjectURL(e.url), 10000);
}

async function drawWanted() {
  wantTimer = null;
  if (working) { wantTimer = setTimeout(drawWanted, 150); return; }
  working = true;
  const done = new Set();
  const fresh = new Set(); // (drawn in this round: kept until the pages that asked have shown them)
  try {
    while (wants.length) {
      const w = wants.shift();
      // Only what the newest drawing of its page asks for (checked again before each one is drawn).
      if (latestPass.get(w.key) !== w.pass) continue;
      const { a } = w;
      const p = plan(a, w.s, w.crop);
      if (sharp.some((e) => e.a === a && answers(e, w.crop, p))) continue; // (drawn for another request meanwhile)
      // Room for it: pictures not shown now go, oldest first; if the ones shown fill the budget, it's
      // drawn as sharp as there's room for (or not at all, if that's no sharper than the first picture).
      const want = (p.crop[2] - p.crop[0]) * a.w * (p.crop[3] - p.crop[1]) * a.h * p.s * p.s;
      // (less sharp pictures of this artwork the new one will cover count as room: they're retired and
      // go once the pages show the new one, so for that moment there's up to one picture more)
      // Only those that really go count: one a page holds stays if it's sharper than the new one turns
      // out to be (it's then not counted, and the size is worked out again, never larger, until it fits).
      let olds = sharp.filter((e) => e.a === a && covers(p.crop, e.crop) && e.s < p.s && !fresh.has(e));
      let s = p.s;
      for (;;) {
        const replaced = olds.reduce((n, e) => n + e.px, 0);
        for (const e of sharp.filter((x) => !inUse(x) && !fresh.has(x) && !olds.includes(x)).sort((x, y) => x.at - y.at)) {
          if (total() - replaced + want <= budgetPx) break;
          drop(e);
        }
        const free = budgetPx - total() + replaced;
        s = want > free ? (free > 0 ? p.s * Math.sqrt(free / want) : 0) : p.s;
        const stays = olds.filter((e) => e.s > s && inUse(e)); // (kept by the replacing step below)
        if (!stays.length) break;
        olds = olds.filter((e) => !stays.includes(e));
      }
      // Counted ones nothing holds that are sharper than the new one will be go now, before it's drawn:
      // a page could take one up meanwhile, and it would then stay beside the new one.
      for (const e of olds.filter((x) => x.s > s && !inUse(x))) drop(e);
      const roomNow = room; // (as it was when the size was worked out: if room is made while it's drawn, it's looked at again)
      if (s <= (a.baseScale || 1) * 1.05) continue;
      // One there already is as sharp as there's room for now: it's the best for now (not drawn again).
      const have = sharp.filter((e) => e.a === a && e.of === (a.bytes || a.draft) && covers(e.crop, w.crop)).sort((x, y) => y.s - x.s)[0];
      if (have && have.s >= s * 0.98) { have.best = p.need; have.room = roomNow; done.add(a); continue; }
      drawingFor = w.key;
      try {
        const e = await drawPart(a, s, p.crop);
        // Not wanted any more (the page zoomed, scrolled or closed meanwhile): not kept.
        if (latestPass.get(w.key) !== w.pass) { URL.revokeObjectURL(e.url); continue; }
        e.best = s < p.s ? p.need : 0; // (less sharp than planned: the best there was room for, for now)
        e.room = roomNow;
        // A new picture replaces the ones it covers that are no sharper, and those it covers that
        // nothing holds: a held one is retired (kept until let go), the others go now.
        for (const old of sharp.filter((x) => x.a === a && x !== e && covers(e.crop, x.crop) && (x.s <= e.s || (!inUse(x) && !fresh.has(x))))) {
          sharp = sharp.filter((x) => x !== old);
          if (inUse(old) || fresh.has(old)) retired.push(old); else URL.revokeObjectURL(old.url);
        }
        sharp.push(e);
        fresh.add(e);
        done.add(a);
      } catch (err) { console.warn('Stamp artwork not drawn sharper:', err); } finally { drawingFor = null; }
    }
  } finally { working = false; }
  if (done.size) onAssetReady([...done]); // (one refresh for all of them)
  freeRetired();
}

function closeDoc(a) {
  const d = a.pdfDoc;
  a.pdfDoc = null;
  d?.then((doc) => doc.destroy()).catch(() => {});
  a.fastDoc?.doc?.close();
  a.fastDoc = null;
}
// Open now, and so kept; the ones not used for longest are closed.
function opened(a) {
  const at = openDocs.indexOf(a);
  if (at >= 0) openDocs.splice(at, 1);
  openDocs.push(a);
  while (openDocs.length > KEEP_DOCS) closeDoc(openDocs.shift());
}

// The same by the apps' engine, or null where it isn't used or can't. It draws on white, so only for
// artwork that lets nothing through (a.solid: a Snapshot of a box has white behind it), or that is cut
// to an outline we know (a.outline, as shares of the artwork: a Snapshot of a polygon).
// It can also draw a Snapshot's quick copy, before its trim is done (only to show it: see prepareAsset).
async function drawFast(a, s, crop) {
  const bytes = a.bytes || a.draft;
  if (!fastEngine || !bytes || a.noFast === bytes || !(a.solid || a.outline)) return null;
  if (a.fastDoc?.of !== bytes) { a.fastDoc?.doc?.close(); a.fastDoc = { of: bytes, doc: fastEngine(bytes) }; }
  const { doc } = a.fastDoc;
  if (!doc) return null;
  opened(a);
  const [W, H] = [a.w * s, a.h * s];
  const x0 = Math.floor(crop[0] * W);
  const y0 = Math.floor(crop[1] * H);
  const w = Math.max(1, Math.min(Math.ceil(W), Math.ceil(crop[2] * W)) - x0);
  const h = Math.max(1, Math.min(Math.ceil(H), Math.ceil(crop[3] * H)) - y0);
  let timer = null;
  try {
    const rows = await Promise.race([doc.draw({ W, H, x: x0, y: y0, w, h }), new Promise((_, no) => { timer = setTimeout(() => no(new Error('too slow')), FAST_WAIT); })]);
    const url = (!a.outline && await rawPicture(rows, w, h)) || await pngPicture(rows, w, h, a.outline?.map(([u, v]) => [u * W - x0, v * H - y0]));
    return { a, s, crop: [x0 / W, y0 / H, Math.min(1, (x0 + w) / W), Math.min(1, (y0 + h) / H)], url, px: w * h, best: 0, room: 0, at: performance.now(), of: bytes };
  } catch (err) {
    console.warn('Stamp artwork: PDF.js draws it instead of the system engine:', err?.message || err);
    a.noFast = bytes;
    a.fastDoc?.doc?.close();
    a.fastDoc = null;
    return null;
  } finally { clearTimeout(timer); }
}
// Rows of pixels as a picture with nothing to work out (a BMP is the rows with a few words before
// them: making a PNG of a screenful takes longer than drawing it). null if it can't be shown here.
async function rawPicture(rows, w, h) {
  const head = new DataView(new ArrayBuffer(122));
  const n = w * h * 4;
  head.setUint16(0, 0x424d);
  const put = (at, v) => head.setUint32(at, v, true);
  put(2, 122 + n); put(10, 122);
  put(14, 108); put(18, w); head.setInt32(22, -h, true); // (a height below zero: the first row is the top one)
  head.setUint16(26, 1, true); head.setUint16(28, 32, true); put(30, 3); put(34, n);
  put(38, 2835); put(42, 2835);
  put(54, 0xff); put(58, 0xff00); put(62, 0xff0000); put(66, 0); // (red, green, blue, as they come; no see-through)
  put(70, 0x73524742); // (sRGB)
  const url = URL.createObjectURL(new Blob([head.buffer, ...rows.map((r) => r.buf)], { type: 'image/bmp' }));
  try {
    const im = new Image();
    im.src = url;
    await im.decode(); // (also so that it shows at once)
    if (im.naturalWidth === w && im.naturalHeight === h) return url;
  } catch { /* not shown here: a PNG */ }
  URL.revokeObjectURL(url);
  return null;
}
async function pngPicture(rows, w, h, outline) {
  const canvas = document.createElement('canvas');
  try {
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    let y = 0;
    for (const r of rows) { ctx.putImageData(new ImageData(new Uint8ClampedArray(r.buf), w, r.h), 0, y); y += r.h; }
    if (outline) { // (see-through outside it)
      ctx.globalCompositeOperation = 'destination-in';
      ctx.beginPath();
      outline.forEach(([px, py], i) => ctx[i ? 'lineTo' : 'moveTo'](px, py));
      ctx.closePath();
      ctx.fill('evenodd');
    }
    return URL.createObjectURL(await new Promise((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error('No picture'))), 'image/png')));
  } finally { canvas.width = canvas.height = 0; }
}

async function drawPart(a, s, crop) {
  const fast = await drawFast(a, s, crop);
  if (fast) return fast;
  if (a.pending) await a.pending; // (before it's listed as open below, so it can't be dropped from the list meanwhile)
  if (!a.bytes) throw new Error('No artwork');
  opened(a); // (the copies kept open stay few, failed drawings included)
  const { bytes } = a;
  if (!a.pdfDoc) {
    a.pdfDoc = pdfjsLib.getDocument({ data: a.bytes.slice(), isEvalSupported: false }).promise;
    a.pdfDoc.catch(() => { a.pdfDoc = null; }); // (tried again next time)
  }
  const doc = await a.pdfDoc;
  const page = await doc.getPage(1);
  const vp = page.getViewport({ scale: s });
  const x0 = Math.floor(crop[0] * vp.width);
  const y0 = Math.floor(crop[1] * vp.height);
  const x1 = Math.min(Math.ceil(vp.width), Math.ceil(crop[2] * vp.width));
  const y1 = Math.min(Math.ceil(vp.height), Math.ceil(crop[3] * vp.height));
  const canvas = document.createElement('canvas');
  try {
    canvas.width = Math.max(1, x1 - x0);
    canvas.height = Math.max(1, y1 - y0);
    await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp, transform: [1, 0, 0, 1, -x0, -y0], background: 'rgba(0,0,0,0)' }).promise;
    const blob = await new Promise((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error('No picture'))), 'image/png'));
    // The part really drawn (whole pixels), as shares of the artwork.
    const part = [x0 / vp.width, y0 / vp.height, Math.min(1, x1 / vp.width), Math.min(1, y1 / vp.height)];
    return { a, s, crop: part, url: URL.createObjectURL(blob), px: canvas.width * canvas.height, best: 0, room: 0, at: performance.now(), of: bytes };
  } finally {
    canvas.width = canvas.height = 0; // (its memory back now, not when it's collected)
  }
}

// (for the tests) Another budget for the sharp pictures, or the usual one (null).
export const setSharpBudget = (px) => { budgetPx = px ?? BUDGET_PX; };

// (for the tests) How many sharp pictures there are, how many requests wait, and their pixels.
// id: also how sharp the sharpest picture of that artwork is (device pixels a point).
export const sharpStats = (id = null) => ({ pictures: sharp.length, retired: retired.length, waiting: wants.length, px: total(), working, held: sharp.filter(inUse).length, heldPx: [...sharp, ...retired].filter(inUse).reduce((n, e) => n + e.px, 0), openDocs: openDocs.length, s: Math.max(0, ...sharp.filter((e) => e.a.id === id).map((e) => e.s)) });

export function kindOfFile(name, bytes) {
  if (/\.pdf$/i.test(name) || (bytes[0] === 0x25 && bytes[1] === 0x50)) return 'pdf';
  if (/\.png$/i.test(name) || bytes[0] === 0x89) return 'png';
  if (/\.jpe?g$/i.test(name) || bytes[0] === 0xff) return 'jpg';
  return null;
}

// ---------- dynamic text ----------

export const STAMP_FIELDS = [
  ['{user}', 'your name or initials'], ['{date}', 'today\'s date'], ['{time}', 'the time'],
  ['{file}', 'the file name'], ['{page}', 'the page number'],
];

// `only`: just these placeholders (e.g. ['user', 'date', 'time'] first, ['file', 'page'] per page later):
// the others are left as they are, to be filled in then.
// (now: the moment it's stamped, given once for a batch, so every page carries the same date and time)
export function fillFields(text, { user = '', file = '', page = 1, now = new Date() } = {}, only = null) {
  const pad = (n) => String(n).padStart(2, '0');
  const date = `${pad(now.getMonth() + 1)}/${pad(now.getDate())}/${now.getFullYear()}`;
  const time = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  // One pass: what's put in is kept as it is (a file named "Contract {date}" stays so).
  const val = { user, date, time, file: file.replace(/\.pdf$/i, ''), page: String(page) };
  return String(text || '')
    .replace(/\{(user|date|time|file|page)\}/gi, (m, k) => (!only || only.includes(k.toLowerCase()) ? val[k.toLowerCase()] : m))
    .replace(/\s*·\s*$/, '').replace(/^\s*·\s*/, '');
}

// ---------- built-in stamps ----------

const GREEN = '#2b8a3e';
const BLUE = '#1c62b9';
const ORANGE = '#e8590c';
const RED = '#c92a2a';

export function textStampTool(name, text, color, sub = '{user} · {date}', width = 190, height = 50) {
  return {
    id: `stamp-${text.toLowerCase().replace(/[^a-z]+/g, '-')}`,
    name, mode: 'place',
    item: { type: 'stamp', kind: 'text', text, sub, color, width: 2, rect: [-width / 2, -height / 2, width / 2, height / 2] },
  };
}

export const DEFAULT_STAMPS = () => [
  textStampTool('Approved', 'APPROVED', GREEN),
  textStampTool('Approved as noted', 'APPROVED AS NOTED', GREEN, '{user} · {date}', 240),
  textStampTool('Reviewed', 'REVIEWED', BLUE),
  textStampTool('Revise and resubmit', 'REVISE AND RESUBMIT', ORANGE, '{user} · {date}', 250),
  textStampTool('Rejected', 'REJECTED', RED),
  textStampTool('Void', 'VOID', RED, '{date}', 140),
  textStampTool('Superseded', 'SUPERSEDED', RED, '{date}', 210),
  textStampTool('Not for construction', 'NOT FOR CONSTRUCTION', RED, '', 260, 40),
  textStampTool('For information only', 'FOR INFORMATION ONLY', BLUE, '', 260, 40),
  textStampTool('Preliminary', 'PRELIMINARY', ORANGE, '{date}', 200),
  textStampTool('As-built', 'AS-BUILT', BLUE, '{user} · {date}', 170),
];
