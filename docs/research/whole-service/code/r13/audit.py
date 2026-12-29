"""Every stretch of 1.5 s or more with a wrong slide up: whose words were heard? 'engine' = the slide up, 'key' = the slide of the answer key"""
import sys; sys.path[:0]=['r13','r12']; from p91b import *; from swalign import sw; from seeker_ears.letters import clean as _cl
def wrongruns(S,F):
    o=[]
    for i,s in enumerate(S):
        cur=None
        for a,b,k in s['sung']:
            same=set(s['same'].get(k,()))|{k}
            for q in range(int(a*2)+1,int(b*2)):
                u=F[q] if q<len(F) else None; w=u is not None and not(u[0]==i and u[1] in same)
                if w and cur and cur[1]==q and cur[2]==u and cur[3]==k: cur[1]=q+1
                elif w: cur=[q,q+1,u,k,i]; o.append(cur)
    return o
def audit(d,cfg='fullv19',o_={}):
    T,S,s1=(songs25 if d[0]=='y' else songs26)(d,cfg)[:3]; A=screen(d,T,S,s1,**o_); F=flat(S,A); H=heard(d); TP=[{k:np.frombuffer(_cl(v or '').replace(' ','').encode('latin1','ignore'),np.uint8) for k,v in s['tx'].items() if v} for s in S]
    def lt(a,b):
        o=[]
        for c in range(int(a),int(b)):
            g=c+2
            if g in H: p=H[g]; e=len(p)-50; o.append(p[max(0,e-50):e])
        return text(np.concatenate(o)) if o else ''
    R=[]
    for q0,q1,u,k,i in wrongruns(S,F):
        L=(q1-q0)/2; h=lt(q0/2-.5,q1/2+1); e=sw(h,TP[u[0]][u[1]]) if u[1] in TP[u[0]] and len(h) else 0; y=sw(h,TP[i][k]) if k in TP[i] and len(h) else 0
        v='too short' if L<1.5 or len(h)<5 else 'engine right, key wrong' if e>=6 and e>=y+4 else 'real mistake' if y>=6 and y>=e+4 else 'not clear'; R.append((d,S[i]['n'][:22],q0/2-(S[i].get('clip') or [0])[0],L,u[1],k,int(e),int(y),v,h[:40]))
    return R
if __name__=='__main__':
    from multiprocessing import Pool
    D=sys.argv[2:]; 
    with Pool(2) as p: X=p.starmap(audit,[(d,sys.argv[1]) for d in D],chunksize=1)
    for d,R in zip(D,X):
        c=collections.Counter(); [c.update({r[8]:r[3]}) for r in R]; print(d,'wrong s',sum(c.values()),dict(c))
    if len(D)==1: [print(*r) for r in X[0] if r[3]>=1.5]
