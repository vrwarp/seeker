"""P63c: song over also when no words for Q s and the sound floor fell B dB under the song's usual level for some seconds."""
import sys; sys.path[:0]=['r13','r12']; from open3 import *
P_=['dec','hum','nov','n09','o26','o19','o05','s28','s21','s13']+[d for d in os.environ.get('DAYS','').split(',') if d in('d14','n16')]; LV={d:np.load(f'r13/lev-{d}.npy') if os.path.exists(f'r13/lev-{d}.npy') else level(d,f'r12/svc/wav/{d}.wav') for d in P_}
def fire(d,a,till,Q,B,H):
    """first second after a+30 at which the rule says over; level of the song = median since its start (known live)"""
    L=LV[d]; K=FK[d]
    for t in range(int(a)+30,int(till)):
        i=bisect.bisect_right(K,t)-1
        if t-(K[i] if i>=0 else 0)<Q-0: continue
        med=np.median(L[int(a*20):t*20]); f=[np.percentile(L[(t-k)*20-20:(t-k)*20],15) for k in range(H)]
        if max(f)<med-B: return t
FK={d:sorted(t+2. for t,_ in json.load(open(f'r12/svc/words/{d}.json'))) for d in P_}
for Q in (4,6):
    for B in (16,20,24):
        for H in (2,4):
            fa=[];ok=[];n=0
            for d in P_:
                S=gaps(d,0)
                for i,(a,b,nm) in enumerate(S):
                    n+=1; t=fire(d,a,b,Q,B,H)
                    if t: fa.append((d,i+1,round(b-t)))
                    nx=S[i+1][0] if i+1<len(S) else b+60; t=fire(d,a,min(nx,b+60),Q,B,H) if not t else None
                    if t: ok.append(t-b)
            print(f'no words {Q} s, {B} dB down for {H} s: false inside a song {len(fa)} of {n} {fa} | after the song: {len(ok)} of {n}, middle {np.median(ok):.0f} s, 90% {np.percentile(ok,90):.0f} s')
