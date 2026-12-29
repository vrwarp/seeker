"""B: every signal about when the next slide's first word comes, as features of 'it comes at T' for T on a 0.1 s grid; a small learned model gives each T its chance."""
from h import *; from seeker_ears.timekeeper import Timekeeper, SLIDE_END, AHEAD_MS; from down import grid
import bisect
TAU=np.arange(-500,9500,100.); MATCH=None; BT={}
BARS={}
def loadbars(which='opus'):
    g=json.load(open(f'{S_}r6/bars/out-{which}.json'))
    for i,(sv,n,p) in enumerate(songs()):
        if str(i) not in g: continue
        same={}; 
        for x in load(p)['slides']: same.setdefault(clean(x['text']),x['index'])
        tx={x['index']:same[clean(x['text'])] for x in load(p)['slides']}
        q=[z['slide'] for z in load(p)['sung'] if z['slide'] is not None]; seen=[]; 
        for a,b in zip(q,q[1:]):
            if (a,b) not in seen: seen.append((a,b))
        BARS[n]={(tx[a],tx[b]):v for (a,b),v in zip(seen,g[str(i)])}
    y=[n for n in BARS if '0-57-14-yes' in n]
    if y: BARS['1-00-31-yes-i-will']=BARS[y[0]]

try: loadbars()
except FileNotFoundError: pass
def morebars():
    P={n:p for _,n,p in songs()}
    for f in glob.glob(S_+'r6/bars/*-truth.json'):
        g=f.replace('-truth','-opus')
        if not os.path.exists(g): continue
        T,A=json.load(open(f)),json.load(open(g))
        for n,v in T.items():
            if n in P:
                same={}; tx={x['index']:same.setdefault(clean(x['text']),x['index']) for x in load(P[n])['slides']}; BARS[n]={(tx[a],tx[b]):x for (a,b),x in zip(v['keys'],A[str(v['id'])])}
morebars()
def beatgrid(n):
    if n not in BT:
        f=f'{S_}r6/snd/bt-small0-20-{n}.npz'; BT[n]=None
        if os.path.exists(f):
            c=f'{S_}r6/snd/grid-{n}.pkl'
            if os.path.exists(c): BT[n]=pickle.load(open(c,'rb'))
            else:
                z=np.load(f); BT[n]=(z['t'].astype(float),[grid(b,d) for b,d in zip(z['beat'],z['down'])]); pickle.dump(BT[n],open(c,'wb'))
    return BT[n]
class Fused(Timekeeper):
    """records, or decides"""
    def setup(self,n,c,model=None,truth=None,use=None): self.n,self.c,self.model,self.truth=n,c,model,truth; self.rec=[]; self.m=MATCH[(n,c)]; self.bg=beatgrid(n); self.use=use; self.opt=dict(late=1.,early=.45); return self
    def signals(self,now,visit,to,measure):
        words,count=visit.words,self.words.get(self.shown,1); furthest=max((w for w in words if w!=SLIDE_END),default=-1); began=self._began(visit)
        if began is None: return None
        T=now+TAU; f={}
        raw,why=None,''
        gap=st.median(self._gaps[-8:]) if len(self._gaps)>=3 else self.s.gap
        left=count-1-furthest
        if SLIDE_END in words: raw=words[SLIDE_END]+gap; why=2
        elif furthest>=0: raw=words[furthest]+(count-furthest)*self._pace+gap; why=1
        else: why=0
        f['raw']=T-raw if raw is not None else np.full(len(T),np.nan)
        f['stage']=np.full(len(T),float(why)); f['left']=np.full(len(T),float(left)); f['part']=np.full(len(T),furthest/max(1,count)); f['since']=T-began
        last=max(words.values()); f['silent']=np.full(len(T),float(now-last)); f['tolast']=T-last
        if measure:
            x=(T-began)/measure; r=x-np.round(x); f['mres']=r*measure; f['mnum']=np.round(x); f['mhalf']=(2*x-np.round(2*x))*measure/2; f['meas']=np.full(len(T),measure)
            seen=[round(L/measure) for L in self._lengths if abs(L/measure-round(L/measure))<.3]; f['mseen']=np.array([seen.count(int(k))/len(seen) if seen else np.nan for k in f['mnum']]); f['meven']=np.round(x)%2+2*((np.round(x)%4)>0)
        else:
            for k in ('mres','mnum','mhalf','meas','mseen','meven'): f[k]=np.full(len(T),np.nan)
        L=np.array(self._lengths[-30:]); f['lens']=np.exp(-.5*(((T-began)[:,None]-L[None])/250)**2).sum(1)/max(1,len(L)) if len(L) else np.full(len(T),np.nan)
        bars=BARS.get(self.n,{}).get((self.shown,to)); f['bars']=T-(began+bars*measure) if bars and measure else np.full(len(T),np.nan); f['oldd']=T-self.oldv if self.oldv is not None else np.full(len(T),np.nan)
        ag=[at+ended-before[w] for before,ended in self._pairs.get((self.shown,to),[])[-2:] for w,at in words.items() if w in before and w!=SLIDE_END]
        f['again']=T-st.median(ag) if len(ag)>=2 else np.full(len(T),np.nan)
        if self.use is None or 'music' in self.use:
            near=min(self.m,key=lambda t:abs(t-now)) if now not in self.m else now; vs=[v for v in self._visits if self._real(v)]; bg=[(self._began(v),self.chain[v.place]) for v in vs]
            bg=sorted((b,k) for b,k in bg if b is not None); bs=[b for b,_ in bg]
            for W in (4,8,16):
                hit=np.zeros(len(T)); rel=np.zeros(len(T)); pk=self.m[near][W]; top=pk[0][0] if pk else 0
                for sc,u in pk:
                    u=u*1000-(near-now); i=bisect.bisect_right(bs,u-600)
                    if i<len(bs):
                        at=now+bs[i]-u; g=np.exp(-.5*((T-at)/200)**2); hit=np.maximum(hit,sc*g); rel=np.maximum(rel,np.exp((sc-top)*12)*g)
                f[f'mu{W}']=hit; f[f'mr{W}']=rel; f[f'mt{W}']=np.full(len(T),top)
                b1=[(sc,u) for sc,u in pk[:1]]; f[f'md{W}']=np.full(len(T),np.nan)
                if b1:
                    u=b1[0][1]*1000-(near-now); i=bisect.bisect_right(bs,u-600)
                    if i<len(bs): f[f'md{W}']=T-(now+bs[i]-u)
            # where in a slide were we at the matched moment, and does the match hold from second to second?
            if not hasattr(self,'hist'): self.hist=[]
            near2=near
            if not self.hist or self.hist[-1][0]!=near2: self.hist.append((near2,[(sc,near2-u*1000) for W in (4,8,16) for sc,u in self.m[near2][W][:4]]))
            age=now-began; same=np.zeros(len(T)); pathv=np.zeros(len(T)); bestc=0
            for W in (4,8,16):
                for sc,u in self.m[near][W]:
                    u=u*1000-(near-now); i=bisect.bisect_right(bs,u-600)
                    if 0<i<len(bs):
                        at=now+bs[i]-u; d=(u-bs[i-1])-age; q=sc*np.exp(-.5*(d/500)**2); bestc=max(bestc,q); same=np.maximum(same,q*np.exp(-.5*((T-at)/200)**2))
            f['same']=same; f['samec']=np.full(len(T),bestc)
            for lag0 in {round(l/150) for _,l in self.hist[-1][1]}:
                lag=lag0*150; v=sum(max([sc*np.exp(-.5*((l-lag)/200)**2) for sc,l in h],default=0) for t,h in self.hist[-6:] if t>now-6500)/6; u=now-lag; i=bisect.bisect_right(bs,u-600)
                if i<len(bs): pathv=np.maximum(pathv,v*np.exp(-.5*((T-(now+bs[i]-u))/200)**2))
            f['path']=pathv
        if self.use is None or 'down' in self.use:
            f['dn']=np.full(len(T),np.nan); f['dq']=f['dn'].copy(); f['db']=f['dn'].copy()
            if self.bg:
                j=int(np.searchsorted(self.bg[0],now,'right'))-1
                if j>=0 and self.bg[1][j]:
                    bt,ph,sure=self.bg[1][j]; bar=4000*bt; t0=self.bg[0][j]+ph*1000; mine=[]
                    for v in [v for v in self._visits if self._real(v)][-12:]:
                        b=self._began(v)
                        if b is None or b>now: continue
                        k=int(np.searchsorted(self.bg[0],b+1000,'right'))-1; k=min(k,j)
                        if k>=0 and self.bg[1][k]: b2,p2,_=self.bg[1][k]; mine.append(((b-self.bg[0][k]-p2*1000)/(4000*b2))%1)
                    if mine:
                        z=np.mean(np.exp(2j*np.pi*np.array(mine))); mean=np.angle(z)/2/np.pi; f['dn']=np.abs((((T-t0)/bar)%1-mean+.5)%1-.5)*bar; f['dq']=np.full(len(T),abs(z)*sure); f['db']=np.abs((((T-t0)/(bar/4))+.5)%1-.5)*bar/4
        return f
    def _estimate(self,now,visit,to,measure):
        old=Timekeeper._estimate(self,now,visit,to,measure); self.oldv=old[0]; self.sure=0
        if old[1]=='earlier': return old
        if self._times(visit,to): return old
        if self.truth is None and self.model is None: return old
        f=self.signals(now,visit,to,measure)
        if f is None: return old
        if self.truth is not None:
            b=self._began(visit); nx=[s for k,s in self.truth if s>b+500]
            me=[(k,s) for k,s in self.truth if abs(s-b)<2500]
            if me and nx:
                T=min(s for k,s in self.truth if s>max(b+1000,min(me,key=lambda q:abs(q[1]-b))[1])) if any(s>max(b+1000,min(me,key=lambda q:abs(q[1]-b))[1]) for k,s in self.truth) else None
                if T is not None: self.rec.append((now,T,old,np.stack([f[k] for k in f],1).astype(np.float32),list(f)))
                if T is not None: return T+700,'end'   # recorded to the end: the slide moves only once it is truly over
            return old
        X=np.stack([f[k] for k in self.model['cols']],1); p=self.model['m'].predict(X,num_threads=1); s=p.sum(); p=p/max(1.,s)
        return self.choose(now,p,old,measure)
    def choose(self,now,p,old,measure):
        T=now+TAU; c=np.concatenate([[0],np.cumsum(p)]); edges=np.concatenate([T-50,[T[-1]+50]]); P=lambda x: np.interp(x,edges,c); s=now+np.arange(0,8000,50.)
        late=P(s+100); early=1-P(s+1100); u=self.opt['late']*late+self.opt['early']*early; i=int(u.argmin()); self.sure=1-late[i]-early[i]
        if self.sure<self.opt.get('min',0): return old
        if old[0] is None and self.sure<self.opt.get('alone',.5): return None,''
        return s[i]+AHEAD_MS,'fused'
def fsession(sv,n,p,how,c,model=None,truth=None,use=None,opt=None):
    s=session(sv,n,p,how); tk=s.timekeeper; tk.__class__=Fused; tk.setup(n,c,model,truth,use)
    if opt: tk.opt|=opt
    return s
def truth(p): 
    q=load(p)['sung']; return [(z['slide'],z['startMs']) for z in q if z['slide'] is not None]
def init(m=None):
    global MATCH; MATCH=pickle.load(open(S_+'r6/match.pkl','rb')) if MATCH is None else MATCH
def record(a):
    sv,n,p,c,how=a; init(); s=fsession(sv,n,p,how,c,truth=truth(p)); play(s,n,c); return s.timekeeper.rec
import inspect, textwrap, seeker_ears.timekeeper as TKM
_src=textwrap.dedent(inspect.getsource(Timekeeper.decide)); 
def _sub(a,b):
    global _src; assert _src.count(a)==1,(a,_src.count(a)); _src=_src.replace(a,b)
# when the combination is sure it moves by itself, and it is not hurried by the old limits
_sub("        elif self._waiting and self._waiting[0] == to and due is not None:","        elif self._sure_enough(due,why,visit):\n            pass\n        elif self._waiting and self._waiting[0] == to and due is not None:") if "        elif self._waiting and self._waiting[0] == to and due is not None:" in _src else _sub("    elif self._waiting and self._waiting[0] == to and due is not None:","    elif self._sure_enough(due, why, visit):\n        if due - AHEAD_MS < end and self._led is not visit:\n            self._show(max(now, due - AHEAD_MS), to, why)\n            self._waiting = None\n            self._led = visit\n    elif self._waiting and self._waiting[0] == to and due is not None:")
_ns={**vars(TKM)}; exec(_src,_ns); Fused.decide=_ns['decide']
Fused._sure_enough=lambda self,due,why,visit: due is not None and why=='fused' and self.sure>=self.opt.get('free',9)
