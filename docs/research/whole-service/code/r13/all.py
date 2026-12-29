import sys; sys.path.insert(0,'r13'); from honest import *; import selfrec as SR, speedfix, seeker_ears.session as SS
class Both(SR.Own):
    """guard also for the library's answers"""
    def when(self,now,visit,began,shown,to):
        a=super().when(now,visit,began,shown,to)
        if a is None or began is None: return a
        L=[(r.starts[i][1]-r.starts[i-1][1])/getattr(r,'pace',1.) for r in self._recordings for i in r._places(self._texts[shown],self._texts[to])]
        return None if L and a-began<SR.PART*min(L) else a
def g4(a):
    j,w,m=a; SR.PART=.6; SS.Earlier={'':SR.Old,'own':SR.Own,'both':Both}[m.get('own','')]; (speedfix.on if m.get('speed') else speedfix.off)(); fast._on or fast.on(); fast.cache(j[1]); g=make(j)
    if m.get('turn'): fix(g,[rd(d) for d in w])
    t=list(g.texts.values()); r=[x for d in (w if m.get('lib') else []) for x in find(Path(d),t)][:3]; g.earlier=SR.Dummy(r) if m.get('own') else r; return play12(session(j,g),j)
STEPS=[('today, no library',{}),('today\'s song',dict(own='own')),('library',dict(lib=1)),('library + today',dict(lib=1,own='own')),('library + today, speed fix',dict(lib=1,own='own',speed=1)),('  + guard on library',dict(lib=1,own='both',speed=1)),('  + turned block',dict(lib=1,own='both',speed=1,turn=1))]
def table(J,W,steps,tag):
    with Pool(3) as q: O=q.map(g4,[(j,W[j[1]],m) for _,m in steps for j in J],chunksize=1)
    X=[]
    for i,(n,_) in enumerate(steps):
        R=[r for r in score(O[i*len(J):(i+1)*len(J)],J,f'{tag}{i}') if r['name'].startswith('port')]; X.append(R); print(n.ljust(30),line(count(R)),flush=True)
    P=[[(x['t'],x['slide']) for x in (json.load(open(j[2])).get('operator') or [])] for j in J]; print('operator'.ljust(30),line(count([r for r in score(P,J,tag+'o') if r['name'].startswith('port')]))); pickle.dump((J,O),open(f'r13/all-{tag}.pkl','wb')); return X
if __name__=='__main__':
    dy=lambda n:M[n]['day'] if n in M else D2.get(n[:3],'1220')
    if sys.argv[1]=='practice': J=list(practice()); W={j[1]:libs(j[1],dy(j[1])) for j in J}; table(J,W,[STEPS[int(k)] for k in sys.argv[2]],'pr')
    else:
        J=[j for j in plans12.jobs('haiku') if j[0] in('d14','n16')]; W={j[1]:libs(j[1],D2[j[0]]) for j in J}; X=table(J,W,[STEPS[0],STEPS[1],STEPS[2],STEPS[6]],'hb'); [print('  ',a['song'][:26].ljust(26),' | '.join(line(count([x])) for x in (a,b,c,d))) for a,b,c,d in zip(*X)]
