from pkg import *; import fuse; from fuse import Fused,init
MM=None
def go(a):
    (sv,n,p,c,how),(kind,name),bs=a; global MM; g=song(sv,n,p,how)
    if 'R' in kind: g.earlier=[r for b in bs for r in find(LIB/b,list(g.texts.values()))]
    s=Session(g,0 if 0 in g.texts else None); s.tempo.measure=tempo(sv,n)
    if name:
        MM=MM or pickle.load(open('r6/models.pkl','rb')); init(); tk=s.timekeeper; tk.__class__=Fused; tk.setup(n,c,MM.get((name,sv)) or MM[(name,'every')]); tk.opt|=dict(free=.4,min=.4 if 'q' in kind else 0); tk.oldv=None
    return feed(s,n,c)[0]
def score_all(V,how='true',clocks=('mlk0',),show=True,earlier_only=False):
    refs=json.load(open('r6/refs.json')); refs={n:[b for b in bs if not b.startswith('hum-')] for n,bs in refs.items()}
    J=[j for j in jobs(how) if j[3] in clocks]
    with Pool(6) as q: A=[(j,v,refs.get(j[1],[])) for _,v in V for j in J]; O=q.map(go,A,chunksize=1)
    R={l:{(j[3],j[1]):O[i*len(J)+z] for z,j in enumerate(J)} for i,(l,_) in enumerate(V)}; rows=score(R,'mix'+how)
    if show:
        print('ALL'); table(rows); print('WITH'); table([r for r in rows if refs.get(r['song'])]); print('WITHOUT'); table([r for r in rows if not refs.get(r['song'])])
    return rows
if __name__=='__main__': score_all([('before tonight',('',None)),('merged',('R',None)),('M music',('R','+music')),('M music+bars',('R','+music+bars'))],sys.argv[1])
