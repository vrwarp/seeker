"""P3: how the band left ITS plan on an earlier Sunday, applied to today's plan where the two plans agree around that spot. Forward in time only."""
import sys; sys.path.insert(0,'r13'); import dag; from dag import *
PL={j[1]:j for j in practice()}
def edits(n):
    """[(plan texts before, removed, put in, plan text after)] of an earlier song that has a plan"""
    j=PL[n]; g=make(j); T={q:clean(t) for q,t in g.texts.items()}; P=list(g.order); q=ids([t[0] for t in META[n]['truth']],T); first={}
    can=lambda k:next(x for x in T if like(T[x],T[k])) if k in T else k
    P=[can(k) for k in P]; q=[can(k) for k in q]; o=[]
    for op,a,b,u,v in SM(None,P,q,autojunk=False).get_opcodes():
        if op!='equal' and -1 not in q[u:v]: o.append((T[P[a-1]] if a else '',[T[k] for k in P[a:b]],[T[k] for k in q[u:v]],T[P[b]] if b<len(P) else ''))
    return o
def apply(g,E,least=1):
    T={q:clean(t) for q,t in g.texts.items()}; O=list(g.order); S=set(g.sections); done=[]
    for (bf,rm,ad,af) in E:
        n=len(rm); L=[]
        for i in range(1,len(O)-n+1):
            if all(like(T[O[i+k]],rm[k]) for k in range(n)) and bf and like(T[O[i-1]],bf) and (like(T[O[i+n]],af) if i+n<len(O) and af else i+n>=len(O) and not af): L.append(i)
        if not L: continue
        new=ids(ad,T)
        if -1 in new: continue
        i=L[0]; mark=[1 if q in S else 0 for q in range(len(O))]; O[i:i+n]=new; mark[i:i+n]=[1 if k==0 and len(new) else 0 for k in range(len(new))]; S={q for q,m in enumerate(mark) if m}; S.add(0); done.append((n,len(new)))
    g.order,g.sections=O,sorted(q for q in S if q<len(O)); return done
def plans(j):
    g=make(j); me=META[j[1]]['day']; T=[clean(t) for t in g.texts.values() if clean(t)]; H=[]
    for m in META:
        if m not in PL or META[m]['day']>=me: continue
        B={t[0] for t in META[m]['truth']}
        if sum(any(like(x,y) for y in B) for x in T)>=.5*len(T): H.append(m)
    return sorted(H,key=lambda m:META[m]['day'],reverse=True)
def short(e): return len(e[1])+len(e[2])
def go(a):
    j,mode=a; fast._on or fast.on(); fast.cache(j[1]); g=make(j); d=[]
    if mode:
        E=edits(plans(j)[0]); E=[e for e in E if mode=='all' or short(e)<=mode]; d=apply(g,E)
    return play12(session(j,g),j),d
if __name__=='__main__':
    J=[j for j in PL.values() if j[1] in META and plans(j)]; print(len(J),'songs with an earlier Sunday that had a plan')
    K=(0,4,'all'); A=[(j,k) for k in K for j in J]
    with Pool(2) as q: O=q.map(go,A,chunksize=1)
    for i,k in enumerate(K):
        o=O[i*len(J):(i+1)*len(J)]; R=[r for r in score([x[0] for x in o],J,f'slip{i}') if r['name'].startswith('port')]; print('slips',k,line(count(R)),flush=True)
        for r,x in zip(R,o): print('    ',r['song'][:26],line(count([r])),x[1] if [y for y in J if y[1]==r['song']] else '')
    print([(j[1][:20],o[1]) for j,o in zip(J,O[2*len(J):])])
