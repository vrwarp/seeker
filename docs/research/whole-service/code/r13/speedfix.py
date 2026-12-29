"""P22: Recording that learns how fast today is against the old Sunday."""
import numpy as np, seeker_ears.earlier as E
from seeker_ears.earlier import *; from seeker_ears.chords import even,HOP_MS
WIDE=np.round(np.arange(.80,1.2501,.02),2); LEAD=1.03; NEAR=(.96,.98,1.,1.02,1.04); O=E.Recording; MODE='full'; WAIT=3
class Fast(O):
    def __init__(self,chords,starts):
        super().__init__(chords,starts); longest=int(12000/HOP_MS*1.32)+1; self._size=1<<int(np.ceil(np.log2(len(chords)+longest))); self._spectrum=np.fft.rfft(even(chords.astype(np.float32)),self._size,axis=0); self._pace=np.zeros(len(WIDE)); self.pace=1.; self.looks=0
    def learn(self,some):
        self.looks+=1
        k=[int(self._keys.argmax())]; self._pace+=[max(self._alike(some,k,(s,))[0].max(),0) for s in WIDE]; i=int(self._pace.argmax()); one=self._pace[int(np.argmin(abs(WIDE-1)))]
        if 0<i<len(WIDE)-1:
            a,b,c=self._pace[i-1:i+2]; d=a-2*b+c; p=WIDE[i]+(.02*.5*(a-c)/d if d<0 else 0)
        else: p=WIDE[i]
        if self.looks<WAIT: return
        self.pace=float(p) if abs(p-1)<=.03 or self._pace[i]>=LEAD*one else 1.
    def when(self,now,chords,about,shown,to):
        end=len(chords)*HOP_MS; lately=even(chords[-int(90_000/HOP_MS):])
        if end-self._key_at>=KEY_EVERY_MS and end>7000:
            self._key_at=end; some=lately[-int(12000/HOP_MS):]; self._keys+=self._alike(some,list(range(12)),(.97,1.,1.03) if self.pace==1. else (self.pace,)).max(1); self.learn(some)
        if about!=self._about: self._about,self._found=about,[]
        places=self._places(shown,to)
        if not places or end<=7000: return None
        for length in LENGTHS_MS:
            rows=int(length/HOP_MS)
            if len(lately)<rows: continue
            fits=self._alike(lately[-rows:],[int(self._keys.argmax())],tuple(self.pace*s for s in NEAR) if MODE=='full' else SPEEDS)[0]; best=None
            for i in places:
                begin,until=self.starts[i-1][1],self.starts[i][1]; part=fits[int(begin/HOP_MS):int((until+400)/HOP_MS)]
                if len(part) and (best is None or part.max()>best[0]): there=(int(begin/HOP_MS)+int(part.argmax())+1)*HOP_MS; best=float(part.max()),end+(until-there)/self.pace
            if best and best[0]>=.1: self._found.append((now,best[1],best[0]))
        found=[(at,like) for told,at,like in self._found if told>now-LATELY_MS]
        if len(found)<2: return None
        at,like=np.array(found).T; close=np.abs(at-np.median(at))<CLOSE_MS
        if close.mean()<AGREE or like.mean()<LIKE: return None
        self._said=float(at[close].mean()); return (self._said,float(like.mean())) if self._believed else None
def on(): E.Recording=Fast
def off(): E.Recording=O
