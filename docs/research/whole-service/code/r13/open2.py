"""P63: opening slide when it goes quiet after the song before (or at the start / after the sermon). Live knowledge only."""
import sys; sys.path.insert(0,'r13'); from open1 import *
import bisect,re
def run(d,X,N,after,out_tl,W,S,set1,end=None):
    """for each song: shows [(t_on,t_off)] before it is heard"""
    tl=out_tl[1]; K=sorted(t+2. for t,_ in W); cnt=lambda a,b:bisect.bisect_right(K,b)-bisect.bisect_right(K,a); ev={}
    for t,x in tl:
        m=re.match(r'song (\d+) (heard|over|left|sung)',str(x))
        if m: ev.setdefault((int(m[1])-1,m[2]),[]).append(t)
    af=[t for t,x in tl if x=='after-sermon']; sv=[t for t,x in tl if x=='sermon']; R=[]
    for i,(a,b,n) in enumerate(S):
        h=min(ev.get((i,'heard'),[a+40])); 
        if i==0: s=0
        elif i==set1: s=af[0] if af else None
        else: o=[t for t in ev.get((i-1,'over'),[])+ev.get((i-1,'left'),[])  if t<h]; s=min(o) if o else None
        if s is None: R.append((a,h,[])); continue
        on=None; sh=[]
        for t in range(int(s)+(0 if i==0 else after),int(h)+1):
            if on is None:
                if (i==0 and t<3) or cnt(t-X-2,t)==0 and t-s>=min(X,t): on=t
            elif cnt(t-5,t)>=N: sh.append((on,t)); on=None
        if on is not None: sh.append((on,h))
        R.append((a,h,sh))
    return R
SETS={}
exec(re.search(r"P=dict\(.*?\)\n",open('r12/svc/s3p.py').read())[0]) if os.path.exists('r12/svc/s3p.py') and re.search(r"P=dict\(.*?\)\n",open('r12/svc/s3p.py').read()) else None
SET1=dict(dec=3,nov=4,hum=4,n09=3,s28=4,o05=3,o19=3,o26=4,s21=4,s13=4,d14=4,n16=4)
def ev(days,X,N,after,show=0):
    lead=[];none=0;late=0;talk=0;false=0;tot=0
    for d in days:
        W=json.load(open(f'r12/svc/words/{d}.json')); S=gaps(d,0); T=pickle.load(open(f'r12/svc/e2e-{d}.pkl','rb')); w=[t for t,_ in W]
        for i,(a,h,sh) in enumerate(run(d,X,N,after,T,W,S,SET1[d])):
            tot+=1; up=[x for x in sh if x[0]<=a-.1 and x[1]>=a-1]; 
            if up: lead.append(a-up[-1][0])
            else: late+=1
            false+=sum(1 for x in sh if x[1]<a-1); u=[(x[0],min(x[1],a)) for x in sh if x[0]<a]; talk+=sum(sum(p<=q<z for q in w)/2.5 for p,z in u)
            if show and not up: print('   missed',d,i+1,S[i][2][:22],'first word',round(a),'heard',round(h),'shown',sh)
    lead.sort(); return f'quiet {X} s, blank at {N} words/5 s, wait {after}: up before first word {len(lead)}/{tot}, lead middle {lead[len(lead)//2]:.0f} s (10-90%: {lead[len(lead)//10]:.1f}-{lead[int(.9*len(lead))]:.0f}), taken down again {false} times, about {talk:.0f} s of talk under it in all'
if __name__=='__main__':
    P_=['dec','hum','nov','n09','o26','o19','o05','s28','s21','s13']
    for X in (3,4,6,8): print(ev(P_,X,8,0))
    for N in (6,10): print(ev(P_,4,N,0))
    print(ev(P_,4,8,0,1))
