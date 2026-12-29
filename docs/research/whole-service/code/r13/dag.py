"""P8: the plan as the main path, earlier Sundays' paths merged into it as weighted branches; the follower's own transitions are filled from it."""
import sys; sys.path.insert(0,'r13'); import pickle,collections; import scr; from scr import *; from difflib import SequenceMatcher as SM
META=pickle.load(open('r13/meta.pkl','rb')); from seeker_ears.letters import clean
lk={}
def like(a,b):
    if (a,b) not in lk: lk[a,b]=a==b or SM(None,a,b,autojunk=False).ratio()>.8
    return lk[a,b]
def days(n,texts,every=False):
    me=META[n]['day']; T=[clean(t) for t in texts if clean(t)]; o=[]
    for m,v in META.items():
        if m==n or (v['day']>=me and not every): continue
        B={t[0] for t in v['truth']}
        if sum(any(like(x,y) for y in B) for x in T)>=.5*len(T): o.append((v['day'],[t[0] for t in v['truth']]))
    return sorted(o,reverse=True)
def ids(seq,texts):
    keys=list(texts); return [next((k for k in keys if like(t,texts[k])),-1) for t in seq]
def edges(chain,planned,texts,hist):
    """{place: Counter(place to)} from each earlier day's path laid along the plan"""
    E=collections.defaultdict(collections.Counter); P=chain[:planned]
    for _,seq in hist:
        q=ids(seq,texts); at=[None]*len(q)
        for a,b,n in SM(None,P,q,autojunk=False).get_matching_blocks():
            for k in range(n): at[b+k]=a+k
        last=0
        for i,k in enumerate(q):       # what the plan has no place for lies at the nearest place with those words
            if at[i] is None and k in chain: c=[c for c,x in enumerate(chain) if x==k]; at[i]=min(c,key=lambda c:abs(c-last))
            if at[i] is not None: last=at[i]
        for a,b in zip(at,at[1:]):
            if a is not None and b is not None: E[a][b]+=1
    return E
def install(s,hist,k=2.,only=None):
    """k: how many Sundays the plan itself is worth"""
    f=s.follower; tx={c:'' for c in f.chain}; TX=s._tx; E=edges(f.chain,f.planned,TX,hist)
    for c,to in E.items():
        if c>=f.planned-1: continue
        n=sum(to.values()); held=to.get(c+1,0)
        f._holds[c]=min(.995,max(.05,(k*f._holds[c]+held)/(k+n))); away={b:x for b,x in to.items() if b!=c+1}
        if away and only!='holds':
            u=f._usual[c].copy(); m=sum(away.values()); w=m/(m+1.); u*=1-w
            for b,x in away.items(): u[b]+=w*x/m
            f._usual[c]=u
    return E
def one(a):
    j,k,seed=a; fast._on or fast.on(); fast.cache(j[1]); g=make(j); seed and scramble(g,seed); s=session(j,g); T={q:clean(t) for q,t in g.texts.items() if clean(t)}; s._tx={q:T[q] for q in set(s.follower.chain)}
    h=days(j[1],T.values())
    if k and h:
        install(s,h,k); 
    return play12(s,j)
if __name__=='__main__':
    J=[j for j in practice() if j[1] in META and days(j[1],make(j).texts.values())]; print(len(J),'songs')
    K=(0,4.,2.,1.,.5); A=[(j,k,0) for k in K for j in J]
    with Pool(2) as q: O=q.map(one,A,chunksize=1)
    for i,k in enumerate(K):
        R=[r for r in score(O[i*len(J):(i+1)*len(J)],J,f'dag{i}') if r['name'].startswith('port')]; print('plan worth',k or 'today',line(count(R)),flush=True)
        if k in(0,2.): 
            for r in R: print('    ',r['song'][:26],line(count([r])))
