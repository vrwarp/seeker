import sys; sys.path[:0]=['r13','r12']; from p93 import *;  from seeker_ears.letters import clean as _cl; from seeker_ears.listener import SYMBOLS as SY; import difflib
WHY=collections.Counter()
def lens():
    """(day, slide text, seconds until the next slide) for the first three slides of every imported song, and of practice songs"""
    f='r13/lens2.pkl'
    if os.path.exists(f): return pickle.load(open(f,'rb'))
    R=[]; LK=json.load(open('r13/LOCKED.json')); LK=set()
    for yr in ('y24','y25'):
        for p in sorted(glob.glob(os.path.expanduser(f'~/.cache/seeker-trials/{yr}/songs/*/*.npz'))):
            st=json.loads(str(np.load(p)['starts'])); day=p.split('/')[-2]
            for (a,x),(b,y) in zip(st[:3],st[1:4]): R.append((day,nrm(a),nrm(b),(y-x)/1000))
    for d,q in DAY.items():
        for s in songs26(d,'fullv14')[1]:
            for (a,_,k),(b,_,l) in zip(s['sung'][:3],s['sung'][1:4]): R.append(('2026'+q,nrm(s['tx'].get(k) or ''),nrm(s['tx'].get(l) or ''),b-a))
    pickle.dump(R,open(f,'wb')); return R
def chunk(H,c,t):
    g=min(t,c+2)
    if g not in H: return []
    p=H[g]; e=len(p)-50*(g-c-1); r=p[max(0,e-50):e].argmax(1); return [(SY[a],c+i*.02) for i,(a,b) in enumerate(zip(r,np.r_[-1,r[:-1]])) if a!=b and SY[a] and SY[a]!=' ']
def second(Z,B,R,M=7,LEAD=.9,HOLD=5,AG=1.2,MIN=2.5,any_=False):
    d,T,S,A,W,H,TP=Z; day='20'+d[1:] if d[0]=='y' else '2026'+DAY[d]; B=list(B); N=[]; done=set(); st={}; q=0
    while q<len(B):
        u=B[q]
        if not u or u[0]!='open' or u[1] in done: q+=1; continue
        i=u[1]; P=S[i]['plan']; tx=S[i]['tx']
        if len(P)<2 or not (tx.get(P[0]) or '').strip(): done.add(i); q+=1; continue
        a,b=P[0],P[1]; ta,tb=nrm(tx.get(a) or ''),nrm(tx.get(b) or '')
        if a==b or al(ta,tb): done.add(i); q+=1; WHY['same words']+=1; continue
        D=sorted((x[0]!=day and (any_ or x[0]<day) and x[0],x[3]) for x in R if x[0]!=day and (any_ or x[0]<day) and al(x[1],ta) and al(x[2],tb)); 
        D=[v for _,v in D][-3:]
        if not D: done.add(i); q+=1; WHY['no recording']+=1; continue
        L=float(np.median(D)); t0=q; f=_cl(tx[a]).replace(' ',''); est=[]; go=None
        # follow the opening slide while it, or the song's first slide, is up
        while q<len(B) and B[q] and (B[q]==('open',i) or B[q]==(i,a)):
            t=q/2
            if q%2==0:
                h=[x for c in range(max(int(t0/2),int(t)-10),int(t)) for x in chunk(H,c,int(t))]; m=[x for x in difflib.SequenceMatcher(None,f,''.join(c for c,_ in h),autojunk=False).get_matching_blocks() if x.size>=3]
                g=sum(x.size for x in m)
                if g>=M and sw(B_(''.join(c for c,_ in h)) if False else ''.join(c for c,_ in h),TP[i][a])>=M:
                    x=max(m,key=lambda x:x.size); beg=h[x.b][1]-x.a/len(f)*L; est.append(beg)
                    if len(est)>=2 and abs(est[-1]-est[-2])<=AG: go=est[-1]+L-LEAD
            if go is not None and t>=max(go,t0/2): break
            q+=1
        done.add(i)
        WHY['not placed, engine first' if go is None else 'placed, engine first' if q>=len(B) or not B[q] or B[q] not in(('open',i),(i,a)) else 'used']+=1
        if go is None or q>=len(B) or not B[q] or B[q] not in(('open',i),(i,a)): continue
        N.append((q/2,i,a,b,round(L,1),len(D))); e=q+int(HOLD*2)
        while q<len(B) and q<e and (not B[q] or B[q] in(('open',i),(i,a))): B[q]=(i,b); q+=1
    return B,N
