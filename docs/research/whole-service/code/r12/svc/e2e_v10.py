"""A whole service, hearing everything itself: songs from the product's listener and follower, parts from the words. No answer key goes in. argv: day set1 [communion]"""
import sys,os; S0='/WORK/'; sys.path[:0]=[S0+'r12/svc',S0+'r12']; day,set1,comm=sys.argv[1],int(sys.argv[2]),len(sys.argv)>3
from base import *; import fast; fast.on(); import wave; os.chdir(S0+'r12/svc'); import det7 as det4, re, plans12 as _p; _o=det4.services
import glob
def _sv():
    r=dict(_o()); r['s21']=glob.glob('/SEEKER/golden-data/*purity*')[0]; r['s13']=glob.glob('/SEEKER/golden-data/unexpected*')[0]; q=glob.glob('/SEEKER/golden-data/what-greatness*'); r.update({'s06':q[0]} if q else {}); return r
det4.services=_sv; getattr(det4,'run').__globals__['services']=_sv
CLEAR=re.compile(r"\btime of (\w+ ){0,3}offering$"); BLES=re.compile(r"\breceive (a|the|this|our|your|god's) (blessing|benediction)$")
G_=sorted(glob.glob(det4.services()[day]+'/*/song.json')); new={v['path']:n for n,v in json.load(open(S0+'r6/new.json')).items()}
songs_=[]; PJ0={j[1]:j for j in practice()}
for p in G_:
    n=new.get(os.path.realpath(p),new.get(p,p.split('/')[-2])); how='haiku' if n in plans12.P12 or day in('dec','nov') else 'true'; songs_.append((n,p,plans12.song(day,n,p,how),how))
STRESS=os.environ.get('STRESS'); ALL=list(songs_)
clip=[json.load(open(os.path.dirname(p)+'/clip.json'))['clip'][0]/1000 for _,p,_,_ in songs_]; key=det4.songs(day)
if STRESS:  # the set list is wrong
    other={'hum':'n09','n09':'hum'}.get(day,'hum'); xp=sorted(glob.glob(det4.services()[other]+'/*/song.json')); X=('extra',xp[2],plans12.song(other,'extra',xp[2],'true'),'true')
    if STRESS=='extra-last': songs_.insert(set1,X); set1+=1            # planned before the sermon, never sung
    if STRESS=='extra-middle': songs_.insert(1,X); set1+=1
    if STRESS=='missing-last': del songs_[set1-1]; set1-=1              # sung before the sermon, not planned
    if STRESS=='missing-middle': del songs_[1]; set1-=1
    if STRESS=='extra-response': songs_.insert(len(songs_)-1,X)
    if STRESS=='missing-end': del songs_[-1]
w=wave.open(f'wav/{day}.wav'); x=np.frombuffer(w.readframes(w.getnframes()),np.int16).astype(np.float32)/32768
from seeker_ears.letters import longest_run,packed,clean as _cl
lastjump=-9; TX=[packed('|'.join(_cl(x) for x in g_.texts.values())) for _,_,g_,_ in songs_]
R=[]; BUF=[]; KEEP=int(os.environ.get('KEEP','0')); fresh=False
s_next=lambda step,sec:True
for f in glob.glob(f'let/{day}-*.npz'): z=np.load(f); R+=[(int(t),r) for t,r in zip(z['t'],z['p'])]
R.sort(key=lambda a:a[0]); have={t//1000 for t,_ in R}; R+=[(q*1000,None) for q in range(min(have),max(have)) if q not in have]; R.sort(key=lambda a:a[0]); words=[(t+2.,k) for t,k in det4.words(day)]; wi=0
svc=det4.Service(set1,len(songs_),comm); out=[]; i=0; s=None; heard=False; talk=0; far=0; loose=False; t0=0; prev=None; ov=0; nstart=0
def new_session(i,t):
    n_=songs_[i][0]; g=make(PJ0[n_]) if n_ in PJ0 else songs_[i][2]
    if os.environ.get('LIB')=='1' and n_ in PJ0: g.earlier=list(g.earlier)+[r_ for p_ in sorted(glob.glob(S0+'r12/lib-new/*')) for r_ in find(Path(p_),list(g.texts.values()))]
    if i+1<len(songs_): g.next=list(songs_[i+1][2].texts.values())
    q=SS.Session(g,None if 0 not in g.texts else 0 if False else None); return q,t
tl=[]
import contextlib,io
with contextlib.redirect_stdout(io.StringIO()): import ident as ID
def grp_of(p):
    d,n=os.path.dirname(os.path.dirname(p)),p.split('/')[-2]
    return next((k for k,(g,l) in enumerate(ID.grp) if any(y[0]==d and y[1]==n for y in l)),-1)
GP=[grp_of(p) for _,p,_,_ in songs_]; GP0=list(GP); GA={grp_of(e[1]):e for e in ALL}; WL=[]; badname=set()
def named(sec):
    WL[:]=[v for v in WL if v[0]>sec-45]
    if sum(a>sec-20 for a,_ in WL)>=40: return -1
    w=[k for _,k in WL]; h=set(zip(w,w[1:]))|set(zip(w,w[1:],w[2:])); q=sorted(((sum(ID.wt[y] for y in h&g),k) for k,(g,_) in enumerate(ID.grp)),reverse=True)
    return q[0][1] if q[0][0]>=40 and q[0][0]>=2.5*max(1,q[1][0]) else -1
def back(sec,i):
    """The song ended some 20 s ago, when the talk began: the words since then are read again."""
    W=[w for w in svc.W if w[0]>sec-20]; svc.W=[w for w in svc.W if w[0]<=sec-20]; svc.song(sec-20,i,'end'); n0=len(svc.out)
    for a,k in W: svc.word(a,k)
    svc.out[n0:]=[(sec,k) for _,k in svc.out[n0:]]; tl.extend(svc.out[n0:])
for t,r in R:
    sec=t/1000
    if r is None: s=None  # the sermon was not listened to
    while wi<len(words) and words[wi][0]<=sec: 
        a,k=words[wi]; wi+=1; n0=len(svc.out); svc.word(a,k); tl+=svc.out[n0:]; k_=''.join(ID.n_(k)); WL.append((a,k_)) if k_ else 0
        tail=' '.join(x for _,x in svc.W[-6:]); here=s is not None and heard and i<len(songs_)
        # a clear phrase does not wait for the song to be over; no song has these words
        if CLEAR.search(tail) and svc.phase in('set1','between') and not svc.offered: svc.offered=True; svc.say(a,'offering'); tl.append(svc.out[-1])
        if BLES.search(tail) and svc.phase in('response','closing') and (i==len(songs_)-1 or not here) and 'blessing' not in svc.done and (not here or far>=.8*len(songs_[i][2].order)):
            if here and not loose: loose=True; svc.song(a,i,'end'); tl.append((a,f'song {i+1} over: blessing'))
            if 'blessing' not in svc.done: svc.say(a,'blessing'); svc.bless=a; tl.append(svc.out[-1])
    n0=len(svc.out); svc.tick(sec); tl+=svc.out[n0:]
    prev=t
    if r is not None: BUF.append((t,r)); BUF[:]=BUF[-KEEP-1:]
    g_=named(sec); early=svc.phase=='sermon' and sec-svc.since<600 and 'after-sermon' not in svc.done
    if g_>=0 and g_ not in GP and (svc.phase!='sermon' or early) and r is not None:
        if g_ not in GA: badname.add((round(sec),g_))
        else:
            if heard and not loose and s is not None: svc.song(sec,i,'end')
            first_=svc.phase in('set1','between') or early; p_=min(i+(1 if heard and s is not None else 0),set1 if first_ else len(songs_))
            songs_.insert(p_,GA[g_]); GP.insert(p_,g_); TX.insert(p_,packed('|'.join(_cl(y) for y in GA[g_][2].texts.values()))); svc.total+=1
            if first_:
                set1+=1; svc.set1+=1; svc.phase='set1'
                if early: svc.done.discard('sermon'); tl.append((sec,'hand-over taken back'))
            else:
                svc.phase='response'
                if 'blessing' in svc.done: svc.done.discard('blessing'); svc.off=False; svc.low=0; tl.append((sec,'withdrawn'))
            i=p_; s=None; heard=False; fresh=True; lastjump=sec; tl.append((sec,f'song {i+1} NAMED'))
    if svc.phase in('sermon','between') and i>=set1 and svc.phase!='response' and 'after-sermon' not in svc.done: s=None; continue
    # two and a half minutes of talk are the sermon, whatever songs the plan still has
    if svc.phase in('set1','between') and i>0 and 'sermon' not in svc.done and svc.rate(sec,150)>=1.9: svc.phase='sermon'; svc.since=sec; svc.singing=False; svc.say(sec,'sermon'); tl.append((sec,'sermon'))
    # a minute of talk after a song of the response: the blessing, though a planned song was not sung
    if svc.phase=='response' and i>set1 and not heard and svc.rate(sec,60)>=1.9: svc.phase='closing'; svc.since=sec; svc.bless=sec; svc.say(sec,'blessing'); tl.append((sec,'blessing')); i=len(songs_)
    if 'sermon' in svc.done and i<set1: i=set1; s=None  # the sermon began: the first set is behind us
    if r is None: continue
    if i>=len(songs_) or 'blessing' in svc.done: continue  # no words of songs during the blessing
    if s is None: s,t0=new_session(i,t-1000); heard=loose=False; talk=far=0
    if fresh and KEEP:  # the new song hears again what gave it away
        fresh=False; t0=BUF[0][0]-1000; late=[]
        for tb,rb in BUF[:-1]:
            q=s.hear(tb-t0,rb,np.array(x[(tb-1000)*16:tb*16]))
            if q: late+=q.due
        shows=[d for d in late if (t0+d.at)<=t]
        if shows and shows[-1].slide is not None: out.append((t/1000,i,shows[-1].slide,'replay'))
        out+=[((t0+d.at)/1000,i,d.slide,d.why) for d in late if t0+d.at>t]
    step=s.hear(t-t0,r,np.array(x[(t-1000)*16:t*16]))
    if not step: continue
    for d in step.due: out.append(((t0+d.at)/1000,i,d.slide,d.why))
    if step.in_song and not heard and step.report.sure>.7: heard=True; svc.song(sec,i,'start'); tl.append((sec,f'song {i+1} heard'))
    # last song of a set: talk has blanked the screen for 8 s, late in the plan -> over for the service, but the song may still come back
    far=max(far,s._place); talk=talk+1 if s.talk.on else 0; last=True  # any song: people speak between songs too
    if heard and last and not loose and (lambda f:talk>=8 and f>=.8 or talk>=45 and f>=.6 or talk>=120)(far/len(songs_[i][2].order)): loose=True; back(sec,i); tl.append((sec,f'song {i+1} over: talk'))
    elif loose and any(d.slide is not None for d in step.due) and svc.phase in('set1','between','response','closing') and s.talk.singing: loose=False; svc.song(sec,i,'start'); tl.append((sec,f'song {i+1} sung again'))
    # any later song of this part of the service, not only the next
    if not step.over and sec-lastjump>5:
        now=t-t0; L_=''.join(c for _,c,_ in s.evidence.letters(now-8000)); own=longest_run(L_,s.evidence.song); best=(0,-1)
        for j in range(i+1,set1 if i<set1 else len(songs_)): best=max(best,(longest_run(L_,TX[j]),j))
        if best[1]>=0 and best[0]>=max(14,own+3):
            if heard and not loose: svc.song(sec,i,'end')
            tl.append((sec,f'song {i+1} left for {best[1]+1}')); i=best[1]; s=None; fresh=True; lastjump=sec; continue
    if heard and step.over: loose or svc.song(sec,i,'end'); tl.append((sec,f'song {i+1} over')); i+=1; s=None; fresh=s_next(step,sec)
while wi<len(words): a,k=words[wi]; wi+=1; n0=len(svc.out); svc.tick(int(a)); svc.word(a,k); tl+=svc.out[n0:]
for q in range(1,16): n0=len(svc.out); svc.tick(words[-1][0]+q); tl+=svc.out[n0:]
print('KEY songs',key)
for a,b in sorted(tl): print('  ',round(a,1),b)
talk=[o for o in out if o[2] is not None and not any(a-6<=o[0]<=b+1 for a,b in key)]; print('slides put up while nobody sang:',len(talk),[(round(o[0]),o[1]+1,o[3]) for o in talk][:30]); print('blanks',[(round(o[0]),o[3]) for o in out if o[2] is None])
pickle.dump((out,tl),open(f'e2e-{day}.pkl','wb'))

print('wrong names',[(g,min(t for t,h in badname if h==g),max(t for t,h in badname if h==g)) for g in sorted({h for _,h in badname})])
if STRESS:
    os.chdir(S0); gone=[e for e in ALL if e[0] in PJ0 and 'NAMED' in ' '.join(str(b) for _,b in tl) and grp_of(e[1]) not in GP0]
    for e in gone:
        k=next(k for k,v in enumerate(songs_) if v[0]==e[0]); j=PJ0[e[0]]; c0=json.load(open(os.path.dirname(e[1])+'/clip.json'))['clip'][0]/1000
        rw=[q for q in score([[(round((a-c0)*1000),q) for a,ii,q,w_ in out if ii==k and a>=c0-5]],[j],'nm-'+day+STRESS) if q['name'].startswith('port')]; B=pickle.load(open(S0+'r12/res-base.pkl','rb'))[0][1]; print('UNPLANNED slides',line(count(rw)),'| planned',line(count([q for q in B if q['song']==e[0]])))
if STRESS or day in('s21','s13','s06'): sys.exit()
os.chdir(S0); PJ={j[1]:j for j in practice()}; JK=[(PJ[n],k) for k,(n,_,_,_) in enumerate(songs_) if n in PJ]; J=[j for j,_ in JK]
O=[[(round((a-clip[k])*1000),q) for a,ii,q,w_ in out if ii==k and a>=clip[k]-5] for _,k in JK]
rows=[r for r in score(O,J,'e2e-'+day) if r['name'].startswith('port')]; print('SLIDES in the whole-service run, songs',len(J),':',line(count(rows)))
B=pickle.load(open(S0+'r12/res-base.pkl','rb'))[0][1]; N={j[1] for j in J}; print('SLIDES same songs one by one      :',line(count([r for r in B if r['song'] in N])))

bn={r['song']:r for r in B}
for r in rows:
    b=bn[r['song']]
    if r['wrong']!=b['wrong']: print('   ',r['song'][:24],'wrong here',r['wrongs'],'| one by one',b['wrongs'])
