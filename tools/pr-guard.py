# Checks what a pull request changes, before anyone merges it (.github/workflows/pr-checks.yml):
#
#   python3 -I tools/pr-guard.py fork|own [repository folder]
#   python3 -I tools/pr-guard.py --release-version [repository folder]
#
# "fork": it comes from someone's own copy. It may not change the version number, what builds, signs or
# updates PlanMark, outside code, this check, or what AI tools are told. The owner makes such a change on a
# branch of this repository. "own": it comes from a branch here. Those changes are pointed out instead.
#
# The folder has GitHub's test merge checked out: main is its first parent, the pull request its second.
# When something can't be read, the check fails. It never runs anything from the pull request.
# A check on what's sent in, not a lock: the owner still reads a change before merging it.
# Tested by tools/pr-guard-test.py.
import fnmatch
import plistlib
import re
import subprocess
import sys
import unicodedata
import xml.etree.ElementTree as ET

# Patterns are matched without regard to capitals, as a Mac and Windows see file names.
# "**/name" is that name in any folder, "folder/**" everything in it.
OWNER_ONLY = {
    'the checks, forms and releases on GitHub': [
        '.github/**', 'tools/**', 'tests/suite.js', 'tests/index.html', 'CODEOWNERS', 'docs/CODEOWNERS',
        'SECURITY.md', 'docs/SECURITY.md', 'docs/release-setup.md',
    ],
    'building, signing and updating PlanMark': [
        '**/*.sh', '**/*.zsh', '**/*.ksh', '**/*.fish', '**/*.command', '**/*.bat', '**/*.cmd', '**/*.ps1',
        'tools/sharepoint-release.py', 'mac/Info.plist',
        'mac/update.swift', 'mac/icon.swift', 'mac/appicon.swift', 'mac/tests/**', 'win/Install.cs', 'win/app.manifest',
        '**/*.csproj', '**/*.vbproj', '**/*.fsproj', '**/*.props', '**/*.targets', '**/*.sln', '**/*.slnx', '**/*.rsp', '**/global.json',
        '**/nuget.config', '**/packages.lock.json', '**/dotnet-tools.json', '**/Makefile', '**/*.entitlements',
        # (dotnet loads PlanMark.csproj.user by itself, and settings left in its working folders)
        '**/*.user', '**/*.pubxml', '**/obj/**', '**/bin/**',
    ],
    'one company\'s settings': ['src/site.json', '**/site.local.json'],
    # (a script beside another, or in the folder it's run from, can be loaded in place of Python's own)
    'scripts that run on the owner\'s or GitHub\'s computers': ['serve.py', '**/*.py', '**/*.pyc', '**/*.pth'],
    'outside code and what installs it': [
        'vendor/**', 'mac/vendor/**', 'win/LICENSE-pdfium.txt', 'tools/vendor-checksums.txt', '**/node_modules/**',
        '**/package.json', '**/package-lock.json', '**/npm-shrinkwrap.json', '**/yarn.lock', '**/pnpm-lock.yaml',
        '**/.npmrc', '**/requirements*.txt', '**/*.dylib', '**/*.dll', '**/*.so', '**/*.exe', '**/*.node', '**/*.wasm',
    ],
    'what git and code editors do by themselves': [
        '**/.gitattributes', '**/.gitmodules', '**/.gitignore', '**/.githooks/**', '**/.vscode/**', '**/.idea/**',
        '**/.devcontainer/**',
    ],
    'what AI tools are told': [
        '**/AGENTS*.md', '**/CLAUDE*.md', '**/GEMINI*.md', '**/SKILL.md', '**/.mcp.json', '**/.claude/**', '**/.agents/**',
        '**/.codex/**', '**/.cursor/**', '**/.cursorrules', '**/.gemini/**', '**/.windsurf/**', '**/.windsurfrules',
        '**/.clinerules', '**/.clinerules/**', '**/.aider*',
        '**/.opencode/**', '**/opencode.json', '**/opencode.jsonc', '**/.roo/**', '**/.continue/**',
    ],
}
# Allowed, and pointed out, as a mistake there does more harm than elsewhere.
LOOK_CLOSELY = {
    'signing in, or files shared online': ['mac/msauth.swift', 'win/MsAuth.cs', 'src/msgraph.js', 'src/livedrive.js', 'src/session.js'],
    'passwords, digital signatures or redaction': ['src/crypt.js', 'src/sign.js', 'src/cms.js', 'src/tsa.js', 'win/Signing.cs', 'src/redact.js'],
    'what the page may ask of the apps': ['mac/main.swift', 'win/Commands.cs', 'win/shim.js', 'win/FileSafety.cs', 'mac/mcp.swift', 'win/Mcp.cs'],
    'the license': ['LICENSE', 'THIRD-PARTY-NOTICES.md'],
}
# The build tools pick up some files in these folders just because they're there. So anything here that isn't
# ordinary code counts as part of the build, also a kind nobody thought of above.
APP_FOLDERS, ORDINARY = ('win/', 'mac/'), ('.cs', '.js', '.swift', '.ico')
PLIST, CSPROJ = 'mac/Info.plist', 'win/PlanMark.csproj'


class Unreadable(Exception):
    pass


class UniqueDict(dict):
    """Do not let duplicate plist keys replace earlier values silently."""
    def __setitem__(self, key, value):
        if key in self:
            raise Unreadable(f'duplicate plist key {key!r}')
        super().__setitem__(key, value)


def git(folder, *args):
    r = subprocess.run(['git', '-C', folder, *args], capture_output=True)
    if r.returncode:
        raise Unreadable(f'git {args[0]} failed: {r.stderr.decode(errors="replace").strip()}')
    return r.stdout


def plain(path):
    return unicodedata.normalize('NFKC', path).casefold()


def matches(path, pattern):
    path, pattern = plain(path), plain(pattern)
    if pattern.startswith('**/'):
        rest = pattern[3:]
        parts = path.split('/')
        return any(matches('/'.join(parts[i:]), rest) for i in range(len(parts)))
    if pattern.endswith('/**'):  # (a file or a link in the folder's place counts too)
        return path == pattern[:-3] or path.startswith(pattern[:-2])
    return path.count('/') == pattern.count('/') and fnmatch.fnmatchcase(path, pattern)


def reasons(path, groups):
    return [why for why, patterns in groups.items() if any(matches(path, p) for p in patterns)]


def changes(folder):
    """Every changed path, with its old and new modes. A move counts as deletion and addition."""
    parents = git(folder, 'rev-list', '--parents', '-n', '1', 'HEAD').decode().split()[1:]
    if len(parents) != 2:
        raise Unreadable('this isn\'t a pull request merged into main (it needs two parents)')
    fields = git(folder, 'diff', '--raw', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', 'HEAD^1', 'HEAD').split(b'\0')
    if fields.pop() != b'' or len(fields) % 2:
        raise Unreadable('git\'s list of changes isn\'t in the form expected')
    found = []
    for head, name in zip(fields[::2], fields[1::2]):
        m = re.fullmatch(rb':(\d{6}) (\d{6}) [0-9a-f]+ [0-9a-f]+ [A-Z]', head)
        if not m:
            raise Unreadable('git\'s list of changes isn\'t in the form expected')
        found.append((name.decode('utf-8', 'surrogateescape'), m[1].decode(), m[2].decode()))
    if not found:
        raise Unreadable('no changes found')
    return found


def versions(folder, commit):
    """The version numbers themselves: the Mac app's two and the Windows app's."""
    try:
        plist = plistlib.loads(git(folder, 'show', f'{commit}:{PLIST}'), dict_type=UniqueDict)
        project = ET.fromstring(git(folder, 'show', f'{commit}:{CSPROJ}'))
        tag = lambda e: e.tag.split('}')[-1]
        if tag(project) != 'Project':
            raise Unreadable(f'{CSPROJ} is not an MSBuild Project')
        # A dependency's <PackageReference><Version> is package metadata, not
        # the app version. Reject conditional or nested app version properties:
        # the release must have one unambiguous version for every build.
        direct = set(project)
        windows = []
        for group in project.iter():
            if tag(group) != 'PropertyGroup':
                continue
            for e in group:
                if tag(e) != 'Version':
                    continue
                if group not in direct or group.attrib.get('Condition') or e.attrib.get('Condition') or len(e):
                    raise Unreadable(f'{CSPROJ} has a conditional or nested Version property')
                windows.append((e.text or '').strip())
        got = {'CFBundleShortVersionString': plist['CFBundleShortVersionString'], 'CFBundleVersion': plist['CFBundleVersion']}
    except Unreadable:
        raise
    except Exception as e:
        raise Unreadable(f'the version number can\'t be read ({type(e).__name__}: {e})')
    if len(windows) != 1:
        raise Unreadable(f'{CSPROJ} has {len(windows)} version numbers, not one')
    got['Windows Version'] = windows[0]
    return got


def check_version(before, after):
    """(what's wrong, or None; whether it's a new version)"""
    for label, values in (('Proposed', after), ('Base', before)):
        if any(not isinstance(v, str) or not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', v, re.ASCII) for v in values.values()):
            return f'{label} version number isn\'t a version number of three parts, such as 2027.01.01', before != after
        if len(set(values.values())) != 1:
            return f'{label} version numbers don\'t match: ' + ', '.join(f'{k} {v}' for k, v in values.items()), before != after
    new, old = after['Windows Version'], before['Windows Version']
    if before == after:
        return None, False
    number = lambda v: [int(x) for x in v.split('.')]
    if re.fullmatch(r'[0-9]+(\.[0-9]+)+', str(old), re.ASCII) and number(new) <= number(old):
        return f'{new} isn\'t newer than {old}, so nobody would be offered it', True
    return None, True


def shown(text):
    """A stranger's file name, safe to print where GitHub reads commands from the log."""
    s = ''.join(c if c.isprintable() and c.isascii() else '?' for c in str(text))
    return s.replace('%', '%25').replace('::', ':?')[:200]


def check(folder, fork):
    """[(kind, message)], kind being error, warning or notice."""
    out = []
    try:
        changed = changes(folder)
        for path, old_mode, mode in changed:
            if mode in ('120000', '160000'):
                out.append(('error' if fork else 'warning', f'{path} is a link to somewhere else, not a file.'))
            if '100755' in (old_mode, mode):
                out.append(('error' if fork else 'warning', f'{path} is an executable file: only the owner changes executable files.'))
            why = reasons(path, OWNER_ONLY)
            if not why and plain(path).startswith(APP_FOLDERS) and not plain(path).endswith(ORDINARY):
                why = ['building, signing and updating PlanMark']
            if why:
                out.append(('error', f'{path}: only the owner changes {why[0]}.') if fork
                           else ('warning', f'{path} is part of {why[0]}. Read it with extra care before merging.'))
            for w in reasons(path, LOOK_CLOSELY):
                out.append(('warning', f'{path} has to do with {w}. Read it with extra care before merging.'))
        problem, new = check_version(versions(folder, 'HEAD^1'), versions(folder, 'HEAD'))
        if problem:
            out.append(('error', problem + '.'))
        if new and fork:
            out.append(('error', 'This changes the version number, and merging it would send out a release. Please leave it as it is.'))
        elif new and not problem:
            out.append(('notice', 'This is a new version number: merging it sends out a release.'))
    except Unreadable as e:
        out.append(('error', f'The changes couldn\'t be checked: {e}.'))
    return out


def main(args):
    if args and args[0] == '--release-version' and len(args) <= 2:
        try:
            got = versions(args[1] if len(args) == 2 else '.', 'HEAD')
            problem, _ = check_version(got, got)
            if problem:
                raise Unreadable(problem)
            print(got['Windows Version'])
            return 0
        except Unreadable as e:
            print(f'::error::{shown(e)}', file=sys.stderr)
            return 1
    if not args or args[0] not in ('fork', 'own') or len(args) > 2:
        print('::error::Usage: pr-guard.py fork|own|--release-version [repository folder]')
        return 2
    found = check(args[1] if len(args) > 1 else '.', args[0] == 'fork')
    for kind, message in found:
        print(f'::{kind}::{shown(message)}')
    if any(k == 'error' for k, _ in found):
        if args[0] == 'fork':
            print('If one of these changes is needed, leave it out here and say so in the pull request.')
        return 1
    print('Nothing here stops this pull request.')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
