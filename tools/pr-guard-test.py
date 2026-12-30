# Tests tools/pr-guard.py on made-up pull requests, in a temporary folder:  python3 -I tools/pr-guard-test.py
import importlib.util
import os
import pathlib
import subprocess
import sys
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('pr_guard', HERE / 'pr-guard.py')
guard = importlib.util.module_from_spec(spec)
sys.dont_write_bytecode = True
spec.loader.exec_module(guard)

PLIST = '''<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleShortVersionString</key><string>{0}</string>
<key>CFBundleVersion</key><string>{0}</string>
<key>LSMinimumSystemVersion</key><string>{1}</string>
</dict></plist>
'''
CSPROJ = '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><Version>{0}</Version></PropertyGroup><ItemGroup><PackageReference Include="x" Version="{1}" /></ItemGroup></Project>\n'
BASE = {'mac/Info.plist': PLIST.format('2026.12.22', '13.0'), 'win/PlanMark.csproj': CSPROJ.format('2026.12.22', '1.0'),
        'src/units.js': 'a\n', 'README.md': 'a\n', 'tests/run.js': 'a\n', 'vendor/pdf.js': 'a\n', 'AGENTS.md': 'a\n',
        'src/existing-tool': ('executable', 'a\n'),
        '.github/workflows/release.yml': 'a\n', 'mac/build.sh': 'a\n', 'mac/main.swift': 'a\n'}
ENV = {**os.environ, 'GIT_CONFIG_GLOBAL': os.devnull, 'GIT_CONFIG_NOSYSTEM': '1',
       **{f'GIT_{w}_{k}': v for w in ('AUTHOR', 'COMMITTER') for k, v in (('NAME', 'Test'), ('EMAIL', 'test@example.com'))}}
failed = 0


def git(folder, *args):
    return subprocess.run(['git', '-C', folder, *args], check=True, capture_output=True, env=ENV).stdout.decode().strip()


def put(folder, files):
    for name, text in files.items():
        p = pathlib.Path(folder, name)
        if text is None:
            p.unlink()
            continue
        p.parent.mkdir(parents=True, exist_ok=True)
        if isinstance(text, tuple) and len(text) == 2 and text[0] == 'executable':
            p.write_text(text[1], encoding='utf-8')
            p.chmod(0o755)
        elif isinstance(text, tuple):
            p.unlink(missing_ok=True)
            p.symlink_to(text[0])
        else:
            p.write_text(text, encoding='utf-8')
    git(folder, 'add', '-A', '-f')


def pull_request(folder, files):
    """main, a branch with these changes, and their merge checked out, as GitHub does it."""
    git(folder, 'init', '-q', '-b', 'main')
    put(folder, BASE)
    git(folder, 'commit', '-qm', 'main')
    git(folder, 'checkout', '-qb', 'change')
    put(folder, files)
    git(folder, 'commit', '-qm', 'change', '--allow-empty')
    git(folder, 'checkout', '-q', 'main')
    git(folder, 'merge', '-q', '--no-ff', '-m', 'merge', 'change')


def run(files, who, before=None):
    with tempfile.TemporaryDirectory() as folder:
        pull_request(folder, files)
        if before:
            before(folder)
        r = subprocess.run([sys.executable, '-I', str(HERE / 'pr-guard.py'), who, folder], capture_output=True, text=True, env=ENV)
        return r.returncode, r.stdout


def test(name, files, who, passes, says=None, not_says=None, before=None):
    global failed
    code, out = run(files, who, before)
    ok = (code == 0) == passes and (says is None or says in out) and (not_says is None or not_says not in out)
    print(f'{"ok  " if ok else "FAIL"} {name}')
    if not ok:
        failed += 1
        print(f'     exit {code}: {out.strip()}')


def version(v, minimum='13.0', windows=None):
    return {'mac/Info.plist': PLIST.format(v, minimum), 'win/PlanMark.csproj': CSPROJ.format(windows or v, '1.0')}


RELEASE = 'out a release'
test('fork: ordinary code, tests and README pass', {'src/units.js': 'b\n', 'tests/run.js': 'b\n', 'README.md': 'b\n', 'tests/ui-new.js': 'x\n', 'src/new.js': 'x\n'}, 'fork', True)
test('fork: app code passes with a warning', {'mac/main.swift': 'b\n'}, 'fork', True, 'mac/main.swift')
for path in ['.github/workflows/release.yml', '.github/workflows/new.yml', '.github/CODEOWNERS', 'CODEOWNERS', 'mac/build.sh', 'MAC/Build.SH',
             'win/build.sh', 'tools/sign-update.sh', 'tools/sharepoint-release.py', 'tools/json.py', 'json.py', 'tools/pr-guard.py', 'tools/pr-guard-test.py',
             'mac/update.swift', 'win/Install.cs', 'mac/icon.swift', 'mac/appicon.swift', 'mac/vendor/libpdfium.dylib', 'vendor/pdf.js', 'vendor/new/x.js',
             'site.local.json', 'src/site.json', 'win/Directory.Build.props', 'win/x.targets', 'global.json', 'win/NuGet.Config', 'win/packages.lock.json',
             'package.json', 'node_modules/playwright/index.js', 'tests/suite.js', 'tests/index.html', 'serve.py', 'Start PlanMark.command', '.gitattributes', '.gitignore',
             'AGENTS.md', 'src/AGENTS.md', 'CLAUDE.local.md', '.claude/settings.json', 'src/.claude/skills/x/SKILL.md', '.mcp.json', '.cursor/rules/x.mdc', '.vscode/tasks.json', 'SECURITY.md',
             'win/PlanMark.csproj.user', 'WIN/planmark.CSPROJ.User', 'other/x.csproj.user', 'win/pdfium-check/pdfium-check.csproj.user', 'win/obj/project.assets.json',
             'win/obj/x.cs', 'win/Properties/PublishProfiles/x.pubxml', 'win/x.editorconfig', 'win/new.kind', 'win/noending', 'mac/new.kind']:
    test(f'fork: {path} is stopped', {path: 'changed\n'}, 'fork', False, 'only the owner changes')
test('fork: ordinary Windows and Mac code passes', {'win/Clip.cs': 'b\n', 'win/New.cs': 'x\n', 'mac/printers.swift': 'b\n'}, 'fork', True, not_says='::error')
test('own: a .csproj.user passes with a warning', {'win/PlanMark.csproj.user': 'x\n'}, 'own', True, 'extra care')
test('fork: deleting a release file is stopped', {'mac/build.sh': None}, 'fork', False, 'mac/build.sh')
test('fork: moving a protected file away is stopped', {'vendor/pdf.js': None, 'src/pdf.js': 'a\n'}, 'fork', False, 'vendor/pdf.js')
test('fork: a link is stopped', {'src/x.js': ('/etc/passwd',)}, 'fork', False, 'is a link')
test('fork: a new version is stopped', version('2026.12.23'), 'fork', False, RELEASE)
test('fork: only the oldest macOS allowed changes: not called a release', version('2026.12.22', '14.0'), 'fork', False, 'mac/Info.plist', RELEASE)
test('own: only the oldest macOS allowed changes: passes, not called a release', version('2026.12.22', '14.0'), 'own', True, 'mac/Info.plist', RELEASE)
test('own: a new version passes, and says so', version('2026.12.23'), 'own', True, RELEASE)
test('own: January after December', version('2027.01.01'), 'own', True, RELEASE)
test('own: Mac and Windows versions that differ are stopped', version('2026.12.23', windows='2026.12.22'), 'own', False, 'match')
test('own: only one of the Mac\'s two numbers changed', {'mac/Info.plist': PLIST.format('2026.12.22', '13.0').replace('2026.12.22', '2026.12.23', 1)}, 'own', False, 'match')
test('own: an older version is stopped', version('2026.12.21'), 'own', False, 'newer')
test('own: the same number written differently is stopped', version('2026.12.022'), 'own', False, 'newer')
test('own: not a version number', version('2026.12.23-beta'), 'own', False, 'three parts')
test('own: release files pass with a warning', {'mac/build.sh': 'b\n', 'AGENTS.md': 'b\n'}, 'own', True, 'extra care')
test('own: a package\'s version isn\'t PlanMark\'s', {'win/PlanMark.csproj': CSPROJ.format('2026.12.22', '2.0')}, 'own', True, 'csproj', RELEASE)
test('fork: extensionless executable is stopped', {'src/run-new': 'test\n'}, 'fork', False, 'executable file',
     before=lambda f: (git(f, 'update-index', '--chmod=+x', 'src/run-new'),
                       git(f, 'commit', '--amend', '--no-edit', '-q')))
test('fork: deleting an extensionless executable is stopped', {'src/existing-tool': None},
     'fork', False, 'executable file')
test('fork: removing execute permission is stopped', {'src/existing-tool': 'b\n'}, 'fork', False, 'executable file',
     before=lambda f: (git(f, 'update-index', '--chmod=-x', 'src/existing-tool'),
                       git(f, 'commit', '--amend', '--no-edit', '-q')))
for path in ('tools/build-new', 'src/run.zsh', '.opencode/agents/review.md', 'opencode.json',
             '.roo/rules/review.md', 'src/.continue/config.yaml'):
    test(f'fork: {path} is stopped', {path: 'changed\n'}, 'fork', False, 'only the owner changes')
test('own: a package Version child is not the application version',
     {'win/PlanMark.csproj': CSPROJ.format('2026.12.22', '2.0').replace(
         '<PackageReference Include="x" Version="2.0" />', '<PackageReference Include="x"><Version>2.0</Version></PackageReference>')},
     'own', True, 'csproj', RELEASE)
test('own: duplicate plist key is refused',
     {'mac/Info.plist': PLIST.format('2026.12.22', '13.0').replace(
         '<key>CFBundleShortVersionString</key>', '<key>CFBundleShortVersionString</key><string>2026.12.23</string><key>CFBundleShortVersionString</key>')},
     'own', False, 'duplicate plist key')
test('own: conditional MSBuild version is refused',
     {'win/PlanMark.csproj': CSPROJ.format('2026.12.22', '1.0').replace('<Version>', '<Version Condition="x">')},
     'own', False, 'conditional')
test('own: invalid type for plist version is refused',
     {'mac/Info.plist': PLIST.format('2026.12.22', '13.0').replace('<string>2026.12.22</string>', '<array/>', 1)},
     'own', False, 'three parts')

# Test the exact version command used by release.yml, without a release or credentials.
for name, files, expected in (
    ('normal version', version('2026.12.23'), '2026.12.23'),
    ('compact plist', {**version('2026.12.23'), 'mac/Info.plist': ''.join(PLIST.format('2026.12.23', '13.0').splitlines())}, '2026.12.23'),
    ('mismatched version', version('2026.12.23', windows='2026.12.22'), None),
    ('missing project', {'win/PlanMark.csproj': None}, None),
):
    with tempfile.TemporaryDirectory() as folder:
        pull_request(folder, files)
        r = subprocess.run([sys.executable, '-I', str(HERE / 'pr-guard.py'), '--release-version', folder],
                           capture_output=True, text=True, env=ENV)
        ok = (r.returncode == 0 and r.stdout.strip() == expected) if expected is not None else (r.returncode != 0 and not r.stdout)
        print(f'{"ok  " if ok else "FAIL"} release reader: {name}')
        if not ok:
            failed += 1
            print(f'     exit {r.returncode}: {r.stdout.strip()} {r.stderr.strip()}')
for who in ('fork', 'own'):
    test(f'{who}: a broken Info.plist is stopped', {'mac/Info.plist': '<plist><dict>'}, who, False, 'couldn\'t be checked')
    test(f'{who}: a missing Windows project is stopped', {'win/PlanMark.csproj': None}, who, False, 'couldn\'t be checked')
    test(f'{who}: two Windows versions are stopped', {'win/PlanMark.csproj': CSPROJ.format('2026.12.22</Version><Version>1.0.0', '1')}, who, False, 'couldn\'t be checked')
    test(f'{who}: nothing changed: can\'t be checked', {}, who, False, 'couldn\'t be checked')
    test(f'{who}: not a merge: can\'t be checked', {'src/units.js': 'b\n'}, who, False, 'couldn\'t be checked', before=lambda f: git(f, 'checkout', '-q', 'change'))
    test(f'{who}: main isn\'t there: can\'t be checked', {'src/units.js': 'b\n'}, who, False, 'couldn\'t be checked',
         before=lambda f: (git(f, 'clone', '-q', '--depth', '1', 'file://' + f, f + '/s'), os.rename(f + '/.git', f + '/old'), os.rename(f + '/s/.git', f + '/.git')))
test('a file name can\'t give GitHub commands', {'vendor/a\n::warning::x': 'x\n'}, 'fork', False, None, '\n::warning::x')
code = subprocess.run([sys.executable, '-I', str(HERE / 'pr-guard.py'), 'maybe'], capture_output=True).returncode
print('ok   an unknown kind of pull request is stopped' if code else 'FAIL an unknown kind passes')
failed += not code
print(f'{failed} failed' if failed else 'all ok')
sys.exit(1 if failed else 0)
