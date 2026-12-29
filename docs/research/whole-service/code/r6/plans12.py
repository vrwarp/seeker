"""Real plans for all the Sundays that have a sheet. how='haiku' now covers practice and held-back services alike."""
import os; os.environ["EARS"]="/WORK/r6/ears-fix"
import h, json, difflib, re, bisect
from h import *
P12=json.load(open(S_+'plans/orders.json')); norm=lambda t:re.sub(r'[^a-z0-9]','',t.lower().replace('’',''))
o0,s0,sc0=h.order,h.song,h.score
def order(sv,n,p,how): return list(P12[n]['haiku']) if how=='haiku' and n in P12 else o0(sv,n,p,how)
def song(sv,n,p,how):
    if how=='haiku' and n in P12:
        v=P12[n]; tx={int(k):t for k,t in v['text'].items() if k not in v['dup']}
        return Song(tx,list(v['haiku']),{(a,b):g for a,b,g in v['marks']} if os.environ.get('MARKS','1')=='1' else {})
    return s0(sv,n,p,how)
def jobs(how='true',clocks=('mlk0',)): return [(sv,n,p,'mlk0',how) for sv,n,p in songs() if how=='true' or n in P12 or sv in('dec','nov')]
SAME={}
def alike(a,b): return a==b or difflib.SequenceMatcher(None,a,b,autojunk=False).ratio()>=.89 or (bool(a and b) and (a in b or b in a) and abs(len(a)-len(b))<=6)
def same(n,p):
    if n not in SAME:
        g=json.loads(Path(p).read_text()); tx={int(k):t for k,t in P12[n]['text'].items()} if n in P12 else {x['index']:x['text'] for x in g['slides']}; G={}
        for a in tx: G[a]=[b for b in tx if alike(norm(tx[a]),norm(tx[b]))]
        SAME[n]=(G,[(q['startMs'],q['lastWordMs'],q['slide']) for q in g['sung'] if q['slide'] is not None])
    return SAME[n]
def remap(n,p,out):
    """A shown slide counts as whichever equal slide the key says was sung nearest that moment."""
    G,S=same(n,p); r=[]
    for a,k in out:
        g=G.get(k,[k])
        if k is not None and len(g)>1:
            c=[(0 if s-1500<=a<=e else min(abs(a-s),abs(a-e)),j) for s,e,j in S if j in g]
            if c: d,j=min(c); k=j if d<15000 else k
        r.append((a,k))
    return r
def score(named,tag):
    PATH={n:p for _,n,p in songs()}; return sc0({l:{(c,n):remap(n,PATH[n],o) for (c,n),o in r.items()} for l,r in named.items()},tag)
h.order,h.song=order,song
