import sys; sys.path.insert(0,'r13'); from version import *; import speedfix
def g2(a):
    j,w,new=a; (speedfix.on if new else speedfix.off)(); r=go((j,w,0)); return r
if __name__=='__main__':
    J=[j for j in practice() if libs(j[1],'9999')][:12:2]; C=[(1.,0),(1.,1),(1.1,0),(1.1,1),(.9,1),(1.18,1)]
    with Pool(3) as q: O=q.map(g2,[(j,[change(j[1],4,s,0)],n) for s,n in C for j in J],chunksize=1)
    for i,c in enumerate(C):
        o=O[i*len(J):(i+1)*len(J)]; print(f'speed x{c[0]} '+('fixed' if c[1] else 'shipped').ljust(10),line(count([r for r in score([x[0] for x in o],J,f'sp{i}') if r['name'].startswith('port')])),flush=True)
