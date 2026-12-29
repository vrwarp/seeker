"""real mistakes on the final screen, fresh test 4: what kind of moment, and which part of Seeker put the wrong slide up"""
import sys; sys.path[:0]=['r13','r12']; a_=sys.argv[1:]; sys.argv=['x']; from audit import *; import audit as AU_; from whole1 import whole
SV={}
def scr(d,T,S,s1,**o): r=whole(d,'fullqv26'); SV[d]=r; return r[3]
AU_.screen=scr
def f(d):
    R=[r for r in audit(d,'fullqv26') if r[8]=='real mistake']; T,S,s1,B,N=SV[d]; J={(round(n[0],1),n[1]) for n in N}; o=[]; IN={s['n'][:22]:i for i,s in enumerate(S)}
    for r in R:
        i=IN[r[1]]; s=S[i]; off=(s.get('clip') or [0])[0]; t=r[2]+off; P=s['plan']; shown,true=r[4],r[5]; ev=[e for e in T[0] if e[1]==i and e[0]<=t+.6 and e[2]==shown]; src=ev[-1][3] if ev else '?'
        src='screen jump' if any(abs(x-t)<12 and j==i for x,j in J) and B[int(t*2)+1]!=None and (not ev or [e for e in T[0] if e[0]<=t+.6 and e[1]==i][-1][2]!=shown) else src
        sg=[k for a,b,k in s['sung'] if a<=t+.6]; prev=next((k for k in reversed(sg[:-1]) if k!=true),None) if sg else None; al2=lambda x,y:x==y or y in s['same'].get(x,())
        nx={P[q+1] for q in range(len(P)-1) if prev is not None and al2(P[q],prev)}; on=any(al2(true,k) for k in nx) or prev is None
        kind='stays on the old slide' if prev is not None and al2(shown,prev) else 'went on with the sheet, the band did not' if any(al2(shown,k) for k in nx) and not on else 'left the sheet, the band did not' if on and not any(al2(shown,k) for k in nx) else 'sheet has both ways' if on else 'both elsewhere'
        o.append((kind,'band on the sheet' if on else 'band off the sheet',src,r[3],r[0],r[1],round(t),shown,true,prev,r[6],r[7],[(round(e[0]-t,1),e[2],e[3]) for e in T[0] if e[1]==i and t-14<e[0]<t+8]))
    return o
if __name__=='__main__':
    from multiprocessing import Pool
    with Pool(3) as p: X=[x for r in p.map(f,a_,chunksize=1) for x in r]
    for x in sorted(X,key=lambda x:-x[3]):
        if x[0].startswith('left the sheet'): print(*x[2:])
    pickle.dump(X,open('r13/p137.pkl','wb'))
    for g in (lambda x:x[0]+' / '+x[2],lambda x:x[1],lambda x:x[0]+' / '+x[1],lambda x:x[2]):
        C=collections.defaultdict(lambda:[0,0.]); 
        for x in X: C[g(x)][0]+=1; C[g(x)][1]+=x[3]
        print('---',len(X),round(sum(x[3] for x in X))); [print(k.ljust(75),v) for k,v in sorted(C.items(),key=lambda q:-q[1][1])]
