#!/usr/bin/env python3
"""The public download page (the repository's Releases page), and one release at a time. Run by GitHub's
release (.github/workflows/release.yml), never by hand:

  github-release.py turn                       waits until every release run that started earlier has ended
  github-release.py draft   <version> <folder> puts the public build in a draft, that only the owner sees
  github-release.py publish <version>          shows that draft to everyone, once the company's release is out

The draft is made before anything goes to SharePoint, and holds the files themselves. So if a release stops
partway, the public build is still there however much later it's tried again, and it's never built twice. The
SHA-256 of each file is in the release's text. A release counts as done only with all three files whole.

One version can have several drafts: each start makes its own, and never touches another's. Which one belongs to
the build that reached SharePoint is in that build's signed record (tools/sharepoint-release.py): its commit, and
the checksums of its public files. Only that one is ever shown, and then the others are taken away.

Needs GITHUB_TOKEN. draft also needs SUMS: the checksums from the job that built the files (sha256sum's form).
publish needs COMMIT and PUBLIC, as the signed record has them (PUBLIC: "<SHA-256> <file>, ..." in one line).
Tested by tools/release-test.py.
"""
import hashlib
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

API = os.environ.get('GITHUB_API_URL', 'https://api.github.com')
REPO = os.environ.get('GITHUB_REPOSITORY', '')
PAUSE = float(os.environ.get('PLANMARK_PAUSE', '20'))  # seconds between looks (shorter in the tests)
WAIT = float(os.environ.get('PLANMARK_WAIT', str(45 * 60)))

NOTES = '''PlanMark {v} for Mac and Windows. What's new is listed in the app (Help › What's New in PlanMark).

- **Mac:** PlanMark-{v}.dmg. Open it and drag PlanMark onto Applications.
- **Windows:** PlanMark-{v}-x64.zip (most PCs) or PlanMark-{v}-arm64.zip (ARM PCs). Unzip it and run PlanMark.exe.

PlanMark isn't signed by Apple or Microsoft, so the first time you open it your computer asks
first (Mac: System Settings › Privacy & Security › Open Anyway; Windows: More info › Run anyway).
Provided as is, with no warranty: see LICENSE.

SHA-256 of each file:
```
{sums}
```
'''


def fail(msg):
    print(f'::error::{msg}')
    sys.exit(1)


def call(method, url, body=None, kind='application/json', accept='application/vnd.github+json', raw=False):
    """A GitHub call. Reading is tried again when GitHub is busy; writing isn't, as it may have worked."""
    url = url if url.startswith('http') else API + url
    data = json.dumps(body).encode() if body is not None and kind == 'application/json' else body
    headers = {'Accept': accept, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'PlanMark-release'}
    if data is not None:
        headers['Content-Type'] = kind
    for attempt in range(5):
        req = urllib.request.Request(url, data=data, method=method, headers=headers)
        # (not sent on when GitHub answers with another address, such as a file's own)
        req.add_unredirected_header('Authorization', f'Bearer {os.environ.get("GITHUB_TOKEN", "")}')
        try:
            with urllib.request.urlopen(req, timeout=300) as r:
                text = r.read()
                return text if raw else json.loads(text) if text else None
        except (urllib.error.URLError, TimeoutError) as e:
            code = getattr(e, 'code', None)
            if method == 'GET' and attempt < 4 and (code is None or code == 429 or code >= 500):
                time.sleep(min(PAUSE, 2 ** attempt))
                continue
            why = f'HTTP {code} {e.read().decode(errors="replace")[:300]}' if code else str(e)
            fail(f'GitHub: {method} {url.split("?")[0]}: {why}')


# ---------- one release at a time ----------

def turn():
    """Runs go in the order they started. (Not a "concurrency" group: any workflow can name the same one.)"""
    me = call('GET', f'/repos/{REPO}/actions/runs/{os.environ["GITHUB_RUN_ID"]}')
    mine, until = (me['run_started_at'], me['id']), time.time() + WAIT
    while True:
        ahead = []
        for event in ('push', 'workflow_dispatch'):  # (a pull request's runs never count)
            runs = call('GET', f'/repos/{REPO}/actions/workflows/{me["workflow_id"]}/runs?event={event}&branch=main&per_page=100')
            ahead += [r for r in runs['workflow_runs'] if r['id'] != me['id'] and r['status'] != 'completed'
                      and r['event'] == event and (r['run_started_at'], r['id']) < mine]
        if not ahead:
            print('No earlier release is running.')
            return
        if time.time() > until:
            fail(f'An earlier release is still running or waiting ({ahead[0]["html_url"]}). Nothing was changed. '
                 'When it has ended, run this one again.')
        print(f'Waiting for an earlier release to end: {ahead[0]["html_url"]}', flush=True)
        time.sleep(PAUSE)


# ---------- the public files ----------

def names(version):
    return [f'PlanMark-{version}{s}' for s in ('.dmg', '-x64.zip', '-arm64.zip')]


def read_sums(text, version):
    """{name: SHA-256} out of sha256sum's lines, or None unless it's exactly the three files."""
    found = re.findall(r'^([0-9a-f]{64})  (\S+)$', text or '', re.M)
    sums = {n: h for h, n in found}
    return sums if len(found) == 3 and sorted(sums) == sorted(names(version)) else None


def releases(version):
    """(published, drafts) for this version."""
    found, page = [], 1
    while True:
        some = call('GET', f'/repos/{REPO}/releases?per_page=100&page={page}')
        found += [r for r in some if r['tag_name'] == f'v{version}']
        if len(some) < 100:
            break
        page += 1
    return [r for r in found if not r['draft']], [r for r in found if r['draft']]


def problem(release, version, need_sums):
    """None if the release has exactly the three files, each whole and as its text says; else what's wrong."""
    sums = read_sums((release.get('body') or '').replace('\r\n', '\n'), version)
    if not sums and need_sums:
        return 'its text doesn\'t give the checksums of its three files'
    assets = {a['name']: a for a in release['assets']}
    for n in names(version):
        a = assets.pop(n, None)
        if not a or a['state'] != 'uploaded' or not a['size']:
            return f'{n} is missing or didn\'t arrive whole'
        if sums:
            got = a.get('digest') or 'sha256:' + hashlib.sha256(call('GET', a['url'], accept='application/octet-stream', raw=True)).hexdigest()
            if got != f'sha256:{sums[n]}':
                return f'{n} isn\'t the file that was built'
    return f'it has a file it shouldn\'t have ({len(assets)})' if assets else None


def draft(version, folder):
    sums = read_sums(os.environ.get('SUMS', ''), version)
    if not sums:
        fail('No checksums from the public build.')
    if sorted(os.listdir(folder)) != sorted(names(version)):
        fail('The public build isn\'t exactly the three files.')
    data = {n: open(os.path.join(folder, n), 'rb').read() for n in names(version)}
    for n in names(version):
        if hashlib.sha256(data[n]).hexdigest() != sums[n]:
            fail(f'{n} isn\'t the file that was built in this run.')
    published, _ = releases(version)
    if published:
        fail(f'PlanMark {version} is on the Releases page already, from another build. Nothing was changed: release a new version.')
    r = call('POST', f'/repos/{REPO}/releases', {
        'tag_name': f'v{version}', 'target_commitish': os.environ['GITHUB_SHA'], 'name': f'PlanMark {version}', 'draft': True,
        'body': NOTES.format(v=version, sums='\n'.join(f'{sums[n]}  {n}' for n in names(version)))})
    for n in names(version):
        call('POST', f'{r["upload_url"].split("{")[0]}?name={urllib.parse.quote(n)}', data[n], 'application/octet-stream')
        print(f'  uploaded {n}: {len(data[n]):,} bytes')
    why = problem(call('GET', f'/repos/{REPO}/releases/{r["id"]}'), version, True)
    if why:
        fail(f'The draft isn\'t right: {why}.')
    print(f'The public build of {version} is kept in a draft, checked.')


def recorded(version):
    """(commit, {name: SHA-256}) of the public build that belongs to the one in SharePoint, from its signed record.
    (None, None) if that has none: a version from before records had it, or released by hand."""
    commit, public = os.environ.get('COMMIT', ''), os.environ.get('PUBLIC', '')
    if not public:
        return None, None
    sums = read_sums('\n'.join(x.strip().replace(' ', '  ') for x in public.split(',')), version)
    if not sums or not re.fullmatch(r'[0-9a-f]{40}', commit):
        fail(f'The signed record of {version} doesn\'t say which public build belongs to it.')
    return commit, sums


def belongs(release, version, commit, sums):
    return release['target_commitish'] == commit and read_sums((release.get('body') or '').replace('\r\n', '\n'), version) == sums


def newest(version):
    """Whether no newer version is out. (One that's finished late never takes a newer one's place as the latest.)"""
    number, page = lambda v: [int(x) for x in v.split('.')], 1
    while True:
        some = call('GET', f'/repos/{REPO}/releases?per_page=100&page={page}')
        for r in some:
            m = re.fullmatch(r'v(\d+(\.\d+)*)', r['tag_name'])
            if m and not r['draft'] and not r['prerelease'] and number(m[1]) > number(version):
                return False
        if len(some) < 100:
            return True
        page += 1


def publish(version):
    commit, sums = recorded(version)
    published, drafts = releases(version)
    if published:
        # (a release from before checksums were in the text is only checked for having its files)
        why = problem(published[0], version, bool(sums)) or (
            'it isn\'t the build that\'s in SharePoint' if sums and not belongs(published[0], version, commit, sums) else None)
        if why:
            fail(f'PlanMark {version} is on the Releases page, but {why}. Release a new version.')
        print(f'PlanMark {version} is on the Releases page already, with its three files.')
        return
    if not sums:
        fail(f'PlanMark {version} isn\'t on the Releases page, and there\'s no signed record of its public build. Release a new version.')
    mine = [d for d in drafts if belongs(d, version, commit, sums)]
    good = [d for d in mine if not problem(d, version, True)]
    if not good:
        fail(f'PlanMark {version} isn\'t on the Releases page, and ' + (
            f'the draft of it isn\'t right: {problem(mine[0], version, True)}' if mine else 'there\'s no draft of the build that\'s in SharePoint')
             + '. Nothing was published, and it isn\'t built again. Release a new version.')
    call('PATCH', f'/repos/{REPO}/releases/{good[0]["id"]}', {'draft': False, 'make_latest': 'true' if newest(version) else 'false'})
    after = call('GET', f'/repos/{REPO}/releases/{good[0]["id"]}')
    why = 'it\'s still a draft' if after['draft'] else problem(after, version, True)
    if why:
        fail(f'After publishing {version}: {why}.')
    print(f'PlanMark {version} is on the Releases page, with its three files checked.')
    for d in drafts:
        if d['id'] != good[0]['id']:
            call('DELETE', f'/repos/{REPO}/releases/{d["id"]}')
            print('Took away a draft of a start that never went out.')


if __name__ == '__main__':
    a = sys.argv[1:]
    if a == ['turn']:
        turn()
    elif len(a) == 3 and a[0] == 'draft' and re.fullmatch(r'\d+(\.\d+)*', a[1]):
        draft(a[1], a[2])
    elif len(a) == 2 and a[0] == 'publish' and re.fullmatch(r'\d+(\.\d+)*', a[1]):
        publish(a[1])
    else:
        fail('Usage: github-release.py turn | draft <version> <folder> | publish <version>')
