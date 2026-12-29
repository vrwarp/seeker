import sys; sys.path.insert(0,'r13'); from honest import *
def change(n,key,speed,noise):
    d=libs(n,'9999')[0]; o=Path(f'{S}r13/lib-ver/{key}-{speed}-{noise}/{n}'); o.mkdir(parents=True,exist_ok=True); z=np.load(d+'/0.npz'); c=z['chords'].astype(np.float32); st=json.loads(str(z['starts']))
    c=np.concatenate([np.roll(c[:,:12],key,1),np.roll(c[:,12:],key,1)],1); T=int(len(c)/speed); x=np.arange(T)*speed; i=np.minimum(x.astype(int),len(c)-1); c=c[i]
    if noise: r=np.random.default_rng(1); s=c.std(0).mean()*noise; k=np.ones(20)/20; c=c+np.stack([np.convolve(r.normal(0,s*4.4,T),k,'same') for _ in range(24)],1).astype(np.float32)
    np.savez_compressed(o/'0.npz',chords=c,starts=json.dumps([[a,int(t/speed)] for a,t in st]),slides=str(z['slides'])); return str(o)
if __name__=='__main__':
    J=[j for j in practice() if libs(j[1],'9999')][:12]; C=[(None,)]+[(0,1.,0),(4,1.,0),(4,1.05,0),(4,1.1,0),(4,.9,0),(4,1.2,0),(4,1.,1.)]
    with Pool(3) as q: O=q.map(go,[(j,[] if c[0] is None else [change(j[1],*c)],0) for c in C for j in J],chunksize=1)
    for i,c in enumerate(C):
        o=O[i*len(J):(i+1)*len(J)]; print(('no recording' if c[0] is None else f'key +{c[0]}, speed x{c[1]}, chords disturbed {c[2]}').ljust(48),line(count([r for r in score([x[0] for x in o],J,f've{i}') if r['name'].startswith('port')])),flush=True)
