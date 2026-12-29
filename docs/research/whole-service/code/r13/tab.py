"""slide table for whole 2025 services with the FINAL screen, and the operator. tab.py days cfg:V4:V5[:CW],...  (first slide of a song is as the engine heard it; opening slides are scored apart)"""
import sys,os; DAYS=os.environ['TD'].split(','); CF=os.environ['TC'].split(','); sys.argv=['x','fullqv26']; sys.path[:0]=['r13','r12']; src=open('r13/oper25.py').read(); exec(src[:src.index("\nif __name__=='__main__'")])
def goW(a):
    d,c=a; c,v4,v5=c.split(':'); os.environ['V4']=v4; os.environ['V5']=v5; import one as O1; O1.P0.update(SB=int(os.environ.get("SBO","0"))); import whole1 as W; day='20'+d[1:]; T,S,s1,B,_=W.whole(d,c,v4!='-'); r=[]
    for i,s in enumerate(S):
        g=glob.glob(f"{Y}songs/{day}/{s['n'][0]}-*.npz")
        if not g: continue
        z=np.load(g[0]); off=int(z['offset']); L=len(z['letters'])*20; nm=os.path.basename(g[0])[:-4]; q=f'{Y}gd/{day}/{nm}/song.json'
        if not os.path.exists(q): mk(z,q,L,nm)
        j=[];p=None
        for x,u in enumerate(B):
            if u and u[0]==i and u[1] is not None:
                if u[1]!=p: e=[t for t,i_,k_,*_ in T[0] if i_==i and k_==u[1] and x/2-.5<t<=x/2]; j.append((round(((e[-1] if e else x/2)-off)*1000),u[1])); p=u[1]
        j=[(t,k) for t,k in j if -5000<=t<=L+5000]; r.append((f'{d}-{nm}',dict(date=day,path=q),j,g[0]))
    return d,c,r
def kinds(R):
    K=collections.Counter()
    for r in R:
        m=ME[r['song']]; s=json.load(open(m['path'])); S=s['sung']; tx={x['index']:x['text'] for x in s['slides']}; let=None
        for w in r['wrongs']:
            t,k=w['t'],w['slide']; a=[x for x in S if x['startMs']<=t+1500]; nk=plans12.norm(tx.get(k,'') or '')
            if k==0 or not nk: K['blank before the first slide' if not a or t<=0 else 'blank']+=1; continue
            if let is None: let=np.load(f"{Y}songs/{m['date']}/{os.path.basename(os.path.dirname(m['path']))}.npz")['letters'].astype(np.float32)
            h=''.join(c_ for c_,_ in times(let,max(0,t-500),min(len(let)*20,t+max(w.get('exposedMs') or 0,4000)+2500))); q=nk.replace(' ',''); K['key gap: its words were sung then' if longest_run_(h,q)>=min(9,int(.5*len(q))) else 'real mistake']+=1
            if longest_run_(h,q)<min(9,int(.5*len(q))): e_=(w.get('exposedMs') or 0)/1000; K['real, seconds']+=round(e_,1); K['real under 1.5 s']+=e_<1.5; K['real over 4 s']+=e_>4
    return dict(K)
if __name__=='__main__':
    from multiprocessing import Pool
    for c in CF:
        with Pool(2) as p: R=p.map(goW,[(d,c) for d in DAYS],chunksize=1)
        N=[];A=[];O=[];ON=[]
        for d,_,r in R:
            day='20'+d[1:]; cap=os.path.exists(f'{Y}cap/{VD[day]}.json')
            for n,m,j,npz in r:
                ME[n]=m; N.append(n); A.append(j)
                if c==CF[0]: add(m['path'],npz,glob.glob(f"{Y}e2e/{d}/{os.path.basename(npz)[0]}-*/song.json")[0])
                if cap and c==CF[0]: z=np.load(npz); O.append(oper(day,m['path'],int(z['offset']),len(z['letters'])*20)[0]); ON.append(n)
        sys.modules['linecost'].CACHE.clear(); R2=score2(N,A,'tb'+c.replace(':','')); print(c.ljust(16),len(N),'songs',line(count(R2)),kinds(R2),flush=True)
        if len(ON or [])<len(N) and c==CF[0]: K=set(ON); print('  (same songs as the operator)',len(ON),line(count([r for r in R2 if r['song'] in K])))
        if c==CF[0] and ON: R3=score2(ON,O,'tbop'); print('operator'.ljust(16),len(ON),'songs',line(count(R3)),kinds(R3),flush=True)
