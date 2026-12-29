import sys; sys.path.insert(0,'r13'); import p1; from nightlib import *; from p1 import like
def others(b):
    B={t[0] for t in M[b]['truth']}; o=[]
    for a in M:
        if M[a]['day']==M[b]['day'] or len(HEARD.get(a,[]))<5: continue
        A={t[0] for t in M[a]['truth']}
        if sum(any(like(x,y) for y in A) for x in B)>=.6*len(B): o.append(a)
    return sorted(o,key=lambda a:abs(int(M[a]['day'])//100*30+int(M[a]['day'])%100-int(M[b]['day'])//100*30-int(M[b]['day'])%100))
def one(a):
    j,o,n=a; fast._on or fast.on(); fast.cache(j[1]); g=make(j)
    if n is not None: t=list(g.texts.values()); g.earlier=[r for b in o[:n] for r in find(Path(f'{S}r13/lib-any/{b}'),t)][:3] if n else []
    return play12(session(j,g),j),len(g.earlier)
if __name__=='__main__':
    H=pickle.load(open('r13/maps.pkl','rb'))['best']
    for a in M:
        h=H.get(a,HEARD.get(a,[]))
        if len(h)<5: continue
        d=Path(f'{S}r13/lib-any/{a}'); d.mkdir(parents=True,exist_ok=True); np.savez_compressed(d/'0.npz',chords=np.load(f'{S}r13/feat/{a}.npz')['c'],starts=json.dumps([[x,int(t)] for x,t in h]),slides=json.dumps(words(a)[0] if a in H else sorted({x for x,_ in h})))
    J=[(j,others(j[1])) for j in practice() if j[1] in M]; print(len(J),'practice songs;',sum(bool(o) for _,o in J),'sung on another Sunday too'); W=[(j,o) for j,o in J if o]; Jw=[j for j,_ in W]
    C=(0,1,3)
    with Pool(3) as q: O=q.map(one,[(j,o,n) for n in C for j,o in W],chunksize=1)
    P={}
    for i,n in enumerate(C):
        x=O[i*len(W):(i+1)*len(W)]; R=[r for r in score([y[0] for y in x],Jw,f'an{i}') if r['name'].startswith('port')]; P[n]={r['song']:count([r]) for r in R}; print(f'{n} other Sundays'.ljust(18),line(count(R)),'recordings',sum(y[1] for y in x),flush=True)
    kk=list(P[0].values())[0].keys(); d=[P[1][s]['perfect']-P[0][s]['perfect'] for s in P[0]]; rng=np.random.default_rng(0); b=[np.sum(rng.choice(d,len(d))) for _ in range(4000)]; print('songs better',sum(x>0 for x in d),'worse',sum(x<0 for x in d),'same',sum(x==0 for x in d),'gain',sum(d),'range',np.percentile(b,[5,95]))
    for s in P[0]: print('  ',s[:26].ljust(26),' | '.join(line(P[n][s]) for n in C))
