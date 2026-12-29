"""P71: how soon does what is heard point to the right slide, in moments where Seeker was on a wrong one?"""
import sys; sys.path[:0]=['r13','r12']; from screen26 import *; from seeker_ears.letters import longest_run,packed,clean as _cl
from multiprocessing import Pool
def heard(d):
    R={}
    for f in glob.glob(f'r12/svc/let/{d}-*.npz'):
        z=np.load(f); 
        for t,p in zip(z['t'],z['p']): R[int(t)//1000]=p
    return R
import seeker_ears.listener as Q; AB=Q.SYMBOLS
def text(p):
    b=p.argmax(1); return ''.join(AB[q] for q,r in zip(b,np.r_[-1,b[:-1]]) if q!=r and AB[q] and AB[q]!=' ')
def work(d):
    T,sh,W=seeker(d,f'r13/e2e26-{d}-fullv12.pkl'); S,L,o=lanes(d,T,sh); H=heard(d); out=[]
    for si,s in enumerate(S):
        tx={k:packed(_cl(v)) for k,v in s['tx'].items() if v and _cl(v)}
        for x,(a,b,k) in enumerate(s['sung']):
            for t in range(int(a)+1,int(b)+1):
                if t not in H or t*2>=len(L): continue
                y=text(H[t]); r={q:longest_run(y,v) for q,v in tx.items()}; u=L[t*2]; good=bool(u and ok(S,s,u,k)); al=set(s['same'].get(k,[]))|{k}; mine=max([r.get(q,0) for q in al]); 
                R=sorted(((v,q) for q,v in r.items()),reverse=True); out.append((d,si,x,t-a,good,al,u,R[:6],mine))
    return out
if __name__=='__main__':
    with Pool(3) as q: X=[y for z in q.map(work,DAYS) for y in z]
    pickle.dump(X,open('r13/slow.pkl','wb')); print(len(X),'seconds while a slide is sung; Seeker wrong in',sum(not x[4] for x in X))
