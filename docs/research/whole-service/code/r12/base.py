"""Shared: the product code on the practice songs with real plans; traces; scoring."""
import os,sys; S0='/WORK/'
E_=S0+(os.environ.get('EARS12') or 'r12/ears'); os.environ['EARS']=E_
import h; import seeker_ears.session as SS; assert SS.__file__.startswith(E_),SS.__file__
import plans12; from next7 import *; import next7; sys.path.insert(0,S0+'plans'); import last,re,textwrap,difflib,collections,time
from last import tx,P as PP
_s=open(S0+'r6/next12.py').read(); exec(_s[_s.index('def secs('):_s.index('src=textwrap')])
from parts2 import parts2,kind,mark,K
for q,v in plans12.P12.items():
    if 'in-the-darkness' in q: v['marks']=[[a,b,.5] for a,b,_ in v['marks']]
REFS=refs7(True)
def practice(): return [j for j in plans12.jobs('haiku') if j[0] not in FRESH]
def make(j,bs=None):
    (sv,n,p,c,how)=j; g=plans12.song(sv,n,p,how); bs=REFS.get(n,[]) if bs is None else bs; bs=sorted(bs,key=lambda b:-DATE[SONGSV[b]])
    g.earlier=[r for b in bs for r in find(Path(f'{S_}r6/lib-al0/{b}'),list(g.texts.values()))]
    L=secs(n,sv); assert sum(L)==len(g.order); g.sections=[sum(L[:i]) for i in range(len(L))]; return g
def session(j,g):
    f=Path(f'{S_}r6/npz/{j[0]}.npz'); L_=sys.modules['seeker_ears.learned']; L_.Trees.__init__.__defaults__=((f if f.exists() else Path(S_+'r6/npz/every.npz')),)
    s=SS.Session(g,0 if 0 in g.texts else None); s.tempo.measure=tempo(j[0],j[1]); return s
def score(outs,J,tag,name='port'):
    rows=plans12.score({name:{(j[3],j[1]):o for j,o in zip(J,outs)}},tag); N={j[1] for j in J}; rows=[r for r in rows if r['song'] in N]; mark(rows); return rows
def count(rows,name='port'):
    c=collections.Counter(); n=0
    for r in rows:
        if r['name'].split('@')[0]!=name: continue
        c['wrong']+=r['wrong']
        for x in r['rows']:
            k=kind(x)
            if k: n+=1; c[k]+=1
    c['n']=n; return c
def line(c): return '/'.join(str(c[k]) for k in K)+f" of {c['n']}"
