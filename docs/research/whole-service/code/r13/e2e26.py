"""This autumn's Sundays through the whole-service engine with today's gains. argv: day set1 comm|- config(base|full|fullany)[v11|v12]. Own Sunday never in the library."""
import sys,os; _A=list(sys.argv); FULL=_A[4].startswith('full'); sys.path[:0]=['r13']; sys.argv=['x','heldback' if os.environ.get('FINAL') else 'practice']; from two import *; sys.argv=_A
day_,CFG=_A[1],_A[4]; V=int(CFG[-2:]) if CFG[-3:-2]=='v' else 10; from patches import patch
JJ=[j for j in plans12.jobs('haiku') if j[0]==day_]; LB=build(JJ,'any' in CFG) if FULL else {}; S0='/WORK/'
src=patch(open(S0+'r12/svc/e2e_v10.py').read(),V)
if FULL:
    q="    if i+1<len(songs_): g.next=list(songs_[i+1][2].texts.values())"; assert src.count(q)==1
    src=src.replace(q,"    if n_ in LB: w_=LB[n_]; fix(g,[rd(p_) for p_ in w_]); g.earlier=SR.Dummy([r_ for p_ in w_ for r_ in find(Path(p_),list(g.texts.values()))][:3])\n    else: g.earlier=SR.Dummy([])\n"+q)
src=src[:src.index("if STRESS:\n    os.chdir(S0); gone")].replace("open(f'e2e-{day}.pkl','wb')","open(f'{S0}r13/e2e26-{day}-{CFG}.pkl','wb')")
FZ=os.environ.get('FUZZ')
if FZ:
    import random; k_,sd=FZ.split(':'); q="wi=0\nsvc=det4.Service("; assert src.count(q)==1
    src=src.replace(q,f"wi=0\nimport random as _rn; _rn=_rn.Random({int(sd)}+sum(map(ord,day))); words=[w_ for w_ in words if _rn.random()>={float(k_)}]\nsvc=det4.Service(")
    src=src.replace("e2e26-{day}-{CFG}.pkl","fz/{day}-"+k_+"-"+sd+".pkl")
os.environ.setdefault('KEEP','12'); sys.argv=['e',day_,_A[2]]+(['comm'] if _A[3]=='comm' else [])
if FULL: src=src.replace("svc=det4.Service(set1","SR.PART=.6; SS.Earlier=Both; speedfix.on(); svc=det4.Service(set1",1)
if CFG[:5]=='fullq': import past; past.O.update(on=True,M=3,R=7)
exec(compile(src,'e2e26','exec'))
if CFG[:5]=='fullq': print('PAST',past.LOG[:20])
