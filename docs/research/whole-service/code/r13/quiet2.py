import sys; sys.path[:0]=['r13','r12']; from quiet import *; from slow import heard,text; from seeker_ears.letters import longest_run,packed,clean as _cl; import quiet
def runs_(d,S):
    """longest run of letters of the last 4 s in the song's words, per second and song"""
    f=f'r13/lrun-{d}.pkl'
    if os.path.exists(f): return pickle.load(open(f,'rb'))
    H=heard(d); R={}
    for i,s in enumerate(S):
        tx=packed(_cl(' '.join(v for v in s['tx'].values() if v))); a=s['sung'][0][0]-90; b=s['sung'][-1][1]+90
        for t in range(int(a),int(b)):
            if t in H: R[(i,t)]=longest_run(text(H[t]),tx)
    pickle.dump(R,open(f,'wb')); return R
def play2(D_,LR,F,X,N,Q,M,OX,ON,OQ):
    T,sh,W,S,A,O,V,w=D_; tt=[t for t,_ in w]; B=list(A); off=None
    for q in range(len(A)):
        t=q/2; u=A[q]
        if u is None: off=None; continue
        op=any(x<=t+.01 and t<y+.5 for x,y in sh.get(u[0],[])); 
        if off is not None and u!=off: off=None
        x,n,qq=(OX,ON,OQ) if op else (X,N,Q)
        if off is None and x and (op or prog_(T,u[0],t)>=F):
            r=[k for a,k in w[bisect.bisect_right(tt,t-x):bisect.bisect_right(tt,t)]]
            if len(r)>=n and sum(k in V[u[0]] for k in r)<=qq*len(r) and (op or max(LR.get((u[0],int(t)),0),LR.get((u[0],int(t)-1),0))<M): off=u
        if off is not None: B[q]=None
    return B
def total2(DD,L,*a):
    C=collections.Counter()
    for d,D_ in DD.items(): C+=judge(d,D_[3],play2(D_,L[d],*a),D_[2])
    k=len(DD); return f"right {C['right']/C['sung']:.2%} empty {C['empty']/k:.1f} wrong {C['wrong slide']/k:.1f} talk {C['lyrics under talk']/k:.1f}"
if __name__=='__main__':
    DD=ready(DAYS); L={d:runs_(d,D_[3]) for d,D_ in DD.items()}; print('as is',total(DD))
    if len(sys.argv)>1 and sys.argv[1]=='one': print(total2(DD,L,*eval(sys.argv[2]))); sys.exit()
    for OX,ON in ((5,3),(5,4),(5,5),(4,5),(3,4)):
        for OQ in (.5,.7): print('opening only',OX,ON,OQ,total2(DD,L,2,None,0,0,0,OX,ON,OQ))
    for F in (.7,.9,1.):
        for X,N in ((4,6),(5,8),(3,5)):
            for Q,M in ((.6,8),(.6,10),(.8,8),(.8,6)): print('after song',F,X,N,Q,M,total2(DD,L,F,X,N,Q,M,None,0,0))
