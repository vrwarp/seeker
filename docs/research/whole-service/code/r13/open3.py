import sys; sys.path[:0]=['r13','r12']; from open2 import *; import open2
def lastup(d,T,S,PL,frac):
    """when the song's last planned slide went up (late enough in the song)"""
    out=T[0]; R={}
    for i,(a,b,n) in enumerate(S):
        o=PL.get(n); 
        if not o: continue
        q=[x for x in out if x[1]==i and x[2] is not None]; 
        for k,x in enumerate(q):
            if x[2]==o[-1] and k>=frac*len(o)-1: R.setdefault(i,[]).append(x[0])
    return R
def run3(d,X,N,Z,T,W,S,set1,PL,frac=.8):
    tl=[(t,str(x)) for t,x in T[1]]; K=sorted(t+2. for t,_ in W); cnt=lambda a,b:bisect.bisect_right(K,b)-bisect.bisect_right(K,a); LU=lastup(d,T,S,PL,frac); ev={}
    for t,x in tl:
        m=re.match(r'song (\d+) (heard|over|left|sung)',x)
        if m: ev.setdefault((int(m[1])-1,m[2]),[]).append(t)
    af=[t for t,x in tl if x=='after-sermon']; R=[]; up_wrong=[]
    for i,(a,b,n) in enumerate(S):
        h=min(ev.get((i,'heard'),[a+40])); s=None; extra=[]
        if i==0: s=0
        elif i==set1: s=af[0] if af else None
        else: o=[t for t in ev.get((i-1,'over'),[])+ev.get((i-1,'left'),[]) if t<h]; s=min(o) if o else None; extra=LU.get(i-1,[])
        on=None; sh=[]; t0=int(min([x for x in [s]+extra[:1] if x is not None],default=h))
        for t in range(t0,int(h)+1):
            free=s is not None and t>=s; q=cnt(t-X-2,t)==0
            if not free: q=any(t>=e+Z for e in extra) and cnt(t-Z-2,t)==0
            if on is None:
                if (i==0 and t<3) or q: on=t
            elif cnt(t-5,t)>=N: sh.append((on,t)); on=None
        if on is not None: sh.append((on,h))
        R.append((a,h,sh))
        if i and sh:
            pb=S[i-1][1]; up_wrong+=[(d,i,round(pb-x)) for x,_ in sh if x<pb]
    return R,up_wrong
def plans(d):
    import contextlib,io
    if d in open3_cache: return open3_cache[d]
    open3_cache[d]=json.load(open('r13/plans-open.json'))[d]; return open3_cache[d]
open3_cache={}
def ev3(days,X,N,Z,show=0,frac=.8):
    lead=[];tot=0;talk=0;down=0;cut=[];miss=[]
    for d in days:
        W=json.load(open(f'r12/svc/words/{d}.json')); S=gaps(d,0); T=pickle.load(open(f'r12/svc/e2e-{d}.pkl','rb')); w=[t for t,_ in W]; R,c=run3(d,X,N,Z,T,W,S,SET1[d],plans(d),frac); cut+=c
        for i,(a,h,sh) in enumerate(R):
            tot+=1; up=[x for x in sh if x[0]<=a-.1 and x[1]>=a-1]
            if up: lead.append(a-up[-1][0])
            else: miss.append((d,i+1,round(a),'heard',round(h),[(int(p),int(q)) for p,q in sh]))
            down+=sum(1 for x in sh if x[1]<a-1); talk+=sum(sum(p<=q<min(z,a) for q in w)/2.5 for p,z in sh)
    lead.sort(); print(f'X {X} blank {N} Z {Z}: up before {len(lead)}/{tot}, lead 10/50/90%: {lead[len(lead)//10]:.1f}/{lead[len(lead)//2]:.0f}/{lead[int(.9*len(lead))]:.0f}, taken down {down}, talk under it {talk:.0f} s, up while the song before still sang {len(cut)} {cut}'); 
    if show: [print('   missed',*m) for m in miss]
if __name__=='__main__':
    if not os.path.exists('r13/plans-open.json'):
        import base; o={}
        for d in SET1:
            o[d]={}
            for p in sorted(glob.glob(D[d]+'/*/song.json')):
                n=p.split('/')[-2]; nn=next((k for k,v in json.load(open('r6/new.json')).items() if os.path.realpath(v['path'])==os.path.realpath(p)),n)
                try: g=base.plans12.song(d,nn,p,'haiku' if nn in base.plans12.P12 or d in('dec','nov') else 'true'); o[d][n]=[int(k) for k in g.order]
                except Exception as e: print(d,n,repr(e)[:80])
        json.dump(o,open('r13/plans-open.json','w'))
    P_=['dec','hum','nov','n09','o26','o19','o05','s28','s21','s13']
    for Z in (6,8,10,14): ev3(P_,5,8,Z)
    ev3(P_,5,8,8,1)
