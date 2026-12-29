"""One harness: 15 songs, 3 clocks, the listener's own code, scored by the project's scorer."""
import sys, os, json, glob, pickle, subprocess, statistics as st; from pathlib import Path; from multiprocessing import Pool
S_ = '/WORK/'; sys.path[:0] = [os.environ.get('EARS') or S_ + 'r6/ears-main/ears']  # pinned to the merged code
import numpy as np
from seeker_ears.session import Session, Song
from seeker_ears.letters import clean
G = '/SEEKER/golden-data/'; NODE = glob.glob(os.path.expanduser('~/.nvm/versions/node/v22.21.1/bin/node'))[0]
OLD = {'0-00-08': {(5, 6): 1}, '0-04-42': {(9, 10): 1, (9, 13): 1}, '0-57-14': {(7, 0): 1}, '1-01-34': {(14, 15): 2}}
NM = json.load(open(S_ + 'nov22/marks.json')); ORD = json.load(open(S_ + 'pro/orders.json')); ORDN = json.load(open(S_ + 'nov22/orders.json'))
T12 = T12N = {}  # lost Dec 28: the product's own tempo is used for every song
CL = ('mlk0', 'mlk333', 'mlk667'); SV = {'nov': 'consequences', 'dec': 'scandalous', 'hum': 'humility'}
NEWS = [x for x in os.environ.get('NEWS', '').split(',') if x]; FRESH = ('d14', 'n30', 'n16', 'g2'); NEW = json.load(open(S_ + 'r6/new.json')) if NEWS else {}
assert not (set(NEWS) & set(FRESH)) or os.environ.get('FINAL') == 'yes', 'fresh services are for the end'
USABLE = json.load(open(S_ + 'r6/usable.json')) if NEWS else {}
def ok_song(p):
    if not USABLE.get(p): return False
    s = load(p); q = [z for z in s['sung'] if z['slide'] is not None]; return len(q) >= 5
def songs():
    o = []
    if os.environ.get('ONLYNEW'): return newsongs()
    return old_songs() + newsongs()
def newsongs(): return [(v['day'], n, v['path']) for n, v in NEW.items() if v['day'] in NEWS and os.path.exists(v['path']) and os.path.exists(f'{S_}live/frames-mlk0-{n}.npz') and ok_song(v['path'])]
def old_songs():
    o = []
    for sv, pat in SV.items():
        for p in sorted(glob.glob(f'{G}*{pat}*/*/song.json')):
            n = Path(p).parent.name
            if os.path.exists(f'{S_}live/frames-mlk0-{n}.npz') and 'nothing-worth' not in n: o.append((sv, n, p))
    return o
def load(p): return json.loads(Path(p).read_text())
def order(sv, n, p, how):
    if how == 'haiku': o = (ORDN if sv == 'nov' else ORD)[n]['haiku']; return [{6: 8}.get(k, k) for k in o] if n.startswith('0-04-42') else o
    o = [q['slide'] for q in load(p)['sung'] if q['slide'] is not None]
    if 'christ' in n and sv not in NEWS: j = max(i for i, k in enumerate(o) if k == 10); o[j] = 13
    return o
def song(sv, n, p, how):
    src = (ORDN if sv == 'nov' else ORD).get(n)
    if how == 'haiku': tx = {int(k): v for k, v in src['text'].items() if not (n.startswith('0-04-42') and int(k) == 6)}
    else: tx = {x['index']: clean(x['text']) for x in load(p)['slides']}
    m = {} if sv in NEWS else {(a, b): c for a, b, c in NM[n][how]} if sv == 'nov' else OLD.get(n[:7], {})
    return Song(tx, order(sv, n, p, how), m)
def newtempo(n):
    f = f'{S_}r6/snd/tempo-{n}.pkl'
    if not os.path.exists(f):
        from seeker_ears.tempo import Tempo; from scipy.signal import resample_poly
        x = np.load(f'{S_}r6/snd/{n}-16k.npy'); t = Tempo(); r = []
        for i in range(0, len(x) // 16000): t.hear(x[i * 16000:(i + 1) * 16000]); r.append(((i + 1) * 1000, t.measure((i + 1) * 1000)))
        pickle.dump(r, open(f, 'wb'))
    r = pickle.load(open(f, 'rb')); T = [a for a, _ in r]
    import bisect
    def measure(now): i = bisect.bisect_right(T, now) - 1; return r[i][1] if i >= 0 else None
    return measure
def tempo(sv, n):
    return newtempo(n)
    b = (T12N if sv == 'nov' else T12)[n]
    def measure(now):
        past = [x for t, x in b if t <= now]; return 4 * float(np.median(past[-3:])) if past else None
    return measure
def session(sv, n, p, how):
    g = song(sv, n, p, how); s = Session(g, 0 if 0 in g.texts else None); s.tempo.measure = tempo(sv, n); return s
def base(a):
    sv, n, p, c, how = a; s = session(sv, n, p, how); return play(s, n, c)
def play(s, n, c):
    z = np.load(f'{S_}live/frames-{c}-{n}.npz'); out = []
    for t, r in zip(z['t'], z['p']):
        q = s.hear(int(t), r, None)
        if q: out += [(d.at, d.slide) for d in q.due]
    return out
def jobs(how='true', clocks=CL): return [(sv, n, p, c, how) for sv, n, p in songs() for c in clocks if (how == 'true' or sv in ('dec', 'nov')) and (sv not in NEWS or c == 'mlk0')]
def score(named, tag):
    """named: {name: {(clock, song): [(at, slide)...]}} -> rows"""
    d = {}
    for name, r in named.items():
        for (c, n), out in r.items(): d.setdefault(f'{name}@{c}', {})[n] = [dict(t=0, slide=0)] + [dict(t=a, slide=b) for a, b in out if b is not None]
    f = f'{S_}r6/tmp-{tag}'; json.dump(d, open(f + '.json', 'w')); ps = []
    for sv, pat in SV.items():
        svc = glob.glob(f'{G}*{pat}*')[0].split('/')[-1]; e = {**os.environ, 'SVC': svc}; ps.append((sv, subprocess.Popen([NODE, '--experimental-strip-types', '--no-warnings', S_ + 'r6/rows-new.mts', f + '.json', f'{f}-{sv}.out'], env=e, cwd=S_)))
    more = []
    for day in NEWS:
        paths = [Path(v['path']) for v in NEW.values() if v['day'] == day]
        if not paths: continue
        svc = paths[0].parent.parent.name; g = f'{f}-{day}'; dd = {k: {n[len(day) + 1:]: o for n, o in v.items() if n.startswith(day + '-')} for k, v in d.items()}; json.dump({k: v for k, v in dd.items() if v}, open(g + '.json', 'w'))
        e = {**os.environ, 'SET': 'golden' if day in FRESH else 'tuning', 'SVC': svc, 'NOV': '1'}; more.append((day, g, subprocess.Popen([NODE, '--experimental-strip-types', '--no-warnings', S_ + 'r6/rows-new.mts', g + '.json', g + '.out'], env=e, cwd=S_)))
    R = []
    if not os.environ.get('ONLYNEW'):
        for sv, q in ps:
            assert q.wait() == 0; R += json.load(open(f'{f}-{sv}.out'))
    for day, g, q in more:
        assert q.wait() == 0
        R += [{**r, 'song': day + '-' + r['song']} for r in json.load(open(g + '.out'))]
    return R
SONGSV = {n: sv for sv, n, _ in songs()}
def cost1(r):
    if r['arrival'] == 'never': return 'never', 2
    l = r['lead']
    if l is None: return None, 0
    if l <= 100: return 'late', 1
    if l <= 1100: return 'ok', 0
    if r['pause'] >= 3000: return 'long', .25
    return ('early', .5) if l <= 2100 else ('over', .5)
def table(rows, show=True):
    T = {}
    for q in rows:
        name = q['name'].split('@')[0]; sv = SONGSV.get(q['song'])
        if not sv: continue
        for k in (sv, 'all'):
            t = T.setdefault((name, k), dict(c=0, cost=0, wrong=0, ok=0, late=0, never=0, early=0, over=0, long=0, n=set())); t['wrong'] += q['wrong']; t['cost'] += 3 * q['wrong']; t['n'].add(q['name'])
            for r in q['rows']:
                k2, v = cost1(r)
                if k2: t['c'] += 1; t[k2] += 1; t['cost'] += v
    if show:
        print(' ' * 34 + '         cost/100 | in window | late never wrong | early over long (per 100)'); names = list(dict.fromkeys(a for a, _ in T))
        for nm in names:
            for k in ('dec', 'hum', 'nov', *NEWS, 'all'):
                t = T.get((nm, k)); 
                if t: f = 100 / t['c']; print(f"{nm[:34]:34} {k:4} {t['cost']*f:8.1f} | {t['ok']*f:6.1f}%  | {t['late']*f:5.1f} {t['never']*f:4.1f} {t['wrong']*f:4.1f} | {t['early']*f:4.1f} {t['over']*f:4.1f} {t['long']*f:4.1f}")
    return T
def run(fn, js, k=6):
    with Pool(k) as q: return {(j[3], j[1]): r for j, r in zip(js, q.map(fn, js, chunksize=1))}
if __name__ == '__main__':
    r = {h: run(base, jobs(h)) for h in ('true', 'haiku')}; rows = score(r, 'base'); json.dump(rows, open(S_ + 'r6/base-rows.json', 'w')); pickle.dump(r, open(S_ + 'r6/base.pkl', 'wb')); table(rows)
