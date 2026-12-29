import sys; sys.path.insert(0,'r13'); import slip; from slip import *
def safe(n):
    """swaps, and fewer rounds of what is sung again right before it"""
    eq=lambda a,b:len(a)==len(b) and all(map(like,a,b))
    E=edits(n); o=[]; g=make(PL[n]); T={q:clean(t) for q,t in g.texts.items()}; P=[T[k] for k in g.order]
    for i,e in enumerate(E):
        bf,rm,ad,af=e
        if rm and not ad:
            L=len(rm); at=[a for a in range(1,len(P)-L+1) if eq(P[a:a+L],rm) and like(P[a-1],bf)]
            if at and any(L%r==0 and eq(rm,rm[:r]*(L//r)) and eq(P[at[0]-r:at[0]],rm[:r]) for r in range(1,L+1) if at[0]-r>=0) or at and any(L%r==0 and eq(rm,rm[:r]*(L//r)) and eq(P[at[0]+L:at[0]+L+r],rm[:r]) for r in range(1,L+1)): o.append(e)
        for f in E[i+1:i+2]:
            if (not rm and not f[2] and len(ad)==len(f[1])<=2 and all(map(like,ad,f[1]))) or (not ad and not f[1] and len(rm)==len(f[2])<=2 and all(map(like,rm,f[2]))): o+=[e,f]
    return [e for e in E if e in o]
def go2(j):
    fast._on or fast.on(); fast.cache(j[1]); g=make(j); H=plans(j); d=[]; 
    for h in H:
        E=safe(h)
        if E: d=apply(g,E); break
    return play12(session(j,g),j),d
if __name__=='__main__':
    J=[j for j in PL.values() if j[1] in META and plans(j)]
    with Pool(2) as q: O=q.map(go2,J,chunksize=1)
    R=[r for r in score([x[0] for x in O],J,'slipb') if r['name'].startswith('port')]; print('safe slips',line(count(R)))
    for j,x in zip(J,O): print('   ',j[1][:26],x[1],line(count([r for r in R if r['song']==j[1]])))
    print('what each song would hand on:',[(n[:18],[(len(e[1]),len(e[2])) for e in safe(n)]) for n in PL if n in META and safe(n)])
