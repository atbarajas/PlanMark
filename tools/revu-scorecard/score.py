"""Scores what shots.js collected (see README.md here): for every Bluebeam markup, does PlanMark show it
the way Bluebeam saved it, read the same measured value, and hand it back unharmed when it saves?

    python3 tools/revu-scorecard/score.py <the out folder given to shots.js> [names.json] [--apps bluebeam,foxit]

--apps: the apps a markup must have been drawn again in, and come through, to count as passed (Bluebeam
alone, if not said). One that wasn't drawn again there is "not tested", never a pass.

Writes <out>/data.json and <out>/img/. Needs numpy, pillow, pypdf and pypdfium2.

The picture comparison (its method and its limits) is adapted from RedColumn's e2e/visual/compare.ts,
bluebeam.visual.ts and accepted.ts (Apache-2.0, https://github.com/ColbyGallagher/redcolumn; see vendor/LICENSE-redcolumn.txt),
so the two scores can be read side by side. The save checks are PlanMark's own.
"""
import argparse, hashlib, json, math, os, re, sys, logging
from concurrent.futures import ProcessPoolExecutor
import numpy as np
from PIL import Image
import pypdf
from pypdf.generic import ArrayObject, DictionaryObject, IndirectObject, NameObject, StreamObject
import pypdfium2 as pdfium

logging.disable(logging.CRITICAL)
PX = 2            # pictures compared at 2 pixels per point
MARGIN = 6        # points kept round each markup
LIMITS = dict(radius=3, share=0.08, cluster=30, ink=0.25)
STRONG, FAINT, WINDOW = 90, 40, 16
APPS = {'bluebeam': 'Bluebeam', 'foxit': 'Foxit'}
ACCEPTED = [
    (lambda i: i['category'] == 'Hatches', dict(share=1, cluster=1e9, ink=0.12),
     'Only the amount of ink is compared for hatches: the lines may start from a different corner of the page.'),
    (lambda i: re.match(r'highlight(er)?\b', i['subject'], re.I) and i['subtype'] == 'Ink', dict(cluster=170),
     'Bluebeam rounds the ends of a highlighter stroke.'),
]

# ---------- pictures ----------
def shifted(a, dx, dy):
    out = np.zeros_like(a)
    h, w = a.shape[:2]
    y0, y1, x0, x1 = max(0, -dy), min(h, h - dy), max(0, -dx), min(w, w - dx)
    if y0 < y1 and x0 < x1:
        out[y0:y1, x0:x1] = a[y0 + dy:y1 + dy, x0 + dx:x1 + dx]
    return out

def unpartnered(src, to, radius):
    """Strongly inked pixels of src with no ink of the same colour within `radius` in `to`."""
    a, b = 255 - src.astype(np.float32), 255 - to.astype(np.float32)
    strong, faint = a.max(2) >= STRONG, b.max(2) >= FAINT
    na, nb = np.linalg.norm(a, axis=2), np.linalg.norm(b, axis=2)
    found = np.zeros(strong.shape, bool)
    r = math.ceil(radius)
    for dy in range(-r, r + 1):
        for dx in range(-r, r + 1):
            if dx * dx + dy * dy > radius * radius: continue
            found |= shifted(faint, dx, dy) & ((a * shifted(b, dx, dy)).sum(2) >= 0.93 * na * shifted(nb, dx, dy))
    mask = strong & ~found
    return mask, mask.sum() / max(strong.sum(), 200)

def worst(mask):
    s = np.pad(mask.astype(np.int64).cumsum(0).cumsum(1), ((1, 0), (1, 0)))
    h, w = min(WINDOW, mask.shape[0]), min(WINDOW, mask.shape[1])
    return int((s[h:, w:] - s[:-h, w:] - s[h:, :-w] + s[:-h, :-w]).max())

def compare(ref, ours, limits, who):
    gone, share_gone = unpartnered(ref, ours, limits['radius'])
    added, share_added = unpartnered(ours, ref, limits['radius'])
    ink = lambda im: (255 - im.min(2).astype(np.int64)).sum() / 255
    base = ink(ref)
    more = ink(ours) / base - 1 if base else 0
    cg, ca = worst(gone), worst(added)
    p = []
    if base < 20: p.append('Bluebeam drew nothing here to compare')
    if share_gone > limits['share']: p.append(f'{share_gone:.0%} of what Bluebeam draws is missing')
    if share_added > limits['share']: p.append(f'{share_added:.0%} of what {who} draws is not in Bluebeam\'s')
    if cg > limits['cluster']: p.append(f'a part is missing or moved ({cg} px in one spot)')
    if ca > limits['cluster']: p.append(f'something extra is drawn ({ca} px in one spot)')
    if abs(more) > limits['ink']: p.append(f'{abs(more):.0%} {"more" if more > 0 else "less"} ink')
    diff = (255 - (255 - ref.astype(np.int16)) // 5).astype(np.uint8)
    diff[added] = (0, 90, 255); diff[gone] = (220, 0, 200)
    return dict(problems=p, metrics=dict(missing=round(share_gone * 100, 1), extra=round(share_added * 100, 1), missingSpot=cg, extraSpot=ca, ink=round(more * 100, 1))), diff

def rendered(pdf_path):
    """Every page as PDFium draws it: each markup by its own saved appearance, as Bluebeam and Chrome do."""
    d = pdfium.PdfDocument(pdf_path)
    return [np.asarray(p.render(scale=PX, may_draw_forms=False, draw_annots=True).to_pil().convert('RGB')) for p in d]

# ---------- the file ----------
def plain(v, depth=0):
    if isinstance(v, IndirectObject): v = v.get_object()
    if isinstance(v, NameObject): return str(v)[1:]
    if isinstance(v, ArrayObject): return [plain(x, depth + 1) for x in v] if depth < 5 else None
    if isinstance(v, DictionaryObject): return {k[1:]: plain(x, depth + 1) for k, x in v.items() if k not in ('/Parent', '/P', '/AP')} if depth < 5 else None
    if isinstance(v, bool) or v is None: return v
    if hasattr(v, 'value') and isinstance(v.value, bool): return v.value
    if isinstance(v, (int, float)): return round(float(v), 3)
    return str(v)

SKIP = {'Popup', 'Widget', 'Link'}
MEASURE = re.compile(r'(Dimension|Angle|Radius|Volume|Count|SketchToScale)$')

def category(sub, it, subj, a):
    if a.get('PatternName') or a.get('Pattern'): return 'Hatches'
    if it == 'PolygonCount': return 'Counts'
    if it.endswith('SketchToScale') or a.get('Measure') or MEASURE.search(it): return 'Measurements'
    if sub in ('Highlight', 'Underline', 'StrikeOut', 'Squiggly', 'Caret'): return 'Text markups'
    if sub == 'FileAttachment' or it == 'SquareImage': return 'Images and attachments'
    if sub == 'Stamp': return 'Stamps and legends'
    if it in ('PolygonCloud', 'FreeTextCallout'): return 'Clouds and callouts'
    if sub in ('FreeText', 'Text'): return 'Text and notes'
    if sub in ('Line', 'PolyLine', 'Ink') or it == 'CircleArc': return 'Lines and arrows'
    return 'Shapes'

def view_box(rect, crop, rotate):
    x0, y0, x1, y1 = rect
    L, B, R, T = crop
    def f(px, py):
        x, y, w, h = px - L, py - B, R - L, T - B
        return {0: (x, h - y), 90: (y, x), 180: (w - x, y), 270: (h - y, w - x)}[rotate]
    p, q = f(x0, y0), f(x1, y1)
    return [min(p[0], q[0]), min(p[1], q[1]), max(p[0], q[0]), max(p[1], q[1])]

def drawing(o):
    """A mark of what the markup's drawing is: every stream in it, whichever state or form inside it holds them. None: no drawing.
    The same for two streams alike as for one used twice: an app may tidy a file so without drawing anything."""
    known, streams = {}, []
    def mark(n):
        n = n.get_object() if n is not None else None
        if not isinstance(n, dict): return None
        if id(n) in known: return known[id(n)][1]
        known[id(n)] = (n, 'itself')  # (for a form that ends up inside itself)
        if isinstance(n, StreamObject):
            streams.append(n)
            try: data = n.get_data()
            except Exception: data = n._data  # (an image kind pypdf can't unpack: as it lies in the file)
            res = n.get('/Resources')
            res = res.get_object() if res is not None else None
            inner = res.get('/XObject') if isinstance(res, dict) else None
            inner = inner.get_object() if inner is not None else None
        else: data, inner = b'', n
        parts = [(k, mark(inner.raw_get(k))) for k in sorted(inner)] if isinstance(inner, dict) else []
        whole = hashlib.sha256(data if isinstance(data, bytes) else data.encode('latin-1', 'replace'))
        whole.update(repr(parts).encode())
        known[id(n)] = (n, whole.hexdigest())
        return known[id(n)][1]
    ap = o.get('/AP')
    ap = ap.get_object() if ap is not None else None
    out = mark(ap.get('/N')) if isinstance(ap, dict) else None
    return out if streams else None

def annots(path):
    out = []
    r = pypdf.PdfReader(path)
    for pi, page in enumerate(r.pages):
        crop = [float(v) for v in page.cropbox]
        rot = (page.rotation or 0) % 360
        for k, raw in enumerate(page.get('/Annots') or []):
            o = raw.get_object()
            a = {key[1:]: plain(v) for key, v in o.items() if key not in ('/P', '/AP', '/Popup', '/IRT', '/PMData')}
            sub = a.get('Subtype', '')
            irt = o.get('/IRT')
            if sub in SKIP or '/AP' not in o or 'Rect' not in a: continue
            if irt is not None and a.get('RT') != 'Group' and sub == 'Text': continue
            a.update(_page=pi, _rot=rot, _index=k, _pm='/PMData' in o, _box=view_box([float(v) for v in a['Rect']], crop, rot),
                     _size=(crop[3] - crop[1], crop[2] - crop[0]) if rot % 180 else (crop[2] - crop[0], crop[3] - crop[1]),
                     _to=plain(irt.get_object().get('/NM')) if irt is not None else None)
            a['_drawing'] = drawing(o)
            a['_mine'] = '/PMReply' in o
            out.append(a)
    # A group is who's in it and what it's called, whichever member Bluebeam or PlanMark lists it on.
    for a in out:
        g = a.get('GroupNesting')
        if isinstance(g, list) and all(isinstance(x, str) for x in g):
            members = sorted(x.lstrip('/') for x in g[1:])
            for b in out:
                if b['_page'] == a['_page'] and b.get('NM') in members: b['_group'] = [g[0]] + members
    # A Cloud+ is one markup in two annotations: its clouds are scored with its text.
    plus = {(a['_page'], a.get('NM')): a for a in out if a['Subtype'] == 'FreeText' and a.get('ITEx') == 'PolyText'}
    for a in out:
        t = plus.get((a['_page'], a['_to']))
        if t is not None and a.get('ITEx') == 'PolyText' and a['Subtype'] == 'Polygon':
            a['_part'], a['_whole'] = True, t
            t.setdefault('_clouds', []).append(a)
            t['_box'] = [f(p, q) for f, p, q in zip((min, min, max, max), t['_box'], a['_box'])]
    # So are the pieces PlanMark saves a markup of its own in (a count's other marks, a borderless callout's arrows).
    lead = {(a['_page'], a['NM']): a for a in out if not a['_mine'] and a.get('NM')}
    for a in out:
        t = lead.get((a['_page'], a['_to']))
        if a['_mine'] and a.get('RT') == 'Group' and t is not None and not a.get('_part'):
            t = t.get('_whole', t)  # (tied to a Cloud+ cloud: it goes with the whole Cloud+)
            a['_part'] = True
            t.setdefault('_clouds', []).append(a)
            t['_box'] = [f(p, q) for f, p, q in zip((min, min, max, max), t['_box'], a['_box'])]
    return out

# ---------- values ----------
def parse_value(s):
    """A measured value as (number in base units, kind, how finely it was written)."""
    s = (s or '').strip().replace('\u2019', "'").replace('\u201d', '"').replace('Ø', '').replace(',', '')
    s = re.sub(r'^R\s+', '', s).strip()
    m = re.match(r"^(-?\d+(?:\.\d+)?)'(?:\s*-?\s*(\d+(?:\.\d+)?)?(?:\s*-?\s*(\d+)/(\d+))?\s*\"?)?$", s)
    if m:
        inch = float(m[2] or 0) + (float(m[3]) / float(m[4]) if m[3] else 0)
        step = 1 / float(m[4]) if m[3] else 10.0 ** -len((m[2] or '').partition('.')[2])
        return float(m[1]) * 12 + inch, 'length', step
    m = re.match(r'^(-?\d*\.?\d+)\s*(.*)$', s)
    if not m: return None
    step = 10.0 ** -len(m[1].partition('.')[2])
    unit = m[2].strip().lower().replace('²', '2').replace('³', '3')
    table = {'ft': (12, 'length'), "'": (12, 'length'), 'in': (1, 'length'), '"': (1, 'length'), 'm': (39.37007874, 'length'), 'mm': (0.03937007874, 'length'), 'yd': (36, 'length'),
             'sf': (1, 'area'), 'sq ft': (1, 'area'), 'sq yd': (9, 'area'), 'sq m': (10.7639104, 'area'), 'm2': (10.7639104, 'area'), 'acres': (43560, 'area'), 'sq in': (1 / 144, 'area'), 'sq mm': (10.7639104e-6, 'area'),
             'cu ft': (1, 'volume'), 'cf': (1, 'volume'), 'cu yd': (27, 'volume'), 'cy': (27, 'volume'), 'cu m': (35.3146667, 'volume'), '°': (1, 'angle'), 'deg': (1, 'angle'), 'degrees': (1, 'angle')}
    if unit not in table: return None
    k, kind = table[unit]
    return float(m[1]) * k, kind, step * k

def same_value(want, got):
    a, b = parse_value(want), parse_value(got)
    if not a or not b or a[1] != b[1]: return False
    return abs(a[0] - b[0]) <= max(a[2], b[2]) * 1.01

def last_line(a):
    return re.split(r'\r\n?|\n', (a.get('Contents') or '').strip())[-1].strip()

# ---------- what a save must keep ----------
KEEP = [('Subtype', 'the kind of markup'), ('IT', 'the Bluebeam tool it belongs to'), ('Subj', 'subject'), ('T', 'author'), ('Label', 'label'),
        ('C', 'color'), ('IC', 'fill color'), ('CA', 'opacity'), ('FillOpacity', 'fill opacity'), ('LE', 'line ends'), ('BE', 'cloud size'),
        ('Rotation', 'turn'), ('CountStyle', 'count symbol'), ('NumCounts', 'count total'), ('PatternName', 'hatch name'), ('_group', 'group'),
        ('Depth', 'depth'), ('LL', 'line offset'), ('Vertices', 'points'), ('L', 'points'), ('InkList', 'points'), ('CL', 'leader'), ('ITEx', 'Cloud+ link'),
        ('BM', 'blend'), ('Name', 'icon or stamp name'), ('Cutouts', 'cutouts'), ('AlignOnSegment', 'label along the line')]
SAME_AS_NONE = {'Label': ('',), 'CA': (1.0,), 'FillOpacity': (1.0,), 'IC': ([],), 'LE': (['None', 'None'], 'None', ['None']), 'Rotation': (0.0,), 'BM': ('Normal', ''), 'AlignOnSegment': (False,), 'Cutouts': ([],)}

def near(a, b, tol=0.02):
    if isinstance(a, (int, float)) and isinstance(b, (int, float)) and not isinstance(a, bool): return abs(a - b) <= tol
    if isinstance(a, list) and isinstance(b, list): return len(a) == len(b) and all(near(x, y, tol) for x, y in zip(a, b))
    if isinstance(a, dict) and isinstance(b, dict): return all(near(a.get(k), b.get(k), tol) for k in set(a) | set(b) if k != 'Type')
    return a == b

def lost(orig, saved):
    out = []
    for key, words in KEEP:
        a, b = orig.get(key), saved.get(key)
        if key in SAME_AS_NONE:
            a = None if a in SAME_AS_NONE[key] else a
            b = None if b in SAME_AS_NONE[key] else b
        if key == 'FillOpacity' and not (orig.get('IC') or orig.get('PatternName') or orig['Subtype'] == 'FreeText' and orig.get('C')): continue  # (no fill for it to show on)
        if a is None: continue  # (what PlanMark adds beside Bluebeam's own is not a loss)
        if key in ('Vertices', 'L', 'InkList', 'CL'): ok = near(a, b, 0.5)  # (half a point: a hair on the page)
        elif key == 'LE': ok = (a if isinstance(a, list) else [a]) == (b if isinstance(b, list) else [b])
        elif key == 'C' and b is None: ok = a == []
        else: ok = near(a, b)
        if not ok: out.append(dict(key=key, what=words, was=a, now=b))
    width = lambda x: ((x.get('BS') or {}).get('W', (x.get('Border') or [0, 0, 1])[2]))
    dash = lambda x: ((x.get('BS') or {}).get('S', 'S'), (x.get('BS') or {}).get('D') if (x.get('BS') or {}).get('S') == 'D' else None)
    if not near(width(orig), width(saved)): out.append(dict(key='BS.W', what='line width', was=width(orig), now=width(saved)))
    if not near(list(dash(orig)), list(dash(saved))): out.append(dict(key='BS.D', what='dashes', was=dash(orig), now=dash(saved)))
    if orig.get('Measure') or orig.get('IT', '').endswith('Count'): pass
    elif (orig.get('Contents') or '') and re.sub(r'[\r\n]+', '\n', orig['Contents']).strip() != re.sub(r'[\r\n]+', '\n', saved.get('Contents') or '').strip():
        out.append(dict(key='Contents', what='text', was=orig['Contents'], now=saved.get('Contents')))
    return out

def pair(orig, saved):
    """Each Bluebeam annotation with the one PlanMark saved for it: by name, else the nearest of its kind."""
    by = {(a['_page'], a.get('NM')): a for a in saved if a.get('NM')}
    used, out = set(), []
    for a in orig:
        s = by.get((a['_page'], a.get('NM')))
        if s is None:
            near_ = [(sum(abs(x - y) for x, y in zip(a['_box'], b['_box'])), n) for n, b in enumerate(saved) if n not in used and b['_page'] == a['_page'] and b.get('Subj') == a.get('Subj')]
            if near_ and min(near_)[0] < 40: s = saved[min(near_)[1]]
        if s is not None: used.add(next(n for n, b in enumerate(saved) if b is s))
        out.append(s)
    return out

def redrawn(before, after):
    """Whether the app drew the markup again: it has a drawing, and not the one PlanMark saved. (A new date
    alone says nothing: the drawing under it is still PlanMark's. Nor does a markup with none to compare.)"""
    return before is not None and after is not None and after['_drawing'] is not None and before['_drawing'] != after['_drawing']

def by_id(items):
    """Markups by sheet and name (the first, should two ever share one)."""
    out = {}
    for i in items: out.setdefault((i['page'], i['id']), i)
    return out

def mates(items, item, key):
    """Who else is in its count or group. The names of those change from one opening to the next; who's in them doesn't."""
    return sorted(i['id'] for i in items if item.get(key) and i.get(key) == item[key] and i['page'] == item['page'] and i['id'] != item['id'])

def one_count(items, item):
    """The marks that are one count with this one in PlanMark: a count from Bluebeam keeps its own set."""
    return [i for i in items if i['type'] == 'count' and i['page'] == item['page'] and i['subject'] == item['subject'] and i.get('countSet') == item.get('countSet')]

def count_of(items, item):
    return sum(len(i.get('pts') or ()) for i in one_count(items, item))

SAID = [('type', 'kind'), ('subject', 'subject'), ('text', 'words'), ('color', 'color'), ('width', 'line width'), ('fill', 'fill'), ('fillOpacity', 'fill opacity'), ('cloudFill', 'cloud fill'),
        ('cloudFillOpacity', 'cloud fill opacity'), ('hatch', 'hatch'), ('size', 'mark size'), ('noBox', 'box border'), ('ends', 'line ends'), ('textStyle', 'text style'), ('rich', 'styled words'), ('dashes', 'dashes'), ('joins', 'which leaders leave the box together'), ('endFill', 'line end fill'), ('endSize', 'line end size'), ('lineStyle', 'line style'),
        ('opacity', 'opacity'), ('bend', 'curve'), ('rotation', 'turn')]
# Its other settings (shots.js `others`), by PlanMark's names for them; one not named here is said as it is.
OTHERS = {'blend': 'blend (highlighter)', 'cloudBlend': 'cloud blend', 'ends': 'line ends', 'endsOpen': 'hollow line ends', 'tickSize': 'line end size', 'off': 'line offset', 'offExt': 'extension lines',
          'offGap': 'gap at the extension lines', 'offBare': 'extension lines shown', 'label': 'label', 'lblSize': 'label size', 'hideLabel': 'label shown', 'segLabels': 'part lengths shown', 'segLevel': 'part lengths level',
          'payItem': 'pay item', 'cols': 'column values', 'author': 'author', 'layer': 'layer', 'depth': 'depth'}
PLACES = {'off', 'offExt', 'offGap', 'arcTo', 'around', 'quads', 'cloudTips', 'boxH'}  # (points on the sheet: half of one is a hair)
def alike(a, b):
    """The same setting. Off, nothing and 0 are each their own: PlanMark reads a missing one as its usual value, which may be on.
    Numbers to a thousandth of themselves, as some (a scale) are small."""
    if isinstance(a, bool) or isinstance(b, bool): return a is b
    if isinstance(a, (int, float)) and isinstance(b, (int, float)): return abs(a - b) <= min(0.02, 1e-3 * max(abs(a), abs(b)))
    if isinstance(a, list) and isinstance(b, list): return len(a) == len(b) and all(map(alike, a, b))
    if isinstance(a, dict) and isinstance(b, dict): return all(alike(a.get(k), b.get(k)) for k in {*a, *b})
    return a == b
def spread(p):
    return [max(c) - min(c) for c in zip(*p)] if p else []
def changed(was, now, moved=0.5):
    """What PlanMark reads differently from the file once it has been through another app (or a save)."""
    out = [words for k, words in SAID if not near(was.get(k), now.get(k))]
    a, b = was.get('others') or {}, now.get('others') or {}
    out += [OTHERS.get(k, f'its setting "{k}"') for k in sorted({*a, *b}) if not (alike(a.get(k), b.get(k)) or k in PLACES and near(a.get(k), b.get(k), moved))]
    a, b = (was.get('value') or {}).get('label'), (now.get('value') or {}).get('label')
    if a != b and not same_value(a, b): out.append(f'measurement ({a} became {b})')
    for k, words in (('pts', 'points'), ('leaders', 'leaders'), ('clouds', 'clouds'), ('cutouts', 'cut-outs')):
        a, b = was.get(k) or [], now.get(k) or []
        if len(a) != len(b): out.append(f'{words} ({len(a)} became {len(b)})')
        elif not near(a, b, moved): out.append(f'where its {words} are')
        elif k == 'pts' and not near(spread(a), spread(b), 0.25): out.append('size')
    if len(was.get('leaders') or []) == len(now.get('leaders') or []) and not near(was.get('leaderRuns'), now.get('leaderRuns'), moved): out.append('how its leaders run')
    a, b = was.get('rect'), now.get('rect')
    if a and b:
        if not near(a, b, moved): out.append('where its box is')
        size = lambda r: [r[2] - r[0], r[3] - r[1]]
        if not near(size(a), size(b), 0.25): out.append(f"its box's size (by {size(b)[0] - size(a)[0]:+.2f} x {size(b)[1] - size(a)[1]:+.2f} pt)")
    elif a or b: out.append('its box')
    return out

def same_scales(a, b):
    """The same scales over the same parts of the sheet, in whatever order they're listed."""
    close = lambda p, q: abs((p or 0) - (q or 0)) <= 1e-4 * abs(p or 0)
    same = lambda s, t: near(s.get('rect'), t.get('rect'), 0.5) and s.get('display') == t.get('display') and s.get('denom') == t.get('denom') and close(s.get('inchesPerPt'), t.get('inchesPerPt')) and close(s.get('yInchesPerPt'), t.get('yInchesPerPt'))
    left = list(b)
    for s in a:
        t = next((t for t in left if same(s, t)), None)
        if t is None: return False
        left.remove(t)
    return not left

def reread(was, now, item, a, scored=None):
    """What PlanMark reads differently in a whole file for one markup: itself, its count's other marks, who it is with, its sheet's scale.
    scored: the names scored by themselves. (Bluebeam's own marks are; one PlanMark split off as it opened the file isn't.)"""
    first, then = by_id(was['items']), by_id(now['items'])
    g = then.get((item['page'], item['id']))
    if g is None: return None
    out = changed(item, g)
    marks = [(c['_page'], c.get('NM')) for c in a.get('_clouds', [])]
    if scored is not None and item['type'] == 'count': marks += [k for k in ((i['page'], i['id']) for i in one_count(was['items'], item)) if k not in scored]
    for k in dict.fromkeys(marks):
        i, j = first.get(k), then.get(k)
        if i is None: continue  # (a piece of the markup, not a mark of its own)
        out += ['one of its marks is gone'] if j is None else [f'one of its marks: {w}' for w in changed(i, j)]
    for key, words in (('countSet', 'which marks are one count with it'), ('group', 'which markups are grouped with it')):
        if mates(was['items'], item, key) != mates(now['items'], g, key): out.append(words)
    if item['type'] == 'count' and count_of(now['items'], g) != count_of(was['items'], item): out.append(f"count total ({count_of(was['items'], item)} became {count_of(now['items'], g)})")
    if item.get('value') and not same_scales(*([s for s in x.get('scales') or [] if s['page'] == item['page']] for x in (was, now))): out.append("its sheet's scale")
    return out

# ---------- one file ----------
def score_file(args):
    out, name, names, apps = args
    d = os.path.join(out, name)
    pm = json.load(open(os.path.join(d, 'planmark.json')))
    orig, saved = annots(os.path.join(d, 'bluebeam.pdf')), annots(os.path.join(d, 'planmark-saved.pdf'))
    ref, back = rendered(os.path.join(d, 'bluebeam.pdf')), rendered(os.path.join(d, 'planmark-saved.pdf'))
    # (the saved copy, every markup touched there, and saved, in the real app)
    partner = pair(orig, saved)
    after = {}
    for app in apps:
        path = os.path.join(d, f'{app}-resaved.pdf')
        if not os.path.exists(path): continue
        there, why = annots(path), ''
        # (opened again in PlanMark by shots.js --reopen: this very file, not one it has replaced)
        opened = path[:-3] + 'json'
        opened = json.load(open(opened)) if os.path.exists(opened) else None
        if opened is None: why = 'its copy was not opened again in PlanMark'
        elif opened.get('sha256') != hashlib.sha256(open(path, 'rb').read()).hexdigest(): opened, why = None, 'its copy changed since it was opened again in PlanMark'
        # (what it was given, as PlanMark may have saved this file again since: with no copy of that,
        # nothing tells what the app drew from what PlanMark did)
        given = os.path.join(d, f'{app}-given.pdf')
        if os.path.exists(given): given = pair(orig, annots(given))
        else: given, why = [None] * len(orig), f'no {app}-given.pdf to compare with'
        if why: print(f'{name}: nothing counts as tested in {APPS[app]}: {why}')
        after[app] = dict(given={id(a): s for a, s in zip(orig, given)}, pages=rendered(path), there=there, pairs=pair(orig, there), opened=opened, why=why)
    shots = {}
    items = by_id(pm['first']['items'])
    scored = {(a['_page'], a.get('NM')) for a in orig}
    img = os.path.join(out, 'img')
    os.makedirs(img, exist_ok=True)
    rows = []
    of = {id(a): s for a, s in zip(orig, partner)}
    for x in after.values():
        x['of'] = {id(a): s for a, s in zip(orig, x['pairs'])}
        # (pieces PlanMark's save added, which the file it opened hasn't got: from what the app was given)
        ours, named, x['added'] = {id(g) for g in x['given'].values() if g is not None}, {(b['_page'], b['NM']): b for b in x['there'] if b.get('NM')}, {}
        for a in orig:
            g = x['given'].get(id(a))
            x['added'][id(a)] = [(c, named.get((c['_page'], c.get('NM')))) for c in (g or {}).get('_clouds', []) if id(c) not in ours]
    def lost_all(a, now, table):
        out = lost(a, now)
        for c in a.get('_clouds', []):
            if table.get(id(c)) is None: out.append(dict(key='cloud', what='its cloud', was='there', now='gone'))
            else: out += [dict(x, what='cloud: ' + x['what']) for x in lost(c, table[id(c)])]
        return out
    for n, (a, s) in enumerate(zip(orig, partner)):
        if a.get('_part'): continue
        pi, W, H = a['_page'], *a['_size']
        if pi not in shots: shots[pi] = np.asarray(Image.open(os.path.join(d, f'page-{pi + 1}.png')).convert('RGB').resize((ref[pi].shape[1], ref[pi].shape[0]), Image.LANCZOS))
        x0, y0, x1, y1 = a['_box']
        b = [max(0, x0 - MARGIN), max(0, y0 - MARGIN), min(W, x1 + MARGIN), min(H, y1 + MARGIN)]
        X0, Y0, X1, Y1 = (int(round(v * PX)) for v in b)
        cut = lambda im: im[Y0:Y1, X0:X1]
        sub, it, subj = a.get('Subtype', ''), a.get('IT', ''), a.get('Subj', '')
        row = dict(file=name, page=pi + 1, nm=a.get('NM', ''), subject=subj or sub, subtype=sub, intent=it, rotate=a['_rot'], rotated=bool(a.get('Rotation')))
        row['category'] = category(sub, it, subj, a)
        row['name'] = names.get(a.get('NM', '')) or names.get(f'{name}/{pi + 1}/{a["_index"]}') or row['subject']
        limits, accepted = dict(LIMITS), []
        for test, lim, why in ACCEPTED:
            if test(row): limits.update(lim); accepted.append(why)
        row['accepted'] = accepted
        # 1. on PlanMark's screen
        look, diff = compare(cut(ref[pi]), cut(shots[pi]), limits, 'PlanMark')
        # 2. its own, editable
        item = items.get((pi, a.get('NM')))
        editable = bool(s and s['_pm']) or item is not None or bool(a.get('ITEx') == 'PolyText' and s)
        # 3. the measured value
        value = None
        want = last_line(a) if a.get('Measure') and it != 'PolygonCount' else ''
        if re.match(r'[A-Z] = ', want): want = ''  # (Bluebeam shows a depth or circumference here, not what the markup measures)
        if want:
            got = (item or {}).get('value') or {}
            value = dict(expected=want, actual=got.get('label') if item else None, ok=same_value(want, got.get('label') or ''))
        elif it == 'PolygonCount':
            want = int(a.get('NumCounts', 0))
            got = count_of(pm['first']['items'], item) if item and item['type'] == 'count' else None
            value = dict(expected=f'{want} in the count', actual=None if got is None else f'{got} in the count', ok=got == want)
        # 4. saved by PlanMark
        if s is None: save = dict(ok=False, problems=['it is gone from the saved file'], lost=[], metrics={})
        else:
            save, _ = compare(cut(ref[pi]), cut(back[pi]), limits, 'the saved copy')
            save['lost'] = lost_all(a, s, of)
            if item is not None:
                new = reread(pm['first'], pm['again'], item, a, scored)
                if new is None: save['problems'].append('opened again in PlanMark, it is not there')
                else: save['problems'] += [f'opened again in PlanMark, another {x}' if ' ' not in x else f'opened again in PlanMark, changed: {x}' for x in new]
            save['ok'] = not save['problems'] and not save['lost']
        # 5. touched and saved in each other app after that
        live, why = {}, {}
        for app in apps:
            who, x = APPS[app], after.get(app)
            if x is None: live[app], why[app] = None, 'this file never went through it'; continue
            if subj == 'Legend': live[app], why[app] = None, 'a legend, not compared'; continue  # (Bluebeam recounts a legend from its sheet, and only-revu.py may have put its markups on another)
            r = x['pairs'][n]
            if r is None: live[app] = dict(ok=False, problems=[f'{who} no longer has it'], lost=[], metrics={}); continue
            res, _ = compare(cut(ref[pi]), cut(x['pages'][pi]), limits, f"{who}'s redrawn copy")
            res['lost'] = lost_all(a, r, x['of'])
            for c, now in x['added'][id(a)]:
                if now is None: res['lost'].append(dict(key='piece', what='a piece of it', was='there', now='gone'))
                else: res['lost'] += [dict(y, what='a piece of it: ' + y['what']) for y in lost(c, now)]
            if x['opened'] is not None and item is not None:
                new = reread(pm['first'], x['opened'], item, a, scored)
                if new is None: res['problems'].append('opened in PlanMark after that, it is not there')
                else: res['problems'] += [f'read by PlanMark after that, changed: {w}' for w in new]
            res['ok'] = not res['problems'] and not res['lost']
            # (as PlanMark saved it: the app never drew it, so its good looks say nothing)
            if not x['why'] and not all(redrawn(*both) for both in [*((x['given'].get(id(c)), x['of'].get(id(c))) for c in [a, *a.get('_clouds', [])]), *x['added'][id(a)]]): why[app] = 'not drawn again'
            elif x['why']: why[app] = x['why']
            live[app] = None if app in why and res['ok'] else res
        key = f'{name}-{n + 1:03d}'
        pics = dict(ref=cut(ref[pi]), pm=cut(shots[pi]), diff=diff, saved=cut(back[pi]))
        for app, x in after.items(): pics['revu' if app == 'bluebeam' else app] = cut(x['pages'][pi])
        for k, v in pics.items():
            im = Image.fromarray(v)
            if max(im.size) > 640: im.thumbnail((640, 640), Image.LANCZOS)
            im.save(os.path.join(img, f'{key}-{k}.webp'), quality=82, method=4)
        row.update(id=key, look=dict(ok=not look['problems'], **look), editable=editable, value=value, save=save, live=live, pictures=sorted(pics), width=X1 - X0, height=Y1 - Y0)
        bad = [x for x in (None if row['look']['ok'] else 'look', None if editable else 'editable', None if value is None or value['ok'] else 'value', None if save['ok'] else 'save', *(None if v is None or v['ok'] else 'live' if app == 'bluebeam' else app for app, v in live.items())) if x]
        row['fails'] = bad
        row['untested'] = {app: why[app] for app, v in live.items() if v is None}
        row['status'] = 'fail' if bad else 'untested' if row['untested'] else 'accepted' if accepted else 'pass'
        rows.append(row)
    return rows

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('out'); ap.add_argument('names', nargs='?'); ap.add_argument('--apps', default='bluebeam'); ap.add_argument('-v', action='store_true')
    o = ap.parse_args()
    out, apps = o.out, list(dict.fromkeys(x.strip() for x in o.apps.split(',') if x.strip()))
    if not apps or set(apps) - set(APPS): sys.exit(f'--apps: {", ".join(APPS)}')
    names = json.load(open(o.names)) if o.names else {}
    files = sorted(f for f in os.listdir(out) if os.path.exists(os.path.join(out, f, 'planmark.json')))
    with ProcessPoolExecutor() as ex:
        rows = [r for part in ex.map(score_file, [(out, f, names, apps) for f in files]) for r in part]
    json.dump(dict(items=rows, apps=apps), open(os.path.join(out, 'data.json'), 'w'), indent=1, ensure_ascii=False)
    count = lambda k: sum(1 for r in rows if k in r['fails'])
    some = lambda st: sum(r['status'] == st for r in rows)
    print(f"{len(rows)} markups: {some('pass')} pass, {some('accepted')} accepted, {some('untested')} not tested, {some('fail')} fail "
          f"(look {count('look')}, not editable {count('editable')}, value {count('value')}, save {count('save')}" + ''.join(f", after {APPS[a]} {count('live' if a == 'bluebeam' else a)}" for a in apps) + ')')
    for a in apps:
        left = sum(a in r['untested'] for r in rows)
        if left: print(f'  not tested in {APPS[a]}: {left} of {len(rows)}')
    if o.v or os.environ.get('V'):
        for r in rows:
            if r['fails']: print(' ', r['id'], r['name'], r['fails'], r['look']['problems'], r['value'] if 'value' in r['fails'] else '', r['save']['problems'], [(x['key'], x['was'], x['now']) for x in r['save']['lost']],
                                 *(f"{app}: {v['problems']} {[(x['key'], x['was'], x['now']) for x in v['lost']]}" for app, v in r['live'].items() if v and not v['ok']))
            elif r['untested']: print(' ', r['id'], r['name'], 'NOT TESTED in', '; '.join(f'{APPS[a]}: {w}' for a, w in r['untested'].items()))

if __name__ == '__main__':
    main()
