"""A copy of a PDF with only its Bluebeam-drawn markups, on blank sheets where none touches another.

    python3 tools/revu-scorecard/only-revu.py <in.pdf> <out.pdf> [names.json]
    python3 tools/revu-scorecard/only-revu.py --foxit <in.pdf> <out.pdf>        (Foxit's own instead)

Taken off: the drawing itself (so only markups are compared, and nothing of a job shows in the pictures)
and every markup Bluebeam Revu didn't draw (Revu names its own with 16 capital letters; make-seed.py's
placeholder, never redrawn, says SEED). Markups that overlap go on copies of the sheet, so each picture
holds one; a group stays together. With names.json, a sheet of make-seed.py keeps its captions.

--foxit keeps the markups Foxit made: it names its own with a lower-case UUID, and what it draws has a
style of its own (foxit_drew). Other apps use UUIDs too, so one with neither sign is left out and listed,
never taken for Foxit's.
"""
import re, sys
from pypdf import PdfReader, PdfWriter
from pypdf.generic import ArrayObject, DictionaryObject, NameObject, StreamObject

GAP = 14  # points between two markups on one sheet: more than score.py's margin on both
args = [a for a in sys.argv[1:] if a != '--foxit']
foxit = '--foxit' in sys.argv
w = PdfWriter(clone_from=PdfReader(args[0]))
seed = len(args) > 2
NAMED = '[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}' if foxit else '[A-Z]{16}'
def drawing(a):
    """What draws the markup: all its states, if it has several, and the forms inside. None when nothing does."""
    out, seen = [], []
    def take(n):
        n = n.get_object() if n is not None else None
        if not isinstance(n, DictionaryObject) or any(n is s for s in seen) or n.get('/Subtype') == '/Image': return
        seen.append(n)
        if not isinstance(n, StreamObject): inner = n
        else:
            out.append(n.get_data())
            res = n.get('/Resources')
            res = res.get_object() if res is not None else None
            inner = res.get('/XObject') if isinstance(res, DictionaryObject) else None
            inner = inner.get_object() if inner is not None else None
        if isinstance(inner, DictionaryObject):
            for k in inner: take(inner.raw_get(k))
    ap = a['/AP'].get_object()
    if isinstance(ap, DictionaryObject): take(ap.get('/N'))
    return b'\n'.join(out) if any(s.strip() for s in out) else None
def foxit_drew(a):
    """Drawn by Foxit (seen in files it saved): its widths, caps and joins, its see-through paint, its fonts."""
    return bool(re.search(rb'\d\.\d\d w\r?\n0 J\r?\n0 j\r?\n|/FOXIT gs|/FXF\d+ ', drawing(a)))
undrawn, made, kept = 0, [], 0
for page in list(w.pages):
    if not seed:
        page[NameObject('/Contents')] = w._add_object(StreamObject())
        page.pop('/Resources', None)
    good = []
    for ref in page.get('/Annots') or []:
        a = ref.get_object()
        if not re.fullmatch(NAMED, str(a.get('/NM', ''))) or a.get('/Subtype') == '/Popup' or '/AP' not in a or any(k.startswith(('/PM', '/NBData')) for k in a): continue
        if drawing(a) is None: print('no drawing to go by:', a.get('/Subj') or a.get('/Subtype'), a.get('/NM')); continue
        if foxit_drew(a) != foxit: print('not drawn by', 'Foxit, as far as its drawing shows:' if foxit else 'Bluebeam, but by Foxit after it:', a.get('/Subj') or a.get('/Subtype'), a.get('/NM')); continue
        if b'% SEED' in drawing(a): undrawn += 1; print('not drawn by Bluebeam:', a.get('/Subj'), a.get('/NM')); continue
        if a.get('/IT') == '/CircleArc' and a.get('/Angle1') == a.get('/Angle2'): print('an arc with no sweep, which Bluebeam draws blank:', a.get('/NM')); continue
        good.append(ref)
    # groups: what an annotation is tied to (/IRT) comes with it
    lead = {}
    for ref in good:
        a, seen = ref, 0
        while '/IRT' in a.get_object() and seen < 9: a, seen = a.get_object().raw_get('/IRT'), seen + 1
        lead.setdefault(a.idnum, []).append(ref)
    sheets = []
    for group in lead.values():
        boxes = [[float(v) for v in r.get_object()['/Rect']] for r in group]
        clear = lambda s: all(b[2] + GAP < c[0] or c[2] + GAP < b[0] or b[3] + GAP < c[1] or c[3] + GAP < b[1] for b in boxes for c in s[1])
        s = next((s for s in sheets if clear(s)), None)
        if s is None: s = ([], []); sheets.append(s)
        s[0].extend(group); s[1].extend(boxes)
    order = {r.idnum: i for i, r in enumerate(good)}
    for refs, _ in sheets:
        copy = DictionaryObject({k: v for k, v in page.items() if k not in ('/Annots', '/Parent', '/B', '/StructParents')})
        for k in list(copy): copy[NameObject(k)] = page.raw_get(k)
        copy[NameObject('/Annots')] = ArrayObject(sorted(refs, key=lambda r: order[r.idnum]))
        made.append(copy); kept += len(refs)
pages = w._pages.get_object() if hasattr(w._pages, 'get_object') else w._pages
kids = ArrayObject()
for p in made:
    p[NameObject('/Parent')] = pages.indirect_reference
    ref = w._add_object(p); kids.append(ref)
    for r in p['/Annots']: r.get_object()[NameObject('/P')] = ref
pages[NameObject('/Kids')] = kids
from pypdf.generic import NumberObject
pages[NameObject('/Count')] = NumberObject(len(made))
root = w._root_object
for k in ('/Outlines', '/Names', '/OpenAction', '/StructTreeRoot', '/AcroForm', '/PageLabels', '/Metadata'): root.pop(k, None)
w.compress_identical_objects(remove_identicals=False, remove_unreferenced=True)
w.write(args[1])
print(f'{kept} {"Foxit" if foxit else "Bluebeam"} markups on {len(made)} sheets' + (f'; {undrawn} left out, not drawn by Bluebeam' if undrawn else ''))
