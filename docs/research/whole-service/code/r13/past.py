"""Where earlier Sundays never went the way the sheet goes, timing does not lead."""
import difflib, seeker_ears.session as SES, seeker_ears.timekeeper as TKM; from seeker_ears.letters import clean
O=dict(on=False,M=3,TO=0); LOG=[]; _i=SES.Session.__init__
sim=lambda a,b:a==b or difflib.SequenceMatcher(None,a,b,autojunk=False).ratio()>.85
def init(self,song,shown=None):
    _i(self,song,shown); T={k:clean(v).replace(' ','') for k,v in song.texts.items()}; W={}
    for r in (getattr(self._earlier,'_recordings',None) or []) if self._earlier else []:
        q=[clean(x[0]).replace(' ','') for x in r.starts]
        for a,b in zip(q,q[1:]): W.setdefault(a,[]).append(b)
    V=set(); o=[self._same.get(k,k) for k in self._deck_order]
    AF={}
    for a,b,c in zip(o,o[1:],o[2:]): AF.setdefault((a,b),set()).add(c)
    for a,b in set(zip(o,o[1:])):
        if a==b or a not in T or b not in T: continue
        N=[y for x,ys in W.items() if sim(x,T[a]) for y in ys]
        if len(N)>=O['M'] and not any(sim(y,T[b]) for y in N) and not (O.get('G',1) and any(sim(y,T[c]) for y in N for c in AF.get((a,b),()) if c in T)): V.add((a,b))
    self.timekeeper._never=V
SES.Session.__init__=init
_e=TKM.Timekeeper._estimate; _w=TKM.Timekeeper._weighed
def est(self,now,visit,to,measure):
    if O['on'] and (self.shown,to) in getattr(self,'_never',()):
        if not LOG or LOG[-1][:2]!=(self.shown,to): LOG.append((self.shown,to,now))
        return None,''
    return _e(self,now,visit,to,measure)
def wei(self,now,visit,to,measure,rule,why): return (None,'') if O['on'] and (self.shown,to) in getattr(self,'_never',()) else _w(self,now,visit,to,measure,rule,why)
TKM.Timekeeper._estimate=est; TKM.Timekeeper._weighed=wei
_s=TKM.Timekeeper._show; _d=TKM.Timekeeper.decide
def plainly(self,k,heard):
    R=O.get('R',0); return heard.get(k,0)>=min(R,max(4,int(.6*O['len'].get(k,99)))) and heard.get(k,0)>=heard.get(self.shown,0)
def show(self,at,slide,why):
    if O['on'] and O.get('R') and why=='waited' and (self.shown,slide) in getattr(self,'_never',()) and not plainly(self,slide,self._hd):
        self._held=(self.shown,slide); return
    _s(self,at,slide,why)
def dec(self,report,measure,heard):
    self._hd=heard; h=getattr(self,'_held',None)
    if h:
        if h[0]!=self.shown: self._held=None
        elif self._waiting is None and plainly(self,h[1],heard): self._waiting=(h[1],report.now-self.s.hold); self._held=None
    return _d(self,report,measure,heard)
TKM.Timekeeper._show=show; TKM.Timekeeper.decide=dec
_i2=SES.Session.__init__
def init2(self,song,shown=None): _i2(self,song,shown); O['len']={k:len(clean(v).replace(' ','')) for k,v in song.texts.items()}
SES.Session.__init__=init2
# P106: the change is not on record: any earlier pass of the slide tells how far we are in it
import seeker_ears.earlier as EA
_p=EA.Recording._places
def places(self,shown,to):
    r=_p(self,shown,to)
    if r or not O.get('ANY'): return r
    k=(shown,None)
    if k not in self._pairs: s=self.starts; self._pairs[k]=[i for i in range(1,len(s)) if EA.alike(s[i-1][0],shown) and not EA.alike(s[i][0],shown)]
    if self._pairs[k]: ANYLOG.append((shown[:12],to[:12]))
    return self._pairs[k]
ANYLOG=[]; EA.Recording._places=places
_wh=EA.Earlier.when; FL=[False]
def places2(self,shown,to):
    r=_p(self,shown,to); return r if r or not (O.get('ANY') and FL[0]) else places(self,shown,to)
EA.Recording._places=places2
def when2(self,now,visit,began,shown,to):
    FL[0]=bool(O.get('ANY')) and not any(_p(r,self._texts[shown],self._texts[to]) for r in self._recordings)
    try: return _wh(self,now,visit,began,shown,to)
    finally: FL[0]=False
EA.Earlier.when=when2
