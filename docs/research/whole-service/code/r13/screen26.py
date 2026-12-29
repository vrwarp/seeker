import sys; sys.path[:0]=['r13','r12']; from where import *
DAYS=tuple(os.environ.get('DAYS','dec,hum,nov,n09,o26,o19,o05,s28').split(','))
def one(d,f):
    T,sh,W=seeker(d,f); S,a,o=lanes(d,T,sh); return judge(d,S,a,W),judge(d,S,o,W),runs(d,a,S,W)
if __name__=='__main__':
    OP=None
    for c in sys.argv[1:]:
        fs=[(d,f'r12/svc/e2e-{d}.pkl' if c=='night' else f'r13/e2e26-{d}-{c}.pkl') for d in DAYS]; fs=[x for x in fs if os.path.exists(x[1])]; A=collections.Counter(); B=collections.Counter(); X=[]
        for d,f in fs: a,b,x=one(d,f); A+=a; B+=b; X+=x
        k=collections.Counter()
        for x in X: k[x[3]]+=x[5]
        n=len(fs); show=lambda nm,C: print(nm.ljust(12),n,'services',f"right {C['right']/C['sung']:.1%} | per service: empty {C['empty']/n:.0f} s, wrong slide {C['wrong slide']/n:.0f} s, lyrics under talk {C['lyrics under talk']/n:.0f} s"); show(c,A); print('      ',{q:round(v/n,1) for q,v in k.most_common()}); OP=(B,show)
    OP[1]('operator',OP[0])
