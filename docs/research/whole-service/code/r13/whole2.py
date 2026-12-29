import sys,os,collections; sys.path[:0]=['r13','r12']; _A=list(sys.argv); sys.argv=['x']; from whole1 import *
if __name__=='__main__':
    from multiprocessing import Pool
    D=_A[1].split(',')
    with Pool(3) as p: R=p.map(fig,[(d,_A[2],True) for d in D],chunksize=1)
    C=sum((r[1] for r in R),collections.Counter()); n=len(R); o=[x for r in R for x in r[2]]; print(_A[3].ljust(26),f"{n} services: right {C['right']/C['sung']:.1%}, wrong {C['wrong slide']/n:.1f} s, empty {C['empty']/n:.1f} s, under talk {C['lyrics under talk']/n:.1f} s; opening {sum(o)} of {len(o)}; jumps {sum(r[4] for r in R)}")
