import sys; sys.path[:0]=['r13','r12']; from one import *; al=lambda a,b:a==b or base.plans12.alike(a,b)
def places(P,sg,tx):
    """the sheet place of each sung slide, with as few jumps as possible"""
    n=len(P); INF=1e9; C=[[INF]*(n+1) for _ in sg]; B=[[None]*(n+1) for _ in sg]
    for x,k in enumerate(sg):
        for p in range(n+1):
            if p<n and not al(tx[P[p]],tx[k]): continue
            base_=1.5 if p==n else 0
            if x==0: C[x][p]=base_+(0 if p in(0,n) else 1); continue
            b=min(((C[x-1][q]+(0 if (p==q+1 and q<n) else 1+(.01*abs(p-q-1) if p>q else .02)),q) for q in range(n+1)),key=lambda v:v[0]); C[x][p]=b[0]+base_; B[x][p]=b[1]
    p=min(range(n+1),key=lambda p:C[-1][p]); o=[p]
    for x in range(len(sg)-1,0,-1): p=B[x][p]; o.append(p)
    return o[::-1]
def cases(days,get):
    R=[]
    for d in days:
        T,S,s1=get(d)[:3]; F=flat(S,screen(d,T,S,s1))
        for i,s in enumerate(S):
            sg=s['sung']
            if len(sg)<4: continue
            tx={k:nrm(v or '') for k,v in s['tx'].items()}; pl=places(s['plan'],[k for _,_,k in sg],tx); n=len(s['plan'])
            for x in range(len(sg)):
                t0,t1,b=sg[x]; w=sum(.5 for q in range(int((t0+1)*2),int((t1-.5)*2)) if not(q<len(F) and F[q] and F[q][0]==i and al(tx.get(F[q][1],''),tx[b])))
                step='on the sheet' if x==0 or (pl[x]==pl[x-1]+1 and pl[x-1]<n) else 'not on the sheet at all' if pl[x]==n else 'same slide once more' if al(tx[sg[x-1][2]],tx[b]) else 'goes back (repeat)' if pl[x]<=pl[x-1] and pl[x-1]<n else 'skips forward'
                R.append(dict(d=d,n=s['n'],i=i,x=x,t=t0,dur=t1-t0,step=step,wrong=w,shown=F[min(len(F)-1,int(t0*2)+2)],a=sg[x-1][2] if x else None,b=b,fr=pl[x-1] if x else None,to=pl[x]))
    return R
if __name__=='__main__':
    for nm,days,get in (('PRACTICE',('dec','hum','nov','n09','o26','o19','o05','s28'),lambda d:songs26(d,'fullv14')),('2025 (key has gaps)',('y250629','y250706','y250803','y251102','y251109','y251228','y250105','y251005','y250608'),lambda d:songs25(d,'fullv19'))):
        R=cases(days,get); C=collections.defaultdict(lambda:[0,0,0])
        # wrong seconds until back on the sheet count for the departure: also the slide after it
        last='on the sheet'
        for r in R:
            if r['x']==0: last='on the sheet'
            k=r['step'] if r['step']!='on the sheet' else ('just after a departure' if last!='on the sheet' else 'on the sheet'); last=r['step']; c=C[k]; c[0]+=1; c[1]+=r['wrong']; c[2]+=r['wrong']>=1.5
        print(nm,'wrong seconds in all',sum(c[1] for c in C.values())); [print('  ',k.ljust(26),c[0],'slides, wrong',c[1],'s, slides wrong for 1.5 s or more',c[2]) for k,c in sorted(C.items(),key=lambda v:-v[1][1])]
        if nm=='PRACTICE': [print('     ',r['d'],r['n'][8:26],round(r['t']),r['step'],f"{r['a']}->{r['b']} place {r['fr']}->{r['to']} lasts {r['dur']:.0f}s wrong {r['wrong']:.0f}s shown {r['shown']}") for r in sorted(R,key=lambda r:-r['wrong']) if r['step']!='on the sheet'][:22]
