# Tiny local web server for PlanMark (no caching, so app updates show up immediately).
#
# It also answers a few of the Mac app's file commands at POST /__host (read a file by path, save,
# move, file info, recovery copies, previous versions), limited to files inside this folder, so
# drawing sets, autosave and backups can be tried and tested in a browser. It keeps the recovery
# and backup folders in .planmark-support/ here (the Mac app uses ~/Library/Application Support).
import base64, datetime, hashlib, http.server, json, os, re, shutil, subprocess, sys, tempfile, time, uuid

ROOT = os.path.realpath(os.path.dirname(os.path.abspath(__file__)))
SUPPORT = os.environ.get('PLANMARK_SUPPORT') or os.path.join(ROOT, '.planmark-support')  # (a test can have a folder of its own)
RECOVERY = os.path.join(SUPPORT, 'Recovery')
BACKUPS = os.path.join(SUPPORT, 'Backups')
IDS = os.path.join(SUPPORT, 'IDs')  # dev digital IDs (the Mac app keeps them in the Keychain)
TOKENS = {}
WRITTEN = {}  # path -> mtime of our last write: a file changed since (by someone else) is always backed up

def token_for(p):
    t = str(uuid.uuid4())
    TOKENS[t] = p
    return t

def stamp(p):
    st = os.stat(p)
    return {'mtime': int(st.st_mtime * 1000), 'size': st.st_size}

# Same rules as the Mac app: before a file is overwritten, keep a copy (at most one per 10 minutes
# while it's only been saved by us);
# keep the newest 5, plus the first one of each day for 14 days.
def backup_dir(path):
    stem = os.path.splitext(os.path.basename(path))[0]
    return os.path.join(BACKUPS, f'{stem} - {hashlib.sha256(path.encode()).hexdigest()[:10]}')

def backups(path):
    d = backup_dir(path)
    if not os.path.isdir(d):
        return []
    out = [os.path.join(d, f) for f in os.listdir(d) if not f.startswith('.') and f != 'source.txt']
    return sorted(out, key=os.path.getmtime, reverse=True)

def keep_backup(path, force=False):
    if not os.path.isfile(path):
        return
    have = backups(path)
    ours = WRITTEN.get(path) == os.stat(path).st_mtime_ns
    if have and ours and not force and time.time() - os.path.getmtime(have[0]) < 600:
        return
    d = backup_dir(path)
    os.makedirs(d, exist_ok=True)
    with open(os.path.join(d, 'source.txt'), 'w') as f:
        f.write(path)
    stem, ext = os.path.splitext(os.path.basename(path))
    dest = os.path.join(d, f'{stem} {datetime.datetime.now().strftime("%Y-%m-%d %H.%M.%S")}{ext}')
    shutil.copy2(path, dest)
    os.utime(dest)  # its date is when the backup was made
    prune(path)

def prune(path):
    have = backups(path)
    keep, days = set(have[:5]), {}
    for b in reversed(have):  # oldest first: the first backup of each day
        t = os.path.getmtime(b)
        day = time.strftime('%Y-%m-%d', time.localtime(t))
        if time.time() - t < 14 * 86400 and day not in days:
            days[day] = b
    keep |= set(days.values())
    for b in have:
        if b not in keep:
            os.remove(b)

def inside(path):
    p = os.path.realpath(path)
    if p != ROOT and not p.startswith(ROOT + os.sep):
        raise ValueError('Only files inside the PlanMark folder are available in the browser version.')
    return p

def session_path(path):
    # Live sessions read and write only inside a "<file>.planmark-session" folder.
    p = inside(path)
    if not any(part.endswith('.planmark-session') for part in p.split(os.sep)):
        raise ValueError('Live sessions only use their own .planmark-session folder.')
    return p

def session_io(msg):
    op = msg.get('op')
    p = session_path(msg['path'])
    if op == 'list':
        if not os.path.isdir(p):
            return None
        out = []
        for n in sorted(os.listdir(p)):
            f = os.path.join(p, n)
            st = os.stat(f)
            out.append({'name': n, 'dir': os.path.isdir(f), 'size': st.st_size, 'mtime': st.st_mtime})
        return out
    if op == 'read':
        if not os.path.isfile(p):
            return None
        # As the apps read it: session.json whole; a journal in a piece up to its last line end, with the
        # exact offset reached, more or not.
        size = os.path.getsize(p)
        if p.endswith('.json'):
            with open(p, 'rb') as f:
                return {'text': f.read(2 << 20).decode('utf-8', 'replace'), 'size': size}
        start = max(0, int(msg.get('from') or 0))
        if start > size:
            return {'reset': True, 'size': size}
        with open(p, 'rb') as f:
            f.seek(start)
            data = f.read(2 << 20)
        nl = data.rfind(b'\n')
        if nl < 0:
            return {'text': '', 'next': start + (len(data) if len(data) >= (2 << 20) else 0), 'more': len(data) >= (2 << 20), 'size': size}
        return {'text': data[:nl + 1].decode('utf-8', 'replace'), 'next': start + nl + 1, 'more': start + nl + 1 < size, 'size': size}
    if op in ('append', 'write'):
        os.makedirs(os.path.dirname(p), exist_ok=True)
        data = (msg.get('text') or '').encode('utf-8')
        if op == 'append':
            with open(p, 'ab') as f:
                f.write(data)
        else:
            tmp = p + '.tmp'
            with open(tmp, 'wb') as f:
                f.write(data)
            os.replace(tmp, p)
        return {'size': os.path.getsize(p)}
    raise ValueError('Unknown session operation')

def look(p):  # as the apps say it: gone for sure, or only out of reach
    try:
        os.stat(p)
        return 'there'
    except (FileNotFoundError, NotADirectoryError):
        return 'missing'
    except OSError:
        return 'unreachable'

def taken(p, want):
    if want.get('absent'):
        return ValueError(f'There\'s a file called “{os.path.basename(p)}” there already, so nothing was written.')
    return ValueError(f'“{os.path.basename(p)}” was changed on disk just now (by a coworker or OneDrive), so nothing was written. Save again to choose what to do.')

def check_unchanged(p, want):  # true: it's gone, and is only to be made anew
    if want and want.get('absent') and os.path.lexists(p):  # only ever a new file
        raise taken(p, want)
    if want and want.get('sha256'):  # and with that in it
        try:
            with open(p, 'rb') as f:
                same = hashlib.sha256(f.read()).hexdigest() == want['sha256']
        except OSError:
            same = False
        if not same:
            raise taken(p, want)
    if want:
        at = look(p)
        if at == 'missing':
            return True
        if at != 'there':
            raise ValueError(f'PlanMark can\'t check “{os.path.basename(p)}” just now, so nothing was written.')
        now = stamp(p)
        if want.get('absent') or abs(now['mtime'] - want['mtime']) > 1 or now['size'] != want['size']:
            raise taken(p, want)

def host_command(msg):
    cmd = msg.get('cmd')
    if cmd == 'sessionIO':
        return session_io(msg)
    if cmd == 'fileToken':
        p = inside(msg['path'])
        if not os.path.isfile(p):
            return None
        return {'token': token_for(p), 'name': os.path.basename(p), 'path': p}
    if cmd in ('save', 'saveFile'):
        if not msg.get('path'):
            return None  # no save panel in the browser
        p = inside(msg['path'])
        os.makedirs(os.path.dirname(p), exist_ok=True)
        check_unchanged(p, msg.get('expect'))  # the version it may replace, as the apps check it
        if cmd == 'save':
            keep_backup(p, bool(msg.get('forceBackup')))
        tmp = p + '.planmark-saving'
        with open(tmp, 'wb') as f:
            f.write(base64.b64decode(msg['data']))
        try:
            gone = check_unchanged(p, msg.get('expect'))  # again, right before the swap: it can change while this is written
        except ValueError:
            os.remove(tmp)
            raise
        if gone:
            try:
                os.link(tmp, p)  # (never over one that turned up just now)
            except FileExistsError:
                raise taken(p, msg['expect'])
            finally:
                os.remove(tmp)
        else:
            os.replace(tmp, p)
        WRITTEN[p] = os.stat(p).st_mtime_ns
        return {'path': p, 'name': os.path.basename(p), **stamp(p)}
    if cmd == 'pickFolder':  # no folder panel in the browser: tests pass the path
        p = inside(msg['path']) if msg.get('path') else None
        return {'path': p, 'name': os.path.basename(p)} if p and os.path.isdir(p) else None
    if cmd == 'listFolder':
        root = inside(msg['path'])
        out = []
        for d, subs, names in os.walk(root):
            subs[:] = sorted(x for x in subs if not x.startswith('.')) if msg.get('recursive') else []
            for n in sorted(names):
                if n.lower().endswith('.pdf') and not n.startswith('.'):
                    f = os.path.join(d, n)
                    out.append({'path': f, 'name': n, 'size': os.path.getsize(f)})
        return out
    if cmd == 'fileInfo':
        p = inside(msg['path'])
        return stamp(p) if os.path.isfile(p) else None
    if cmd == 'fileWhy':  # (fileInfo had nothing to say)
        return look(inside(msg['path']))
    if cmd == 'recoverySave':
        os.makedirs(RECOVERY, exist_ok=True)
        rid = ''.join(c for c in msg['id'] if c.isalnum() or c in '-_')
        base = os.path.join(RECOVERY, rid)
        def put(ext, data):  # (whole, or not at all)
            with open(base + ext + '.tmp', 'wb') as f:
                f.write(data)
            os.replace(base + ext + '.tmp', base + ext)
        data = base64.b64decode(msg['data'])
        info = json.dumps(msg.get('meta') or {}).encode()
        if not os.path.exists(base + '.json'):  # (the order the apps write them in: see saveRecovery in mac/main.swift)
            put('.json', info)
        put('.pdf', data)
        put('.json', info)
        return True
    if cmd == 'recoveryDelete':
        rid = ''.join(c for c in msg['id'] if c.isalnum() or c in '-_')
        for ext in ('.pdf', '.json'):
            try:
                os.remove(os.path.join(RECOVERY, rid + ext))
            except FileNotFoundError:
                pass
        return True
    if cmd == 'recoveryList':
        out = []
        if os.path.isdir(RECOVERY):
            for f in sorted(os.listdir(RECOVERY)):
                if not f.endswith('.json'):
                    continue
                rid = f[:-5]
                pdf = os.path.join(RECOVERY, rid + '.pdf')
                if not os.path.isfile(pdf):
                    continue
                meta = json.load(open(os.path.join(RECOVERY, f)))
                out.append({**meta, 'id': rid, 'token': token_for(pdf)})
        return out
    if cmd == 'backupList':
        p = inside(msg['path'])
        return [{'token': token_for(b), 'date': int(os.path.getmtime(b) * 1000), 'size': os.path.getsize(b)} for b in backups(p)]
    if cmd == 'open':
        return None
    if cmd in ('idList', 'idCreate', 'idImport', 'sign', 'verifySig', 'tsa', 'certTrust', 'idCerts', 'signRaw'):
        return signing_command(cmd, msg)
    raise ValueError(f'Unknown command {cmd}')

# Digital IDs and signatures, done with openssl so signing can be tried in a browser. The Mac app
# does the same with the Keychain and Apple's CMS functions.
def openssl(*args, data=None):
    r = subprocess.run(['openssl', *args], input=data, capture_output=True)
    return r.returncode == 0, r.stdout, r.stderr.decode(errors='replace')

def cert_info(pem_path):
    ok, out, _ = openssl('x509', '-in', pem_path, '-noout', '-subject', '-issuer', '-enddate', '-fingerprint', '-sha1', '-nameopt', 'RFC2253')
    text = out.decode()
    field = lambda line, key: (re.search(rf'(?:^|,){key}=([^,]+)', line) or [None, ''])[1]
    subj = next((l for l in text.splitlines() if l.startswith('subject=')), '')[8:]
    iss = next((l for l in text.splitlines() if l.startswith('issuer=')), '')[7:]
    end = next((l for l in text.splitlines() if l.startswith('notAfter=')), '')[9:]
    fp = next((l for l in text.splitlines() if 'Fingerprint=' in l), '').split('=', 1)[-1].replace(':', '').lower()
    expires = int(datetime.datetime.strptime(end.strip(), '%b %d %H:%M:%S %Y %Z').replace(tzinfo=datetime.timezone.utc).timestamp() * 1000) if end else None
    return {'id': fp, 'name': field(subj, 'CN'), 'email': field(subj, 'emailAddress') or field(subj, '1.2.840.113549.1.9.1'),
            'org': field(subj, 'O'), 'issuer': field(iss, 'CN') or iss, 'expires': expires, 'selfSigned': subj == iss}

def signing_command(cmd, msg):
    os.makedirs(IDS, exist_ok=True)
    if cmd in ('tsa', 'certTrust'):
        return tsa_command(cmd, msg)
    if cmd == 'idList':
        return [{**cert_info(os.path.join(IDS, d, 'cert.pem')), 'planmark': True} for d in sorted(os.listdir(IDS)) if os.path.isfile(os.path.join(IDS, d, 'cert.pem'))]
    if cmd == 'idCreate':
        clean = lambda v: re.sub(r'[/\\=,+]', ' ', str(v or '')).strip()
        subj = f"/CN={clean(msg.get('name')) or 'PlanMark user'}" + (f"/O={clean(msg['org'])}" if msg.get('org') else '') + (f"/emailAddress={clean(msg['email'])}" if msg.get('email') else '')
        tmp = tempfile.mkdtemp(dir=IDS)
        ok, _, err = openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', os.path.join(tmp, 'key.pem'), '-out', os.path.join(tmp, 'cert.pem'),
                             '-days', str(int(msg.get('years') or 5) * 365), '-sha256', '-subj', subj,
                             '-addext', 'keyUsage=critical,digitalSignature,nonRepudiation')
        if not ok:
            raise ValueError(err)
        info = cert_info(os.path.join(tmp, 'cert.pem'))
        os.replace(tmp, os.path.join(IDS, info['id']))
        return {'id': info['id']}
    if cmd == 'idImport':
        return None  # no file picker in the browser
    if cmd == 'sign':
        d = os.path.join(IDS, re.sub(r'[^0-9a-f]', '', msg['id']))
        ok, out, err = openssl('cms', '-sign', '-binary', '-outform', 'DER', '-md', 'sha256', '-signer', os.path.join(d, 'cert.pem'),
                               '-inkey', os.path.join(d, 'key.pem'), data=base64.b64decode(msg['data']))
        if not ok:
            raise ValueError(err)
        return {'cms': base64.b64encode(out).decode()}
    if cmd == 'idCerts':  # the ID's certificate (then its chain: none for a self-signed one) and key type
        d = os.path.join(IDS, re.sub(r'[^0-9a-f]', '', msg['id']))
        ok, out, err = openssl('x509', '-in', os.path.join(d, 'cert.pem'), '-outform', 'DER')
        if not ok:
            raise ValueError(err)
        _, text, _ = openssl('x509', '-in', os.path.join(d, 'cert.pem'), '-noout', '-text')
        return {'certs': [base64.b64encode(out).decode()], 'alg': 'ec' if b'id-ecPublicKey' in text else 'rsa'}
    if cmd == 'signRaw':  # a signature (SHA-256) over the bytes with the ID's key, for a signature PlanMark builds
        d = os.path.join(IDS, re.sub(r'[^0-9a-f]', '', msg['id']))
        ok, out, err = openssl('dgst', '-sha256', '-sign', os.path.join(d, 'key.pem'), data=base64.b64decode(msg['data']))
        if not ok:
            raise ValueError(err)
        return {'sig': base64.b64encode(out).decode()}
    if cmd == 'verifySig':
        with tempfile.TemporaryDirectory() as tmp:
            sig, content, certs = (os.path.join(tmp, n) for n in ('sig.der', 'data.bin', 'certs.pem'))
            open(sig, 'wb').write(base64.b64decode(msg['cms']))
            open(content, 'wb').write(base64.b64decode(msg['data']))
            intact, _, err = openssl('cms', '-verify', '-binary', '-inform', 'DER', '-in', sig, '-content', content, '-noverify', '-out', os.devnull)
            trusted, _, _ = openssl('cms', '-verify', '-binary', '-inform', 'DER', '-in', sig, '-content', content, '-out', os.devnull)
            openssl('pkcs7', '-inform', 'DER', '-in', sig, '-print_certs', '-out', certs)
            info = cert_info(certs) if os.path.getsize(certs) else {}
            return {'intact': intact, 'trusted': trusted, 'signer': info.get('name', ''), 'email': info.get('email', ''),
                    'issuer': info.get('issuer', ''), 'expires': info.get('expires'), 'selfSigned': info.get('selfSigned', False),
                    'time': None, 'error': '' if intact else err.strip().splitlines()[-1] if err.strip() else 'Signature check failed'}

# A time stamp server for trying and testing: the address "test:" (or http://tsa.test) answers here with openssl's own
# time stamp authority (a made-up one, not trusted anywhere). Any other address is asked for real.
TSA_CONF = """[ tsa ]
default_tsa = tsa_config1
[ tsa_config1 ]
serial = {dir}/serial
crypto_device = builtin
signer_cert = {dir}/tsa.pem
certs = {dir}/tsa.pem
signer_key = {dir}/tsa.key
signer_digest = sha256
default_policy = 1.2.3.4.1
digests = sha1, sha256, sha384, sha512
accuracy = secs:1
ordering = yes
tsa_name = yes
ess_cert_id_chain = no
ess_cert_id_alg = sha256
"""

def test_tsa(req):
    d = os.path.join(SUPPORT, 'TestTSA')
    if not os.path.isfile(os.path.join(d, 'tsa.pem')):
        os.makedirs(d, exist_ok=True)
        ok, _, err = openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', os.path.join(d, 'tsa.key'), '-out', os.path.join(d, 'tsa.pem'),
                             '-days', '3650', '-sha256', '-subj', '/CN=PlanMark Test TSA',
                             '-addext', 'extendedKeyUsage=critical,timeStamping', '-addext', 'keyUsage=critical,digitalSignature')
        if not ok:
            raise ValueError(err)
        open(os.path.join(d, 'serial'), 'w').write('01\n')
        open(os.path.join(d, 'tsa.cnf'), 'w').write(TSA_CONF.format(dir=d))
    with tempfile.TemporaryDirectory() as tmp:
        q = os.path.join(tmp, 'q.tsq')
        open(q, 'wb').write(req)
        ok, out, err = openssl('ts', '-reply', '-config', os.path.join(d, 'tsa.cnf'), '-queryfile', q, '-out', '-')
        if not ok:
            raise ValueError(err)
        return out

def tsa_command(cmd, msg):
    if cmd == 'tsa':
        req = base64.b64decode(msg['data'])
        if msg['url'] in ('test:', 'http://tsa.test', 'http://tsa.test/'):
            return {'data': base64.b64encode(test_tsa(req)).decode()}
        import urllib.request
        r = urllib.request.urlopen(urllib.request.Request(msg['url'], data=req, headers={'Content-Type': 'application/timestamp-query'}), timeout=30)
        return {'data': base64.b64encode(r.read()).decode()}
    if cmd == 'certTrust':
        # Trusted: the chain reaches the system's roots (or, for the test server, its own certificate).
        with tempfile.TemporaryDirectory() as tmp:
            leaf, rest = os.path.join(tmp, 'leaf.pem'), os.path.join(tmp, 'rest.pem')
            pems = [subprocess.run(['openssl', 'x509', '-inform', 'DER'], input=base64.b64decode(c), capture_output=True).stdout for c in msg['certs']]
            open(leaf, 'wb').write(pems[0])
            open(rest, 'wb').write(b''.join(pems[1:]))
            args = ['verify', '-purpose', 'timestampsign'] if msg.get('timestamp') else ['verify']
            test = os.path.join(SUPPORT, 'TestTSA', 'tsa.pem')
            if os.path.isfile(test):
                args += ['-CAfile', test]
            if len(pems) > 1:
                args += ['-untrusted', rest]
            ok, _, _ = openssl(*args, leaf)
            return {'trusted': ok}

class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.mjs': 'text/javascript', '.js': 'text/javascript'}
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()
    def log_message(self, *args):
        pass
    def do_GET(self):
        if self.path.startswith('/__file/'):
            p = TOKENS.get(self.path[len('/__file/'):])
            if not p or not os.path.isfile(p):
                return self.send_error(404)
            data = open(p, 'rb').read()
            self.send_response(200)
            self.send_header('Content-Type', 'application/octet-stream')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        super().do_GET()
    def do_POST(self):
        if self.path != '/__host':
            return self.send_error(404)
        try:
            msg = json.loads(self.rfile.read(int(self.headers.get('Content-Length', 0))))
            out = {'result': host_command(msg)}
        except Exception as e:
            out = {'error': str(e)}
        body = json.dumps(out).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

os.chdir(ROOT)
port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
class Server(http.server.ThreadingHTTPServer):
    request_queue_size = 128  # the app loads many modules at once; the default 5 resets connections


Server(('127.0.0.1', port), Handler).serve_forever()
