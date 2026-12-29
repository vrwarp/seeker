"""P28: today's own song so far as one more recording."""
import sys; sys.path.insert(0,'r13'); from speedtest import *; import seeker_ears.earlier as E, seeker_ears.session as SS
Old=E.Earlier; PART=.6; TUNE=None
class Own(Old):
    LOW=None
    def __init__(self,recs,texts): super().__init__(recs,texts); self.st=[]; self.me=None; self.n=0; self.vis=None
    def when(self,now,visit,began,shown,to):
        if visit!=self.vis and began is not None:
            self.vis=visit; tx=self._texts[shown]
            if not self.st or began-self.st[-1][1]>800: self.st.append((tx,float(began)))
            if len(self._chords)>400:
                old=self.me; self.me=E.Recording(self._chords[:],list(self.st)); 
                if old is not None: self.me._right=old._right
                self.me._keys=np.array([10.]+[0.]*11); self.me._key_at=1e12
        a=super().when(now,visit,began,shown,to) if self._recordings else None
        if a is not None or self.me is None: return a
        k=('me',now,visit,shown,to)
        if k!=getattr(self,'_k',None):
            self._k=k; r=self.me.when(now,self._chords,(visit,to),self._texts[shown],self._texts[to]); self._a=r and r[0]
            if self._a is not None and began is not None and PART:
                L=[self.me.starts[i][1]-self.me.starts[i-1][1] for i in self.me._places(self._texts[shown],self._texts[to])]
                if L and self._a-began<PART*min(L): self._a=None
        return self._a if self._a is not None or TUNE is None else self.tune(now,visit,began,shown,to)
    def tune(self,now,visit,began,shown,to):
        k=(now,visit,shown,to)
        if k==getattr(self,'_tk',None): return self._ta
        self._tk=k; self._ta=None
        if began is None or self.me._places(self._texts[shown],self._texts[to]): return None
        if getattr(self,'_tv',None)!=(visit,to): self._tv=(visit,to); self._tf=[]
        end=len(self._chords)*E.HOP_MS; s=self.me.starts; gone=end-began; lately=E.even(self._chords[-int(90_000/E.HOP_MS):])
        if gone<1500 or len(s)<3: return None
        for length in E.LENGTHS_MS:
            rows=int(length/E.HOP_MS)
            if len(lately)<rows: continue
            fits=self.me._alike(lately[-rows:],[0],(.98,1.,1.02))[0]; best=None
            for i in range(1,len(s)):
                b,u=s[i-1][1],s[i][1]
                if u-b<gone-300 or u-b>20000: continue
                m=int((b+gone)/E.HOP_MS); lo=max(0,m-12); part=fits[lo:m+13]
                if len(part) and (best is None or part.max()>best[0]): best=float(part.max()),end+u-(lo+int(part.argmax())+1)*E.HOP_MS
            if best: self._tf.append((now,best[1],best[0]))
        f=[(a,l) for t,a,l in self._tf if t>now-E.LATELY_MS]
        if len(f)<2: return None
        at,like=np.array(f).T; close=np.abs(at-np.median(at))<E.CLOSE_MS
        if close.mean()<E.AGREE or like.mean()<TUNE: return None
        self._ta=float(at[close].mean()); return self._ta
class Dummy(list):
    def __bool__(self): return True
def g3(a):
    global PART,TUNE
    j,w,m=a; PART=.6; TUNE=m or None; speedfix.off(); SS.Earlier=Own; fast._on or fast.on(); fast.cache(j[1]); g=make(j); g.earlier=Dummy([]); return play12(session(j,g),j)
if __name__=='__main__':
    J=list(practice()); C=[float(x) for x in sys.argv[1:]]
    with Pool(3) as q: O=q.map(g3,[(j,[],m) for m in C for j in J],chunksize=1)
    for i,m in enumerate(C):
        R=[r for r in score(O[i*len(J):(i+1)*len(J)],J,f'me{i}') if r['name'].startswith('port')]; print('tune alike',m,line(count(R)),flush=True)
