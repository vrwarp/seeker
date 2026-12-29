import sys,glob,json,pickle,os,wave,numpy as np; G='/SEEKER/golden-data/'; sys.path[:0]=['r12/svc']
from lt import services
D=services(); D['s21']=glob.glob(G+'*purity*')[0]; D['s13']=glob.glob(G+'unexpected*')[0]
def level(d,p):
    f=f'r13/lev-{d}.npy'
    if not os.path.exists(f):
        w=wave.open(p); x=np.frombuffer(w.readframes(w.getnframes()),'<i2').astype(np.float32)/32768; n=len(x)//800; e=np.sqrt((x[:n*800].reshape(n,800)**2).mean(1))+1e-6; np.save(f,20*np.log10(e))
    return np.load(f)  # dB each 50 ms
def gaps(d,sets):
    S=[]
    for p in sorted(glob.glob(D[d]+'/*/song.json')):
        s=json.load(open(p)); c=json.load(open(os.path.dirname(p)+'/clip.json'))['clip'][0]; q=[x for x in s['sung'] if x['slide'] is not None]
        if q: S.append(((c+q[0]['startMs'])/1000,(c+q[-1]['lastWordMs'])/1000,p.split('/')[-2]))
    return S
if __name__=='__main__':
    for d in ('dec','hum','nov','n09'):
        L=level(d,f'r12/svc/wav/{d}.wav'); W=json.load(open(f'r12/svc/words/{d}.json')); S=gaps(d,0); song=np.median(np.concatenate([L[int(a*20):int(b*20)] for a,b,_ in S]))
        for i,(a,b,n) in enumerate(S):
            e=S[i-1][1] if i else 0
            if a-e>400: e=a-90
            r=[]
            for t in range(int(max(e,a-60)),int(a)+1,3): r.append(f'{sum(t<=x<t+3 for x,_ in W)}/{round(np.percentile(L[t*20:t*20+60],15)-song)}')
            print(d,n[8:26].ljust(18),f'gap {a-e:.0f}s (words/floor per 3 s):',' '.join(r))
