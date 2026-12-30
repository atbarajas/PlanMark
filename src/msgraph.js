// Microsoft sign-in and Microsoft Graph (OneDrive), for live sessions and Projects.
//
// The app does the signing in and holds the tokens (mac/msauth.swift, win/MsAuth.cs): the page only
// asks for Graph requests by path, and never sees a token. Adapted from redcolumn's OneDrive client
// (apps/web/src/studio/drive/onedrive.ts) and Account page (components/AccessPrefs.tsx), Copyright
// Colby Gallagher and the redcolumn contributors, Apache License 2.0 (vendor/NOTICE-redcolumn.txt).
// Changed: plain JS over the app's own sign-in (no MSAL); waits when Microsoft says to slow down
// (429/503 with Retry-After), which redcolumn doesn't.

const HOST = window.webkit?.messageHandlers?.host || window.planmarkWinHost || null;

// What each level of access allows, for Preferences › Account (and the "more access" question).
export const MS_LEVELS = [
  { name: 'PlanMark\'s own folder', scope: 'Files.ReadWrite.AppFolder',
    allows: 'Read and write only the PlanMark folder in your OneDrive (Apps › PlanMark). Nothing else in your OneDrive.',
    usedFor: 'Starting live sessions and Projects of your own.' },
  { name: 'Your files', scope: 'Files.ReadWrite',
    allows: 'Read and write the files in your own OneDrive, and share them.',
    usedFor: 'Inviting people: making a sharing link for a session or Project folder.' },
  { name: 'Files shared with you', scope: 'Files.ReadWrite.All',
    allows: 'Also read and write files other people have shared with you.',
    usedFor: 'Joining someone else\'s live session or Project.' },
];

export const msAvailable = () => !!HOST;

const call = (msg) => {
  if (!HOST) return Promise.reject(new Error('Microsoft sign-in works in the PlanMark app (not in a web browser).'));
  return HOST.postMessage(msg);
};

export const msStatus = () => (HOST ? call({ cmd: 'msStatus' }) : Promise.resolve({ signedIn: false }));
export const msSignIn = ({ clientId, tenant, level = 0 }) => call({ cmd: 'msSignIn', clientId: (clientId || '').trim(), tenant: (tenant || '').trim(), level });
export const msSignOut = (everywhere = false) => call({ cmd: 'msSignOut', everywhere });

// An error from Graph: .status (HTTP), .code (Graph's error code), .signIn (signing in again, or for
// more access, would fix it), .level (the access it needed).
export class GraphError extends Error {
  constructor(message, { status = 0, code = '', signIn = false, level = 0 } = {}) {
    super(message);
    Object.assign(this, { status, code, signIn, level });
  }
}

const b64 = (bytes) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const unb64 = (s) => Uint8Array.from(atob(s || ''), (c) => c.charCodeAt(0));
const inTime = (p, ms) => {
  let t;
  return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error('Couldn\'t reach Microsoft: no answer.')), ms); })]).finally(() => clearTimeout(t));
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// How long Microsoft asked us to wait (Retry-After: seconds, or a date), all of it; 1 s, 2 s, 4 s… if it didn't say.
export function retryDelay(retryAfter, attempt) {
  const n = Number(retryAfter);
  if (retryAfter != null && retryAfter !== '' && Number.isFinite(n)) return Math.max(0, n) * 1000;
  const when = Date.parse(retryAfter || '');
  if (Number.isFinite(when)) return Math.max(0, when - Date.now());
  return Math.min(30000, 1000 * 2 ** attempt);
}

// Microsoft asking to slow down is about everything sent, not one request: refused requests count
// towards its limit too. So when one is refused, all of them wait, for as long as Microsoft said. Then they go
// one at a time, in the order they came (one refused again goes to the back), until one is let through.
// Each waits only so long in all (patience); then it's given up on, and is never sent.
// (since: the first refusal of this run, at: the latest, count: how many waits in a row, line: those
// waiting, first: whether one is sent and not finished yet, ring: wakes the line)
// The others wait for that one to finish in the app, with no limit here: a big download can take many minutes
// (its time starts again when Microsoft passes it on to another address). The app always answers, if only to
// say that it gave up, and each one waiting has its own patience.
const slow = { until: 0, since: 0, at: 0, count: 0, line: [], first: false, ring: () => {}, bell: null };
const PATIENCE = 5 * 60000;
const newBell = () => { const was = slow.ring; slow.bell = new Promise((r) => { slow.ring = r; }); was(); };
newBell();
/** Whether Microsoft has asked PlanMark to slow down: null, or { since, left: ms until it tries again }. */
export const slowedDown = () => (slow.count ? { since: slow.since, left: Math.max(0, slow.until - Date.now()) } : null);
/** When it last did (ms, 0: not since PlanMark was opened). */
export const slowedLast = () => slow.at;
/** A wait in words: "about 25 seconds". */
export function waitWords(ms) {
  const n = Math.max(1, Math.ceil(ms / 1000));
  if (n > 90) return `about ${Math.round(n / 60)} minutes`;
  return n === 1 ? 'a second' : `about ${n < 10 ? n : Math.ceil(n / 5) * 5} seconds`;
}
function refused(sent, ms) {
  const now = Date.now();
  if (!slow.count) { slow.since = now; slow.count = 1; } else if (sent >= slow.at) slow.count++; // (not once for each request already on its way)
  slow.at = now;
  slow.until = Math.max(slow.until, now + ms);
}
// Waits for its turn, at most patience ms (then it throws, with nothing sent). Returns { waited: ms, answered: what
// to call once the app is done with this request: answered, or failed }.
async function myTurn(patience) {
  if (!slow.count && !slow.line.length) return { waited: 0, answered: () => {} };
  const me = {};
  const from = Date.now();
  slow.line.push(me);
  try {
    for (;;) {
      const now = Date.now();
      if (now < slow.at) { slow.until -= slow.at - now; slow.at = now; } // (the computer's clock put back)
      const left = slow.until - now;
      const mine = Math.min(patience, patience - (now - from));
      if (left <= 0 && !slow.count) return { waited: now - from, answered: () => {} };
      if (mine <= 0 || left > mine) throw new GraphError(`Microsoft asked PlanMark to slow down (too many requests to OneDrive). Try again in ${waitWords(Math.max(left, 1000))}.`, { status: 429, code: 'slowedDown' });
      if (left <= 0 && !slow.first && slow.line[0] === me) {
        slow.first = true;
        return { waited: now - from, answered: () => { slow.first = false; newBell(); } };
      }
      await Promise.race([slow.bell, sleep(Math.max(20, Math.min(1000, mine, left > 0 ? left : 1000)))]);
    }
  } finally { slow.line.splice(slow.line.indexOf(me), 1); newBell(); }
}

/**
 * One Graph request. path: '/me/drive/…' (or a full link Graph gave, e.g. @odata.nextLink).
 * body: an object (sent as JSON), a Uint8Array, or a string. Answers the parsed JSON (or the bytes,
 * with { raw: true }), with .etag. Throttled requests (429, 503) wait and try again, up to 4 times, and
 * so does everything else meanwhile (see slow above).
 * patience: ms it waits for its turn, in all, when Microsoft has asked for a wait. Longer than that: an
 * error (429, slowedDown), and it isn't sent.
 * send: the app's request (tests pass their own).
 */
export async function graph(method, path, { body, headers = {}, level = 0, raw = false, send = call, tries = 4, timeout = 0, patience = PATIENCE } = {}) {
  const h = { ...headers };
  let data = '';
  if (body instanceof Uint8Array) data = b64(body);
  else if (typeof body === 'string') { data = b64(new TextEncoder().encode(body)); h['Content-Type'] ||= 'text/plain'; }
  else if (body !== undefined) { data = b64(new TextEncoder().encode(JSON.stringify(body))); h['Content-Type'] ||= 'application/json'; }
  let waited = 0;
  for (let attempt = 0; ; attempt++) {
    const turn = await myTurn(patience - waited);
    waited += turn.waited;
    const sent = Date.now();
    const asked = (async () => {
      try {
        const r = await send({ cmd: 'graph', method, path, headers: h, body: data, level, ...(timeout ? { timeout } : {}) });
        const after = r?.headers?.['retry-after'];
        if (r?.status === 429 || (r?.status === 503 && after)) refused(sent, retryDelay(after, sent >= slow.at ? slow.count : Math.max(0, slow.count - 1)));
        else if (r?.status && r.status < 500 && !r.signIn && sent >= slow.at) { slow.count = 0; slow.until = 0; }
        return r;
      } finally { turn.answered(); } // (also when reading was given up on below: it's still under way until now)
    })();
    // (the app gives up after timeout seconds. Should it not, reading is given up on here; never a write,
    // which could still arrive later, over a newer one)
    const r = await (timeout && method === 'GET' ? inTime(asked, (timeout + 5) * 1000) : asked);
    if (r?.signIn) throw new GraphError(r.error || 'Sign in to Microsoft first.', { status: 401, signIn: true, level });
    const status = r?.status || 0;
    if ((status === 429 || status === 503) && attempt < tries - 1) {
      if (status === 503 && !r.headers?.['retry-after']) await sleep(retryDelay(null, attempt)); // (OneDrive in trouble, not asking for less)
      continue; // (else: myTurn waits)
    }
    const bytes = unb64(r?.body);
    if (status >= 200 && status < 300) {
      if (raw) return Object.assign(bytes, { etag: r.headers?.etag });
      if (!bytes.length) return { etag: r.headers?.etag };
      const json = JSON.parse(new TextDecoder().decode(bytes));
      if (json && typeof json === 'object' && r.headers?.etag && !json.etag) Object.defineProperty(json, 'etag', { value: r.headers.etag });
      return json;
    }
    let err = {};
    try { err = JSON.parse(new TextDecoder().decode(bytes)).error || {}; } catch { /* not JSON */ }
    // 403 for your own folder, or 404 for something shared with you, can mean "more access needed".
    throw new GraphError(err.message || `Microsoft answered ${status}.`, { status, code: err.code || '', level });
  }
}

// Every item in a folder (following Graph's pages).
export async function listChildren(path, opts = {}) {
  const out = [];
  let next = `${path}/children?$top=999`;
  while (next) {
    const page = await graph('GET', next, opts);
    out.push(...(page.value || []));
    next = page['@odata.nextLink'] || null;
  }
  return out;
}

// A sharing link (1drv.ms / sharepoint.com) as Graph's share id: "u!" + base64url of the link.
export function shareIdFromUrl(url) {
  const s = btoa(unescape(encodeURIComponent(String(url).trim())));
  return `u!${s.replace(/=+$/, '').replace(/\//g, '_').replace(/\+/g, '-')}`;
}
