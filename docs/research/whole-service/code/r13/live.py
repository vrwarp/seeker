"""P9: the place in the recording, strictly live. Old recordings: only what Seeker kept (its own slide times). Today: chords evened with the last 90 s, key from the past only, letters 200 ms late, 300 ms to compute."""
import sys; sys.path.insert(0,'r13'); import scr; from scr import *; from parts2 import K; import p1,slip,slipb
from p1 import feats,unit,sm,S,M,pairs,diag; from difflib import SequenceMatcher as SM; from functools import lru_cache
HEARD=pickle.load(open('r13/heard.pkl','rb')); LAG=5  # frames of 100 ms from the last sound used to the first act
def half(x): n=len(x)//2; return x[:n*2].reshape(n,2,-1).mean(1)
@lru_cache(64)
def old(a): c,_,l=feats(a); return unit(half(c)).astype(np.float32),unit(half(l)).astype(np.float32)
@lru_cache(2)
def now(b):
    z=np.load(S+f'r13/feat/{b}.npz'); c=z['c'].astype(np.float32); cs=np.cumsum(np.concatenate([np.zeros((1,24),np.float32),c]),0,dtype=np.float64); i=np.arange(len(c)); lo=np.maximum(0,i-1799); m=(cs[i+1]-cs[lo])/(i+1-lo)[:,None]; c=c-m; c/=np.linalg.norm(c,axis=1,keepdims=True)+1e-6
    return unit(half(c)).astype(np.float32),unit(half(feats(b)[2])).astype(np.float32)
@lru_cache(64)
def rawc(n): return half(np.load(S+f'r13/feat/{n}.npz')['c'].astype(np.float32))
@lru_cache(64)
def meanc(a): c=rawc(a); s=np.linalg.norm(c,axis=1).mean(); return c.mean(0)/s
PRIOR=400
def refs(b,most=3): return sorted([a for a,c in pairs() if c==b and len(HEARD.get(a,[]))>4],key=lambda a:M[a]['day'],reverse=True)[:most]
TURN=[np.concatenate([(np.arange(12)-k)%12,12+(np.arange(12)-k)%12]) for k in range(12)]
def follow(b,As,wl=.75,beta=1.5,jump=2e-4,drift=.03,endjump=.02):
    """{second: (frame read, place, sure, alike, line)}"""
    cb,lb=now(b); C=[old(a) for a in As]; ca=np.concatenate([c for c,_ in C]); la=np.concatenate([l for _,l in C]); N=len(ca); lab=[]; bound=np.zeros(N,bool); st=[]; off=0; txt=[]
    for (c,_),a in zip(C,As):
        n=len(c); s=np.full(n,-1); h=HEARD[a]
        for i,(x,at) in enumerate(h): s[int(at/100):]=len(txt)+i; st.append(off+int(at/100))
        txt+=[x for x,_ in h]; lab.append(s); bound[off]=True; off+=n
    lab=np.concatenate(lab); st=[s for s in st if s<N]; ends=np.zeros(N,bool); starts=np.zeros(N,np.float32); seg=np.cumsum(bound)
    for s in st: ends[max(0,s-30):s]=True; starts[max(0,s-20):s]=1
    starts/=starts.sum(); p=np.full(N,1/N,np.float32); keys=np.zeros(12); key=None; T=len(cb); Q=np.zeros((61,N),np.float32); R=[]
    hist=np.zeros(N,np.float32); L6=np.zeros((60,N),np.float32)
    rw=rawc(b); size=np.cumsum(np.linalg.norm(rw,axis=1)); run_=np.cumsum(rw,0,dtype=np.float64); prior=np.mean([meanc(a) for a in As],0)
    def even_(i,k):
        lo=max(0,i[-1]-899); n=i[-1]+1-lo; tot=run_[i[-1]]-(run_[lo-1] if lo else 0); sc=(size[i[-1]]-(size[lo-1] if lo else 0))/n; pr=np.empty(24); pr[TURN[k]]=prior; m=(tot+PRIOR*sc*pr)/(n+PRIOR); x=rw[i]-m; return x/(np.linalg.norm(x,axis=1,keepdims=True)+1e-6)
    for t in range(T):
        if t>=69 and (t-69)%60==0:                         # which key: only from the past
            w=cb[max(0,t-119):t+1][::2]; ix=np.arange(max(0,t-119),t+1); keys+=[max(diag((even_(ix,kk)[::2][:,k] if PRIOR else w[:,k])@ca[::2].T,min(30,len(w)))[-1].max(),0) for kk,k in enumerate(TURN)]; key=int(keys.argmax())
        q=wl*(lb[t]@la.T)
        if key is not None: q=q+ca@((even_(np.array([t]),key)[0] if PRIOR else cb[t])[TURN[key]]).astype(np.float32)
        m=np.roll(p,1); m[bound]=0; m2=np.roll(m,1); m2[bound]=0; out=float(p[ends].sum())
        p=(1-2*drift)*m+drift*p+drift*m2; p=p*(1-jump)+jump/N+endjump/20*out*starts; p*=np.exp(beta*q); p/=p.sum()
        L6[t%60]=q
        if t%10==7 and t>=17:                              # sound to the full second less the 200 ms the letters come late
            k=int(p.argmax()); r=np.arange(min(60,t+1)); pl=k-r; ok=pl>=0; R.append((t,k,float(p[max(0,k-4):k+5].sum()),float(L6[(t-r[ok])%60,pl[ok]].mean())))
    return R,lab,txt,seg,N
def place13(j,slips=True):
    fast._on or fast.on(); fast.cache(j[1]); g=make(j)
    if slips:
        for h in slip.plans(j):
            E=slipb.safe(h)
            if E: slip.apply(g,E); break
    return j,play12(session(j,g),j),list(g.order),{k:clean(t) for k,t in g.texts.items()},follow(j[1],refs(j[1]))
def merge(D,th=1.05,hold=8.,wait=2.5,age=6,lead=9,differ='wait',need=.6,low=.1):
    j,P,order,tx,(R,lab,txt,seg,N)=D; keys=[k for k in tx if tx[k]]; mem={}; nm={k:plans12.norm(tx[k]) for k in keys}; can={k:next(x for x in keys if plans12.alike(nm[x],nm[k])) for k in keys}
    raw=[k for k in order if k in can]; O=[can[k] for k in raw]
    def sl(z):
        if z<0: return None
        if z not in mem: r=max((SM(None,txt[z],tx[k],autojunk=False).ratio(),-n,k) for n,k in enumerate(keys)); mem[z]=can[r[2]] if r[0]>.7 else None
        return mem[z]
    P=sorted((int(np.ceil(a/100)),can.get(k) if k is not None else None,k) for a,k in P); out=[]; st=dict(shown=None,place=-1,pend=None,since=-99,z=None); off=None; line=0; tr=False; ip=0; ir=0; pnow=None; T=(R[-1][0] if R else 0)+15; info=[]
    def show(t,k,r=None,why=''):
        if k is not None:
            q=[i for i,x in enumerate(O) if x==k]; st['place']=min(q,key=lambda i:(abs(i-st['place']-1),i<st['place'])) if q else st['place']
            if r is None: r=raw[st['place']] if q else k
        out.append((t*100,r)); info.append((t/10,r,why)); st.update(shown=k,pend=None,since=t)
    for t in range(T):
        while ir<len(R) and R[ir][0]+LAG<=t:
            s,q,sure,al=R[ir]; ir+=1
            if off is None or abs(q-s-off)>6: line=s
            off=q-s; tr=al>=(th-low if tr else th) and sure>=need and s-line>=age*10
        news=None
        while ip<len(P) and P[ip][0]<=t: news=P[ip]; ip+=1
        if news: pnow=news
        if not tr or off is None:
            st['z']=None
            if news: show(t,news[1],news[2],'words')
            elif st['pend'] and st['pend'][1]!=st['shown']: show(t,st['pend'][1],st['pend'][2],'words, freed')
            continue
        a,b=t+off,t+off+lead; good=0<=a<N and 0<=b<N and seg[a]==seg[b]; zb=int(lab[b]) if good and lab[b]>=0 else None
        if st['z'] is None: st['z']=int(lab[a]) if 0<=a<N else None
        here,soon=sl(int(lab[a])) if 0<=a<N else None,sl(zb) if zb is not None else None; nxt=O[st['place']+1] if 0<=st['place']+1<len(O) else None
        if zb is not None and zb!=st['z'] and soon is not None:
            if soon==st['shown'] and nxt!=soon and t-st['since']<30: st['z']=zb
            elif soon==nxt or differ=='recording' or pnow and pnow[1]==soon and t-pnow[0]<30: show(t,soon,None,'recording'); st['z']=zb; continue
            elif differ=='product': st['z']=zb
            elif 0<=a-int(wait*10) and lab[a-int(wait*10)]==zb: show(t,soon,None,'recording, off plan'); st['z']=zb; continue
        if news:
            if news[1] is None: show(t,None,None,'blank')
            elif news[1]==st['shown']: st['pend']=None
            elif news[1] in (here,soon): show(t,news[1],news[2],'words')
            else: st['pend']=(t,news[1],news[2])
        p=st['pend']
        if p and t-p[0]>=hold*10: show(t,p[1],p[2],'words, held')
    return (out,info) if D[0] is not None and merge.info else out
merge.info=False
def run(D,k,show=False,tag='lv'):
    J=[d[0] for d in D]; R=[r for r in score([merge(d,**k) for d in D],J,tag) if r['name'].startswith('port')]; print(str(k or 'default')[:60].ljust(60),line(count(R)),flush=True)
    if show:
        for r in R: print('       ',r['song'][:26].ljust(26),line(count([r])),'wrong at',[round(w['t']/1000) for w in r['wrongs']])
    return R
if __name__=='__main__':
    J=[j for j in practice() if j[1] in M and refs(j[1])]
    with Pool(2) as q: D0,D1=[q.starmap(place13,[(j,s) for j in J],chunksize=1) for s in (False,True)]
    pickle.dump((D0,D1),open('r13/live.pkl','wb'))
    for nm,D in (('plan as it is',D0),('slips learned',D1)):
        print('##',nm,len(D),'songs'); R=[r for r in score([d[1] for d in D],J,'lv') if r['name'].startswith('port')]; print('product alone'.ljust(60),line(count(R)))
        for k in (dict(),dict(wait=1.5),dict(wait=4.),dict(differ='product'),dict(differ='recording'),dict(th=.95),dict(th=1.15),dict(age=3),dict(age=10)): run(D,k)
    run(D1,{},True)
