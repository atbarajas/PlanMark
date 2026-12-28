"""Checks that the scorecard can't pass what wasn't tested, nor miss damage (python3 tools/revu-scorecard/test_score.py).

A small PDF of its own goes through score.py as if an app had saved it, once well and once for each thing that
could go wrong. No browser, no job files.
"""
import copy, hashlib, json, os, subprocess, sys, tempfile, unittest
from PIL import Image
from pypdf import PdfReader, PdfWriter
from pypdf.generic import ArrayObject, DictionaryObject, FloatObject, NameObject, NullObject, StreamObject, TextStringObject
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import score

N, T = NameObject, TextStringObject
def form(data, res=None):
    s = StreamObject()
    s._data = data
    s.update({N('/Type'): N('/XObject'), N('/Subtype'): N('/Form'), N('/BBox'): ArrayObject(FloatObject(v) for v in (0, 0, 40, 40))})
    if res: s[N('/Resources')] = res
    return s
BOX = b'1 0 0 RG 2 w 2 2 36 36 re S'
def pdf(path, marks):
    """marks: dicts of name, x, and optionally drawing (bytes, or a finished /AP), date, tied (the name it hangs on), rt, reply, pm, cls"""
    w = PdfWriter()
    page = w.add_blank_page(300, 100)
    made, refs = {}, []
    for m in marks:
        ap = m.get('drawing', BOX)
        if isinstance(ap, bytes): ap = DictionaryObject({N('/N'): w._add_object(form(ap))})
        a = DictionaryObject({N('/Type'): N('/Annot'), N('/Subtype'): N('/Square'), N('/Subj'): T('Rectangle'), N('/M'): T(m.get('date', 'D:20260101')), N('/AP'): ap,
                              N('/Rect'): ArrayObject(FloatObject(v) for v in (m['x'], 30, m['x'] + 40, 70))})
        if m.get('name'): a[N('/NM')] = T(m['name'])
        if m.get('pm', True) and not m.get('reply'): a[N('/PMData')] = T('{}')
        if m.get('reply'): a[N('/PMReply')] = T('1')
        if m.get('tied'): a[N('/IRT')] = made[m['tied']]
        if m.get('rt', True) and m.get('tied'): a[N('/RT')] = N('/Group')
        ref = w._add_object(a)
        made[m.get('name')] = ref
        refs.append(ref)
    page[N('/Annots')] = ArrayObject(refs)
    w.write(path)

MARKS = [dict(name='one', x=20), dict(name='two', x=120), dict(name='two-b', x=200, tied='two', reply=True)]
REDRAWN = BOX + b' % by the app'
def drawn(marks=MARKS, **by):
    return [{**m, 'drawing': REDRAWN, **by.get(m['name'].replace('-', '_'), {})} for m in marks]
def item(name, **more):
    return dict(id=name, page=0, type='rect', subject='Rectangle', text='', rect=None, pts=None, color='#f00', width=2, value=None, countSet=None, group=None, **more)
def count(name, x, **more):
    return {**item(name), 'type': 'count', 'subject': 'Count', 'pts': [[x, 50]], 'countSet': 'two', **more}
READ = dict(items=[item('one', bend=[[0.5, 0], None], ends=['diamond', None, None], endFill='none', leaders=[[1, 1]], leaderRuns=[[[5, 5], 10]]), count('two', 140), count('two-b', 220)], scales=[])

class Whole(unittest.TestCase):
    """score.py on a whole folder, as it's run."""
    def run_it(self, resaved=None, given=MARKS, read=READ, sha=True, apps='foxit', orig=MARKS, code=0):
        with tempfile.TemporaryDirectory() as out:
            d = os.path.join(out, 'f')
            os.mkdir(d)
            at = lambda n: os.path.join(d, n)
            pdf(at('bluebeam.pdf'), orig)
            pdf(at('planmark-saved.pdf'), MARKS)
            pdf(at('foxit-resaved.pdf'), drawn() if resaved is None else resaved)
            if given is not None: pdf(at('foxit-given.pdf'), given)
            score.pdfium.PdfDocument(at('bluebeam.pdf'))[0].render(scale=4).to_pil().convert('RGB').save(at('page-1.png'))
            json.dump(dict(first=READ, again=READ), open(at('planmark.json'), 'w'))
            if read is not None: json.dump({**read, **({'sha256': hashlib.sha256(open(at('foxit-resaved.pdf'), 'rb').read()).hexdigest()} if sha else {'sha256': 'of another file'})}, open(at('foxit-resaved.json'), 'w'))
            r = subprocess.run([sys.executable, os.path.join(HERE, 'score.py'), out, '--apps', apps], capture_output=True, text=True)
            self.assertEqual(r.returncode, code, r.stderr)
            return {r['nm']: r for r in json.load(open(os.path.join(out, 'data.json')))['items']} if not code else r.stderr
    def status(self, **k): return {n: r['status'] for n, r in self.run_it(**k).items()}

    def test_drawn_again_and_unharmed_passes(self):
        self.assertEqual(self.status(), {'one': 'pass', 'two': 'pass'})
    def test_a_new_date_alone_is_not_a_redraw(self):
        self.assertEqual(self.status(resaved=[{**m, 'date': 'D:20260202'} for m in MARKS]), {'one': 'untested', 'two': 'untested'})
    def test_a_part_left_alone_is_not_a_redraw(self):
        self.assertEqual(self.status(resaved=drawn(two_b=dict(drawing=BOX))), {'one': 'pass', 'two': 'untested'})
    def test_no_given_copy_is_not_tested(self):
        self.assertEqual(self.status(given=None), {'one': 'untested', 'two': 'untested'})
    def test_missing_from_the_given_copy_is_not_tested(self):
        self.assertEqual(self.status(given=MARKS[1:]), {'one': 'untested', 'two': 'pass'})
        self.assertEqual(self.status(given=MARKS[:2]), {'one': 'pass', 'two': 'untested'})
    def test_not_opened_again_is_not_tested(self):
        self.assertEqual(self.status(read=None), {'one': 'untested', 'two': 'untested'})
    def test_opened_again_before_it_changed_is_not_tested(self):
        r = self.run_it(sha=False)
        self.assertEqual({n: x['status'] for n, x in r.items()}, {'one': 'untested', 'two': 'untested'})
        self.assertIn('changed since', r['one']['untested']['foxit'])
    def test_a_part_that_is_gone_fails(self):
        self.assertEqual(self.status(resaved=drawn()[:2])['two'], 'fail')
    def test_a_damaged_mark_of_a_count_fails(self):
        for i, damage in ((2, dict(pts=[])), (2, dict(pts=None)), (2, dict(pts=[[240, 50]])), (2, dict(color='#00f')), (2, dict(countSet=None)), (1, dict(pts=[])), (0, dict(group='g'))):
            read = copy.deepcopy(READ)
            read['items'][i].update(damage)
            if 'group' in damage: read['items'][1]['group'] = 'g'
            self.assertEqual(self.status(read=read)['one' if i == 0 else 'two'], 'fail', damage)
    def test_a_piece_added_by_the_save_counts(self):
        # (the file PlanMark opened has only the lead: the save made two-b)
        orig = [dict(name='one', x=20), dict(name='two', x=120)]
        self.assertEqual(self.status(orig=orig)['two'], 'pass')
        self.assertEqual(self.status(orig=orig, resaved=drawn(two_b=dict(drawing=BOX)))['two'], 'untested')
        self.assertEqual(self.status(orig=orig, resaved=drawn()[:2])['two'], 'fail')
        for damage in (dict(pts=[[222, 50]]), dict(color='#00f')):
            read = copy.deepcopy(READ)
            read['items'][2].update(damage)
            self.assertEqual(self.status(orig=orig, read=read)['two'], 'fail', damage)
    def test_a_mark_scored_by_itself_fails_alone(self):
        read = copy.deepcopy(READ)
        read['items'][2]['color'] = '#00f'
        self.assertEqual(score.reread(READ, read, READ['items'][1], {}, {(0, 'two'), (0, 'two-b')}), [])
        self.assertTrue(score.reread(READ, read, READ['items'][1], {}, {(0, 'two')}))
    def test_an_app_must_be_named(self):
        for apps in ('', ',,', 'word'): self.assertIn('--apps', self.run_it(apps=apps, code=1))

class Parts(unittest.TestCase):
    def annots(self, marks):
        with tempfile.TemporaryDirectory() as d:
            pdf(d + '/a.pdf', marks)
            return score.annots(d + '/a.pdf')
    def test_what_planmark_reads_differently(self):
        was = READ['items'][0]
        for k, v in dict(bend=[[0.1, 0], None], endFill='#f00', leaderRuns=[[[9, 9], 10]], textStyle=['times', 12], rich=[[0, 3, {'b': 1}]], hatch=[{'lines': [[45, 6]]}, None], size=12, joins=[['leader:1', 'leader:0']], dashes=['4 2', 1, None]).items():
            self.assertTrue(score.changed(was, {**was, k: v}), k)
        for bend in ([[-0.5, 0], None], [[0, 0.5], None], [None, None]): self.assertEqual(score.changed(was, {**was, 'bend': bend}), ['curve'])
        self.assertEqual(score.changed(was, copy.deepcopy(was)), [])
        full = {**was, 'others': dict(blend=True, ends=['tick', 'tick'], lblSize=9, off=12, label='W1', offExt=0, author='', numbered=False, scale=dict(inchesPerPt=0.0139))}
        for k, v in dict(blend=None, ends=['tick', 'none'], lblSize=8, off=10, label='', hideLabel=True, brandNew=1, offExt=None, author=None, numbered=None, scale=dict(inchesPerPt=0.0278)).items():
            self.assertEqual(len(score.changed(full, {**full, 'others': {**full['others'], k: v}})), 1, k)
        self.assertEqual(score.changed(full, {**full, 'others': {**full['others'], 'off': 12.3, 'lblSize': 9.001}}), [])
        self.assertTrue(score.changed(was, {**was, 'value': {'label': "5'"}}))  # (one that gained a measurement)
    def test_names_of_groups_may_change_but_not_who_is_in_them(self):
        old = dict(items=[item('a'), item('b'), item('c')], scales=[])
        for i in old['items'][:2]: i['group'] = 'g1'
        new = copy.deepcopy(old)
        for i in new['items'][:2]: i['group'] = 'g2'
        self.assertEqual(score.reread(old, new, old['items'][0], {}), [])
        new['items'][2]['group'] = 'g2'
        self.assertTrue(score.reread(old, new, old['items'][0], {}))
    def test_a_measured_markup_needs_its_scale(self):
        was = dict(items=[item('a')], scales=[dict(page=0, inchesPerPt=1.0, display='ft')])
        was['items'][0]['value'] = {'label': "5'"}
        now = copy.deepcopy(was)
        self.assertEqual(score.reread(was, now, was['items'][0], {}), [])
        two = [dict(page=0, inchesPerPt=1.0, yInchesPerPt=2.0, display='ft', denom=8, rect=[0, 0, 100, 100]), dict(page=0, inchesPerPt=3.0, display='ft', rect=[200, 0, 300, 100])]
        was['scales'], now['scales'] = two, two[::-1]
        self.assertEqual(score.reread(was, now, was['items'][0], {}), [])
        for k, v in dict(yInchesPerPt=None, denom=16, rect=[0, 0, 50, 100]).items():
            now['scales'] = [{**two[0], k: v}, two[1]]
            self.assertTrue(score.reread(was, now, was['items'][0], {}), k)
        now['scales'] = []
        self.assertEqual(score.reread(was, now, was['items'][0], {}), ["its sheet's scale"])
    def test_replies_and_strays_are_not_parts(self):
        a = self.annots([dict(x=20, pm=False), dict(name='stray', x=120, reply=True)])
        self.assertFalse(any(x.get('_clouds') or x.get('_part') for x in a))
        a = self.annots([dict(name='one', x=20), dict(name='answer', x=120, reply=True, tied='one', rt=False)])
        self.assertFalse(any(x.get('_clouds') or x.get('_part') for x in a))
    def test_a_piece_of_a_piece_goes_with_the_whole(self):
        real = score.pypdf.PdfReader
        def note(path):
            f = real(path)
            for a, more in zip((x.get_object() for x in f.pages[0]['/Annots']), ({'/Subtype': N('/FreeText'), '/ITEx': T('PolyText')}, {'/Subtype': N('/Polygon'), '/ITEx': T('PolyText')}, {})):
                for k, v in more.items(): a[N(k)] = v
            return f
        score.pypdf.PdfReader = note
        try: a = self.annots([dict(name='note', x=20), dict(name='cloud', x=100, tied='note'), dict(name='bit', x=200, tied='cloud', reply=True)])
        finally: score.pypdf.PdfReader = real
        self.assertEqual([c['NM'] for c in a[0]['_clouds']], ['cloud', 'bit'])
        self.assertEqual(a[0]['_box'][2], 240)
    def test_a_drawing_is_all_of_its_states_and_forms(self):
        d = lambda n: score.drawing(DictionaryObject({N('/AP'): DictionaryObject({N('/N'): n})}))
        states = lambda x: DictionaryObject({N('/On'): form(x), N('/Off'): form(b'n')})
        inside = lambda x: form(b'/F Do', DictionaryObject({N('/XObject'): DictionaryObject({N('/F'): form(x)})}))
        for make in (form, states, inside):
            self.assertEqual(d(make(b'1 w')), d(make(b'1 w')))
            self.assertNotEqual(d(make(b'1 w')), d(make(b'2 w')))
        self.assertIsNone(score.drawing(DictionaryObject()))
        self.assertIsNone(score.drawing(DictionaryObject({N('/AP'): NullObject()})))
        # (two forms alike, or one used twice: the same drawing)
        one, two = form(b'n'), [form(b'n'), form(b'n')]
        self.assertEqual(d(DictionaryObject({N('/On'): one, N('/Off'): one})), d(DictionaryObject({N('/On'): two[0], N('/Off'): two[1]})))
        round_ = form(b'1 w')
        round_[N('/Resources')] = DictionaryObject({N('/XObject'): DictionaryObject({N('/F'): round_})})
        self.assertIsNotNone(d(round_))
        none, one = dict(_drawing=None, M='1'), dict(_drawing=('x',), M='2')
        self.assertFalse(score.redrawn(none, {**none, 'M': '2'}))
        self.assertFalse(score.redrawn(None, one) or score.redrawn(one, None) or score.redrawn(one, none))

class OnlyRevu(unittest.TestCase):
    def kept(self, marks, *flags):
        with tempfile.TemporaryDirectory() as d:
            pdf(d + '/a.pdf', marks)
            r = subprocess.run([sys.executable, os.path.join(HERE, 'only-revu.py'), *flags, d + '/a.pdf', d + '/b.pdf'], capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, r.stderr)
            return [str(a.get_object()['/NM']) for p in PdfReader(d + '/b.pdf').pages for a in p.get('/Annots') or []]
    def test_no_drawing_is_left_out(self):
        good, a, b = (c * 16 for c in 'ABC')
        self.assertEqual(self.kept([dict(name=good, x=20, pm=False), dict(name=a, x=100, pm=False, drawing=NullObject()), dict(name=b, x=180, pm=False, drawing=DictionaryObject())]), [good])
    def test_a_drawing_with_nothing_in_it_is_left_out(self):
        self.assertEqual(self.kept([dict(name='A' * 16, x=20, pm=False, drawing=b''), dict(name='B' * 16, x=100, pm=False)]), ['B' * 16])
    def test_signs_inside_a_form_count(self):
        inside = lambda x: DictionaryObject({N('/N'): form(b'/F Do', DictionaryObject({N('/XObject'): DictionaryObject({N('/F'): form(x)})}))})
        self.assertEqual(self.kept([dict(name='A' * 16, x=20, pm=False, drawing=inside(b'% SEED')), dict(name='B' * 16, x=100, pm=False, drawing=inside(b'/FOXIT gs')), dict(name='C' * 16, x=180, pm=False)]), ['C' * 16])
    def test_foxit_line_endings(self):
        ids = [f'{i}2345678-1234-1234-1234-123456789abc' for i in (1, 2, 3)]
        style = [b'1.00 w\n0 J\n0 j\n', b'1.00 w\r\n0 J\r\n0 j\r\n', b'1 w 0 J ']
        self.assertEqual(self.kept([dict(name=n, x=20 + 80 * i, pm=False, drawing=style[i] + BOX) for i, n in enumerate(ids)], '--foxit'), ids[:2])

if __name__ == '__main__':
    unittest.main(warnings='ignore')
