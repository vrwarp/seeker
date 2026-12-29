"""The follower's inner loop in C: same numbers, much faster. import fast; fast.on()"""
import ctypes,numpy as np,os
_l=ctypes.CDLL('/WORK/r12/adv.so')
D=lambda a:a.ctypes.data_as(ctypes.c_void_p)
_on=False
def on():
    global _on; _on=True
    import seeker_ears.follower as F
    def adv(self,on,gap,before,off,rows,frame):
        s=self.s; c=self.__dict__.get('_c')
        if c is None:
            i=lambda a:np.ascontiguousarray(a,np.int32); c=self._c=(i(self.symbols),i(self.word_at),i(self.place_of),i(self.last),i(self.next_place),self._same.astype(np.uint8),self._first.astype(np.uint8),i(self._skip_from),i(self._skip_to),i(self._second_word))
        sy,wa,po,la,nx,sa,fi,sf,st,sw=c; p=np.array([s.sharpness,s.floor,s.quiet,s.other_letter,s.off_letter,s.stay,s.skip_letter,s.skip_word,s.late_entry,s.to_off,s.back,s.leak],float)
        rows=np.ascontiguousarray(rows,np.float64); T=len(rows); on,gap,before=on.copy(),gap.copy(),before.copy(); o=np.array([off],float); tc,tw=np.zeros(T,np.int32),np.zeros(T,np.int32)
        if not T: return on,gap,before,off
        ho=np.ascontiguousarray(self._holds,float); us=np.ascontiguousarray(self._usual,float)
        _l.advance(len(on),len(before),rows.shape[1],T,F.BLANK,F.INDEX[' '] if ' ' in F.INDEX else F.SPACE,D(p),D(sy),D(wa),D(po),D(la),D(nx),D(sa),D(fi),len(sf),D(sf),D(st),len(sw),D(sw),D(ho),D(us),int(self._place),F.SLIDE_END,D(rows),D(on),D(gap),D(before),D(o),D(tc),D(tw))
        for i in range(T): self._trail[frame+i]=(int(tc[i]),int(tw[i]))
        return on,gap,before,float(o[0])
    F.Follower._old=F.Follower._advance; F.Follower._advance=adv
import pickle,hashlib
class Cache:
    d=None; new=0; f=None
def cache(song):
    """Answers of the earlier recordings, kept between runs: they depend on the sound alone."""
    import seeker_ears.earlier as E
    Cache.f=f'/WORK/r12/cache/{song}.pkl'; Cache.d=pickle.load(open(Cache.f,'rb')) if os.path.exists(Cache.f) else {}; Cache.new=0
    if not hasattr(E.Recording,'_old'):
        E.Recording._old=E.Recording._alike
        def al(self,now,keys,speeds):
            k=hashlib.md5(now.tobytes()+repr((len(self.starts),self._length,self.starts[0][1],keys,speeds)).encode()).digest()
            if k not in Cache.d: Cache.d[k]=self._old(now,keys,speeds); Cache.new+=1
            return Cache.d[k]
        E.Recording._alike=al
def save():
    if Cache.new: t=f'{Cache.f}.{os.getpid()}'; pickle.dump(Cache.d,open(t,'wb'),4); os.replace(t,Cache.f)
