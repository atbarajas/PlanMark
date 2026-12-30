#!/usr/bin/env python3
"""Puts a release's signed files in the SharePoint folders PlanMark updates from, then removes older versions.

Run by GitHub's release (.github/workflows/release.yml), never by hand:
  sharepoint-release.py check   <version>   may <version> be released, how, and is it done already?
      Stops if a newer version is in any folder (an old branch never brings back a superseded release).
      Writes needed=false when every file is there and checks out (older versions are then removed, as
      after a release); otherwise needed=true and build=true (a new release) or build=false (finishing
      one already begun: its own files are copied from where they arrived, never built again).
  sharepoint-release.py publish <version>   finishes it: the record first, then the files (each kind into
      one folder before any second copy), every file downloaded again and checked, then older versions out.

One version, one build. A release's record, PlanMark-<version>.release.json in each folder, says which commit
it was built from, the SHA-256 of each file, and those of the public build that goes with it (tools/github-release.py
shows only that one). It's signed like an installer (PlanMark-<version>.release.json.sig,
a note signed with the update key) and counts only if that signature checks out against the key PlanMark trusts:
nothing unsigned in SharePoint ever decides what gets signed or kept. The signed record goes into every folder
before any file it describes. Once one exists, the version is never built again: a retry, even from a later
commit on main, only copies the recorded files (checked against the signed record before anything is signed or
uploaded) and the record itself to wherever they're missing. If a recorded file reached no folder, or files of
the version are there but no copy of its record is authentic, it stops, changing nothing: the fix is a new
version number. (A start broken off before any copy of its record was complete, signature and all, is begun
again.) A version
in the folders with no record at all (a release by hand) counts as done only if it's complete.

Which site and folders comes from the RELEASE_CONFIG secret (GitHub › Settings › Environments ›
production), so no company's paths are in the code, and config() has them hidden in the log:
  {"tenant": "<directory id>", "client": "<the uploader app's id>",
   "site": "<host>:/sites/<site>",
   "folders": [{"path": "<folder in the site's Documents library>", "files": ["mac", "x64", "arm64"]}, …]}
"mac" is the .dmg, "x64" and "arm64" the Windows zips. Older versions are removed only for the kinds a
folder gets, so a folder's other files are never touched.

Signing in needs no password: Microsoft trusts GitHub's own sign-in token for the production
environment (a federated credential on the uploader app), and the app may only write to the one site it
was given. Standard library and the openssl command only.
"""
import base64
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

GRAPH = 'https://graph.microsoft.com/v1.0'
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SUFFIX = {'mac': '.dmg', 'x64': '-x64.zip', 'arm64': '-arm64.zip'}
LOCAL = {'mac': 'dist/PlanMark-{v}.dmg', 'x64': 'dist/windows/PlanMark-{v}-x64.zip', 'arm64': 'dist/windows/PlanMark-{v}-arm64.zip'}
RELEASE_FILE = re.compile(r'^PlanMark-(\d+(?:\.\d+)*)(\.dmg|-x64\.zip|-arm64\.zip)(\.sig)?$')
RECORD = re.compile(r'^PlanMark-(\d+(?:\.\d+)*)\.release\.json(\.sig)?$')
KIND_OF = {s: k for k, s in SUFFIX.items()}
CHUNK = 320 * 1024 * 32  # 10 MiB: upload pieces must be a multiple of 320 KiB


def fail(msg):
    print(f'::error::{msg}')
    sys.exit(1)


def vtuple(v):
    return tuple(int(x) for x in v.split('.'))


def name_of(kind, version):
    return f'PlanMark-{version}{SUFFIX[kind]}'


# ---------- signatures, checked as PlanMark checks them ----------

def trusted_key_pem():
    """The public key PlanMark checks updates against, as PEM. The Mac and Windows apps must agree."""
    keys = set()
    for path, pat in (('mac/update.swift', r'updateKey = "([A-Za-z0-9+/=]+)"'), ('win/Install.cs', r'UpdateKey = "([A-Za-z0-9+/=]+)"')):
        m = re.search(pat, open(os.path.join(ROOT, path), encoding='utf-8').read())
        if not m:
            fail(f'No update key in {path}.')
        keys.add(m.group(1))
    if len(keys) != 1:
        fail('The Mac and Windows apps trust different update keys.')
    b64 = keys.pop()
    return '-----BEGIN PUBLIC KEY-----\n' + '\n'.join(b64[i:i + 64] for i in range(0, len(b64), 64)) + '\n-----END PUBLIC KEY-----\n'


def note_problem(name, sha256_hex, sig_text, pem):
    """None if sig_text is a good signed note for the file `name` whose SHA-256 is sha256_hex, else why not."""
    lines = sig_text.split('\n')
    if len(lines) < 4 or lines[0] != 'PlanMark update 1' or not lines[2].startswith('sha256 ') or not lines[3].startswith('signature '):
        return 'its .sig isn\'t a PlanMark update note'
    if lines[1] != f'file {name}':
        return f'its .sig is for {lines[1][5:]!r}'
    if lines[2][7:].lower() != sha256_hex:
        return 'it doesn\'t match its .sig (the file changed after signing, or didn\'t arrive whole)'
    try:
        sig = base64.b64decode(lines[3][10:], validate=True)
    except ValueError:
        return 'its .sig\'s signature is unreadable'
    with tempfile.TemporaryDirectory() as t:
        for f, data in (('key.pem', pem.encode()), ('note', ('\n'.join(lines[:3]) + '\n').encode()), ('sig', sig)):
            with open(os.path.join(t, f), 'wb') as out:
                out.write(data)
        r = subprocess.run(['openssl', 'dgst', '-sha256', '-verify', os.path.join(t, 'key.pem'), '-signature',
                            os.path.join(t, 'sig'), os.path.join(t, 'note')], capture_output=True)
    return None if r.returncode == 0 else 'its .sig isn\'t signed with the key PlanMark trusts'


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for block in iter(lambda: f.read(1 << 20), b''):
            h.update(block)
    return h.hexdigest()


# ---------- Microsoft Graph ----------

def request(method, url, body=None, headers=None, token=None, raw=False, stream=None):
    """A Graph call, tried again when Microsoft says it's busy. JSON in and out unless raw; stream(chunk)
    takes a download a piece at a time."""
    headers = dict(headers or {})
    if token:
        headers['Authorization'] = f'Bearer {token}'
    data = body
    if body is not None and not raw and not isinstance(body, (bytes, bytearray)):
        data = json.dumps(body).encode()
        headers['Content-Type'] = 'application/json'
    for attempt in range(6):
        req = urllib.request.Request(url, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                if stream:
                    for block in iter(lambda: r.read(1 << 20), b''):
                        stream(block)
                    return None
                text = r.read()
                return json.loads(text) if text and not raw else text
        except urllib.error.HTTPError as e:
            if e.code in (429, 500, 502, 503, 504) and attempt < 5 and not stream:
                time.sleep(int(e.headers.get('Retry-After') or 2 ** attempt))
                continue
            detail = e.read().decode(errors='replace')[:500]
            raise RuntimeError(f'{method} {url.split("?")[0]}: HTTP {e.code} {detail}') from None
        except urllib.error.URLError as e:
            if attempt < 5 and not stream:
                time.sleep(2 ** attempt)
                continue
            raise RuntimeError(f'{method} {url.split("?")[0]}: {e.reason}') from None


def sign_in(cfg):
    """A Microsoft Graph token for the uploader app, from GitHub's sign-in token for this job."""
    url, gh = os.environ.get('ACTIONS_ID_TOKEN_REQUEST_URL'), os.environ.get('ACTIONS_ID_TOKEN_REQUEST_TOKEN')
    if not url or not gh:
        fail('No GitHub sign-in token: the job needs "id-token: write".')
    assertion = request('GET', f'{url}&audience=api://AzureADTokenExchange', token=gh)['value']
    form = urllib.parse.urlencode({
        'client_id': cfg['client'], 'scope': 'https://graph.microsoft.com/.default', 'grant_type': 'client_credentials',
        'client_assertion_type': 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', 'client_assertion': assertion,
    }).encode()
    r = request('POST', f'https://login.microsoftonline.com/{cfg["tenant"]}/oauth2/v2.0/token', form,
                {'Content-Type': 'application/x-www-form-urlencoded'}, raw=True)
    return json.loads(r)['access_token']


class Library:
    """The site's Documents library, addressed by folder path."""

    def __init__(self, cfg, token):
        self.token = token
        site = request('GET', f'{GRAPH}/sites/{cfg["site"]}?$select=id', token=token)['id']
        self.drive = request('GET', f'{GRAPH}/sites/{site}/drive?$select=id', token=token)['id']

    def at(self, path):
        return f'{GRAPH}/drives/{self.drive}/root:/{urllib.parse.quote(path.strip("/"))}'

    def children(self, folder):
        names, url = {}, f'{self.at(folder)}:/children?$select=id,name,size,file&$top=200'
        while url:
            page = request('GET', url, token=self.token)
            names.update({c['name']: c for c in page['value'] if 'file' in c})
            url = page.get('@odata.nextLink')
        return names

    def download(self, item_id, sink):
        """Streams a file's bytes to sink(chunk), from its short-lived download address (no token sent there)."""
        # (asked for in full: SharePoint leaves the download address out of a $select'ed answer)
        item = request('GET', f'{GRAPH}/drives/{self.drive}/items/{item_id}', token=self.token)
        url = item.get('@microsoft.graph.downloadUrl')
        if not url:
            raise RuntimeError(f'No download address for {item.get("name", item_id)} from SharePoint.')
        request('GET', url, stream=sink)

    def upload(self, folder, name, path):
        size = os.path.getsize(path)
        target = self.at(f'{folder}/{name}')
        if size < 4 * 1024 * 1024:
            with open(path, 'rb') as f:
                item = request('PUT', f'{target}:/content?@microsoft.graph.conflictBehavior=replace', f.read(),
                               {'Content-Type': 'application/octet-stream'}, token=self.token)
        else:
            session = request('POST', f'{target}:/createUploadSession',
                              {'item': {'@microsoft.graph.conflictBehavior': 'replace'}}, token=self.token)
            with open(path, 'rb') as f:
                start = 0
                while start < size:
                    piece = f.read(CHUNK)
                    end = start + len(piece) - 1
                    # (the upload address carries its own permission: no token sent there)
                    item = request('PUT', session['uploadUrl'], piece, {
                        'Content-Length': str(len(piece)), 'Content-Range': f'bytes {start}-{end}/{size}'})
                    start = end + 1
        if not item or item.get('size') != size:
            fail(f'{folder}/{name} arrived as {item and item.get("size")} bytes, not {size}.')
        print(f'  uploaded {name}: {size:,} bytes')

    def delete(self, item_id):
        request('DELETE', f'{GRAPH}/drives/{self.drive}/items/{item_id}', token=self.token, raw=True)


def remote_state(lib, have, name, pem):
    """(SHA-256 if `name` and its .sig are there and check out else None, why not, the file's own SHA-256 if it's there)."""
    if name not in have:
        return None, 'missing' if name + '.sig' not in have else 'a .sig without its file', None
    h = hashlib.sha256()
    lib.download(have[name]['id'], h.update)
    sha = h.hexdigest()
    if name + '.sig' not in have:
        return None, 'the file without its .sig', sha
    sig = bytearray()
    lib.download(have[name + '.sig']['id'], sig.extend)
    problem = note_problem(name, sha, sig.decode('utf-8', errors='replace'), pem)
    return (None, problem, sha) if problem else (sha, None, sha)


# ---------- the steps ----------

def hide(cfg):
    """Has GitHub show *** for the company's names in the log, which anyone can read in a public repository
    (the secret itself is hidden, but not each value in it)."""
    host = cfg['site'].split(':')[0]
    values = {cfg['tenant'], cfg['client'], cfg['site'], host, host.split('.')[0]}
    for f in cfg['folders']:
        values |= {f['path'], f['path'].strip('/')}
    for v in sorted(values | {urllib.parse.quote(v) for v in values}, key=len, reverse=True):
        if v:
            print('::add-mask::' + v.replace('%', '%25'), flush=True)


def config():
    try:
        cfg = json.loads(os.environ.get('RELEASE_CONFIG') or '')
        assert cfg['tenant'] and cfg['client'] and cfg['site'] and cfg['folders']
        for f in cfg['folders']:
            assert f['path'] and f['files'] and all(k in SUFFIX for k in f['files'])
        hide(cfg)
        return cfg
    except Exception:
        fail('RELEASE_CONFIG is missing or not filled in right (see tools/sharepoint-release.py).')


def listings(cfg, lib, version):
    """Each folder's files; stops if a newer version than `version` is in any of them (begun or done)."""
    out = []
    for f in cfg['folders']:
        try:
            have = lib.children(f['path'])
        except RuntimeError as e:
            fail(f'Can\'t open the folder "{f["path"]}": {e}')
        for name in have:
            m, r = RELEASE_FILE.match(name), RECORD.match(name)
            newer = (m and KIND_OF[m.group(2)] in f['files'] and vtuple(m.group(1)) > vtuple(version)) or (r and vtuple(r.group(1)) > vtuple(version))
            if newer:
                fail(f'{f["path"]} already has {name}, newer than {version}: a superseded version isn\'t released again.')
        out.append((f, have))
    return out


def record_name(version):
    return f'PlanMark-{version}.release.json'


def read_records(lib, folders, version, pem):
    """The release record for `version`, authenticated: (record, its bytes, its .sig's bytes, {folder: why not
    good}), or (None, None, None, …) if no folder has a good one. A copy counts only when its .sig is a note,
    signed with the key PlanMark trusts, naming the record file and giving its SHA-256: the same check as an
    installer's, so nothing unsigned in SharePoint ever decides what gets signed. Good copies must agree."""
    name, good, bad = record_name(version), {}, {}
    for f, have in folders:
        if name not in have and name + '.sig' not in have:
            bad[f['path']] = 'missing'
            continue
        if name not in have or name + '.sig' not in have:
            bad[f['path']] = 'half there (the record without its .sig, or the other way round)'
            continue
        data, sig = bytearray(), bytearray()
        lib.download(have[name]['id'], data.extend)
        lib.download(have[name + '.sig']['id'], sig.extend)
        if p := note_problem(name, hashlib.sha256(bytes(data)).hexdigest(), sig.decode('utf-8', errors='replace'), pem):
            bad[f['path']] = f'not authentic: {p}'
            continue
        try:
            rec = json.loads(bytes(data))
            assert rec['version'] == version and all(re.fullmatch(r'[0-9a-f]{64}', x['sha256']) for x in rec['files'].values())
            assert not rec.get('public') or re.fullmatch(r'[0-9a-f]{40}', rec['commit'])
            assert all(re.fullmatch(r'[0-9a-f]{64}', h) and RELEASE_FILE.match(n) for n, h in rec.get('public', {}).items())
        except Exception:
            bad[f['path']] = 'signed, but not a release record for this version'
            continue
        good.setdefault(bytes(data), (rec, bytes(data), bytes(sig), []))[3].append(f['path'])
    if len(good) > 1:
        fail(f'The folders hold different signed records for {version}: release a new version.')
    for path, why in bad.items():
        if why != 'missing':
            print(f'::warning::{path}/{name}: {why}. It\'s ignored, and replaced if the release goes on.')
    if not good:
        return None, None, None, bad
    rec, data, sig, _ = next(iter(good.values()))
    return rec, data, sig, bad


def survey(lib, folders, version, pem):
    """{(folder path, kind): (SHA-256 or None, problem or None, file's SHA-256)} for every file this release puts somewhere."""
    return {(f['path'], k): remote_state(lib, have, name_of(k, version), pem) for f, have in folders for k in f['files']}


def delivered(state):
    """Whether any file of this version is in any folder (checking out or not)."""
    return any(problem != 'missing' for _, problem, _ in state.values())


def assess(cfg, record, bad_records, state, folders, version, local_sha=None):
    """What's left to do, as (needed, build). Stops, changing nothing, wherever finishing would mix builds or
    rest on anything not authenticated. local_sha: files here (the release job's own run), which count as a
    source only if they're the recorded build."""
    names = {n for _, have in folders for n in have}
    any_record_file = record_name(version) in names or record_name(version) + '.sig' in names
    if not record and not delivered(state):
        # No authentic record, and nothing of this version in any folder: a new build. (Only unauthenticated
        # leftovers of a broken-off start can be here, and they're replaced.) Once a signed record exists, its
        # build is the version for good, even if every installer has since gone: missing installers don't
        # prove nobody installed it, so it's only ever finished with its recorded files, or stopped.
        return True, True
    if not record:
        if any_record_file:
            fail(f'{version} is partly in the folders, and no copy of its release record is authentic: it can\'t be '
                 f'finished safely. Release a new version.')
        by_kind = {}
        for (path, k), (sha, problem, _) in state.items():
            by_kind.setdefault(k, set()).add(sha)
        if all(sha for sha, _, _ in state.values()) and all(len(s) == 1 for s in by_kind.values()):
            return False, False  # released by hand, complete and consistent
        fail(f'{version} is partly in the folders with no release record (a release by hand?): finish it by hand, '
             f'or release a new version.')
    missing = []
    for (path, k), (sha, problem, _) in state.items():
        want = record['files'].get(k)
        if not want:
            fail(f'{path} gets {SUFFIX[k]} files, but release {version} was begun without one: release a new version.')
        if sha and sha != want['sha256']:
            fail(f'{path}/{name_of(k, version)} isn\'t the build recorded for {version} (commit {record["commit"][:7]}): release a new version.')
        if not sha:
            missing.append(k)
    for k in set(missing):
        # (a recorded file that arrived without its .sig counts: the release job signs it again, having checked
        # it against the authenticated record)
        if not any(fs == record['files'][k]['sha256'] for (_, k2), (_, _, fs) in state.items() if k2 == k) \
                and (local_sha or {}).get(k) != record['files'][k]['sha256']:
            fail(f'{name_of(k, version)} from commit {record["commit"][:7]} reached no folder, so release {version} '
                 f'can\'t be finished without building it again. Release a new version (nothing was changed).')
    return bool(missing) or bool(bad_records), False


def remove_older(lib, folders, version):
    """In each folder, older versions of the kinds it gets, and older release records (signatures first, so a
    half-removed release is never offered). Other kinds, and any other file, are left as they are."""
    for f, have in folders:
        old = []
        for name, item in have.items():
            m, r = RELEASE_FILE.match(name), RECORD.match(name)
            if m and KIND_OF[m.group(2)] in f['files'] and vtuple(m.group(1)) < vtuple(version):
                old.append((0 if m.group(3) else 1, name, item['id']))
            elif r and vtuple(r.group(1)) < vtuple(version):
                old.append((2 if r.group(2) else 3, name, item['id']))
        for _, name, item_id in sorted(old):
            lib.delete(item_id)
            print(f'  removed {f["path"]}/{name}')


def outputs(**kv):
    with open(os.environ.get('GITHUB_OUTPUT', os.devnull), 'a') as out:
        for k, v in kv.items():
            out.write(f'{k}={v}\n')


def public_sums(version):
    """{name: SHA-256} of this run's public build, from the job that made it (SUMS, as sha256sum writes it)."""
    found = re.findall(r'^([0-9a-f]{64})  (\S+)$', os.environ.get('SUMS', ''), re.M)
    sums = {n: h for h, n in found}
    if len(found) != 3 or set(sums) != {name_of(k, version) for k in SUFFIX}:
        fail('No checksums of the three files of the public build.')
    return sums


def tell_public(record):
    """For the job that shows the public build: which one the signed record says belongs to this release."""
    if record and record.get('public'):
        outputs(commit=record['commit'], public=', '.join(f'{h} {n}' for n, h in sorted(record['public'].items())))


def look(cfg, lib, version, pem, local_sha=None):
    folders = listings(cfg, lib, version)
    record, data, sig, bad = read_records(lib, folders, version, pem)
    state = survey(lib, folders, version, pem)
    needed, build = assess(cfg, record, bad, state, folders, version, local_sha)
    return folders, record, data, sig, bad, state, needed, build


def check(version):
    cfg, pem = config(), trusted_key_pem()
    lib = Library(cfg, sign_in(cfg))
    folders, record, _, _, bad, _, needed, build = look(cfg, lib, version, pem)
    outputs(needed=str(needed).lower(), build=str(build).lower())
    tell_public(record)
    if not needed:
        print(f'{version} is in every folder already, with its signed record, and checks out.')
        remove_older(lib, folders, version)
    elif build:
        print(f'{version} is new: it will be built from this commit.')
    else:
        print(f'{version} was begun from commit {record["commit"][:7]} (its signed record): it\'ll be finished with '
              f'its recorded files and record, not built again.')


def sign_here(path):
    """Signs a file with the update key this job was given (tools/sign-update.sh); stops if there's none."""
    if not os.environ.get('PLANMARK_SIGNING_KEY'):
        fail(f'{os.path.basename(path)} needs signing, and there\'s no key here.')
    subprocess.run([os.path.join(os.path.dirname(os.path.abspath(__file__)), 'sign-update.sh'), path], check=True)


def publish(version):
    cfg, pem = config(), trusted_key_pem()
    kinds = sorted({k for f in cfg['folders'] for k in f['files']})
    local = {k: os.path.join(ROOT, LOCAL[k].format(v=version)) for k in kinds}
    local_sha = {k: sha256_file(p) for k, p in local.items() if os.path.isfile(p) and os.path.isfile(p + '.sig')}
    lib = Library(cfg, sign_in(cfg))
    folders, record, rec_data, rec_sig, bad, state, needed, build = look(cfg, lib, version, pem, local_sha)
    os.makedirs(os.path.join(ROOT, 'dist', 'windows'), exist_ok=True)
    rec_path = os.path.join(ROOT, 'dist', record_name(version))
    todo = [(f, k) for f, _ in folders for k in f['files'] if not state[(f['path'], k)][0]]
    if build:
        # A new release: this run's signed files, each checked, then its record, signed, into every folder.
        if record:  # (assess never asks for this; kept as a guard: an authentic record is never replaced)
            fail(f'{version} already has a signed release record: it isn\'t built again. Release a new version.')
        for k, path in local.items():
            if k not in local_sha:
                fail(f'{LOCAL[k].format(v=version)} or its .sig wasn\'t made.')
            with open(path + '.sig', encoding='utf-8', errors='replace') as s:
                if p := note_problem(os.path.basename(path), local_sha[k], s.read(), pem):
                    fail(f'{os.path.basename(path)} wasn\'t signed right: {p}.')
        record = {'version': version, 'commit': os.environ.get('GITHUB_SHA', ''), 'run': os.environ.get('GITHUB_RUN_ID', ''),
                  'public': public_sums(version),
                  'files': {k: {'name': os.path.basename(p), 'sha256': local_sha[k], 'size': os.path.getsize(p)} for k, p in local.items()}}
        with open(rec_path, 'w') as out:
            json.dump(record, out, indent=1, sort_keys=True)
        sign_here(rec_path)
        bad = {f['path']: 'new' for f, _ in folders}
        print(f'Release {version}: commit {record["commit"][:7]}, record signed.')
    elif needed:
        with open(rec_path, 'wb') as out:
            out.write(rec_data)
        with open(rec_path + '.sig', 'wb') as out:
            out.write(rec_sig)
    if needed:
        with open(rec_path, 'rb') as r, open(rec_path + '.sig', encoding='utf-8', errors='replace') as s:
            if p := note_problem(record_name(version), hashlib.sha256(r.read()).hexdigest(), s.read(), pem):
                fail(f'The release record isn\'t signed right: {p}.')
        # The signed record into every folder that lacks a good copy, before any file it describes.
        for f, _ in folders:
            if f['path'] in bad:
                lib.upload(f['path'], record_name(version), rec_path)
                lib.upload(f['path'], record_name(version) + '.sig', rec_path + '.sig')
    if needed and not build:
        # Finishing one begun earlier: its recorded files, from a folder they reached (or this run's own, if it is
        # that very build). Each checked against the authenticated record before anything is signed or uploaded.
        for k in sorted({k for _, k in todo}):
            want = record['files'][k]['sha256']
            if local_sha.get(k) == want:
                print(f'  {name_of(k, version)}: the recorded build, from this run')
                continue
            good = [(f, have) for f, have in folders if k in f['files'] and state[(f['path'], k)][0] == want]
            src, have = (good or [(f, have) for f, have in folders if k in f['files'] and state[(f['path'], k)][2] == want])[0]
            with open(local[k], 'wb') as out:
                lib.download(have[name_of(k, version)]['id'], out.write)
            if sha256_file(local[k]) != want:
                fail(f'{name_of(k, version)} changed while it was copied from {src["path"]}: nothing was signed.')
            if good:
                with open(local[k] + '.sig', 'wb') as out:
                    lib.download(have[name_of(k, version) + '.sig']['id'], out.write)
            else:  # it arrived, but its .sig didn't: signed again here, being the very file the signed record names
                sign_here(local[k])
            with open(local[k] + '.sig', encoding='utf-8', errors='replace') as sig:
                if p := note_problem(name_of(k, version), sha256_file(local[k]), sig.read(), pem):
                    fail(f'{name_of(k, version)}, copied from {src["path"]}: {p}.')
            print(f'  {name_of(k, version)}: the recorded build, copied from {src["path"]}' + ('' if good else ' and signed again'))
    if needed:
        for k in sorted({k for _, k in todo}):
            if not os.path.isfile(local[k]) or sha256_file(local[k]) != record['files'][k]['sha256']:
                fail(f'{name_of(k, version)} here isn\'t the build recorded for {version}: nothing more was uploaded.')
        # Each kind into one folder first, so it's somewhere before any second copy; then the rest. The installer
        # goes before its .sig, so PlanMark never sees a signature for a file still arriving.
        first = {}
        for f, k in todo:
            first.setdefault(k, (f, k))
        for f, k in list(first.values()) + [x for x in todo if x not in first.values()]:
            lib.upload(f['path'], name_of(k, version), local[k])
            lib.upload(f['path'], name_of(k, version) + '.sig', local[k] + '.sig')
    # Downloaded again and checked, every one (the signed record in every folder, the same everywhere, and every
    # file the build it records), before anything old goes.
    folders = listings(cfg, lib, version)
    final, _, _, bad = read_records(lib, folders, version, pem)
    if not final or bad or (record and final != record):
        fail(f'After uploading, the signed release record isn\'t in every folder ({", ".join(bad) or "it differs"}). Nothing old was removed.')
    for (path, k), (sha, problem, _) in survey(lib, folders, version, pem).items():
        if sha != final['files'][k]['sha256']:
            fail(f'{path}/{name_of(k, version)} doesn\'t check out after uploading: {problem or "not the recorded build"}. Nothing old was removed.')
    print('Every file and record downloaded again and checked.')
    remove_older(lib, folders, version)
    tell_public(final)
    print(f'PlanMark {version} is released.')


if __name__ == '__main__':
    if len(sys.argv) != 3 or sys.argv[1] not in ('check', 'publish') or not re.fullmatch(r'\d+(\.\d+)*', sys.argv[2]):
        fail('Usage: sharepoint-release.py check|publish <version>')
    try:
        (check if sys.argv[1] == 'check' else publish)(sys.argv[2])
    except RuntimeError as e:
        fail(str(e))
