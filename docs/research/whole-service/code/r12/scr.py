"""Scrambled plans: the same recordings, plans changed by whole sections. Seeds are fixed."""
from base import *
import random,fast
def sections_of(g): return [list(g.order[a:b]) for a,b in zip(g.sections,[*g.sections[1:],len(g.order)])]
def scramble(g,seed,rate=.12):
    r=random.Random(f'{seed}-{len(g.order)}-{g.order[:3]}'); S=sections_of(g); out=[]; kinds={tuple(s) for s in S}; n=0; i=0
    while i<len(S):
        s=S[i]; u=r.random()
        if 0<i and u<rate:
            k=r.choice(['drop','double','drop','double','other']); n+=1
            if k=='drop' and len(S)>3: i+=1; continue
            if k=='double': out+=[s,list(s)]; i+=1; continue
            o=r.choice(sorted(kinds)); out+=[list(o),s]; i+=1; continue
        out.append(s); i+=1
    g.order=[x for s in out for x in s]; g.sections=[sum(len(s) for s in out[:i]) for i in range(len(out))]; return n
MOD=None
def one(a):
    j,seed,half=a; fast._on or fast.on(); fast.cache(j[1]); g=make(j); n=scramble(g,seed) if seed else 0; s=session(j,g); 
    if MOD: MOD(s,j)
    o=play12(s,j,half); fast.save(); return o,n
def play12(s,j,half=False,log=None):
    """The feed of the product; half: the letters twice a second."""
    n=j[1]; z=np.load(f'{S_}live/frames-{j[3]}-{n}.npz'); L=[(int(t),p) for t,p in zip(z['t'],z['p'])]
    if half: h=np.load(f'{S_}r12/half/{n}.npz'); L=sorted(L+[(int(t),p) for t,p in zip(h['t'],h['p'])],key=lambda x:x[0])
    from pkg import snd; x=snd(n); out=[]; last=0; s.tempo.hear=lambda sound:None
    for t,r in L:
        q=s.hear(t,r,np.array(x[last*16:t*16])); last=t
        if q:
            out+=[(d.at,d.slide) for d in q.due]
            if log is not None: log(s,q)
    return out
def bench(tag,seeds=(0,1,2,3,4),half=False,k=8,J=None):
    J=J or practice(); A=[(j,sd,half) for sd in seeds for j in J]; t=time.time()
    with Pool(k) as q: O=q.map(one,A,chunksize=1)
    tot=collections.Counter(); res={}
    for i,sd in enumerate(seeds):
        o=O[i*len(J):(i+1)*len(J)]; rows=[r for r in score([a[0] for a in o],J,f'{tag}-{sd}') if r['name'].startswith('port')]; c=count(rows); res[sd]=(c,rows)
        if sd: tot.update(c)
        if not sd: print(f'{tag:14} REAL     ',line(c),flush=True)
    if any(seeds): print(f'{tag:14} SCRAMBLED',line(tot),'edits',sum(a[1] for a in O),f'{time.time()-t:.0f}s',flush=True)
    pickle.dump(res,open(f'{S_}r12/res-{tag}.pkl','wb')); return res
if __name__=='__main__': bench('base')
