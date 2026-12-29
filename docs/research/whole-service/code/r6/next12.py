import plans12
from next11 import *; import next7,inspect,textwrap,seeker_ears.follower as FO,seeker_ears.session as SE
sys.path.insert(0,S_+'plans'); import last; from last import tx,before,P as PP
next7.song=plans12.song
def secs(n,day):
    v=PP[n]
    if 'sec' in v: return [l for _,l in v['sec']]
    H=json.load(open(S_+{'nov':'nov22/prep/plan.json','dec':'prep/b/plan.json'}[day]))['songs']; K=json.load(open(S_+{'nov':'nov22/key.json','dec':'pro/key.json'}[day])); best=None
    for h in H:
        L=[len([t for t in K[s['group']] if last.norm(t)]) for s in h['steps'] if s['group']]; L=[l for l in L if l]
        if sum(L)==len(v['haiku']):
            T=[last.norm(t) for s in h['steps'] if s['group'] for t in K[s['group']] if last.norm(t)]; m=difflib.SequenceMatcher(None,T,tx(n,v['haiku']),autojunk=False).ratio()
            if best is None or m>best[0]: best=(m,L)
    assert best and best[0]>.8,(n,best); return best[1]
import difflib
src=textwrap.dedent(inspect.getsource(FO.Follower._advance)); a_='leaving[has_next] * s.plan'; b_='leaving * (1 - s.plan)'; assert a_ in src and b_ in src
ns={**vars(FO)}; exec(src.replace(a_,'leaving[has_next] * self.holds[has_next]').replace(b_,'leaving * (1 - self.holds)'),ns); ADV=ns['_advance']
def history(n,f,texts):
    """slide -> {next slide: share} over earlier Sundays, by the words."""
    ix={last.norm(t):k for k,t in texts.items()}; T={}
    for m in before(n):
        s=tx(m,PP[m]['sung'])
        for a,b in zip(s,s[1:]):
            if a in ix and b in ix: T.setdefault(ix[a],collections.Counter())[ix[b]]+=1
    return T
import collections
def setup(s,n,day,opt):
    f=s.follower; L=secs(n,day); N=f.planned; same=s._same
    if sum(L)!=N: raise SystemExit(f'{n} sections {sum(L)} places {N}')
    st=[]; c=0
    for l in L: st+=[(c,l)]*l; c+=l
    starts=sorted({a for a,_ in st}); end=np.array([c<N and c==st[c][0]+st[c][1]-1 for c in range(len(f.chain))])
    f.holds=np.where(end,opt['Q'],opt.get('Qi',.98)); hist=history(n,f,s_texts(s)) if opt.get('Y') else {}
    W=opt.get('W',(.2,.2,.3)); f.likely={}
    def spread(c):
        P_=len(f.chain); w=np.full(P_,.15/P_); k=f.chain[c]; to=f._followed_by.get(k)
        if to is None: to=next((q for q in f._deck if q>k),None)
        def near(slide): q=f._places[slide]; return next((x for x in q if x>c),q[-1])
        if to in f._places: w[near(to)]+=.25 if not end[c] else .15
        if c<N:
            a,l=st[c]
            if end[c]:
                w[c]+=W[0]; w[a]+=W[1]; others=[x for x in starts if x not in (a,c+1)]; far=np.array([1/(1+abs(starts.index(x)-starts.index(a))) for x in others]); 
                if len(others): w[others]+=W[2]*far/far.sum()
            else: w[c]+=.1
        h=hist.get(k)
        if h:
            t=sum(h.values()); nx=f.chain[c+1] if c+1<N else None
            for b,m in h.items():
                if b!=nx: w[near(b)]+=opt['Y']*m/t
        w/=w.sum(); return w
    f._spread=spread; f._usual=f._spread_all(); f._advance=ADV.__get__(f)
    if opt.get('Y'):  # an earlier Sunday that left here makes leaving likelier here
        for c in range(N-1):
            h=hist.get(f.chain[c])
            if h:
                t=sum(h.values()); stay=h.get(f.chain[c+1],0)/t; f.holds[c]=(f.holds[c]*2+stay*t)/(2+t) if t else f.holds[c]; f.holds[c]=min(.98,max(.5,f.holds[c]))
    # moves worth believing sooner: to the start of any section, or the same slide again
    good={(f.chain[c],f.chain[x]) for c in range(N) if end[c] for x in starts+[c]}|{(a,b) for a,h in hist.items() for b in h}
    if 'J' in opt:
        d0=f._decide
        def decide(now,c,k,w,sure,mass,by,show):
            hot=(f.shown,k) in good or (f._last_slide,k) in good
            sv=f.s; f.s=dataclasses.replace(sv,jump=opt['J']) if hot else sv
            try: d0(now,c,k,w,sure,mass,by,show)
            finally: f.s=sv
        f._decide=decide
    if 'R' in opt:
        p=s.proof; al=p._allowed
        def allowed(): return al() or ((p.shown,p._want) in good and p._heard.get(p._want,0)>=min(opt['R'],.8*p._letters.get(p._want,0))>0) or (opt.get('RS') and p._want==s.in_song._plain and (p.shown,p._want) in good)
        p._allowed=allowed
    return s
import dataclasses
def s_texts(s): return s.follower_texts
def build12(g,opt,sv):
    s=build11(g,opt,sv); s.follower_texts={k:t for k,t in g.texts.items() if s._same.get(k)==k}
    return setup(s,g.name,g.day,opt) if 'Q' in opt else s
N7.build=build12
def song12(sv,n,p,how): g=plans12.song(sv,n,p,how); g.name=n; g.day=sv; return g
next7.song=song12
def go12(a): return N7.run7(a)
from seeker_ears.timekeeper import Due
class Plain:
    """What is plainly sung is shown."""
    def __init__(self,s,opt): self.s=s; self.A,self.N=opt['X'][:2]; self.H=opt.get('XH',0); self.O=opt.get('XO',0); self.F=opt.get('XF',99); self.R=opt.get('XR',0); self.W=opt.get('XW',1); self.LEFT=opt.get('XL',4); self.k=None; self.n=0; self.up=s.in_song.shown; self.left=None; self.at=0; self.word=0; self.again=False; self.last={}; self.fired=[]; self.more=opt.get('XM',1500)
    def step(self,q):
        s=self.s; r=q.report; up=s.in_song.shown
        if up!=self.up:
            self.left,self.at,self.again=self.up,r.now,False; self.word=self.last.get(self.up,0); self.up=up; self.k,self.n=None,0
        w=r.word if r.word<SLIDE_END else 99; k=r.slide; n=s.timekeeper.words.get(k,1)
        sure=r.sure; f=s.follower; tot=float(f._on.sum()+f._gap.sum()); vague=False
        if self.R and sure<self.A and sure>=.4 and sure/max(tot,1e-9)>=self.R: sure=self.A; vague=True
        if sure>=self.A and w<99:
            if k==self.left and w<=max(self.last.get(k,0),self.word)-min(3,max(1,n-2)): self.again=True
            self.last[k]=w
        ok=k!=up and sure>=self.A and self.W<=w<=max(1,n-3) and not s.talk.on and not s.in_song.closed and s.in_song.shown is not None
        if ok and k==self.left: ok=self.again or (n-1-w>=self.LEFT and r.now-self.at>=self.more)
        self.n=self.n+1 if ok and k==self.k else int(ok); self.k=k if ok else None
        self.run=s.proof._heard.get(k,0)
        if not ok or (self.n<self.N and self.run<self.F): return
        self.words=len(s.timekeeper._visits[-1].words) if s.timekeeper._visits else 0
        if (self.run<self.H and not (vague and k==self.left)) or (self.O and not (s.in_song.open and s.talk.doubt==0)): return
        # nothing else has just been put up in this step
        if any(d.slide is not None for d in q.due): return
        s.timekeeper.moved(k); s.timekeeper._led=None; s.proof.moved(k); s.in_song.moved(k); s.follower.shown=k; s.follower._plan=None; s.follower._ahead_of=None; s.follower._heard=True
        s._blanks=[]; s._nothing_shown=False; q.due.append(Due(r.now,k,'plain')); self.fired.append((r.now,k)); s.screen=k
b12=build12
def build13(g,opt,sv):
    s=b12(g,opt,sv)
    if 'X' in opt:
        p=Plain(s,opt); h=s.hear
        def hear(*a):
            q=h(*a)
            if q: p.step(q)
            return q
        s.hear=hear
    return s
N7.build=build13
