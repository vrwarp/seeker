"""The final version, everything at once, and all its figures. final.py days(comma) [tag]"""
import sys,os,json,pickle,glob,collections; sys.path[:0]=['r13','r12']; _A=list(sys.argv); sys.argv=['x']; from p93 import *; from audit import wrongruns; import subprocess
YB=os.path.expanduser('~/.cache/seeker-trials/'); CFG=os.environ.get('CFGF','fullqv21'); FO=dict(own=False,P=6,L=3,S0=1,strict=(14,10)); W26={'dec','hum','nov','n09','o26','o19','o05','s28'}
def whole(d,cfg=CFG,jump=True):
    get=(lambda q:songs25(q,cfg)) if d[0]=='y' else (lambda q:songs26(q,cfg)); Z=prepare(d,get,past_songs()); T,S,A=Z[1],Z[2],Z[3]
    V4=os.environ.get('V4','1')=='1'; B,N=follow(Z,again=(5,3,5) if V4 else None,**({**FO,'S0':.5,'MIN':1,'P':7,'L':4,'U':6,'strict':(14,7)} if V4 and os.environ.get('V5','1')=='1' else FO)) if jump else (A,[])
    if jump and V4:
        from start2 import second,lens
        B,m=second(Z,B,lens()); N=N+m
    return T,S,(songs25 if d[0]=='y' else songs26)(d,cfg)[2],B,N
def fig(a):
    d,cfg,jump=a; T,S,s1,B,N=whole(d,cfg,jump); F=flat(S,B); W=json.load(open(f'r12/svc/words/{d}.json')); C=judge(d,S,F,W) if all(s['sung'] for s in S) else judge2(d,S,F,W); return d,C,openings(S,B),[(q/2,u) for q,u in enumerate(F) if q==0 or u!=F[q-1]],len(N)
if __name__=='__main__':
    from multiprocessing import Pool
    D=_A[1].split(','); 
    with Pool(3) as p:
        for nm,c,j in (('last night v10','frozen',False),('v21','fullv21',False),('final',os.environ.get('CFGF','fullqv21'),True)):
            E=[d for d in D if os.path.exists(f"r13/e2e2{'5' if d[0]=='y' else '6'}-{d}-{c}.pkl")]
            if len(E)<len(D): print(nm,'only',len(E),'of',len(D)); continue
            R=p.map(fig,[(d,c,j) for d in D],chunksize=1); C=sum((r[1] for r in R),collections.Counter()); n=len(R); o=[x for r in R for x in r[2]]; print(nm.ljust(16),f"{n} services: right {C['right']/C['sung']:.1%}, a service: wrong {C['wrong slide']/n:.1f} s, empty {C['empty']/n:.1f} s, under talk {C['lyrics under talk']/n:.1f} s; opening slide in time {sum(o)} of {len(o)}; jumps {sum(r[4] for r in R)}",flush=True); pickle.dump(R,open(f"r13/final-{nm.split()[0]}-{_A[2] if len(_A)>2 else 'x'}.pkl",'wb'))
