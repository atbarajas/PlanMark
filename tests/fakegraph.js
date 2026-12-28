// A OneDrive in memory that answers the Graph requests PlanMark makes (msgraph.js graph() shape:
// graph(method, path, { body, headers, raw })), for tests and for trying Projects in the browser
// preview (window.__pjFake). Files and folders by item id; paths "…/items/<id>:/a/b:/content".
export function fakeGraph({ drive = 'b!Fake', me = { name: 'Ann Lee', email: 'ann@example.com' } } = {}) {
  const items = new Map(); // id → { id, name, parent, folder, bytes, created, modified }
  let ids = 0;
  let clock = Date.now();
  let skew = 0; // (advance: the drive's clock ahead of this computer's)
  const iso = () => new Date(clock = Math.max(clock + 7, Date.now() + skew)).toISOString();
  const make = (name, parent, folder = false, bytes = new Uint8Array()) => {
    const id = `F${++ids}`;
    const at = iso();
    const x = { id, name, parent, folder, bytes, created: at, modified: at };
    items.set(id, x);
    return x;
  };
  const approot = make('PlanMark', null, true);
  const kids = (id) => [...items.values()].filter((x) => x.parent === id);
  const child = (id, name) => kids(id).find((x) => x.name.toLowerCase() === name.toLowerCase());
  const err = (status, code, message = code) => Object.assign(new Error(message), { status, code, isFake: true });
  const toBytes = (body) => (body instanceof Uint8Array ? body : typeof body === 'string' ? new TextEncoder().encode(body) : new TextEncoder().encode(JSON.stringify(body ?? '')));
  const meta = (x) => ({ id: x.id, name: x.name, size: x.bytes.length, createdDateTime: x.created, lastModifiedDateTime: x.modified, parentReference: { driveId: drive, id: x.parent }, ...(x.folder ? { folder: { childCount: kids(x.id).length } } : { file: {} }) });
  const links = new Map();

  async function graph(method, path, { body, raw = false } = {}) {
    const { GraphError } = await import('../src/msgraph.js');
    try {
      const [p, query = ''] = path.split('?');
      const fail = /conflictBehavior=fail/.test(query) || body?.item?.['@microsoft.graph.conflictBehavior'] === 'fail' || body?.['@microsoft.graph.conflictBehavior'] === 'fail';
      if (p === '/me/drive/special/approot') return meta(approot);
      if (p.startsWith('/shares/')) { const id = links.get(p.split('/')[2]); if (!id) throw err(404, 'itemNotFound'); return meta(items.get(id)); }
      if (p.startsWith('/upload/')) { // an upload session's piece
        const u = items.get(p.split('/')[2]);
        const [, a, , total] = /bytes (\d+)-(\d+)\/(\d+)/.exec(arguments[2]?.headers?.['Content-Range'] || '') || [];
        const next = new Uint8Array(+total); next.set(u.bytes.subarray(0, +a)); next.set(toBytes(body), +a);
        u.bytes = next.subarray(0, Math.max(u.bytes.length, +a + toBytes(body).length)); u.modified = iso();
        return meta(u);
      }
      const m = /^\/drives\/[^/]+\/items\/([^/:]+)(?::\/(.+?):)?(\/.*)?$/.exec(p);
      if (!m) throw err(400, 'badPath', p);
      let x = items.get(decodeURIComponent(m[1]));
      if (!x) throw err(404, 'itemNotFound');
      const segs = m[2] ? m[2].split('/').map(decodeURIComponent) : [];
      const rest = m[3] || '';
      const writing = method === 'PUT' && rest === '/content';
      for (const [i, s] of segs.entries()) {
        const last = i === segs.length - 1;
        let k = child(x.id, s);
        if (!k) {
          if (!writing && !(rest === '/createUploadSession' && last)) throw err(404, 'itemNotFound');
          k = make(s, x.id, !last);
        } else if (last && fail && (writing || rest === '/createUploadSession')) throw err(409, 'nameAlreadyExists');
        x = k;
      }
      if (rest === '/children' && method === 'GET') return { value: kids(x.id).map(meta) };
      if (rest === '/children' && method === 'POST') {
        const have = child(x.id, body.name);
        if (have) { if (fail) throw err(409, 'nameAlreadyExists'); if (body['@microsoft.graph.conflictBehavior'] === 'rename') return meta(make(`${body.name} 1`, x.id, true)); }
        return meta(have || make(body.name, x.id, !!body.folder));
      }
      if (rest === '/content' && method === 'GET') { if (x.folder) throw err(400, 'notAFile'); const b = x.bytes.slice(); return raw ? b : JSON.parse(new TextDecoder().decode(b)); }
      if (rest === '/content' && method === 'PUT') { x.bytes = toBytes(body); x.modified = iso(); return meta(x); }
      if (rest === '/createUploadSession') { x.bytes = new Uint8Array(); return { uploadUrl: `/upload/${x.id}` }; }
      if (rest === '/createLink') { const sid = `u!fake${x.id}`; links.set(sid, x.id); return { link: { webUrl: `https://fake.sharepoint.com/:f:/g/${x.id}` } }; }
      if (rest === '/invite') return { value: (body.recipients || []).map(() => ({ roles: ['write'] })) };
      if (rest === '' && method === 'DELETE') { items.delete(x.id); return {}; }
      if (rest === '' && method === 'GET') return meta(x);
      throw err(400, 'unsupported', `${method} ${path}`);
    } catch (e) {
      if (e.isFake) throw new GraphError(e.message, { status: e.status, code: e.code });
      throw e;
    }
  }
  return { graph, items, me, drive, approot, advance: (ms) => { skew += ms; clock += ms; }, shareOf: (id) => `u!fake${id}` };
}
