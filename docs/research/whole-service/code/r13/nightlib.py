"""P11b: today's product, its library made better after the service. Libraries: as kept (with Sep 13 and 20), voice heard again."""
import sys; sys.path.insert(0,'r13'); import live; from live import *; from map import again,words,quality; from seeker_ears.earlier import find
def build(tag,H):
    for a,h in H.items():
        d=Path(f'{S}r13/lib-{tag}/{a}'); d.mkdir(parents=True,exist_ok=True); sl=words(a)[0]
        np.savez_compressed(d/'0.npz',chords=np.load(f'{S}r13/feat/{a}.npz')['c'],starts=json.dumps([[x,int(t)] for x,t in h]),slides=json.dumps(sl))
def go(a):
    j,tag=a; fast._on or fast.on(); fast.cache(j[1]); g=make(j)
    if tag!='today':
        t=list(g.texts.values()); g.earlier=[r for b in refs(j[1]) for r in find(Path(f'{S}r13/lib-{tag}/{b}'),t)][:3]
    for h in slip.plans(j):
        E=slipb.safe(h)
        if E: slip.apply(g,E); break
    return play12(session(j,g),j),len(g.earlier)
if __name__=='__main__':
    need=sorted({a for a,_ in pairs()}); TR={n:[(t[0],t[1]) for t in M[n]['truth']] for n in need}; Hs={'kept':{n:HEARD[n] for n in need},'true':TR}
    for kind in ('audio','vocals'):
        if all(os.path.exists(f'{S}r13/night/{n}-{kind}.npy') for n in need):
            with Pool(3) as q: Hs[kind]=dict(q.map(again,[(n,kind) for n in need],chunksize=1))
    if 'vocals' in Hs: Hs['best']={n:Hs['vocals'][n] if n[:3] in('s13','s21') else HEARD[n] for n in need}   # heard again only where there was no plan
    pickle.dump(Hs,open('r13/maps.pkl','wb'))
    for k,H in Hs.items(): build(k,H); print('map',k.ljust(7),quality(H,need),'| Sep 13/20 only:',quality(H,[n for n in need if n[:3] in('s13','s21')]))
    J=[j for j in practice() if j[1] in M and refs(j[1])]; T=['today',*Hs]
    with Pool(3) as q: O=q.map(go,[(j,t) for t in T for j in J],chunksize=1)
    PER={}
    for i,t in enumerate(T):
        o=O[i*len(J):(i+1)*len(J)]; R=[r for r in score([x[0] for x in o],J,f'nl{i}') if r['name'].startswith('port')]; print('product, library',t.ljust(8),line(count(R)),'recordings',sum(x[1] for x in o),flush=True); PER[t]={r['song']:line(count([r])) for r in R}
    for n in PER['today']: print('  ',n[:24].ljust(24),' | '.join(PER[t][n] for t in ('today','kept','best','true') if t in PER))
