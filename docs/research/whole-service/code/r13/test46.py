"""P46: 2025 services as fresh test songs, forward only."""
import sys; sys.path.insert(0,'r13'); from steady import *
ME={n:m for n,m in json.load(open('r13/meta46.json')).items() if os.path.exists(f'{S_}live/frames-mlk0-{n}.npz')}
def song46(n):
    m=ME[n]; s=json.load(open(m['path'])); tx={x['index']:x['text'] for x in s['slides'] if x['index']}; g=SS.Song(tx,list(m['plan']),{}); g.sections=[x for k,x in enumerate(m['sections']) if x<len(m['plan']) and (k+1==len(m['sections']) or m['sections'][k+1]!=x)]; return g
def lib(n,most=3,later=False):
    t=[x for x in song46(n).texts.values()]; o=[]
    for d in sorted(glob.glob(Y+'one/*'),reverse=True):
        if len(o)<most and os.path.basename(d)[:8]!=ME[n]['date'] and (later or os.path.basename(d)[:8]<ME[n]['date']) and os.path.exists(d+'/0.npz') and find(Path(d),t): o.append(d)
    return o
def run46(a):
    n,w,m=a; j=('y',n,None,'mlk0','haiku'); SR.PART=.6; SS.Earlier={'':SR.Old,'both':Both}[m.get('own','')]; (speedfix.on if m.get('speed') else speedfix.off)(); fast._on or fast.on(); fast.cache(n); g=song46(n)
    if m.get('turn') and w: fix(g,[rd(d) for d in w])
    t=list(g.texts.values()); r=[x for d in (w if m.get('lib') else []) for x in find(Path(d),t)][:3]; g.earlier=SR.Dummy(r) if m.get('own') else r
    L_=sys.modules['seeker_ears.learned']; L_.Trees.__init__.__defaults__=(Path(S_+'r6/npz/every.npz'),); s=SS.Session(g,None); s.tempo.measure=tempo('y',n); o=play12(s,j); fast.save(); return o
def score46(outs,N,tag):
    R=[]
    for day in sorted({ME[n]['date'] for n in N}):
        f=f'{S_}r6/tmp-{tag}-{day}'; json.dump({'port@mlk0':{n[4:]:[dict(t=0,slide=0)]+[dict(t=a,slide=b) for a,b in o if b is not None] for n,o in zip(N,outs) if ME[n]['date']==day}},open(f+'.json','w')); subprocess.run([NODE,'--experimental-strip-types','--no-warnings',S_+'r6/rows46.mts',f+'.json',f+'.out'],env={**os.environ,'SVC':day,'NOV':'1'},cwd=S_,check=True); R+=[{**r,'song':next(n for n in N if ME[n]['date']==day and n[4:]==r['song'])} for r in json.load(open(f+'.out')) if r['name'].startswith('port')]
    MC,LC=sys.modules['measurecost'],sys.modules['linecost']
    for n in N:
        LC.PATH[n]=ME[n]['path']
        if n not in MC.BAR: q=[b for _,b in pickle.load(open(f'{S_}r6/snd/tempo-{n}.pkl','rb')) if b]; MC.BAR[n]=float(np.median(q)) if q else 3000.
    mark(R); return R      # no word times here: 'late by a line' and 'cut off' cannot be told from late and early
if __name__=='__main__':
    for f in glob.glob(Y+'songs/*/*.npz'):
        d=f'{Y}one/{os.path.basename(os.path.dirname(f))}-{os.path.basename(f)[:-4]}'; os.makedirs(d,exist_ok=True)
        if not os.path.lexists(d+'/0.npz'): os.symlink(f,d+'/0.npz')
    N=sorted(ME); W={n:lib(n) for n in N}; F={n:lib(n,later=True) for n in N}; assert all(ME[n]['date'] not in os.path.basename(d) for n in N for d in W[n]+F[n]); print(len(N),'songs,',sum(bool(w) for w in W.values()),'with a past Sunday'); C=[('Seeker today, no library',{}),('+ today\'s song',STEPS[1][1]|dict(own='both')),('everything, past only',STEPS[6][1]),('everything, past + future',STEPS[6][1]|dict(future=1))]
    with Pool(3) as q: O=q.map(run46,[(n,(F if m.get('future') else W)[n],m) for _,m in C for n in N],chunksize=1)
    X=[]
    for i,c in enumerate(C): R=score46(O[i*len(N):(i+1)*len(N)],N,f'y{i}'); X.append(R); print(c[0].ljust(26),line(count(R)),flush=True)
    for r in zip(*X): n=r[0]['song']; print('  ',n[:30].ljust(30),len(W[n]),len(F[n]),f"fit {ME[n]['fit']} plan {ME[n]['like']}",' | '.join(line(count([x])).replace(' of ','/') for x in r))
