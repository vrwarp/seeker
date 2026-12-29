import sys; sys.path.insert(0,'r13'); from gain25 import *; import seeker_ears.earlier as E
O_=E.Earlier.when; MODE='now'
def mid(self,now,visit,began,shown,to):
    if MODE!='mid': return O_(self,now,visit,began,shown,to)
    if self._visit and self._visit[0]!=visit and began is not None:
        for r in self._recordings: r.judge(began) if self._visit[1]==shown else r.forget()
        self._visit=None
    self._visit=self._visit or (visit,to); k=(now,visit,shown,to)
    if k!=self._asked:
        t=[x for x in (r.when(now,self._chords,(visit,to),self._texts[shown],self._texts[to]) for r in self._recordings) if x]; self._asked=k; self._answer=(float(np.median([x[0] for x in t])) if len(t)>2 else max(t,key=lambda x:x[1])[0]) if t else None
    return self._answer
E.Earlier.when=mid
def agreed(g,least=3,share=.6,near=150):
    if len(g)<least: return None
    g=np.array(g); n=(abs(g[:,None]-g)<=near).sum(1); i=int(n.argmax()); return float(g[abs(g-g[i])<=near].mean()) if n[i]>=least and n[i]>=share*len(g) else None
class Steady(Both):
    def length(self,shown,to):
        R=list(self._recordings)+([self.me] if self.me else []); k=(shown,to,len(self.st))
        if k!=getattr(self,'_lk',None): self._lk=k; self._lv=agreed([(r.starts[i][1]-r.starts[i-1][1])/getattr(r,'pace',1.) for r in R for i in r._places(self._texts[shown],self._texts[to])])
        return self._lv
    def when(self,now,visit,began,shown,to):
        a=super().when(now,visit,began,shown,to)
        if MODE in('now','mid') or began is None: return a
        L=self.length(shown,to)
        if L is None: return a
        b=began+L
        if MODE=='len': return b
        return b if a is not None and abs(a-b)>300 else (b if a is None and MODE=='fill' else a)
def gs(a):
    global MODE
    j,w,m=a; MODE=m; SR.PART=.6; SS.Earlier=Steady; speedfix.on(); fast._on or fast.on(); fast.cache(j[1]); g=make(j); fix(g,[rd(d) for d in w]); t=list(g.texts.values()); g.earlier=SR.Dummy([x for d in w for x in find(Path(d),t)]); return play12(session(j,g),j)
if __name__=='__main__':
    J=[j for j in plans12.jobs('haiku') if j[0] in('d14','n16')] if held else list(practice())
    for f in glob.glob(Y+'songs/*/*.npz'):
        d=f'{Y}one/{os.path.basename(os.path.dirname(f))}-{os.path.basename(f)[:-4]}'; os.makedirs(d,exist_ok=True)
        if not os.path.lexists(d+'/0.npz'): os.symlink(f,d+'/0.npz')
    def every(j):
        t=list(make(j).texts.values()); return j[1],[d for d in sorted(glob.glob(Y+'one/*'),reverse=True) if os.path.exists(d+'/0.npz') and find(Path(d),t)]
    L=dict(map(every,J)); W={j[1]:(libs(j[1],dy(j[1]))+L[j[1]])[:8] for j in J}; J=[j for j in J if len(W[j[1]])>=int(sys.argv[2] if len(sys.argv)>2 else 1)]; print(len(J),'songs; recordings each',sorted(len(W[j[1]]) for j in J))
    C=[('newest 3, most alike','now',3),('up to 8, most alike','now',8),('up to 8, middle answer','mid',8),('agreed length only','len',8),('corrected by it','check',8),('corrected, and filled','fill',8)]
    with Pool(3) as q: O=q.map(gs,[(j,W[j[1]][:k],m) for _,m,k in C for j in J],chunksize=1)
    X=[]
    for i,c in enumerate(C): R=[r for r in score(O[i*len(J):(i+1)*len(J)],J,f'st{i}') if r['name'].startswith('port')]; X.append(R); print(c[0].ljust(24),line(count(R)),flush=True)
    for r in zip(*X): print('  ',r[0]['song'][:22].ljust(22),len(W[r[0]['song']]),' | '.join(line(count([x])).replace(' of ','/') for x in r))
