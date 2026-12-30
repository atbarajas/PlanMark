# Tests what a release uses, against a made-up GitHub on this computer. Nothing is sent anywhere:
#   python3 -I tools/release-test.py
import hashlib
import http.server
import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile
import threading
import urllib.parse

HERE = pathlib.Path(__file__).resolve().parent
V = '2026.12.23'
COMMIT = 'a' * 40
FILES = {f'PlanMark-{V}{s}': s.encode() * 50 for s in ('.dmg', '-x64.zip', '-arm64.zip')}
SUMS = '\n'.join(f'{hashlib.sha256(d).hexdigest()}  {n}' for n, d in FILES.items())
OTHER = {n: d + b'other' for n, d in FILES.items()}  # (another build of the same version)
OTHER_SUMS = '\n'.join(f'{hashlib.sha256(d).hexdigest()}  {n}' for n, d in OTHER.items())
record = lambda sums, commit=COMMIT: {'COMMIT': commit, 'PUBLIC': ', '.join(x.replace('  ', ' ') for x in sums.split('\n'))}
failed = 0


class GitHub(http.server.BaseHTTPRequestHandler):
    """Releases and runs, as far as tools/github-release.py uses them."""
    releases, runs, log, lose, busy, looks = {}, [], [], set(), 0, 0

    def answer(self, value, code=200):
        data = value if isinstance(value, bytes) else json.dumps(value).encode()
        self.send_response(code)
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do(self):
        s, url = type(self), urllib.parse.urlparse(self.path)
        q = dict(urllib.parse.parse_qsl(url.query))
        body = self.rfile.read(int(self.headers.get('Content-Length') or 0))
        s.log.append((self.command, url.path))
        path = url.path.removeprefix('/repos/o/r')
        if self.headers.get('Authorization') != 'Bearer t':
            return self.answer({}, 401)
        if s.busy:
            s.busy -= 1
            return self.answer({}, 503)
        if m := re.fullmatch(r'/actions/runs/(\d+)', path):
            return self.answer(next(r for r in s.runs if r['id'] == int(m[1])))
        if path == '/actions/workflows/9/runs':
            s.looks += 1
            if s.looks > 3:  # (the runs ahead end after a while, unless they never do)
                for r in s.runs:
                    r['status'] = r.get('then', r['status'])
            return self.answer({'workflow_runs': [r for r in s.runs if r['event'] == q['event'] and r['branch'] == q['branch']]})
        if path == '/releases' and self.command == 'GET':
            return self.answer(list(s.releases.values()) if q['page'] == '1' else [])
        if path == '/releases':
            n = len(s.log)
            s.releases[n] = {**json.loads(body), 'id': n, 'assets': [], 'upload_url': f'http://127.0.0.1:{PORT}/repos/o/r/up/{n}{{?name,label}}'}
            return self.answer(s.releases[n], 201)
        if m := re.fullmatch(r'/up/(\d+)', path):
            s.releases[int(m[1])]['assets'].append(asset(q['name'], b'cut' if q['name'] in s.lose else body))
            return self.answer({}, 201)
        if m := re.fullmatch(r'/file/(.+)', path):
            return self.answer(FILES[m[1]])
        n = int(re.fullmatch(r'/releases/(\d+)', path)[1])
        if self.command == 'DELETE':
            del s.releases[n]
            return self.answer(b'', 204)
        if self.command == 'PATCH':
            s.releases[n].update(json.loads(body))
        self.answer(s.releases[n])

    do_GET = do_POST = do_PATCH = do_DELETE = do

    def log_message(self, *a):
        pass


server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), GitHub)
PORT = server.server_port
threading.Thread(target=server.serve_forever, daemon=True).start()


def asset(name, data, **more):
    return {'name': name, 'state': 'uploaded', 'size': len(data), 'digest': 'sha256:' + hashlib.sha256(data).hexdigest(),
            'url': f'http://127.0.0.1:{PORT}/repos/o/r/file/{name}', **more}


def release(n, draft, assets=None, body=SUMS, tag=f'v{V}', commit=COMMIT):
    return {n: {'id': n, 'tag_name': tag, 'draft': draft, 'prerelease': False, 'body': body, 'target_commitish': commit,
                'assets': [asset(k, d) for k, d in FILES.items()] if assets is None else assets}}


def result(name, ok, detail=''):
    global failed
    print(f'{"ok  " if ok else "FAIL"} {name}')
    if not ok:
        failed += 1
        print(f'     {detail}')


def run(*args, env=None):
    r = subprocess.run([sys.executable, '-I', str(HERE / 'github-release.py'), *args], capture_output=True, text=True, env={
        **os.environ, 'GITHUB_API_URL': f'http://127.0.0.1:{PORT}', 'GITHUB_REPOSITORY': 'o/r', 'GITHUB_TOKEN': 't', 'GITHUB_SHA': 'newest',
        'GITHUB_RUN_ID': '5', 'SUMS': SUMS, **record(SUMS), 'PLANMARK_PAUSE': '0.02', 'PLANMARK_WAIT': '1', **(env or {})})
    return r.returncode, r.stdout + r.stderr


def test(name, args, passes, says, have=None, then=None, env=None, lose=(), busy=0):
    GitHub.releases, GitHub.log, GitHub.lose, GitHub.busy = {k: v for r in have or [] for k, v in r.items()}, [], set(lose), busy
    code, out = run(*args, env=env)
    result(name, (code == 0) == passes and says in out and (then is None or then(list(GitHub.releases.values()))), f'exit {code}: {out.strip()} {GitHub.releases}')


def unchanged(_):
    return all(m == 'GET' for m, _ in GitHub.log)


def one(draft, commit):
    return lambda all_: [(r['draft'], r['target_commitish'], len(r['assets'])) for r in all_] == [(draft, commit, 3)]


# ---------- the draft ----------
with tempfile.TemporaryDirectory() as folder:
    for n, d in FILES.items():
        pathlib.Path(folder, n).write_bytes(d)
    d = ('draft', V, folder)
    test('draft: made, with its three files', d, True, 'checked', then=one(True, 'newest'))
    test('draft: one of an earlier start is left alone', d, True, 'checked', [release(1, True)],
         lambda a: [(r['target_commitish'], len(r['assets'])) for r in a] == [(COMMIT, 3), ('newest', 3)])
    test('draft: another version\'s is left alone', d, True, 'checked', [release(1, True, tag='v2026.12.24')], lambda a: len(a) == 2)
    test('draft: a version that\'s out already is never replaced', d, False, 'already', [release(1, False)], unchanged)
    test('draft: a file that arrives cut off stops it', d, False, 'isn\'t the file', lose=[f'PlanMark-{V}-x64.zip'])
    test('draft: no checksums', d, False, 'No checksums', then=unchanged, env={'SUMS': ''})
    test('draft: checksums of only two files', d, False, 'No checksums', then=unchanged, env={'SUMS': SUMS[:SUMS.rindex('\n')]})
    test('draft: checksums of another build', d, False, 'isn\'t the file', then=unchanged, env={'SUMS': '0' + SUMS[1:] if SUMS[0] != '0' else '1' + SUMS[1:]})
    pathlib.Path(folder, 'extra').write_text('x')
    test('draft: a fourth file', d, False, 'exactly', then=unchanged)

# ---------- publishing ----------
p, NAMES = ('publish', V), list(FILES)
part = [asset(n, FILES[n]) for n in NAMES[:2]]
test('publish: the draft, from the commit it was built from', p, True, 'three files checked', [release(1, True)], one(False, COMMIT))
test('publish: the same from GitHub\'s text with Windows line ends', p, True, 'checked', [release(1, True, body='x\r\n' + SUMS.replace('\n', '\r\n') + '\r\n')], one(False, COMMIT))
test('publish: again, changes nothing', p, True, 'already', [release(1, False)], unchanged)
test('publish: GitHub busy at first', p, True, 'already', [release(1, False)], unchanged, busy=2)
test('publish: out already, but a file is missing', p, False, 'missing', [release(1, False, part)], unchanged)
test('publish: out already, old text, a file is missing', p, False, 'missing', [release(1, False, part, body='old')], unchanged, env={'COMMIT': '', 'PUBLIC': ''})
test('publish: out already, with another file', p, False, 'isn\'t the file', [release(1, False, part + [asset(NAMES[2], b'other')])], unchanged)
test('publish: no draft', p, False, 'no draft', then=unchanged)
other = [asset(k, x) for k, x in OTHER.items()]
test('publish: of two drafts, the one that\'s in SharePoint, and the other goes', p, True, 'Took away', [release(1, True), release(2, True, other, OTHER_SUMS, commit='b' * 40)], one(False, COMMIT))
test('publish: the same, the other way round', p, True, 'Took away', [release(1, True), release(2, True, other, OTHER_SUMS, commit='b' * 40)], one(False, 'b' * 40), env=record(OTHER_SUMS, 'b' * 40))
test('publish: only a draft of another build', p, False, 'no draft of the build', [release(2, True, other, OTHER_SUMS, commit='b' * 40)], unchanged)
test('publish: only a draft of the same commit, built again', p, False, 'no draft of the build', [release(2, True, other, OTHER_SUMS)], unchanged)
test('publish: only a draft from another commit', p, False, 'no draft of the build', [release(2, True, commit='b' * 40)], unchanged)
test('publish: another build is out already', p, False, 'isn\'t the build', [release(1, False, other, OTHER_SUMS)], unchanged)
test('publish: no signed record of a public build', p, False, 'no signed record', [release(1, True)], unchanged, env={'COMMIT': '', 'PUBLIC': ''})
test('publish: a version from before that, out already', p, True, 'already', [release(1, False, body='old')], unchanged, env={'COMMIT': '', 'PUBLIC': ''})
test('publish: a record that can\'t be read', p, False, 'doesn\'t say', [release(1, True)], unchanged, env={'PUBLIC': 'x'})


def latest(want):
    return lambda a: next(r for r in a if r['id'] == 1).get('make_latest') == want


test('publish: it becomes the latest', p, True, 'checked', [release(1, True), release(2, False, tag='v2026.12.9')], latest('true'))
test('publish: finished late, it doesn\'t take a newer one\'s place', p, True, 'checked', [release(1, True), release(2, False, tag='v2027.01.01')], latest('false'))
test('publish: a newer one that\'s only a draft doesn\'t count', p, True, 'checked', [release(1, True), release(2, True, tag='v2027.01.01')], latest('true'))
test('publish: a draft with a file missing', p, False, 'missing', [release(1, True, part)], unchanged)
test('publish: a draft with a file still arriving', p, False, 'missing', [release(1, True, part + [asset(NAMES[2], b'x', state='starter')])], unchanged)
test('publish: a draft with a file too many', p, False, 'shouldn\'t', [release(1, True, [asset(k, x) for k, x in FILES.items()] + [asset('x', b'x')])], unchanged)
test('publish: a draft without checksums', p, False, 'no draft of the build', [release(1, True, body='')], unchanged)
test('publish: GitHub gives no checksum, so the file itself is read', p, True, 'checked', [release(1, True, [asset(k, x, digest=None) for k, x in FILES.items()])], one(False, COMMIT))


# ---------- one release at a time ----------
def turns(name, passes, says, *others, mine='2026-12-30T10:00:00Z'):
    GitHub.busy, GitHub.looks = 0, 0
    GitHub.runs = [dict(id=i, workflow_id=9, run_started_at=t, status=s, then=th, event=e, branch=b, html_url=f'run {i}') for i, t, s, th, e, b in
                   [(5, mine, 'in_progress', 'in_progress', 'push', 'main'), *others]]
    code, out = run('turn')
    result(name, (code == 0) == passes and says in out, f'exit {code}: {out.strip()}')


early, late = '2026-12-30T09:00:00Z', '2026-12-30T11:00:00Z'
turns('turn: alone, it goes at once', True, 'No earlier')
turns('turn: waits for an earlier one to end', True, 'Waiting for an earlier release to end: run 4', (4, early, 'in_progress', 'completed', 'push', 'main'))
turns('turn: also for one started by hand, waiting for a click', True, 'Waiting', (4, early, 'waiting', 'completed', 'workflow_dispatch', 'main'))
turns('turn: gives up, changing nothing, if it never ends', False, 'Nothing was changed', (4, early, 'in_progress', 'in_progress', 'push', 'main'))
turns('turn: a later one waits for this one, not the other way round', True, 'No earlier', (6, late, 'in_progress', 'in_progress', 'push', 'main'))
turns('turn: an older run that\'s run again goes after this one', True, 'No earlier', (4, late, 'in_progress', 'in_progress', 'push', 'main'))
turns('turn: started in the same second: the lower number first', True, 'Waiting', (4, '2026-12-30T10:00:00Z', 'queued', 'completed', 'push', 'main'))
turns('turn: an older version\'s run, tried again while a newer one is going out, waits for that', True, 'Waiting', (6, late, 'in_progress', 'completed', 'push', 'main'), mine='2026-12-30T12:00:00Z')
turns('turn: ended ones don\'t count', True, 'No earlier', (4, early, 'completed', 'completed', 'push', 'main'))
turns('turn: a pull request can\'t hold a release up', True, 'No earlier', (4, early, 'in_progress', 'in_progress', 'pull_request', 'main'))


# Every job that decides something about what's out, or changes it, waits for its turn first, also when it's run again by itself.
flow = (HERE.parent / '.github/workflows/release.yml').read_text('utf-8')
for job, does in (('check', 'sharepoint-release.py check'), ('release', 'sharepoint-release.py publish'), ('github-release', 'github-release.py publish')):
    text = re.search(rf'^  {job}:\n((?:    .*\n|  *#.*\n|\n)*)', flow, re.M)[1]
    result(f'turn: the job {job} waits before it does anything', -1 < text.find('github-release.py turn') < text.find(does) and 'actions: read' in text)
result('turn: no other job changes what\'s out', flow.count(' publish "$V"') == 2)

# ---------- a whole release, tried again (a made-up SharePoint, and a key made for this) ----------
def whole():
    """Two starts of one version, each broken off before SharePoint, then tried again."""
    import contextlib
    import importlib.util
    import io
    import shutil
    sys.dont_write_bytecode = True
    folder = tempfile.mkdtemp()
    spec = importlib.util.spec_from_file_location('sharepoint', HERE / 'sharepoint-release.py')
    sp = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(sp)
    key = folder + '/key.pem'
    subprocess.run(['openssl', 'ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', key], check=True, capture_output=True)
    pem = subprocess.run(['openssl', 'ec', '-in', key, '-pubout'], check=True, capture_output=True, text=True).stdout
    store = {}

    class Library:
        def __init__(self, *a): pass
        def children(self, f): return {n: {'id': (f, n)} for g, n in store if g == f}
        def download(self, i, sink): sink(store[i])
        def upload(self, f, name, path): store[(f, name)] = pathlib.Path(path).read_bytes()
        def delete(self, i): del store[i]
    sp.ROOT, sp.Library, sp.sign_in, sp.trusted_key_pem = folder, Library, lambda c: '', lambda: pem
    sp.config = lambda: {'folders': [{'path': 'a', 'files': ['mac']}, {'path': 'b', 'files': ['x64', 'arm64']}]}

    def job(what, files=None, sums='', commit=''):
        """check or publish, as one of a run's jobs: (did it work, what it passes on, what it said)"""
        shutil.rmtree(folder + '/dist', ignore_errors=True)
        out = pathlib.Path(folder, 'out')
        out.write_text('')
        os.environ.update(GITHUB_OUTPUT=str(out), GITHUB_SHA=commit, SUMS=sums, PLANMARK_SIGNING_KEY=key)
        for n, d in (files or {}).items():
            f = pathlib.Path(folder, 'dist' if n.endswith('.dmg') else 'dist/windows', n)
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_bytes(b'company ' + d)
            subprocess.run([str(HERE / 'sign-update.sh'), str(f)], check=True, capture_output=True)
        said = io.StringIO()
        try:
            with contextlib.redirect_stdout(said):
                getattr(sp, what)(V)
            ok = True
        except SystemExit:
            ok = False
        got = dict(x.split('=', 1) for x in out.read_text().splitlines())
        return ok, got, said.getvalue()
    A, B = 'a' * 40, 'b' * 40
    drafts = lambda: [release(1, True), release(2, True, other, OTHER_SUMS, commit=B)]

    ok, got, said = job('check')
    result('whole: a new version is built', ok and got == {'needed': 'true', 'build': 'true'}, said)
    ok, got, said = job('publish', FILES, '', A)
    result('whole: without the public build\'s checksums nothing is uploaded', not ok and not store and 'No checksums' in said, said)
    ok, got, said = job('publish', FILES, SUMS, A)
    result('whole: the first start, tried again, goes out', ok and got['commit'] == A and
           sorted(got['public'].split(', ')) == sorted(record(SUMS)['PUBLIC'].split(', ')), f'{got} {said}')
    test('whole: and its own public build is shown, not the second start\'s', p, True, 'Took away', drafts(), one(False, A), env={'COMMIT': got.get('commit', ''), 'PUBLIC': got.get('public', '')})
    before = dict(store)
    ok, got, said = job('publish', OTHER, OTHER_SUMS, B)
    result('whole: the second start, tried again after that, changes nothing in SharePoint', ok and store == before and got['commit'] == A, f'{got} {said}')
    ok, got, said = job('check')
    result('whole: a later run still knows which public build it is', ok and got['needed'] == 'false' and got['commit'] == A, f'{got} {said}')
    test('whole: and finishes with that one', p, True, 'Took away', drafts(), one(False, A), env={'COMMIT': got.get('commit', ''), 'PUBLIC': got.get('public', '')})
    n = sp.record_name(V)
    for f in 'ab':
        store[(f, n)] = store[(f, n)].replace(A.encode(), B.encode())
    ok, got, said = job('check')
    result('whole: a record that was changed counts for nothing', not ok and 'public' not in got and 'authentic' in said, f'{got} {said}')
    # a record from before the public build was in it
    store.clear()
    job('publish', FILES, SUMS, A)
    rec = {k: v for k, v in json.loads(store[('a', n)]).items() if k != 'public'}
    old = pathlib.Path(folder, n)
    old.write_text(json.dumps(rec))
    subprocess.run([str(HERE / 'sign-update.sh'), str(old)], check=True, capture_output=True)
    for f in 'ab':
        store[(f, n)], store[(f, n + '.sig')] = old.read_bytes(), pathlib.Path(folder, n + '.sig').read_bytes()
    ok, got, said = job('check')
    result('whole: a record from before this is still good', ok and got == {'needed': 'false', 'build': 'false'}, f'{got} {said}')
    shutil.rmtree(folder)


whole()

# ---------- the company's settings ----------
ID = '01234567-89ab-cdef-0123-456789abcdef'
GOOD = {'msClientId': ID, 'msTenant': ID, 'updateFoldersMac': ['Team A/Apps/PlanMark/mac'],
        'updateFoldersWindows': ['Team A/Apps/PlanMark/windows', 'Old\\windows'], 'updateHelpWindows': 'Ask <someone> on the team.'}


def site(name, value, check, build):
    text = value if isinstance(value, str) else json.dumps(value)
    with tempfile.TemporaryDirectory() as folder:
        pathlib.Path(folder, 'src').mkdir()
        # (from a folder of its own, so a real site.local.json is never read)
        got = [subprocess.run([str(HERE / 'site-settings.sh'), a], capture_output=True, text=True, cwd=folder, env={**os.environ, 'PLANMARK_SITE': text})
               for a in ('--check', folder)]
        wrote = pathlib.Path(folder, 'src/site.json')
        ok = [r.returncode == 0 for r in got] == [check, build] and wrote.exists() == (build and bool(text)) and (not wrote.exists() or json.loads(wrote.read_text('utf-8')) == value)
        shown = ''.join(r.stdout + r.stderr for r in got)
        result(f'settings: {name}', ok and 'Traceback' not in shown and 'SECRET' not in shown and ID not in shown, shown)


def but(**change):
    return {k: v for k, v in {**GOOD, **change}.items() if v is not None}


site('all there', GOOD, True, True)
site('no help text is fine', but(updateHelpWindows=None), True, True)
site('a domain as the tenant', but(msTenant='example.onmicrosoft.com'), True, True)
site('none: a build is generic, a release stops', '', False, True)
site('an empty object: not enough for a release', {}, False, True)
site('one ID missing: not enough for a release', but(msClientId=None), False, True)
site('no Windows folders: not enough for a release', but(updateFoldersWindows=[]), False, True)
site('a folder as text, not a list', but(updateFoldersMac='SECRET/mac'), False, False)
site('a list with a number in it', but(updateFoldersMac=['a', 1]), False, False)
site('an empty folder name', but(updateFoldersMac=['']), False, False)
site('a folder that starts at the top of the disk', but(updateFoldersMac=['/SECRET/mac']), False, False)
site('a folder with .. in it', but(updateFoldersWindows=['SECRET/../x']), False, False)
site('a Windows drive', but(updateFoldersWindows=['C:/SECRET']), False, False)
site('\\ in a Mac folder', but(updateFoldersMac=['SECRET\\mac']), False, False)
site('the guide\'s own example, not filled in', but(msTenant='<Directory (tenant) ID>'), False, False)
site('an ID with a letter missing', but(msClientId=ID[:-1]), False, False)
site('a misspelled field', {**GOOD, 'updateFolderMac': ['SECRET']}, False, False)
site('a field twice', '{"msTenant": "", "msTenant": "SECRET"}', False, False)
site('not JSON', '{"msTenant": SECRET', False, False)
site('a list', '["SECRET"]', False, False)

# ---------- downloaded packages ----------
with tempfile.TemporaryDirectory() as folder:
    root, packages = pathlib.Path(folder, 'repo'), pathlib.Path(folder, 'packages')
    (root / 'tools').mkdir(parents=True)
    (root / 'win').mkdir()
    (packages / 'a').mkdir(parents=True)
    script = root / 'tools/check-nuget.sh'
    script.write_text((HERE / 'check-nuget.sh').read_text('utf-8'), 'utf-8')
    script.chmod(0o755)

    def nuget(name, passes, says):
        r = subprocess.run([str(script), str(packages)], capture_output=True, text=True)
        result(f'packages: {name}', (r.returncode == 0) == passes and says in r.stdout, r.stdout + r.stderr)
    known = lambda *d: (root / 'win/packages.sha256').write_text(''.join(f'{hashlib.sha256(x).hexdigest()}  {n}\n' for n, x in d))
    known(('a.1.nupkg', b'a'), ('b.1.nupkg', b'b'))
    nuget('none downloaded', False, 'No downloaded')
    (packages / 'a/a.1.nupkg').write_bytes(b'a')
    nuget('the ones in the list', True, 'as reviewed: 1')
    (packages / 'a/c.1.nupkg').write_bytes(b'c')
    nuget('one that isn\'t in the list', False, 'c.1.nupkg')
    (packages / 'a/c.1.nupkg').unlink()
    (packages / 'a/a.1.nupkg').write_bytes(b'changed')
    nuget('one that was changed', False, 'a.1.nupkg')

print(f'{failed} failed' if failed else 'all ok')
sys.exit(1 if failed else 0)
