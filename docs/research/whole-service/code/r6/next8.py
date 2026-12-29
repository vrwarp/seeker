"""P2: after a detour, a slide that is the next one in the plan after the furthest place reached is that one, not its earlier copy: move the follower's belief there."""
import next7 as N7; from next7 import *
from seeker_ears.follower import Follower
def shift(f,a,b):
    A,B=slice(f.first[a],f.last[a]+1),slice(f.first[b],f.last[b]+1)
    def mv(on,gap,before,off):
        on,gap,before=on.copy(),gap.copy(),before.copy()
        on[B]+=on[A]; on[A]=0; gap[B]+=gap[A]; gap[A]=0; before[b]+=before[a]; before[a]=0
        if a+1<f.planned and b+1<f.planned: before[b+1]+=before[a+1]; before[a+1]=0
        return on,gap,before,off
    f._on,f._gap,f._before,f._off=mv(f._on,f._gap,f._before,f._off)
    if f._settled: f._settled=mv(*f._settled)
    f._trail={i:((b if c==a else c),w) for i,(c,w) in f._trail.items()}
b0=N7.build
def build2(g,opt,sv):
    TK.AHEAD_MS=opt.get('aim',600); L.LATE_MS,L.EARLY_MS=opt.get('win',(100,1100))
    L.EARLY_COSTS=opt.get('early',.45)
    s=b0(g,opt,sv)
    if 'need' in opt: import dataclasses; s.timekeeper.s=dataclasses.replace(s.timekeeper.s,sure=opt['need'])
    if opt.get('P2'):
        f=s.follower; f.front=0; f.stay=(0,0); l0=f._listen
        def listen(t,rows,upto):
            l0(t,rows,upto); mass=f._on+f._gap; by=np.bincount(f.place_of,mass,len(f.chain)); c=int(by.argmax())
            if by[c]<.7 or f._off>.5: return
            A=slice(f.first[c],f.last[c]+1); w=int(np.bincount(f.word_at[A],mass[A]).argmax()); 
            f.stay=(c,f.stay[1]+1) if f.stay[0]==c and by[c]>=.9 else (c,1 if by[c]>=.9 else 0)
            if w<1: return
            e=f.front
            if c<f.planned and c<e-opt['P2'] and e+1<f.planned and f.chain[e+1]==f.chain[c]: shift(f,c,e+1); f._place=e+1; f.front=e+1; f.log=getattr(f,'log',[])+[(t,c,e+1)]; return
            if w>=2 and e<c<f.planned and f.stay[1]>=opt.get('stay',1): f.front=c
        f._listen=listen
    return s
N7.build=build2
def go8(a): return N7.run7(a)
