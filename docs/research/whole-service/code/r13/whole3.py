"""as whole2, with the user's communion rule: a late start of the communion song's slides is no mistake. days cfg tag [screen options]"""
import sys,os,collections; sys.path[:0]=['r13','r12']; _A=list(sys.argv); sys.argv=['x']; import one; OP=eval(f"dict({os.environ.get('SOP','')})"); one.P0.update(OP); from whole1 import *
def late(S,F,s1,tl):
    c=next((t for t,x in tl if x=='communion'),None)
    if c is None or s1>=len(S) or not S[s1]['sung'] or S[s1]['sung'][0][0]<c-120: return S,False
    s=S[s1]; q=next((q for q,u in enumerate(F) if u and u[0]==s1 and q/2>=s['sung'][0][0]-1),None); t=q/2 if q is not None else s['sung'][-1][1]
    k=[(max(a,t),b,v) for a,b,v in s['sung'] if b>t]; S=list(S); S[s1]=dict(s,sung=k or s['sung'][-1:]); return S,True
def fig3(a):
    d,cfg=a; T,S,s1,B,N=whole(d,cfg,True); F=flat(S,B); X,c=late(S,F,s1,T[1]); W=json.load(open(f'r12/svc/words/{d}.json')); C=judge(d,X,F,W) if all(s['sung'] for s in X) else judge2(d,X,F,W); o=openings(S,B); k=[i for i,s in enumerate(S) if s['sung']]; o=[v for i,v in zip(k,o) if not(c and i==s1)]; return d,C,o,len(N)
if __name__=='__main__':
    from multiprocessing import Pool
    D=_A[1].split(',')
    with Pool(3) as p: R=p.map(fig3,[(d,_A[2]) for d in D],chunksize=1)
    C=sum((r[1] for r in R),collections.Counter()); n=len(R); o=[x for r in R for x in r[2]]; print(_A[3].ljust(26),f"{n} services: right {C['right']/C['sung']:.1%}, wrong {C['wrong slide']/n:.1f} s, empty {C['empty']/n:.1f} s, under talk {C['lyrics under talk']/n:.1f} s; opening {sum(o)} of {len(o)}")
    if n<9: print('    ',{r[0]:(r[1]['wrong slide'],r[1]['empty'],r[1]['lyrics under talk']) for r in R})
