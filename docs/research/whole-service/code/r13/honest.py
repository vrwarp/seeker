import sys; sys.path.insert(0,'r13'); from swap import *
D2=dict(DAY,n16='1115',n30='1129',d14='1213')
def libs(n,day,least=0): return [d for d in sorted(glob.glob(f'{S}r13/lib-auto/{n}/*'),key=lambda d:D2.get(d[-3:],'9999'),reverse=True) if D2.get(d[-3:],'9999')<day]
def rd(d): z=np.load(d+'/0.npz'); return [(x,t) for x,t in json.loads(str(z['starts']))]
def go(a):
    j,w,on=a; fast._on or fast.on(); fast.cache(j[1]); g=make(j); sw=fix(g,[rd(d) for d in w]) if on else []; t=list(g.texts.values()); g.earlier=[r for d in w for r in find(Path(d),t)][:3]; return play12(session(j,g),j),sw,len(g.earlier)
if __name__=='__main__':
    J=list(practice()); dy=lambda n:M[n]['day'] if n in M else D2.get(n[:3],'1220'); W={j[1]:libs(j[1],dy(j[1])) for j in J}; print('songs with an earlier Sunday',sum(bool(w) for w in W.values()),'of',len(J)); hit=[j for j in J if W[j[1]]]
    C=[('no library',lambda w:[],0),('own past, imported',lambda w:w,0),('+ turned block',lambda w:w,1)]
    with Pool(3) as q: O=q.map(go,[(j,c[1](W[j[1]]),c[2]) for c in C for j in J],chunksize=1)
    for i,c in enumerate(C):
        o=O[i*len(J):(i+1)*len(J)]; R=[r for r in score([x[0] for x in o],J,f'ho{i}') if r['name'].startswith('port')]; print(c[0].ljust(22),line(count(R)),'| songs with a past',line(count([r for r in R if W[r['song']]])),[j[1][:16] for j,x in zip(J,o) if x[1]],flush=True)
    P=[[(x['t'],x['slide']) for x in (json.load(open(j[2])).get('operator') or [])] for j in J]; R=[r for r in score(P,J,'hoo') if r['name'].startswith('port')]; print('operator'.ljust(22),line(count(R)),'| songs with a past',line(count([r for r in R if W[r['song']]])))
    # does the block rule fire on held-back songs?
    for j in plans12.jobs('haiku'):
        if j[0] in('d14','n16'):
            w=libs(j[1],D2[j[0]]); sw=fix(make(j),[rd(d) for d in w]); 
            if w: print('held-back',j[1][:24],len(w),'past','FIRES' if sw else 'quiet')
    # coverage: share of songs found within the last k services held
    ds=sorted(D2.values()); al=[(n,D2[n[:3]] if n[:3] in D2 and n[3]=='-' else dy(n)) for n in [j[1] for j in J]+[j[1] for j in plans12.jobs('haiku') if j[0] in('d14','n16')]]
    for k in (1,2,4,6,8,10):
        a=[(n,d) for n,d in al if ds.index(d)>=k]; print('last',k,'services:',sum(any(D2[x[-3:]] in ds[ds.index(d)-k:ds.index(d)] for x in libs(n,d)) for n,d in a),'of',len(a),'songs')
