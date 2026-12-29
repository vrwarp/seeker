"""P38: this autumn's songs with the 2025 recordings that have arrived so far. Three libraries: none, 2025 only, 2026 past + 2025."""
import sys; sys.path.insert(0,'r13'); from all import *
Y=os.path.expanduser('~/.cache/seeker-trials/y25/'); held=sys.argv[1]=='heldback'; dy=lambda n:M[n]['day'] if n in M else D2.get(n[:3],'1220')
def lib25(j):
    """found the way the product does it: by the words"""
    t=list(make(j).texts.values()); o=[]
    for f in sorted(glob.glob(Y+'songs/*/*.npz'),key=lambda f:f.split('/')[-2],reverse=True):
        if len(o)==3: break
        d=f'{Y}one/{os.path.basename(os.path.dirname(f))}-{os.path.basename(f)[:-4]}'
        if not os.path.exists(d+'/0.npz'): continue
        if find(Path(d),t): o.append(d)
    return j[1],o
if __name__=='__main__':
    J=[j for j in plans12.jobs('haiku') if j[0] in('d14','n16')] if held else list(practice())
    for f in glob.glob(Y+'songs/*/*.npz'):
        d=f'{Y}one/{os.path.basename(os.path.dirname(f))}-{os.path.basename(f)[:-4]}'; os.makedirs(d,exist_ok=True)
        if not os.path.lexists(d+'/0.npz'): os.symlink(f,d+'/0.npz')
    with Pool(3) as q: L=dict(q.map(lib25,J,chunksize=1))
    J=[j for j in J if L[j[1]]]; W={j[1]:libs(j[1],dy(j[1])) for j in J}; ALL=STEPS[6][1]; C=[('today, no library',{},lambda n:[]),('today\'s song',STEPS[1][1],lambda n:[]),('+ 2025',ALL,lambda n:L[n]),('+ 2026 past',ALL,lambda n:W[n]),('+ both',ALL,lambda n:(W[n]+L[n])[:3])]
    print(len(J),'songs with a 2025 recording;',sum(not w for w in W.values()),'of them had none in 2026')
    with Pool(3) as q: O=q.map(g4,[(j,c[2](j[1]),c[1]) for c in C for j in J],chunksize=1)
    X=[]
    for i,c in enumerate(C): R=[r for r in score(O[i*len(J):(i+1)*len(J)],J,f'g25{i}') if r['name'].startswith('port')]; X.append(R); print(c[0].ljust(20),line(count(R)),flush=True)
    P=[[(x['t'],x['slide']) for x in (json.load(open(j[2])).get('operator') or [])] for j in J]; print('operator'.ljust(20),line(count([r for r in score(P,J,'g25o') if r['name'].startswith('port')])))
    for a,b,c,d,e in zip(*X): print('  ',a['song'][:24].ljust(24),' | '.join(line(count([x])) for x in (a,b,c,d,e)),[x.split('/')[-1][:8] for x in L[a['song']]])
