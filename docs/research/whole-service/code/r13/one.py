"""ONE ENGINE: what is on screen each half second, from what has been heard so far only. The answer key is used by the judge, never by the screen."""
import sys; sys.path[:0]=['r13','r12']; from quiet2 import *; Y=os.path.expanduser('~/.cache/seeker-trials/y25/'); from seeker_ears.letters import clean as _cl, longest_run, packed
from slow import heard,text
P0=dict(over=1,open=1,quiet=1,OX=5,ON=8,QF=.7,QX=5,QN=8,QQ=.6,QM=8,OQX=4,OQN=5,OQQ=.5,MU=None,BL=0,CW=1,SB=10,SR=70)
def songs25(d,cfg):
    T=pickle.load(open(f'r13/e2e25-{d}-{cfg}.pkl','rb')); M=json.load(open(f'{Y}e2e/{d}/service.json')); S=[]
    for n,p in T[2]:
        s=json.load(open(p)); tx={x['index']:x['text'] for x in s['slides']}; f=glob.glob(f"{Y}gd/20{d[1:]}/{n[0]}-*/song.json"); z=glob.glob(f"{Y}songs/20{d[1:]}/{n[0]}-*.npz")+glob.glob(f"{Y.replace('y25','y24')}songs/20{d[1:]}/{n[0]}-*.npz"); sung=[]
        if z:
            q=np.load(z[0]); off=int(q['offset']); let=q['letters'].astype(np.float32); on=np.flatnonzero(let.argmax(1)>4)*.02; st=json.loads(str(q['starts'])); sl=json.loads(str(q['slides']))
            for k,(t,ms) in enumerate(st):
                e=st[k+1][1]/1000 if k+1<len(st) else ms/1000+15; v=on[(on>=ms/1000)&(on<e-.1)]; sung.append((off+ms/1000,off+min(v[-1] if len(v) else ms/1000+.5,ms/1000+2+len(t)/4),sl.index(t)+1))
        nt={k:nrm(v) for k,v in tx.items() if v}; S.append(dict(n=n,tx=tx,sung=sung,op=[],same={k:{j for j in nt if j!=k and (nt[j]==nt[k] or base.plans12.alike(nt[j],nt[k]))} for k in nt},plan=s['plan']))
    return T,S,M['set1']
def songs26(d,cfg):
    T=pickle.load(open(f'r13/e2e26-{d}-{cfg}.pkl' if cfg!='night' else f'r12/svc/e2e-{d}.pkl','rb')); S,A,O=lanes(d,T,{}); PL=plans(d); G=gaps(d,0)
    for i,s in enumerate(S): s['plan']=PL.get(G[i][2]) or [0]*20
    return T,S,SET1[d],O
def screen(d,T,S,set1,**o):
    o={**P0,**o}; W=json.load(open(f'r12/svc/words/{d}.json')); L=level(d,f'r12/svc/wav/{d}.wav'); w=sorted((t+2.,k) for t,x in W for k in norm(x).split()); tt=[t for t,_ in w]; cnt=lambda a,b:bisect.bisect_right(tt,b)-bisect.bisect_right(tt,a)
    V=[{a for v in s['tx'].values() if v for a in norm(v).split()} for s in S]; TP=[packed(_cl(' '.join(v for v in s['tx'].values() if v))) for s in S]; H=heard(d); LR={}
    def run(i,t):
        if (i,t) not in LR: LR[(i,t)]=longest_run(text(H[t]),TP[i]) if t in H else 0
        return LR[(i,t)]
    REF=[]
    def band(t):
        c=int(t)*20; return len(REF) and c>100 and np.percentile(L[c-80:c],20)>np.median(REF)-o['MU']
    ev=sorted([(t,0,(i,k)) for t,i,k,*_ in T[0]]+[(t,1,str(x)) for t,x in T[1]],key=lambda x:x[:2]); j=0; cur=None; act=None; over=set(); begun={}; shown=collections.Counter(); after=False; opn=None; off=False; N=len(L)//10; A=[None]*N; said=[]; ended=False; cw=False; calm=0; cm_=False; dbt=False
    for q in range(N):
        t=q/2
        while j<len(ev) and ev[j][0]<=t:
            _,z,x=ev[j]; j+=1
            if z==0:
                i,k=x
                if k is None:
                    if cur and o['BL'] and i in begun and t-begun[i]<o['BL'] and shown[i]<=1: begun.pop(i); act=i-1 if i else None; over.add(i-1)
                    cur=None; continue
                if i not in begun: begun[i]=t
                act=i; over.discard(i); shown[i]+=1; cur=(i,k); off=False; opn=None
            else:
                m=re.match(r'song (\d+) (heard|over|left|sung)',x)
                if m:
                    i=int(m[1])-1
                    if m[2] in('over','left') and i not in over and i in begun and t-begun[i]>30: REF.append(np.median(L[int(begun[i]*20):int(t*20)]))
                    if m[2] in('over','left'): over.add(i); cur=None if cur and cur[0]==i else cur
                    if cm_ and i==set1 and x.endswith('over: talk'): cw=True; calm=0
                    if m[2]=='heard': begun.setdefault(i,t); act=i; opn=None
                    if 'back from' in x: begun.pop(i+1,None); over.discard(i); act=i; opn=None
                elif x.startswith('put behind'): i=int(x.split()[2])-1; begun.pop(i,None); over.discard(i); shown[i]=0
                elif re.match('offering|sermon|communion|blessing|end',x): cur=None; opn=None
                if x=='communion' and o['CW'] and act!=set1: cw=True; calm=0; opn=None; cm_=True
                if x=='after-sermon': after=True; said.append(t)
                if x=='sermon': act=set1-1; over.add(set1-1)
                if x in('blessing','end'): ended=True
        i=act
        # the song is over: most of the sheet shown, no words for 4 s, the sound far down
        if o['over'] and i is not None and i not in over and i in begun and t-begun[i]>30 and shown[i]/max(1,len(S[i]['plan']))>=.6 and q%2==0 and cnt(t-4,t)==0:
            c=int(t); ref=np.median(L[int(begun[i]*20):c*20])-16
            if max(np.percentile(L[(c-h)*20-20:(c-h)*20],15) for h in range(4))<ref: over.add(i); cur=None if cur and cur[0]==i else cur
        # opening slide of the next song, once nobody has spoken for a while
        n=0 if i is None else i+1; may=not ended and n<len(S) and n not in begun and (i is None or i in over) and (n!=set1 or after) and not (i is not None and n==set1 and not after)
        if o['open'] and may:
            if o['SB'] and n==set1 and said and not dbt and t-said[-1]>=45 and cnt(t-45,t)>=o['SR']: dbt=True
            if opn is None and ((n==0 and t<3) or cnt(t-(o['SB'] if dbt and n==set1 else o['OX']),t)==0) and cur is None: opn=n
            elif opn is not None and cnt(t-5,t)>=o['ON'] and not (o['MU'] is not None and band(t)): opn=None
        else: opn=None
        u=cur
        if o['quiet'] and u and not off:
            if shown[u[0]]/max(1,len(S[u[0]]['plan']))>=o['QF']:
                r=[k for _,k in w[bisect.bisect_right(tt,t-o['QX']):bisect.bisect_right(tt,t)]]
                if len(r)>=o['QN'] and sum(k in V[u[0]] for k in r)<=o['QQ']*len(r) and max(run(u[0],int(t)),run(u[0],int(t)-1))<o['QM']: off=True
        if cw:  # the communion song may come late: nothing of it until it is sung, not spoken over
            if cur and cur[0]==set1: calm=calm+1 if cnt(t-10,t)<18 else 0
            if calm>=8 or (cur and cur[0]>set1): cw=False
            elif u and u[0]==set1 or not u and opn==set1: A[q]=None; continue
        A[q]=None if (u and off) else u if u else (('open',opn) if opn is not None else None)
    return A
def openings(S,A):
    r=[]
    for i,s in enumerate(S):
        if not s['sung']: continue
        a=min(x[0] for x in s['sung']); q=int((a-.1)*2); r.append(q<len(A) and bool(A[q]) and (A[q][1]==i if A[q][0]=='open' else A[q][0]==i))
    return r
def flat(S,A): return [((u[1],S[u[1]]['plan'][0]) if u[0]=='open' else u) if u else None for u in A]
def outs(S,A):
    """as slide changes, for the slide table"""
    o=[]; p=None; F=flat(S,A)
    for q,u in enumerate(F):
        if u!=p: o.append((q/2,u[0] if u else (p[0] if p else 0),u[1] if u else None,'')); p=u
    return o
def one(a):
    d,cfg,o=a; W=json.load(open(f'r12/svc/words/{d}.json'))
    if d[0]=='y': T,S,s1=songs25(d,cfg); O=None
    else: T,S,s1,O=songs26(d,cfg)
    A=screen(d,T,S,s1,**o); F=flat(S,A); return d,judge(d,[s for s in S if s['sung']] if 0 else S,F,W) if all(s['sung'] for s in S) else judge2(d,S,F,W),openings(S,A),(judge(d,S,O,W) if O else None)
def judge2(d,S,F,W):
    keep=[i for i,s in enumerate(S) if s['sung']]; m={i:k for k,i in enumerate(keep)}; return judge(d,[S[i] for i in keep],[(m.get(u[0],-1),u[1]) if u else None for u in F],W)
def show(nm,R):
    C=sum((r[1] for r in R),collections.Counter()); n=len(R); op=[x for r in R for x in r[2]]; print(nm.ljust(30),f"{n} services: right {C['right']/C['sung']:.1%} | a service: empty {C['empty']/n:.0f} s, wrong slide {C['wrong slide']/n:.0f} s, lyrics under talk {C['lyrics under talk']/n:.0f} s | opening up before the first word {sum(op)} of {len(op)}",flush=True)
if __name__=='__main__' and len(sys.argv)>1:
    from multiprocessing import Pool
    g=[('practice 2026','fullv14',['dec','hum','nov','n09','o26','o19','o05','s28']),('2025','fullv19',['y250629','y250706','y250803','y251102','y251109','y251228','y250105','y251005','y250608'])][int(sys.argv[1])]
    with Pool(2) as p:
        for a in sys.argv[2:]: show(a,p.map(one,[(d,g[1],eval(f'dict({a})')) for d in g[2]],chunksize=1))
elif __name__=='__main__':
    from multiprocessing import Pool
    for g,cfg,days in [x for x in (('practice 2026','fullv14',['dec','hum','nov','n09','o26','o19','o05','s28']),('2025','fullv19',['y250629','y250706','y250803','y251102','y251109','y251228','y250105','y251005','y250608'])) if x[0].startswith(os.environ.get('G',''))]:
        days=[d for d in days if os.path.exists(f"r13/e2e2{'5' if d[0]=='y' else '6'}-{d}-{cfg}.pkl")]
        for nm,o in (('engine alone',dict(over=0,open=0,quiet=0)),('+ over, opening',dict(quiet=0)),('all',{})):
            with Pool(2) as p: R=p.map(one,[(d,cfg,o) for d in days],chunksize=1)
            show(g+' '+nm,R)
        if R and R[0][3]: C=sum((r[3] for r in R),collections.Counter()); n=len(R); print(' '*20,'operator',f"right {C['right']/C['sung']:.1%} | a service: empty {C['empty']/n:.0f} s, wrong {C['wrong slide']/n:.0f} s, under talk {C['lyrics under talk']/n:.0f} s")
