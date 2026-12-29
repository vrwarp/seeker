"""Maps of the old songs: as kept today; from the voice heard again; and the other Sundays voting."""
import sys; sys.path.insert(0,'r13'); import live; from live import *; from seeker_ears.afterwards import align,was_sung; import heard
KEPT=dict(HEARD); PL={j[1]:j for j in practice()}
def words(n):
    """slides and the order to expect: the plan of that day; for Sep 13 and 20, which have none, just the slides one after another"""
    if n in PL: g=make(PL[n]); tx,o=g.texts,list(g.order)
    else:
        pat={'s13':'*21_1-11*','s21':'*21_12*'}[n[:3]]; s=json.load(open(glob.glob(f"/SEEKER/golden-data/{pat}/{n[4:]}/song.json")[0])); tx={t['index']:t['text'] for t in s['slides']}; o=sorted(tx)
    sl=[];ix={}
    for k in o+[k for k in tx if k not in o]:
        t=clean(tx[k])
        if not t: continue
        if t not in sl: sl.append(t)
        ix[k]=sl.index(t)
    return sl,[ix[k] for k in o if k in ix]
def again(a):
    n,kind=a; f=f'{S}r13/night/{n}-{kind}.npy'; sl,o=words(n); l=np.load(f).astype(np.float32); return n,[(sl[i],ms) for i,ms in align(l,sl,o)]
def quality(H,names):
    bad=late=tot=0
    for a in names:
        h,t=H[a],[(x[0],x[1]) for x in M[a]['truth']]; tot+=len(t); m=SM(None,[x for x,_ in h],[x for x,_ in t],autojunk=False).get_opcodes()
        nm=lambda x:plans12.norm(x)
        for op,i1,i2,u,v in m:
            if op=='equal': late+=sum(abs(h[i1+k][1]-t[u+k][1])>500 for k in range(v-u))
            else:
                if i2-i1==v-u and all(plans12.alike(nm(h[i1+k][0]),nm(t[u+k][0])) for k in range(v-u)): continue
                bad+=max(i2-i1,v-u)
    return f'{bad} other than sung, {late} over .5 s off, of {tot}'
def go(a):
    d,H,pr=a; live.HEARD.clear(); live.HEARD.update(H); live.PRIOR=pr; return (*d[:4],follow(d[0][1],refs(d[0][1])))
if __name__=='__main__':
    D0,D1=pickle.load(open('r13/live.pkl','rb')); need=sorted({a for a,_ in pairs()}); Hs={'as kept today':KEPT}
    for kind in ('audio','vocals'):
        with Pool(3) as q: Hs[kind+' heard again']={**KEPT,**dict(q.map(again,[(n,kind) for n in need],chunksize=1))}
    pickle.dump(Hs,open('r13/maps.pkl','wb'))
    for k,H in Hs.items():
        print('##',k,'|',quality(H,need),'| without Sep 13/20:',quality(H,[n for n in need if n[:3] not in('s13','s21')]),flush=True)
        with Pool(3) as q: D=q.map(go,[(d,H,400) for d in D1],chunksize=1)
        pickle.dump(D,open(f"r13/live-{k.split()[0]}.pkl",'wb')); run(D,{}); run(D,dict(differ='product'))
    run(D,{},True)
