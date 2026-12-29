"""The real package: keep, settle, find, follow. argv: true|haiku"""
import sys; from h import *; import time
from scipy.signal import resample_poly; from seeker_ears.afterwards import Keeper,settle; from seeker_ears.earlier import find,Recording; from seeker_ears.letters import clean as cl
LIB=Path(S_+'r6/lib')
def snd(n):
    f=f'{S_}r6/snd/{n}-16k.npy'
    if not os.path.exists(f): x=np.load(f'{S_}r6/snd/{n}.npy').astype(np.float32).mean(1)/32768; np.save(f,resample_poly(x,160,441).astype(np.float32))
    return np.load(f,mmap_mode='r')
def feed(s,n,c,keep=None,real_tempo=False):
    z=np.load(f'{S_}live/frames-{c}-{n}.npz'); x=snd(n); out=[]; last=0; took=[]
    if not real_tempo: s.tempo.hear=lambda sound:None
    for t,r in zip(z['t'],z['p']):
        t=int(t); a,b=last*16,t*16; q0=time.perf_counter(); q=s.hear(t,r,np.array(x[a:b])); took.append(time.perf_counter()-q0); last=t
        if keep: keep.hear(t,r)
        if q: out+=[(d.at,d.slide) for d in q.due]
    return out,took
def keep(a):
    sv,n,p=a; d=LIB/n
    if d.exists() and list(d.glob('*.npz')): return n
    g=song(sv,n,p,'true'); s=session(sv,n,p,'true'); k=Keeper(d,g.texts,g.order,s.chords); feed(s,n,'mlk0',k); f=k.save(); return n,bool(settle(f))
def follow(a):
    (sv,n,p,c,how),bs=a; g=song(sv,n,p,how); g.earlier=[r for b in bs for r in find(LIB/b,list(g.texts.values()))]; s=Session(g,0 if 0 in g.texts else None); s.tempo.measure=tempo(sv,n); o,t=feed(s,n,c); return o,(np.mean(t),np.max(t),len(g.earlier))
if __name__=='__main__':
    how=sys.argv[1]; refs=json.load(open('r6/refs.json')); refs={n:[b for b in bs if not b.startswith('hum-')] for n,bs in refs.items()}
    with Pool(6) as q: print(q.map(keep,[a for a in songs()],chunksize=1)[:40])
    if len(sys.argv)>2 and sys.argv[2]=='lib': sys.exit()
    J=[j for j in jobs(how) if refs.get(j[1])]; 
    with Pool(6) as q: O=q.map(follow,[(j,refs[j[1]]) for j in J],chunksize=1); O0=q.map(follow,[(j,[]) for j in J],chunksize=1)
    R={'new':{(j[3],j[1]):o[0] for j,o in zip(J,O)},'without':{(j[3],j[1]):o[0] for j,o in zip(J,O0)}}; rows=[r for r in score(R,'pkg'+how) if refs.get(r['song'])]; table(rows); T=np.array([o[1] for o in O]); print('step ms mean',1000*T[:,0].mean(),'worst',1000*T[:,1].max(),'recordings',T[:,2]); T=np.array([o[1] for o in O0]); print('without: ms',1000*T[:,0].mean(),1000*T[:,1].max())
