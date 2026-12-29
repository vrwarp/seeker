import sys; sys.path[:0]=['r13','r12']; from screen26 import *
norm=lambda x:''.join(c for c in x.lower() if c.isalpha() or c==' ')
def load(d,cfg='fullv12'):
    f=f'r13/e2e26-{d}-{cfg}.pkl' if not d.startswith('y') else f'r13/e2e25-{d}-{cfg}.pkl'
    T,sh,W=seeker(d,f); S,A,O=lanes(d,T,sh); V=[{w for v in s['tx'].values() if v for w in norm(v).split()} for s in S]
    w=[(t+2,k) for t,x in W for k in norm(x).split()]; w.sort(); w=[(t,k) for t,k in w]; P=[]
    for q in range(len(A)):
        a=bisect.bisect_right([0],0); P.append(None)
    return T,sh,W,S,A,O,V,w
def play(D_,F,X,N,Q,OX=None,ON=None):
    T,sh,W,S,A,O,V,w=D_; tt=[t for t,_ in w]; B=list(A); off=None; seen=set(); ci=None
    for q in range(len(A)):
        t=q/2; u=A[q]
        if u is None: off=None; continue
        op=any(x<=t+.01 and t<y+.5 for x,y in sh.get(u[0],[]))
        if u[0]!=ci: ci=u[0]; seen=set()
        if not op: seen.add(u[1])
        if off is not None and u!=off: pass
        x,n=(OX,ON) if op else (X,N)
        if x is None: continue
        r=[k for a,k in w[bisect.bisect_right(tt,t-x):bisect.bisect_right(tt,t)]]; foreign=len(r)>=n and sum(k in V[u[0]] for k in r)<=Q*len(r)
        pr=len(seen)/max(1,len(set(k for _,_,k in S[u[0]]['sung'])|{0}))
        done=op or (prog_(T,u[0],t)>=F)
        if foreign and done: off=u
        elif off is not None and u!=off: off=None
        if off is not None: B[q]=None
    return B
def prog_(T,i,t,c={}):
    k=id(T); 
    if k not in c: c[k]={}
    if i not in c[k]: c[k][i]=[sorted(x[0] for x in T[0] if x[1]==i and x[2] is not None),0]
    e,_=c[k][i]; return bisect.bisect_right(e,t)/max(1,PLN[(k,i)])
PLN={}
def total(DD,*a):
    C=collections.Counter()
    for d,D_ in DD.items(): C+=judge(d,D_[3],play(D_,*a) if a else D_[4],D_[2])
    k=len(DD); return f"right {C['right']/C['sung']:.2%} empty {C['empty']/k:.1f} wrong {C['wrong slide']/k:.1f} talk {C['lyrics under talk']/k:.1f}"
def ready(days,cfg='fullv12'):
    DD={d:load(d,cfg) for d in days}
    for d,D_ in DD.items():
        PL=plans(d); G=gaps(d,0)
        for i in range(len(D_[3])): PLN[(id(D_[0]),i)]=len(PL.get(G[i][2]) or [0]*20) if i<len(G) else 20
    return DD
if __name__=='__main__':
    DD=ready(DAYS); print('as is           ',total(DD))
    for F in (.7,.9):
        for X,N in ((3,5),(4,6),(5,6),(5,8)):
            for Q in (.4,.6): print('after song',F,X,N,Q,total(DD,F,X,N,Q))
    for OX,ON in ((3,4),(4,5),(5,5),(3,6)):
        for Q in (.5,.7): print('opening too',OX,ON,Q,total(DD,.9,4,6,Q,OX,ON))
