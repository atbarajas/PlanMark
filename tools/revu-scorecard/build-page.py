"""Puts score.py's results on a page people can read (see README.md here).

    python3 tools/revu-scorecard/build-page.py <the out folder> <fixes.json> <site folder> "<what was tested>"

fixes.json: { "hide": [ids whose pictures stay out], "fixes": [{ title, what, why, ids, level }] }, written by whoever looked at the failures.
"""
import base64, io, json, os, shutil, sys
from PIL import Image
out, fixes, site, about = sys.argv[1:5]
data = json.load(open(os.path.join(out, 'data.json')))
apps, data = data['apps'], data['items']
APPS = {'bluebeam': 'Bluebeam', 'foxit': 'Foxit'}
notes = json.load(open(fixes))
os.makedirs(site, exist_ok=True)
pics = {}  # id -> its pictures side by side, as one (kept in pictures-N.json, so the page is a handful of files)
known = {r['id'] for r in data}
for f in notes['fixes']:
    gone = [i for i in f['ids'] if i not in known]
    if gone: sys.exit(f"fixes.json names markups that aren't scored: {gone}")
left = [r['id'] for r in data if r['fails'] and not any(r['id'] in f['ids'] for f in notes['fixes'])]
if left: sys.exit(f'failures with no entry in fixes.json: {left}')
rows = []
for r in data:
    kinds = [k for k in ('ref', 'pm', 'diff', 'saved', 'revu', 'foxit') if k in r['pictures']]
    if r['id'] in notes.get('hide', []): kinds = []
    else:
        ims = [Image.open(os.path.join(out, 'img', f"{r['id']}-{k}.webp")).convert('RGB') for k in kinds]
        w, h = ims[0].size
        strip = Image.new('RGB', (w * len(ims), h), 'white')
        for i, m in enumerate(ims): strip.paste(m, (i * w, 0))
        buf = io.BytesIO(); strip.save(buf, 'WEBP', quality=84, method=6)
        pics[r['id']] = 'data:image/webp;base64,' + base64.b64encode(buf.getvalue()).decode()
    size = ims[0].size if kinds else (0, 0)
    said = [('On screen', p) for p in r['look']['problems']] + ([] if r['editable'] else [('Editing', 'kept as Bluebeam drew it, not editable in PlanMark')]) + \
           ([('Value', f"Bluebeam says {r['value']['expected']}, PlanMark {r['value']['actual']}")] if r['value'] and not r['value']['ok'] else []) + \
           [('After saving', p) for p in r['save']['problems'] if p not in r['look']['problems']] + [('After saving', x['what'] + ' changed') for x in r['save']['lost']] + \
           [(f'After {APPS[a]}', w) for a, v in r['live'].items() if v for w in v['problems'] + [x['what'] + ' changed' for x in v['lost']]] + \
           [('Not tested', f'{APPS[a]}: {w}') for a, w in r['untested'].items()]
    rows.append(dict(id=r['id'], name=r['name'], cat=r['category'], file=r['file'], page=r['page'], status=r['status'], look=r['look']['ok'], edit=r['editable'], value=None if not r['value'] else r['value']['ok'],
                     vals=[r['value']['expected'], r['value']['actual']] if r['value'] else None, save=r['save']['ok'], live={a: None if v is None else v['ok'] for a, v in r['live'].items()},
                     said=list(dict.fromkeys(f'{a}: {b}' for a, b in said)), kinds=kinds, w=size[0], h=size[1], fix=[i for i, f in enumerate(notes['fixes']) if r['id'] in f['ids']]))
ids = list(pics)
parts = [f'pictures-{n // 100 + 1}.json' for n in range(0, len(ids), 100)]
for n, part in enumerate(parts): json.dump({i: pics[i] for i in ids[n * 100:n * 100 + 100]}, open(os.path.join(site, part), 'w'), indent=0)
json.dump(dict(about=about, apps=[[a, APPS[a]] for a in apps], pictures=parts, fixes=notes['fixes'], rows=rows), open(os.path.join(site, 'data.json'), 'w'), ensure_ascii=False, indent=0)
shutil.copy(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'page.html'), os.path.join(site, 'index.html'))
print(len(rows), 'markups on the page')
