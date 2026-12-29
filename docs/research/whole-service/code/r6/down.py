"""C: where in the bar do slides begin? Truth onsets against live downbeats (peaks as known at T-1.6 s, extrapolated)."""
from h import *
def peaks(a,thr):
    a=a.astype(np.float32); i=np.where((a[1:-1]>a[:-2])&(a[1:-1]>=a[2:])&(a[1:-1]>thr))[0]+1; o=[]
    for k in sorted(i,key=lambda k:-a[k]):
        if all(abs(k-j)>6 for j in o): o.append(k)
    return np.array(sorted(o))*.02
def grid(beat,down,known=None):
    """bar length and the phase of its first beat, seconds from the end of the window"""
    n=len(beat)*.02; b=peaks(beat,0); d=peaks(down,-.5)
    if len(b)<6: return None
    ib=np.diff(b); bt=np.median(ib); ib=ib[(ib>.6*bt)&(ib<1.4*bt)]; bt=ib.mean()
    # line fit of beats: number them
    k=np.round((b-b[-1])/bt); 
    for _ in range(3): A=np.polyfit(k,b,1); bt=A[0]; k=np.round((b-A[1])/bt)
    off=A[1]; dn=np.round((d-off)/bt).astype(int); v=np.bincount(dn%4,minlength=4) if len(dn) else np.zeros(4)
    return bt,off+int(v.argmax())*bt-n,v.max()/max(1,v.sum())
def go(a):
    sv,n,p=a; f=f'{S_}r6/snd/bt-small0-20-{n}.npz'
    if not os.path.exists(f): return []
    z=np.load(f); ts=z['t']; q=load(p)['sung']; past=[]; out=[]; seen=set()
    for i in range(1,len(q)):
        x,y=q[i-1],q[i]
        if y['slide'] is None: continue
        T=y['startMs']/1000; j=int(np.searchsorted(ts,(T-1.0)*1000))-1
        if j<0: continue
        g=grid(z['beat'][j],z['down'][j]); rep=(x['slide'],y['slide']) in seen; seen.add((x['slide'],y['slide']))
        if g is None: past.append(None); continue
        bt,ph,sure=g; bar=4*bt; rel=((T-ts[j]/1000-ph)/bar)%1
        got=[r for r in past if r is not None]
        out.append(dict(n=n,sv=sv,rep=rep,pause=T-x['endMs']/1000,bar=bar,sure=sure,rel=rel,err=None if len(got)<3 else min((abs((rel-r+.5)%1-.5)*bar) for r in got[-1:]),
          med=None if len(got)<3 else abs((rel-np.angle(np.mean(np.exp(2j*np.pi*np.array(got))))/2/np.pi+.5)%1-.5)*bar)); past.append(rel)
    return out
if __name__=='__main__':
    with Pool(5) as z: R=sum(z.map(go,songs()),[])
    by={}
    for r in R: by.setdefault(r['n'],[]).append(r)
    for n,g in by.items():
        rel=np.array([r['rel'] for r in g]); con=abs(np.mean(np.exp(2j*np.pi*rel))); h=np.histogram(rel,8,(0,1))[0]
        print(f"{n[:30]:30} n {len(g):3} bar {np.median([r['bar'] for r in g]):4.2f} s  downbeat agreement {np.mean([r['sure'] for r in g]):.2f}  same place in the bar {con:.2f}  eighths {h}  within .35 s of the usual place {np.mean([r['med']<.35 for r in g if r['med'] is not None])*100:3.0f}% (chance {70/np.median([r['bar'] for r in g]):.0f}%)")
    g=[r for r in R if r['med'] is not None]; print('all',np.mean([r['med']<.35 for r in g]))
