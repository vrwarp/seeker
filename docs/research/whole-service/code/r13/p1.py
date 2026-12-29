"""P1: which sound to look for in the earlier recording. Next start predicted 1.5 s before it, the slide known, as the product asks."""
import os,pickle,itertools,sys,collections; import numpy as np; from difflib import SequenceMatcher as SM; from multiprocessing import Pool
S='/WORK/'; sys.path.insert(0,S+'r12/ears')
from seeker_ears.chords import even
from seeker_ears.letters import INDEX,BLANK
M=pickle.load(open(S+'r13/meta.pkl','rb'))
like=lambda a,b:a==b or SM(None,a,b,autojunk=False).ratio()>.7
def pairs():
    f=S+'r13/pairs.pkl'
    if os.path.exists(f): return pickle.load(open(f,'rb'))
    o=[]
    for a,b in itertools.permutations(M,2):
        if M[a]['day']>=M[b]['day']: continue
        A={t[0] for t in M[a]['truth']}; B={t[0] for t in M[b]['truth']}
        if sum(any(like(x,y) for y in A) for x in B)>=.6*len(B): o.append((a,b))
    pickle.dump(o,open(f,'wb')); return o
CL=['aeiouy','ptkbdgqjc','fsvzhx','mn','lrw']
def unit(x): return x/np.maximum(np.linalg.norm(x,axis=1,keepdims=True),1e-6)
def sm(x,k):
    c=np.cumsum(np.concatenate([np.zeros((k,x.shape[1]),np.float32),x]),0); return (c[k:]-c[:-k])/k
def feats(n):
    z=np.load(S+f'r13/feat/{n}.npz'); c=even(z['c'].astype(np.float32)); l=z['l'].astype(np.float32); out={}
    co=np.stack([sum(l[:,INDEX[x]] for x in g) for g in CL]+[np.maximum(0,1-sum(l[:,i] for i in INDEX.values() if i!=4))*.3],1)
    al=np.delete(l,[BLANK],1)
    return c,unit(sm(np.log1p(5*co),6)),unit(sm(np.log1p(5*al),6))
def diag(Q,w):
    """mean similarity of the last w frames ending at (t,a), same speed"""
    D=np.zeros((Q.shape[0]+1,Q.shape[1]+1),np.float32)
    for t in range(Q.shape[0]): D[t+1,1:]=D[t,:-1]+Q[t]
    R=np.full(Q.shape,-9,np.float32); R[w-1:,w-1:]=(D[w:,w:]-D[:-w,:-w])/w; return R
def mats(a,b):
    ca,pa,la=feats(a); cb,pb,lb=feats(b); best=None
    for k in range(12):
        n=np.concatenate([(np.arange(12)-k)%12,12+(np.arange(12)-k)%12]); v=diag(cb[::4][:,n]@ca[::4].T,60).max(1)[60:].mean(); 
        if best is None or v>best[0]: best=(v,n)
    return dict(chords=cb[:,best[1]]@ca.T,coarse=pb@pa.T,letters=lb@la.T)
MIX={'chords':(1,0,0),'coarse':(0,1,0),'letters':(0,0,1),'ch+co .25':(1,.25,0),'ch+co .5':(1,.5,0),'ch+co 1':(1,1,0),'ch+le .25':(1,0,.25),'ch+le .5':(1,0,.5),'ch+le 1':(1,0,1)}
def f(ab):
    a,b=ab; Q=mats(a,b); A=M[a]['truth']; B=M[b]['truth']; R=[]
    for w in (120,240):
        for nm,(x,y,z) in MIX.items():
            F=diag(x*Q['chords']+y*Q['coarse']+z*Q['letters'],w)
            for i in range(1,len(B)):
                t=int((B[i][1]-1500)/50); P=[k for k in range(1,len(A)) if like(A[k-1][0],B[i-1][0]) and like(A[k][0],B[i][0])]
                if not P or t<w or t>=len(F): continue
                best=None
                for k in P:
                    lo,hi=int(A[k-1][1]/50),int((A[k][1]+400)/50); seg=F[t,lo:hi]
                    if len(seg) and (best is None or seg.max()>best[0]): best=(seg.max(),lo+seg.argmax(),k)
                if best is None: continue
                said=(A[best[2]][1]-best[1]*50)-1500; free=F[t].argmax(); nk=[k for k in P if abs((A[k][1]-free*50)-1500)<1000]
                R.append((nm,w,b,i,said,bool(nk)))
    return ab,R
if __name__=='__main__':
    P=pairs(); print(len(P),'pairs',len({b for _,b in P}),'songs')
    with Pool(3) as q: O=q.map(f,P,chunksize=1)
    pickle.dump(O,open(S+'r13/p1.pkl','wb')); c=collections.defaultdict(list)
    for _,R in O:
        for nm,w,b,i,s,fr in R: c[w,nm].append((abs(s),fr))
    print('window mix          n  within .3s .5s 1s | place found with no knowledge of the slide')
    for (w,nm),v in c.items(): e=np.array([x for x,_ in v]); print(w/20,nm.ljust(11),len(e),*[f'{100*(e<k).mean():5.1f}' for k in (300,500,1000)],'|',f'{100*np.mean([y for _,y in v]):.1f}')
