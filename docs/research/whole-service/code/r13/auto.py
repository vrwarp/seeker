"""P17b: product with a library made wholly by itself from whole old services."""
import sys; sys.path.insert(0,'r13'); from imp import *; from seeker_ears.chords import Chords; import wave
F=[f for f in pickle.load(open('r13/impfit.pkl','rb')) if f[3]>=.6 and f[4]>=.5]; dd=lambda d:int(d)//100*30+int(d)%100
def mk(f):
    b,svc,part,*_,k=f; t0=(int(part.split('-')[1])-1); a=max(0,k[0][1]//1000-8); e=k[-1][1]//1000+15; ch=Chords()
    with wave.open(f'{S}r12/svc/wav/{svc}.wav') as w: w.setpos((t0+a)*16000); x=np.frombuffer(w.readframes((e-a)*16000),'<i2').astype(np.float32)/32768
    for t in range(1,len(x)//16000+1): ch.hear(t*1000,x[(t-1)*16000:t*16000])
    d=Path(f'{S}r13/lib-auto/{b}/{svc}'); d.mkdir(parents=True,exist_ok=True); np.savez_compressed(d/'0.npz',chords=ch.rows,starts=json.dumps([[x,int(ms-a*1000)] for x,ms in k]),slides=json.dumps(need(b)[0]))
def one(a):
    j,L=a; fast._on or fast.on(); fast.cache(j[1]); g=make(j); t=list(g.texts.values()); g.earlier=[r for d in L for r in find(Path(d),t)][:3]; return play12(session(j,g),j),len(g.earlier)
if __name__=='__main__':
    with Pool(3) as q: q.map(mk,F,chunksize=1)
    J=[j for j in practice() if j[1] in {f[0] for f in F}]; W={}
    for j in J: W[j[1]]=dict(none=[],marked=[f'{S}r13/lib-any/{a}' for a in others(j[1])[:3]],auto=[f'{S}r13/lib-auto/{j[1]}/{s}' for s in sorted([f[1] for f in F if f[0]==j[1]],key=lambda s:abs(dd(DAY[s])-dd(M[j[1]]['day'])))])
    C=('none','marked','auto')
    with Pool(3) as q: O=q.map(one,[(j,W[j[1]][c]) for c in C for j in J],chunksize=1)
    P={}
    for i,c in enumerate(C):
        o=O[i*len(J):(i+1)*len(J)]; R=[r for r in score([y[0] for y in o],J,f'au{i}') if r['name'].startswith('port')]; P[c]={r['song']:line(count([r])) for r in R}; print(c.ljust(8),line(count(R)),'recordings',sum(y[1] for y in o),flush=True)
        if c!='none': print('   only the 16 songs',line(count([r for r in R if W[r['song']]['marked']])))
    for n in P['none']: print('  ',n[:26].ljust(26),' | '.join(P[c][n] for c in C))
