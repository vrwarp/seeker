import os,sys; S_='/WORK/'; os.environ['EARS']=S_+'r6/ears-fix'
from pkg import *; from final import DATE; import seeker_ears.learned as L, seeker_ears.checks as CK, seeker_ears.timekeeper as TK, seeker_ears.earlier as EA
from seeker_ears.follower import SLIDE_END
class Proof2(CK.Proof):
    def _allowed(self): return super()._allowed() or self.tally.get(self._want,0)>=self.D
class InSong2(CK.InSong):
    def _try(self,at):
        if self._want!=self.shown and not self.open and not self.closed and self.tally.get(self._want,0)>=self.D:
            self._find(); self.shown=self._want; return [TK.Due(at,self.shown,self._why or 'heard')]
        return super()._try(at)
class TK2(TK.Timekeeper):
    front=-1; eff=None
    def _place(self,visits):
        """effective place of the last visit"""
        if self.eff is None: self.eff={}
        for v in visits:
            if v.number in self.eff and self.eff[v.number][0]==v.place: continue
            k=self.chain[v.place]; e=self.front; own=v.place
            if v.place<self.planned:
                c=[q for q in range(self.planned) if self.chain[q]==k]
                last=self.last
                if last is not None and last+1<self.planned and self.chain[last+1]==k: own=last+1
                elif v.place<=e: own=min(c,key=lambda q:(abs(q-(e+1)),-q))
            self.eff[v.number]=(v.place,own); self.last=own
            if own<self.planned: self.front=max(self.front,own)
        return self.eff[visits[-1].number][1] if visits else None
    last=None
    def _note(self,rep):
        vs=super()._note(rep)
        if self.opt.get('P') and vs:
            p=self._place(vs)
            if p!=vs[-1].place and p<self.planned: vs=vs[:-1]+[self._as(vs[-1],p)]
        return vs
    def _as(self,v,p):
        w=TK.Visit(v.number,p,v.words); self._ali=getattr(self,'_ali',{}); return self._ali.setdefault((v.number,p),w)
    def _doubtful(self,visits):
        if self.opt.get('P') and len(visits)>1:
            b,v=visits[-2:]; q=self.eff.get(b.number,(0,b.place))[1]
            return v.place not in (q,q+1,b.place,b.place+1) and len(v.words.keys()-{SLIDE_END})<3
        return super()._doubtful(visits)
    def _weighed(self,now,visit,to,measure,rule,why):
        c=self.opt.get('C'); r=self._rep
        if c and r.slide==self.shown and r.sure>=.9 and r.word<SLIDE_END and self.words.get(self.shown,1)-1-max(r.word,visit.furthest)>=c: return None,''
        return super()._weighed(now,visit,to,measure,rule,why)
    def decide(self,rep,m,h): self._rep=rep; return super().decide(rep,m,h)
def earlier_mode(mode):
    def when(self,now,visit,began,shown,to):
        rec=self._recordings
        if self._visit and self._visit[0]!=visit and began is not None:
            for r in rec: r.judge(began) if self._visit[1]==shown else r.forget()
            self._visit=None
        self._visit=self._visit or (visit,to); asked=(now,visit,shown,to)
        if asked!=self._asked:
            told=[t for t in (r.when(now,self._chords,(visit,to),self._texts[shown],self._texts[to]) for r in rec) if t]; self._asked=asked
            if not told: self._answer=None
            else:
                best=max(told,key=lambda t:t[1])[0]; near=[t[0] for t in told if abs(t[0]-best)<600]
                if mode=='mean': self._answer=float(np.mean(near))
                elif mode=='agree': self._answer=None if len(told)>1 and len(near)<2 else float(np.mean(near))
        return self._answer
    return when
def build(g,opt,sv):
    D_=opt.get('npz','npz'); f=Path(f'{S_}r6/{D_}/{sv}.npz'); L.Trees.__init__.__defaults__=((f if f.exists() else Path(S_+f'r6/{D_}/every.npz')),)
    s=Session(g,0 if 0 in g.texts else None); s.timekeeper.__class__=TK2; s.timekeeper.opt=opt
    if 'S' in opt:
        S,W,D=opt['S']; tally={}; s.proof.__class__=Proof2; s.in_song.__class__=InSong2
        for x in (s.proof,s.in_song): x.tally=tally; x.D=D
        if opt.get('only')=='song': s.proof.D=99
        h0=s.follower.hear
        def hear(t,rows):
            r=h0(t,rows)
            if r is not None:
                ok=r.sure>=S and W<=r.word<SLIDE_END; k=r.slide; n=tally.get(k,0)+1 if ok else 0; tally.clear(); tally[k]=n
            return r
        s.follower.hear=hear
    if 'J' in opt: import dataclasses; s.follower.s=dataclasses.replace(s.follower.s,jump=opt['J'])
    if opt.get('M') in('mean','agree') and s._earlier: s._earlier.when=earlier_mode(opt['M']).__get__(s._earlier); s.timekeeper._earlier=s._earlier.when
    return s
def run7(a):
    (sv,n,p,c,how),bs,opt=a; g=song(sv,n,p,how); bs=sorted(bs,key=lambda b:-DATE[SONGSV[b]])
    if opt.get('M')=='newest': bs=bs[:1]
    g.earlier=[r for b in bs for r in find(Path(f'{S_}r6/lib-al0/{b}'),list(g.texts.values()))]
    s=build(g,opt,sv); s.tempo.measure=tempo(sv,n); return feed(s,n,c)[0]
def refs7(earlier): r=json.load(open(S_+'r6/refs.json')); return {n:[b for b in bs if not b.startswith('hum-') and b in SONGSV and (not earlier or DATE[SONGSV[b]]<DATE[SONGSV[n]])] for n,bs in r.items() if n in SONGSV}
SVC=None
def talk7(a):
    (sv,n,p,c,how),opt,(t0,t1),place=a; global SVC
    if SVC is None: z=np.load(S_+'live/frames-svc-dec20.npz'); SVC=(z['t'],z['p'])
    g=song(sv,n,p,how); s=build(g,opt,sv); s.tempo.measure=lambda now:None; T,P=SVC; out=0; log=[]
    if place:
        k=s._deck_order[min(place,len(s._deck_order)-1)]; s.moved(k)
    i0=int(np.searchsorted(T,t0*1000))
    for i in range(i0,int(np.searchsorted(T,t1*1000))):
        q=s.hear(int(T[i]-t0*1000)+1000,P[i],None) if i>i0 else None
        if q:
            for d in q.due:
                if d.slide is not None: out+=1; log.append((round(d.at/1000+t0),d.slide,d.why))
    return out,log
