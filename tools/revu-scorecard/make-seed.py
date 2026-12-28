"""Makes the sheet the Bluebeam scorecard starts from (see README.md here): one of every markup, laid out
in cells, written the way Bluebeam Revu writes them but with a PLACEHOLDER picture on each.

    python3 tools/revu-scorecard/make-seed.py <out.pdf> <names.json>

It is not a Bluebeam file. Open it in Revu, select everything on each page, nudge it (so Revu draws and
writes every markup itself), add by hand what only Revu can make (stamps, legend, snapshot…), and save.
score.py refuses any markup that still has the placeholder (SEED in its appearance): Revu never drew it.
The list of markups follows RedColumn's markup-compatibility specimen; what's here was written for PlanMark.
"""
import json, math, sys, random

random.seed(7)
W, H = 792, 612
COLS, ROWS = 3, 6
CW, CH = 250, 92
RED, BLUE, GREEN, ORANGE, YELLOW = [1, 0, 0], [0, 0, 1], [0, .5, 0], [1, .5, 0], [1, 1, 0]
names = {}

class Name(str): pass
class Raw(str): pass
N = Name
def num(v): return ('%.4f' % v).rstrip('0').rstrip('.') if isinstance(v, float) else str(v)
def ser(v):
    if isinstance(v, bool): return 'true' if v else 'false'
    if v is None: return 'null'
    if isinstance(v, Name): return '/' + ''.join(c if c.isalnum() or c in '-_.' else '#%02X' % ord(c) for c in v)
    if isinstance(v, Raw): return str(v)
    if isinstance(v, str):
        if all(31 < ord(c) < 127 or c in '\r\n' for c in v): return '(' + v.replace('\\', '\\\\').replace('(', '\\(').replace(')', '\\)').replace('\r', '\\r').replace('\n', '\\n') + ')'
        return '<FEFF' + v.encode('utf-16-be').hex().upper() + '>'
    if isinstance(v, (int, float)): return num(v)
    if isinstance(v, (list, tuple)): return '[' + ' '.join(ser(x) for x in v) + ']'
    if isinstance(v, dict): return '<<' + ' '.join(f'{ser(N(k))} {ser(x)}' for k, x in v.items()) + '>>'
    raise TypeError(type(v))

objs = []
def add(v, stream=None):
    objs.append((v, stream)); return Raw(f'{len(objs)} 0 R')
def reserve(): return add(None)
def put(ref, v): objs[int(ref.split()[0]) - 1] = (v, None)

font = add({'Type': N('Font'), 'Subtype': N('Type1'), 'BaseFont': N('Helvetica')})
def nf(u, c, **k): return {'Type': N('NumberFormat'), 'U': u, 'C': c, **k, 'FD': True, 'SS': k.get('SS', '')}
MEASURE = {'Type': N('Measure'), 'Subtype': N('RL'), 'R': '0.125 in = 1 ft\' in"',
           'X': [nf("'", 0.1111111, F=N('F'), D=4)],
           'D': [{**nf("'", 1, F=N('F'), D=4), 'PS': '', 'SS': '-'}, {**nf('"', 12, F=N('F'), D=4), 'PS': '', 'SS': ''}],
           'A': [nf('sf', 1, D=100)], 'T': [{**nf('\u00b0', 1, D=100), 'PS': ''}], 'V': [nf('cu ft', 1, D=100)],
           'TargetUnitConversion': 0.001157407}
MEASURE = Raw(ser(MEASURE).replace('0.1111 ', '0.1111111 ').replace('0.1111/', '0.1111111/').replace('0.0012', '0.001157407'))
DEPTH_UNIT = Raw("[<</Type/NumberFormat/U(')/C 0.001157407/D 100/FD true/SS()>>]")
FT = 1 / 9  # feet per point at 1/8" = 1'-0"

pages = []
class Page:
    def __init__(s, title, rotate=0, vp=False):
        s.title, s.rotate, s.vp, s.cell, s.annots, s.text, s.serial = title, rotate, vp, 0, [], [], 0
        pages.append(s)
    def at(s, caption):
        """The next free cell: its lower left corner, where the caption goes; the markup has 220 x 62 pt above."""
        i = s.cell; s.cell += 1
        x, y = 24 + (i % COLS) * CW, H - 42 - (i // COLS + 1) * CH + 14
        s.text.append((x, y - 6, 6, caption))
        return x + 4, y + 8
    def annot(s, name, sub, rect, over=None, flat=None, **k):  # (flat: the box before a turn)
        k.update(over or {})
        flat = k.pop('flat', flat)
        nm = ''.join(random.choice('ABCDEFGHIJKLMNOPQRSTUVWXYZ') for _ in range(16))
        names[nm] = name
        # Revu places a Square or Circle by this appearance's /BBox: the box before any turn, where it is on the page.
        b = [float(v) for v in flat or rect]
        w, h, t = b[2] - b[0], b[3] - b[1], math.radians(-k.get('Rotation', 0) if flat else 0)
        c, si, cx, cy = math.cos(t), math.sin(t), (b[0] + b[2]) / 2, (b[1] + b[3]) / 2
        m = [round(v, 4) for v in (c, si, -si, c, si * cy - c * cx, -si * cx - c * cy)]
        ap = add({'Type': N('XObject'), 'Subtype': N('Form'), 'FormType': 1, 'BBox': b, 'Matrix': m, 'Resources': {}},
                 f'% SEED\n0.6 0.9 0.6 RG 0.5 w [2 3] 0 d {num(b[0] + 1.)} {num(b[1] + 1.)} {num(w - 2.)} {num(h - 2.)} re S')
        d = {'Type': N('Annot'), 'Subtype': N(sub), 'F': 4, 'T': 'Revu tester', 'CreationDate': "D:20261225060000-08'00'", 'M': "D:20261225060000-08'00'",
             'C': RED, 'NM': nm, 'Rect': [float(v) for v in rect], 'AP': {'N': ap}, **k}
        ref = add(d); s.annots.append(ref)
        return ref, nm, d

def pad(pts, p): xs, ys = pts[0::2], pts[1::2]; return [min(xs) - p, min(ys) - p, max(xs) + p, max(ys) + p]
def bs(w=1, dash=None): return {'W': w, 'S': N('D' if dash else 'S'), **({'D': dash} if dash else {}), 'Type': N('Border')}
def move(pts, x, y): return [float(v + (y if i % 2 else x)) for i, v in enumerate(pts)]
def ds(size=12, color='#FF0000', align='left', extra='', margin='margin:3pt; '): return f'font: Helvetica {size}pt; text-align:{align}; {margin}line-height:{size * 1.15:.1f}pt; color:{color}{extra}'
def rc(paras, style): return ('<?xml version="1.0"?><body xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/" xfa:contentType="text/html" xfa:APIVersion="BluebeamPDFRevu:2018" xfa:spec="2.2.0" '
    f'style="{style}" xmlns="http://www.w3.org/1999/xhtml">' + ''.join(f'<p style="margin-top:0pt; margin-bottom:0pt">{p}</p>' for p in paras) + '</body>')
def turned(rect, deg):
    """The upright box round `rect` turned by deg about its middle."""
    cx, cy, w, h, t = (rect[0] + rect[2]) / 2, (rect[1] + rect[3]) / 2, rect[2] - rect[0], rect[3] - rect[1], math.radians(deg)
    bw, bh = abs(w * math.cos(t)) + abs(h * math.sin(t)), abs(w * math.sin(t)) + abs(h * math.cos(t))
    return [cx - bw / 2, cy - bh / 2, cx + bw / 2, cy + bh / 2]

# ---------- each kind ----------
def square(p, name, sub='Square', w=1, deg=0, box=(0, 4, 130, 52), **k):
    x, y = p.at(name); r = [x + box[0], y + box[1], x + box[2], y + box[3]]
    if deg: k.update(Rotation=360 - deg, flat=r); r = turned(r, deg)
    p.annot(name, sub, r, Subj='Rectangle' if sub == 'Square' else 'Ellipse', RD=[w / 2] * 4, BS=k.pop('BS', bs(w)), **k)
def poly(p, name, pts, sub='Polygon', subj=None, w=1, **k):
    x, y = p.at(name); v = move(pts, x, y)
    p.annot(name, sub, pad(v, max(6, w * 5)), Subj=subj or ('Polygon' if sub == 'Polygon' else 'PolyLine'), Vertices=v, BS=k.pop('BS', bs(w)), **k)
def line(p, name, le=('None', 'None'), w=1, pts=(6, 14, 190, 40), subj='Line', it=None, **k):
    x, y = p.at(name); v = move(pts, x, y)
    if it: k['IT'] = N(it)
    p.annot(name, 'Line', pad(v, max(10, w * 6)), Subj=subj, L=v, LE=[N(e) for e in le], BS=k.pop('BS', bs(w)), **k)
def cloud(p, name, pts, i=2, **k):
    x, y = p.at(name); v = move(pts, x, y)
    p.annot(name, 'Polygon', pad(v, 16), Subj='Cloud', IT=N('PolygonCloud'), BE={'S': N('C'), 'I': i}, Vertices=v, **k)
def text(p, name, paras, box=(0, 10, 130, 44), w=1, size=12, align='left', color='#FF0000', da=RED, deg=0, c=(), subj='Text Box', extra='', plain=None, **k):
    x, y = p.at(name); r = [x + box[0], y + box[1], x + box[2], y + box[3]]
    if deg: k.update(Rotation=360 - deg, flat=r); r = turned(r, deg)
    st = ds(size, color, align, extra)
    p.annot(name, 'FreeText', r, Subj=subj, C=list(c), DA=f'{" ".join(num(float(v)) for v in da)} rg /Helv {size} Tf', DS=st, RC=rc(paras, st), Contents='\r'.join(plain or paras), BS=bs(w), RD=[w] * 4, over=k)
def callout(p, name, paras, tip=(4, 6), box=(90, 22, 196, 58), w=1, le='OpenArrow', align='left', tips=(), c=(), deg=0, **k):
    x, y = p.at(name); b = [x + box[0], y + box[1], x + box[2], y + box[3]]
    mid = (b[1] + b[3]) / 2
    cl = lambda t: [float(v) for v in (x + t[0], y + t[1], b[0] - 20, mid, b[0], mid)]
    first = cl(tip)
    allp = first + [v for t in tips for v in cl(t)] + b
    r = pad(allp, 7)
    if tips: k.update(CLEx=[float(v) for t in tips for v in (x + t[0], y + t[1])], BsiCLAux=[first] + [cl(t) for t in tips])
    st = ds(12, align=align)
    if deg: k.update(Rotation=360 - deg)
    return p.annot(name, 'FreeText', r, Subj=k.pop('Subj', 'Callout'), C=list(c), IT=N('FreeTextCallout'), CL=first, LE=N(le), DA='1 0 0 rg /Helv 12 Tf', DS=st, RC=rc(paras, st), Contents='\r'.join(paras), BS=bs(w),
                   RD=[b[0] - r[0], b[1] - r[1], r[2] - b[2], r[3] - b[3]], **k)
def cloudplus(p, name, paras, tips=(), le='None', **k):
    x, y = p.at(name)
    v = move((4, 8, 4, 48, 66, 48, 66, 8), x, y)
    cref = reserve(); p.annots.append(cref)          # (Revu lists the cloud before its text)
    p.cell -= 1; p.text.pop()
    ref, nm, d = callout(p, name, paras, tip=(66, 28), box=(116, 14, 212, 44), w=k.pop('w', 0), le=le, tips=tips, Subj='Cloud+', ITEx=N('PolyText'), **k)
    _, cn, cd = p.annot(name, 'Polygon', pad(v, 16), Subj='Cloud+', IT=N('PolygonCloud'), ITEx=N('PolyText'), BE={'S': N('C'), 'I': 2}, Vertices=v, IRT=ref, RT=N('Group'))
    p.annots.pop(); put(cref, cd); d['GroupNesting'] = ['Cloud+', N(nm), N(cn)]
def feet(f):
    i = round(f * 12); return f"{i // 12}'-{i % 12}\""
def dist(a, b): return math.hypot(a[0] - b[0], a[1] - b[1])
def plen(v, close=False):
    q = list(zip(v[0::2], v[1::2])); q = q + [q[0]] if close else q
    return sum(dist(a, b) for a, b in zip(q, q[1:]))
def parea(v):
    q = list(zip(v[0::2], v[1::2])); return abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(q, q[1:] + q[:1]))) / 2
def meas(value, types, label='', size=12, color='#FF0000'):
    st = ds(size, color, 'center', margin='')
    return dict(Measure=MEASURE, DepthUnit=DEPTH_UNIT, MeasurementTypes=types, SlopeType=0, PitchRun=12, Cap=True, Label=label, DS=st, RC=rc([label, value] if label else [value], st), Contents=f'{label}\r{value}' if label else value)
def length(p, name, pts, label='', le=('ClosedArrow', 'ClosedArrow'), ll=10, **k):
    x, y = p.at(name); v = move(pts, x, y)
    p.annot(name, 'Line', pad(v, 28), Subj='Length Measurement', IT=N('LineDimension'), L=v, LE=[N(e) for e in le], IC=RED, LL=ll, LLE=2, BS=bs(1), over=k, **meas(feet(plen(v) * FT), 130, label))
def polylen(p, name, pts, subj='Polylength Measurement', close=False, **k):
    x, y = p.at(name); v = move(pts, x, y)
    p.annot(name, 'PolyLine', pad(v, 16), Subj=subj, IT=N('PolyLineDimension'), Vertices=v, RiseDrop=0, IC=RED, AlignOnSegment=True, BS=bs(1), over=k, **meas(feet(plen(v) * FT), 130))
def area(p, name, pts, it='PolygonDimension', subj='Area Measurement', label='', cut=None, depth=None, types=129, **k):
    x, y = p.at(name); v = move(pts, x, y); a = parea(v)
    if cut: c = move(cut, x, y); a -= parea(c); k['Cutouts'] = [c]
    val = f'{a * FT * FT:,.2f} sf'
    if depth: k['Depth'] = depth; val = f'{a * FT * FT * depth:,.2f} cu ft'
    p.annot(name, 'Polygon', pad(v, 8), Subj=subj, IT=N(it), Vertices=v, FillOpacity=1, AlignOnSegment=True, BS=bs(1), over=k, **meas(val, types, label))
def angle(p, name, a, o, b):
    x, y = p.at(name); v = move((*a, *o, *b), x, y)
    t = math.degrees(abs(math.atan2(a[1] - o[1], a[0] - o[0]) - math.atan2(b[1] - o[1], b[0] - o[0])))
    p.annot(name, 'PolyLine', pad(v, 12), Subj='Angle Measurement', IT=N('PolyLineAngle'), Vertices=v, IC=RED, BS=bs(1), **meas(f'{min(t, 360 - t):.2f}\u00b0', 1152))
def radius(p, name, c, r):
    x, y = p.at(name); at = lambda d: (c[0] + r * math.cos(math.radians(d)), c[1] + r * math.sin(math.radians(d)))
    v = move((*at(25), *c, *at(330)), x, y)
    p.annot(name, 'Polygon', pad([x + c[0] - r, y + c[1] - r, x + c[0] + r, y + c[1] + r], 10), Subj='Radius Measurement', IT=N('PolygonRadius'), Vertices=v, BS=bs(1), **meas(feet(r * FT), 130))
def count(p, name, style, color=RED, n_=3):
    x, y = p.at(name)
    shape = {'Checkmark': [0, 0, 2, 2, 6.6, -2.5, 16, 6.9, 18, 4.9, 6.6, -6.5], 'Triangle': [0, 0, 9, 16, 18, 0], 'Square': [0, 0, 0, 16, 16, 16, 16, 0], 'Diamond': [0, 8, 8, 16, 16, 8, 8, 0],
             'Circle': [round(8 + 8 * math.cos(2 * math.pi * i / 24), 3) if j == 0 else round(8 + 8 * math.sin(2 * math.pi * i / 24), 3) for i in range(24) for j in (0, 1)]}[style]
    made = []
    for i in range(n_):
        v = move(shape, x + 10 + i * 50, y + 20)
        made.append(p.annot(f'{name}, mark {i + 1}', 'Polygon', pad(v, 4.5), Subj='Count Measurement', IT=N('PolygonCount'), Vertices=v, CountStyle=N(style), BS=bs(0), Version=1, BBMeasure=MEASURE, DepthUnit=DEPTH_UNIT, MeasurementTypes=128, NumCounts=n_,
                            Label='', DS=ds(12, align='center', margin=''), Contents=str(n_), **{'C': color, 'IC': color}))
    made[0][2]['GroupNesting'] = ['Count Measurement'] + [N(m[1]) for m in made]
    for m in made[1:]: m[2].update(IRT=made[0][0], RT=N('Group'))
def ink(p, name, pts, w, subj, **k):
    x, y = p.at(name); v = move(pts, x, y)
    p.annot(name, 'Ink', pad(v, w), Subj=subj, InkList=[v], BS=bs(w), **k)
TILES = {'Brick': [[-1, 18, 19, 18], [9, 18, 9, 9], [-1, 9, 19, 9], [0, 9, 0, 0], [-1, 0, 19, 0], [18, 0, 18, 9]], 'Diagonal Brick': [[-1, -1, 19, 19], [9, 9, 0, 18], [-1, 17, 1, 19], [17, -1, 19, 1]],
         'Horizontal': [[-1, 13.5, 19, 13.5], [-1, 4.5, 19, 4.5]], 'Vertical': [[4.5, 19, 4.5, -1], [13.5, 19, 13.5, -1]], 'Diagonal Down': [[-1, 19, 19, -1], [-1, 1, 1, -1], [17, 19, 19, 17]],
         'Diagonal Up': [[-1, 17, 1, 19], [-1, -1, 19, 19], [17, -1, 19, 1]], 'Grid': [[4.5, 19, 4.5, -1], [13.5, 19, 13.5, -1], [-1, 13.5, 19, 13.5], [-1, 4.5, 19, 4.5]],
         'Weave': [[-1, 19, 4.5, 13.5], [-1, 8, 10, 19], [8, 19, 19, 8], [17, 19, 19, 17], [-1, -1, 13.5, 13.5], [4.5, 4.5, 10, -1], [9, 9, 19, -1], [18, 9, 13.5, 4.5]]}
def tile(name, color):
    c = ' '.join(num(float(v)) for v in color)
    if name.endswith('Dots'):
        cells = {'10% Dots': 4, '20% Dots': 6, '30% Dots': 7}[name]; step = 18 / cells; ops = f'{c} RG 1 J 1 w '
        for o in (0, step / 2):
            for i in range(cells + 1):
                for j in range(cells + 1):
                    if o + i * step <= 18 and o + j * step <= 18: ops += f'{num(o + i * step)} {num(o + j * step)} m {num(o + i * step + 0.01)} {num(o + j * step)} l '
        ops += 'S'
    else: ops = f'{c} RG 1 w ' + ' '.join(f'{a} {b} m {d} {e} l' for a, b, d, e in TILES[name]) + ' S'
    return add({'Type': N('Pattern'), 'PatternType': 1, 'PaintType': 1, 'TilingType': 1, 'BBox': [0, 0, 18, 18], 'XStep': 18, 'YStep': 18, 'Matrix': [1, 0, 0, 1, 0, 0], 'Resources': {}}, ops)
def hatch(name, color=RED): return dict(PatternName=name, PatternColor=color, Pattern=tile(name, color))

FIVE = (4, 10, 30, 50, 80, 56, 130, 38, 104, 6)
CONCAVE = (4, 6, 4, 54, 60, 28, 120, 54, 120, 6)
ZIG = (4, 10, 40, 48, 80, 12, 124, 50, 180, 16)
RECT = (18, 12, 18, 46, 150, 46, 150, 12)

p = Page('1  Shapes and lines')
square(p, 'Rectangle, 1 pt red'); square(p, 'Rectangle, 2 pt blue, yellow fill', w=2, C=BLUE, IC=YELLOW); square(p, 'Rectangle, fill at 40%', IC=ORANGE, FillOpacity=0.4)
square(p, 'Rectangle, 6 pt border', w=6); square(p, 'Rectangle turned 25 degrees', deg=25, box=(20, 16, 120, 44)); square(p, 'Rectangle, whole markup at 50%', w=3, IC=YELLOW, CA=0.5, FillOpacity=0.5)
square(p, 'Ellipse, 1 pt red', 'Circle'); square(p, 'Ellipse, fill at 40%', 'Circle', IC=GREEN, C=GREEN, FillOpacity=0.4); square(p, 'Ellipse turned 25 degrees', 'Circle', deg=25, box=(20, 16, 120, 44))
poly(p, 'Polygon, 5 points', FIVE); poly(p, 'Polygon, fill and 50% opacity', FIVE, IC=BLUE, C=BLUE, CA=0.5, FillOpacity=0.5); poly(p, 'Polygon, concave, 4 pt', CONCAVE, w=4)
poly(p, 'Polyline, 1.5 pt', ZIG, 'PolyLine', w=1.5)
x, y = p.at('Arc, 1.5 pt'); p.annot('Arc, 1.5 pt', 'Circle', [x + 4, y + 2, x + 124, y + 58], Subj='Arc', IT=N('CircleArc'), Angle1=20, Angle2=160, RD=[0.75] * 4, BS=bs(1.5))
ink(p, 'Pen, 2 pt', sum(([4 + i * 5, 30 + 16 * math.sin(i / 3)] for i in range(30)), []), 2, 'Pen'); ink(p, 'Highlighter, 12 pt yellow', [10, 30, 60, 30, 160, 30], 12, 'Highlight', C=YELLOW, BM=N('Multiply'))
line(p, 'Line, 0.5 pt hairline', w=0.5); line(p, 'Line, 4 pt', w=4, C=GREEN)

p = Page('2  Hatches', vp=True)
for h in ['Brick', 'Diagonal Brick', 'Horizontal', 'Vertical', 'Diagonal Down', 'Diagonal Up', 'Grid', 'Weave', '10% Dots', '20% Dots', '30% Dots']: square(p, f'Hatch, {h}', **hatch(h))
square(p, 'Hatch on an ellipse, Diagonal Up', 'Circle', **hatch('Diagonal Up', BLUE)); poly(p, 'Hatch on a polygon, Grid', FIVE, **hatch('Grid', GREEN)); cloud(p, 'Hatch on a cloud, Diagonal Down', RECT, **hatch('Diagonal Down'))
area(p, 'Hatch on an area measurement, Weave', CONCAVE, **hatch('Weave', BLUE))

p = Page('3  Line styles')
for nme, d in [('2 2', [2, 2]), ('3 3', [3, 3]), ('6 3', [6, 3]), ('12 4', [12, 4]), ('dash dot', [8, 3, 2, 3]), ('dash dot dot', [8, 3, 2, 3, 2, 3])]: line(p, f'Line, dashes {nme}', w=1.5, BS=bs(1.5, d))
style = lambda nm_, *s: dict(LineStyle=[True, *s], LineStyleName=nm_)
line(p, 'Line style, double line', **style('Double Line', [-2, 10], [2, 10])); line(p, 'Line style, zigzag', **style('Zigzag', [0, [0, 8, 1, False, 0, 0, 0, 1, 2, 3, 1, 6, -3, 1, 8, 0]]))
line(p, 'Line style, fence with X', **style('Fence', [0, 14, [3, 3, 1, False, 0, -3, 0, 1, 3, 0, 0, -3, -3, 1, 3, 3, 0, -3, 3, 1, 3, -3], 14])); line(p, 'Line style, gas line with letters', **style('Gas', [0, 20, -3, ['G', 'Helvetica', 8, False, False, True], -3]))
square(p, 'Rectangle, dashed 2 pt', w=2, BS=bs(2, [6, 3])); square(p, 'Ellipse, dash dot 2 pt', 'Circle', w=2, BS=bs(2, [8, 3, 2, 3])); poly(p, 'Polygon, dashed', FIVE, BS=bs(1, [3, 3])); poly(p, 'Polyline, dashed 2 pt', ZIG, 'PolyLine', w=2, BS=bs(2, [6, 3]))
cloud(p, 'Cloud, dashed', RECT, BS=bs(1, [3, 3])); line(p, 'Arrow, dashed with filled head', ('None', 'ClosedArrow'), subj='Arrow', it='LineArrow', IC=RED, BS=bs(1.5, [6, 3]))

p = Page('4  Line ends')
E = lambda nme, a, b, w=1, **k: line(p, nme, (a, b), w=w, **k)
E('Open arrow', 'None', 'OpenArrow', subj='Arrow', it='LineArrow'); E('Closed arrow, hollow', 'None', 'ClosedArrow', subj='Arrow', it='LineArrow'); E('Closed arrow, filled', 'None', 'ClosedArrow', subj='Arrow', it='LineArrow', IC=RED)
E('Reverse open arrow', 'None', 'ROpenArrow'); E('Reverse closed arrow, hollow', 'None', 'RClosedArrow'); E('Reverse closed arrow, filled', 'None', 'RClosedArrow', IC=RED)
E('Circle both ends, hollow', 'Circle', 'Circle'); E('Circle both ends, filled', 'Circle', 'Circle', IC=RED); E('Square and circle, filled', 'Square', 'Circle', IC=RED)
E('Diamond both ends, hollow', 'Diamond', 'Diamond'); E('Diamond and arrow, filled', 'Diamond', 'ClosedArrow', IC=RED); E('Butt both ends', 'Butt', 'Butt')
E('Slash both ends', 'Slash', 'Slash'); E('Filled arrows both ends', 'ClosedArrow', 'ClosedArrow', IC=RED); E('4 pt line, filled arrow', 'None', 'ClosedArrow', 4, IC=RED)
E('2 pt blue line, yellow filled arrow', 'None', 'ClosedArrow', 2, C=BLUE, IC=YELLOW); poly(p, 'Polyline, arrow and circle ends', ZIG, 'PolyLine', LE=[N('ClosedArrow'), N('Circle')], IC=RED)

p = Page('5  Clouds and callouts')
cloud(p, 'Cloud, rectangle', RECT); cloud(p, 'Cloud, 5 points', (18, 14, 34, 46, 80, 50, 140, 40, 112, 12)); cloud(p, 'Cloud, large arcs', RECT, 4)
cloud(p, 'Cloud, small arcs', RECT, 1); cloud(p, 'Cloud, 30% fill', RECT, IC=YELLOW, FillOpacity=0.3); cloud(p, 'Cloud, 3 pt blue', RECT, C=BLUE, BS=bs(3))
callout(p, 'Callout, one leader', ['Check slope']); callout(p, 'Callout, two lines and fill', ['See detail', '4 on C-501'], c=YELLOW); callout(p, 'Callout, two leaders', ['Two places'], tips=[(4, 54)])
callout(p, 'Callout, filled arrow', ['Filled'], le='ClosedArrow'); callout(p, 'Callout, no box border', ['No border'], w=0); callout(p, 'Callout, 2 pt, centered', ['Centered'], w=2, align='center')
cloudplus(p, 'Cloud+', ['Revise']); cloudplus(p, 'Cloud+, two lines, fill, border', ['Revise per', 'RFI 12'], c=YELLOW, w=1)

p = Page('6  Text boxes and notes')
text(p, 'Text box, no border', ['No border 12pt'], w=0); text(p, 'Text box, border, fill, centered', ['Centered'], align='center', c=YELLOW, extra='; text-valign:middle'); text(p, 'Text box, right, bottom', ['Right bottom'], align='right', extra='; text-valign:bottom')
text(p, 'Text box, wrapped lines', ['Contractor to verify the depth of all utilities before digging.'], size=9, box=(0, 4, 140, 52)); text(p, 'Text box, bold, italic, colors', ['Plain <span style="font-weight:bold">bold</span> <span style="font-style:italic">italic</span> <span style="color:#0000FF">blue</span>'], plain=['Plain bold italic blue'], box=(0, 10, 170, 44)); text(p, 'Text box turned 25 degrees', ['Turned text'], deg=25, box=(20, 20, 110, 42))
text(p, 'Text box, 18 pt bold', ['BIG BOLD'], size=18, extra='; font-weight:bold'); text(p, 'Text box, Times 14 pt', ['Times text'], size=14); text(p, 'Text box, two paragraphs', ['First line', 'Second line'], box=(0, 6, 130, 50))
text(p, 'Typewriter, one line', ['Typewriter text'], w=0, subj='Typewritten Text', IT=N('FreeTextTypewriter')); text(p, 'Typewriter, blue 10 pt, two lines', ['Blue typewriter', 'two lines'], w=0, size=10, color='#0000FF', da=BLUE, subj='Typewritten Text', IT=N('FreeTextTypewriter')); text(p, 'Text box, blue border, black text', ['Black on blue'], color='#000000', da=BLUE)
x, y = p.at('Note, comment icon'); p.annot('Note, comment icon', 'Text', [x + 10, y + 20, x + 30, y + 40], Subj='Note', Name=N('Comment'), Contents='A sticky note', C=YELLOW)
x, y = p.at('Note, key icon, blue'); p.annot('Note, key icon, blue', 'Text', [x + 10, y + 20, x + 30, y + 40], Subj='Note', Name=N('Key'), Contents='A key note', C=BLUE)

p = Page('7  Marks on the drawing\'s own text')
WORDS = 'All work shall conform to the plans.'
for nme, sub, subj, col, lines in [('Highlight, one line', 'Highlight', 'Highlight', YELLOW, 1), ('Highlight, two lines, green', 'Highlight', 'Highlight', [0, 1, .5], 2), ('Underline, one line', 'Underline', 'Underline', RED, 1), ('Underline, two lines', 'Underline', 'Underline', BLUE, 2),
                                   ('Strikethrough', 'StrikeOut', 'Strikethrough', RED, 1), ('Squiggly', 'Squiggly', 'Squiggly', BLUE, 1)]:
    x, y = p.at(nme); q = []
    for i in range(lines):
        base = y + 40 - i * 15; p.text.append((x, base, 12, WORDS, 0)); q += [x, base + 10., x + 196, base + 10., x, base - 3., x + 196, base - 3.]
    p.annot(nme, sub, pad([float(v) for v in q], 1), Subj=subj, QuadPoints=[float(v) for v in q], C=col, **({'BM': N('Multiply')} if sub == 'Highlight' else {}))

p = Page('8  Lengths and angles', vp=True)
length(p, 'Length', (10, 12, 190, 12)); length(p, 'Length with a label', (10, 8, 190, 8), 'North wall'); length(p, 'Length on a slant', (20, 4, 150, 34))
length(p, 'Length, slash ends', (10, 12, 190, 12), le=('Slash', 'Slash')); length(p, 'Length, no offset', (10, 24, 190, 24), ll=0); length(p, 'Length, short', (60, 14, 78, 14))
length(p, 'Length, blue 8 pt', (10, 12, 190, 12), C=BLUE, IC=BLUE, **{k: v for k, v in meas("20'-0\"", 130, size=8, color='#0000FF').items() if k in ('DS', 'RC')}); polylen(p, 'Polylength, 3 parts', (10, 6, 70, 48, 140, 48, 200, 10)); polylen(p, 'Perimeter', (14, 6, 14, 50, 130, 50, 130, 6, 14, 6), 'Perimeter Measurement', MeasurementTypes=130)
angle(p, 'Angle, about 45 degrees', (150, 8), (20, 8), (66, 54)); angle(p, 'Angle, about 125 degrees', (180, 8), (90, 8), (58, 54)); radius(p, 'Radius', (60, 30), 28)
x, y = p.at('Diameter'); p.annot('Diameter', 'Circle', [x + 30, y + 2, x + 90, y + 62], Subj='Diameter Measurement', IT=N('CircleDimension'), RD=[0.5] * 4, BS=bs(1), **meas(feet(59 * FT), 130))
x, y = p.at('Dimension, typed text'); v = move((10, 14, 170, 14), x, y); p.annot('Dimension, typed text', 'Line', pad(v, 14), Subj='Dimension', IT=N('LineDimension'), L=v, LE=[N('ClosedArrow')] * 2, IC=RED, Cap=True, LL=10, LLE=2, BS=bs(1), Contents='VARIES', DS=ds(12, align='center', margin=''), RC=rc(['VARIES'], ds(12, align='center', margin='')))

p = Page('9  Areas, volumes and counts', vp=True)
area(p, 'Area', RECT); area(p, 'Area, 30% fill and label', FIVE, label='Lawn', IC=GREEN, C=GREEN, FillOpacity=0.3); area(p, 'Area with a cutout', (6, 4, 6, 56, 170, 56, 170, 4), cut=(20, 16, 20, 40, 60, 40, 60, 16), IC=YELLOW, FillOpacity=0.4)
area(p, 'Volume, 2 ft deep', RECT, 'PolygonVolume', 'Volume Measurement', depth=2, types=136); area(p, 'Sketch to scale, rectangle', RECT, 'RectangleSketchToScale', 'Sketch to Scale', C=ORANGE); area(p, 'Sketch to scale, polygon', FIVE, 'PolygonSketchToScale', 'Sketch to Scale', C=ORANGE)
for s_, c_ in [('Checkmark', RED), ('Circle', BLUE), ('Triangle', GREEN), ('Square', ORANGE), ('Diamond', RED)]: count(p, f'Count, {s_.lower()}s', s_, c_)

p = Page('10  Added by hand in Bluebeam', vp=True)
for deg in (90, 180, 270):
    p = Page(f'Turned {deg} degrees', deg, True); t = f' (sheet turned {deg})'
    square(p, 'Rectangle, hatch' + t, **hatch('Diagonal Up')); cloud(p, 'Cloud' + t, RECT); line(p, 'Arrow, dashed' + t, ('None', 'ClosedArrow'), subj='Arrow', it='LineArrow', IC=RED, BS=bs(1.5, [6, 3]))
    text(p, 'Text box, two lines' + t, ['Turned sheet', 'text box'], box=(0, 6, 130, 50), Rotate=deg); callout(p, 'Callout' + t, ['Callout'], Rotate=deg); length(p, 'Length' + t, (10, 12, 190, 12), 'Label')
    area(p, 'Area, fill and label' + t, FIVE, label='Lawn', IC=GREEN, FillOpacity=0.3); count(p, 'Count, checkmarks' + t, 'Checkmark'); polylen(p, 'Polylength' + t, (10, 6, 70, 48, 140, 48, 200, 10))

# ---------- the file ----------
kids, tree = [], reserve()
for p in pages:
    ops = f'0.72 g BT /F1 11 Tf 1 0 0 1 24 {H - 26} Tm ({p.title}) Tj ET '
    for t in p.text: ops += f'{t[4] if len(t) > 4 else 0.72} g BT /F1 {t[2]} Tf 1 0 0 1 {num(float(t[0]))} {num(float(t[1]))} Tm {ser(str(t[3]))} Tj ET '
    d = {'Type': N('Page'), 'Parent': tree, 'MediaBox': [0, 0, W, H], 'Rotate': p.rotate, 'Resources': {'Font': {'F1': font}}, 'Contents': add({}, ops), 'Annots': p.annots}
    if p.vp: d['VP'] = [{'Type': N('Viewport'), 'BBox': [0, 0, W, H], 'Measure': MEASURE}]
    ref = add(d); kids.append(ref)
    for a in p.annots: objs[int(a.split()[0]) - 1][0]['P'] = ref
put(tree, {'Type': N('Pages'), 'Kids': kids, 'Count': len(kids)})
root = add({'Type': N('Catalog'), 'Pages': tree})
out, at = bytearray(b'%PDF-1.7\n%\xe2\xe3\xcf\xd3\n'), []
for i, (v, s) in enumerate(objs):
    at.append(len(out)); b = s.encode('latin1') if s is not None else None
    if b is not None: v = {**v, 'Length': len(b)}
    out += f'{i + 1} 0 obj\n{ser(v)}\n'.encode('latin1') + (b'stream\n' + b + b'\nendstream\n' if b is not None else b'') + b'endobj\n'
x = len(out)
out += f'xref\n0 {len(objs) + 1}\n0000000000 65535 f \n'.encode() + b''.join(b'%010d 00000 n \n' % a for a in at) + f'trailer\n<</Size {len(objs) + 1}/Root {root}>>\nstartxref\n{x}\n%%EOF\n'.encode()
open(sys.argv[1], 'wb').write(out)
json.dump(names, open(sys.argv[2], 'w'), indent=0)
print(len(pages), 'pages,', len(names), 'annotations')
