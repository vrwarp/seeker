import sys; sys.path[:0]=['r13','r12']; import re
src=open('r13/open6.py').read(); exec(src[:src.index('for Q in (4,6)')])
def prog(d,i,n,T,PL):
    o=PL.get(n) or [0]*20; q=sorted(x[0] for x in T[0] if x[1]==i and x[2] is not None); return lambda t:sum(x<=t for x in q)/len(o)
def when(d,i,S,T,PL,Q,B,H,F,till):
    a,b,n=S[i]; p=prog(d,i,n,T,PL); L=LV[d]; K=FK[d]
    for t in range(int(a)+30,min(int(till),len(L)//20-1)):
        k=bisect.bisect_right(K,t)-1
        if p(t)<F or t-K[k]<Q: continue
        if max(np.percentile(L[(t-h)*20-20:(t-h)*20],15) for h in range(H))<np.median(L[int(a*20):t*20])-B: return t
def res(Q,B,H,F,show=0):
    lead=[];tot=0;down=0;talk=0;bad=[];miss=[]
    for d in P_:
        W=json.load(open(f'r12/svc/words/{d}.json')); w=[t for t,_ in W]; S=gaps(d,0); T=pickle.load(open(f'r12/svc/e2e-{d}.pkl','rb')); PL=plans(d); tl=list(T[1])
        for i in range(len(S)):
            t=when(d,i,S,T,PL,Q,B,H,F,(S[i+1][0] if i+1<len(S) else S[i][1]+60)) if Q else None
            if t: tl.append((t,f'song {i+1} over'))
        R,c=run3(d,5,8,9999,(T[0],tl),W,S,SET1[d],{}); bad+=c
        for i,(a,h,sh) in enumerate(R):
            tot+=1; up=[x for x in sh if x[0]<=a-.1 and x[1]>=a-1]
            if up: lead.append(a-up[-1][0])
            else: miss.append((d,i+1))
            down+=sum(1 for x in sh if x[1]<a-1); talk+=sum(sum(p<=q<min(z,a) for q in w)/2.5 for p,z in sh)
    print(f'no words {Q} s, {B} dB down {H} s, {F:.0%} of the sheet: before {len(lead)}/{tot}, taken down {down}, talk {talk:.0f} s, over a song still sung {bad} missed {miss if show else len(miss)}')
Y=os.path.expanduser('~/.cache/seeker-trials/y25/')
def test25(d,cfg=os.environ.get('CFG25','full')):
    T=pickle.load(open(f'r13/e2e25-{d}-{cfg}.pkl','rb')); M=json.load(open(f'{Y}e2e/{d}/service.json')); W=json.load(open(f'r12/svc/words/{d}.json')); S=[];PL={}
    for n,p in T[2]:
        s=json.load(open(p)); PL[n]=s['plan']; S.append((s['starts'][0][1] if s['starts'] else 1e9, s['starts'][-1][1]+4 if s['starts'] else 1e9,n))
    LV[d]=level(d,f'r12/svc/wav/{d}.wav'); FK[d]=sorted(t+2. for t,_ in W); w=[t for t,_ in W]; o=[]
    for v in (1,2):
        tl=list(T[1])
        for i in range(len(S)):
            if v==1 or S[i][0]>1e8: continue
            nx=S[i+1][0] if i+1<len(S) and S[i+1][0]<1e8 else S[i][1]+60; t=when(d,i,S,T,PL,4,16,4,.6,nx)
            if t: tl.append((t,f'song {i+1} over'))
        R,c=run3(d,5,8,9999,(T[0],tl),W,S,M['set1'],{}); r=[]
        for i,((a,b,n),(a_,h,sh)) in enumerate(zip(S,R)):
            if a>1e8: continue
            up=[x for x in sh if x[0]<=a-.1 and x[1]>=a-1]; own=[x[0] for x in T[0] if x[1]==i and x[2] is not None][:1]; r.append((n[:14],round(a-up[-1][0],1) if up else None,round(own[0]-a,1) if own else None,sum(1 for x in sh if x[1]<a-1),round(sum(sum(p<=q<min(z,a) for q in w)/2.5 for p,z in sh),1)))
        o.append((r,c))
    return o
if __name__=='__main__' and len(sys.argv)>1:
    Z=[0,0,0,0,0,0,0]
    for d in sys.argv[1:]:
        (r1,c1),(r2,c2)=test25(d); Z[0]+=len(r1); Z[1]+=sum(x[2] is not None and x[2]<-.1 for x in r1); Z[2]+=sum(x[1] is not None for x in r1); Z[3]+=sum(x[1] is not None for x in r2); Z[4]+=sum(x[3] for x in r2); Z[5]+=sum(x[4] for x in r2); Z[6]+=len(c2); print(d,[(x[0],x[1]) for x in r2],c2)
    print(f'TEST 2025: {Z[0]} songs; opening up before the first word: engine alone {Z[1]}, rule v1 {Z[2]}, rule v2 {Z[3]}; taken down {Z[4]}, talk under it {Z[5]:.0f} s, over a song still sung {Z[6]}')
elif __name__=='__main__':
    res(0,0,0,0,1)
    for Q,B,H in ((4,16,2),(4,16,4),(4,20,2),(6,16,2)):
        for F in (.6,.8): res(Q,B,H,F,1)
