import sys; sys.path.insert(0,'r13'); import auto; from auto import *; import plans12
def pairs_(o): return collections.Counter(zip(o,o[1:]))
def find_swaps(order,sing):
    """order: planned slide texts; sing: list of old sung orders. Neighbours that are always sung the other way round."""
    P=pairs_(order); S_=sum((pairs_(s) for s in sing),collections.Counter()); o=[]
    for (a,b),n in P.items():
        if a==b or P[b,a]: continue
        if S_[b,a]>=2 and S_[a,b]==0: o.append((a,b,n,S_[b,a]))
    return o
def swapped(order,sw):
    o=list(order); i=0
    while i<len(o)-1:
        if any(o[i]==a and o[i+1]==b for a,b,*_ in sw): o[i],o[i+1]=o[i+1],o[i]; i+=2
        else: i+=1
    return o
def blocks(o):
    """(first, last, A, B): alternating runs A B A B of at least four"""
    r=[];i=0
    while i<len(o)-1:
        k=i+1
        while k<len(o) and o[k]!=o[k-1] and (k-2<i or o[k]==o[k-2]): k+=1
        if k-i>=4 and (k-i)%2==0: r.append((i,k,o[i],o[i+1])); i=k
        else: i+=1
    return r
def fix(g,L,least=2):
    tx={k:clean(t) for k,t in g.texts.items()}; T=[tx[k] for k in g.order]; done=[]
    for i,k,a,b in blocks(T):
        first=[]                                   # which of the two each old Sunday began the block with
        for r in L:
            s=[x for x,_ in r]; q=[n for n,x in enumerate(s) if x in(a,b)]
            if len(q)>=2: first.append(s[q[0]])
        if len(first)>=least and all(x==b for x in first): o=g.order[i:k]; g.order[i:k]=[y for p in range(0,k-i,2) for y in (o[p+1],o[p])]; done.append((a,b,(k-i)//2,len(first)))
    return done
def songs(n,FF): return [f[8] for f in FF if f[0]==n]
def run1(a):
    j,L,w,on=a; fast._on or fast.on(); fast.cache(j[1]); g=make(j); sw=fix(g,L) if on else []; t=list(g.texts.values()); g.earlier=[r for d in w for r in find(Path(d),t)][:3]; return play12(session(j,g),j),sw
if __name__=='__main__':
    J=[j for j in practice() if j[1] in {f[0] for f in F}]
    for j in J:
        g=make(j); sw=fix(g,songs(j[1],F))
        if sw: print(j[1][:30],len(songs(j[1],F)),'old Sundays; swaps',[(' '.join(a.split()[:3]),' '.join(b.split()[:3]),n,s) for a,b,n,s in sw])
    K=[j for j in J if fix(make(j),songs(j[1],F))]
    with Pool(3) as q: O=q.map(run1,[(j,songs(j[1],F),[f'{S}r13/lib-auto/{j[1]}/{f[1]}' for f in F if f[0]==j[1]],on) for on in (0,1) for j in K],chunksize=1)
    for on in (0,1): 
        R=[r for r in score([o[0] for o in O[on*len(K):(on+1)*len(K)]],K,f'sw{on}') if r['name'].startswith('port')]; print('swapped' if on else 'as planned',line(count(R))); [print('    ',r['song'][:28],line(count([r]))) for r in R]
