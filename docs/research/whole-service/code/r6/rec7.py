from next8 import *; import collections
class Rec(L.Learned):
    def when(self,h):
        f=self._signals(h); b=h.began; S=[s for _,s in self.truth]; me=[s for s in S if abs(s-b)<2500]
        if me:
            nx=[s for s in S if s>max(b+1000,min(me,key=lambda q:abs(q-b)))]
            if nx: T=min(nx); self.rec.append((h.now,T,np.stack([f[k] for k in self._trees.signals],1).astype(np.float32),h.rule)); return float(T+100),1.
        return super().when(h)
def record7(a):
    sv,n,p,c,how=a; g=song(sv,n,p,how); g.earlier=[]; s=N7.build(g,{},sv); s.tempo.measure=tempo(sv,n)
    l=s.timekeeper._learned_timing; l.__class__=Rec; l.rec=[]; l.truth=[(z['slide'],z['startMs']) for z in load(p)['sung'] if z['slide'] is not None]
    feed(s,n,c); return l.rec
if __name__=='__main__':
    P={n:(sv,p) for sv,n,p in songs()}; old=pickle.load(open('r6/ds.pkl','rb')); A=[(d[0],d[1],P[d[1]][1],d[2],'true') for d in old]+[(sv,n,p,'mlk0','true') for sv,n,p in songs() if sv in('o05','s28')]
    assert not {a[0] for a in A}&set(FRESH); print(len(A),collections.Counter(a[0] for a in A))
    with Pool(6) as q: R=q.map(record7,A,chunksize=1)
    pickle.dump([(a[0],a[1],a[3],r) for a,r in zip(A,R)],open('r6/ds7.pkl','wb'))
    print('moments',sum(map(len,R)),'were',sum(len(d[3]) for d in old),'songs with none',[a[1] for a,r in zip(A,R) if not r])
