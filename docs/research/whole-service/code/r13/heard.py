"""When each slide began in every song, as Seeker's own after-song reading has it (no answer key). Order: the plan where there is one."""
import sys; sys.path.insert(0,'r13'); import scr; from scr import *; from seeker_ears.afterwards import align,Keeper,SequenceMatcher
M=pickle.load(open('r13/meta.pkl','rb')); PL={j[1]:j for j in practice()}
class NC: rows=np.zeros((0,24),np.float32)
def f(n):
    if n in PL: j=PL[n]; g=make(j); tx,order=g.texts,list(g.order); p=j[2]; z=np.load(f'{S_}live/frames-mlk0-{n}.npz'); L=list(zip(map(int,z['t']),z['p']))
    else:
        pat={'s13':'*21_1-11*','s21':'*21_12*','s28':'*21_23*','o05':'*22_1-14*','o19':'*22_15*','o26':'*22_34*','n09':'*slow-to*'}.get(n[:3]); q=glob.glob(f"/SEEKER/golden-data/{pat or '*'}/{n[4:] if pat else n}/song.json"); p=q[0]; s=json.load(open(p)); tx={t['index']:t['text'] for t in s['slides']}; order=[t['slide'] for t in s['sung'] if t['slide'] is not None]
        if n[:3] in('s13','s21'):
            c0=json.load(open(os.path.dirname(p)+'/clip.json'))['clip'][0]; L=[]
            for g_ in glob.glob(f'{S_}r12/svc/let/{n[:3]}-*.npz'):
                z=np.load(g_); L+=[(int(t-c0),r) for t,r in zip(z['t'],z['p']) if 1000<=t-c0<=M[n]['T']*50+1000]
            L.sort(key=lambda a:a[0])
        else: z=np.load(f'{S_}live/frames-mlk0-{n}.npz'); L=list(zip(map(int,z['t']),z['p']))
    k=Keeper(Path('/tmp'),tx,order,NC())
    for t,r in L: k.hear(t,r)
    k._take(*k._last,k._last[0]//20); sc=np.concatenate(k._rows).astype(np.float32); T=clean
    return n,[(k._slides[i],ms) for i,ms in align(sc,k._slides,k._order)]
if __name__=='__main__':
    with Pool(3) as q: H=dict(q.map(f,list(M),chunksize=1))
    pickle.dump(H,open('r13/heard.pkl','wb')); e=[]
    for n,h in H.items(): e+=[min((abs(at-t[1]) for t in M[n]['truth'] if t[0]==x),default=9e9) for x,at in h]
    e=np.array(e); print(len(e),'slides heard of',sum(len(m['truth']) for m in M.values()),'; start within .3 s',round((e<300).mean(),3),'1 s',round((e<1000).mean(),3))
