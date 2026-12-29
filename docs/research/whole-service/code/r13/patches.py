"""Repairs of the whole-service engine, as edits of e2e_v10's text. 11: blessing; 12: the old song may come back after it was declared over."""
def patch(src,level):
    def rep(a,b,n=1):
        nonlocal src
        assert src.count(a)==n,(src.count(a),a[:70]); src=src.replace(a,b)
    if level>=11:
        rep("if svc.phase=='response' and i>set1 and not heard and svc.rate(sec,60)>=1.9: svc.phase='closing'; svc.since=sec; svc.bless=sec; svc.say(sec,'blessing'); tl.append((sec,'blessing')); i=len(songs_)","if svc.phase=='response' and i>set1 and i<len(songs_) and not heard and svc.rate(sec,60)>=1.9 and not TABLE(sec): svc.phase='closing'; svc.since=sec; svc.bless=sec; svc.say(sec,'blessing'); tl.append((sec,'blessing')); GUESS=i")
        rep("if i>=len(songs_) or 'blessing' in svc.done: continue","if i>=len(songs_) or ('blessing' in svc.done and GUESS!=i): continue")
        rep("if step.in_song and not heard and step.report.sure>.7: heard=True; ","if step.in_song and not heard and step.report.sure>.7:\n        heard=True\n        if GUESS==i and 'blessing' in svc.done: svc.done.discard('blessing'); svc.done.discard('end'); svc.off=False; svc.low=0; svc.phase='response'; tl.append((sec,'withdrawn: the planned song came')); GUESS=None\n        ")
        rep("tl=[]\nimport contextlib,io","tl=[]; GUESS=None; TW=[]; OLD=None; GATE=0\ndef TABLE(sec):\n    q={k for a,k in ((a,''.join(c for c in k.lower() if c.isalpha())) for a,k in words[:wi] if a>sec-150)}; return len(q&{'bread','cup','communion','elements','table'})>=2 or 'communion' in q\nimport contextlib,io")
    if level>=12:
        rep("    step=s.hear(t-t0,r,np.array(x[(t-1000)*16:t*16]))\n","""    if OLD is not None and (heard or sec-OLD['at']>OLD['keep'] or i<OLD['i']): 
        if OLD['up'] and not heard: out.append((sec,OLD['i'],None,'back over'))
        OLD=None
    if OLD is not None:
        o_=OLD['s'].hear(t-OLD['t0'],r,np.array(x[(t-1000)*16:t*16])); L_=''.join(c for _,c,_ in OLD['s'].evidence.letters(t-OLD['t0']-6000)); m_=sorted(((longest_run(L_,q),k) for k,q in OLD['tx'].items()),reverse=True); new_=longest_run(L_,TX[i]) if i<len(TX) else 0
        if m_ and m_[0][0]>=BACK and m_[0][0]>=new_+3:
            if not OLD['up'] or sec>GATE: out.append((sec,OLD['i'],m_[0][1],'back')); tl.append((sec,f"song {OLD['i']+1} sung again after its end"))
            OLD['up']=True; GATE=sec+9; OLD['keep']=max(OLD['keep'],sec-OLD['at']+25)
        elif OLD['up'] and sec>GATE: out.append((sec,OLD['i'],None,'back over')); OLD['up']=False
        if OLD['up'] and o_:
            for d in o_.due:
                if d.slide is not None: out.append(((OLD['t0']+d.at)/1000,OLD['i'],d.slide,'back'))
    step=s.hear(t-t0,r,np.array(x[(t-1000)*16:t*16]))
""")
        rep("tl.append((sec,f'song {i+1} over')); i+=1; s=None;","tl.append((sec,f'song {i+1} over')); OLD=dict(i=i,s=s,t0=t0,at=sec,keep=30,up=False,tx={k:packed(_cl(v)) for k,v in songs_[i][2].texts.items() if _cl(v)}); i+=1; s=None;")
        src=src.replace("GUESS=None; TW=[];","GUESS=None; BACK=int(os.environ.get('BACK','14')); TW=[];")
    if level>=13:
        rep("    if svc.phase in('sermon','between') and i>=set1 and svc.phase!='response' and 'after-sermon' not in svc.done: s=None; continue\n","""    if svc.phase=='sermon' and svc.singing and sec-svc.since>=0 and not SUNG: svc.singing=False
    if svc.phase=='sermon' and r is not None and 'after-sermon' not in svc.done and sec-svc.since>18*60:
        b_=r[-200:].argmax(1); L_=''.join(SYM[q] for q,p_ in zip(b_,np.r_[-1,b_[:-1]]) if q!=p_ and SYM[q] and SYM[q]!=' '); m_=max(((longest_run(L_,TX[j]),-j) for j in range(set1,len(songs_))),default=(0,0))
        if m_[0]>=14:
            i=-m_[1]; s=None; fresh=True; lastjump=sec; svc.say(sec,'after-sermon'); tl.append((sec,'after-sermon')); tl.append((sec,f'song {i+1} heard during the sermon')); svc.phase='response'; svc.singing=False
    if svc.phase in('sermon','between') and i>=set1 and svc.phase!='response' and 'after-sermon' not in svc.done: s=None; continue
""")
        src=src.replace("GUESS=None; BACK=","GUESS=None; SUNG=False; from seeker_ears.listener import SYMBOLS as SYM; BACK=")
    if level>=14:
        rep("own=longest_run(L_,s.evidence.song); best=(0,-1)","own=SW(L_,s.evidence.song) if len(L_)>=8 else 0; best=(0,-1)")
        assert src.count("best=max(best,(longest_run(L_,TX[j]),j))")==1; src=src.replace("best=max(best,(longest_run(L_,TX[j]),j))","best=max(best,(SW(L_,TX[j]) if len(L_)>=8 else 0,j))")
        rep("best[0]>=max(14,own+3)","best[0]>=max(14,own+6)")
        src=src.replace("GUESS=None; SUNG=False;","GUESS=None; SUNG=False; from swalign import sw as SW;")
    if level in (15,16):
        rep("    if heard and step.over: ","""    # safety net: what was sung since the shown slide went up fits another slide of this song clearly better
    if heard and i<len(songs_) and not step.over:
        if NT.get('i')!=(i,t0): NT.clear(); NT.update(i=(i,t0),tx={k:packed(_cl(v)) for k,v in songs_[i][2].texts.items() if _cl(v)},n=len(out),up=None,at=0)
        for o_ in sorted(out[NT['n']:],key=lambda q:q[0]):
            if o_[1]==i and o_[0]<=sec and (o_[2]!=NT['up']): NT['up'],NT['at']=o_[2],o_[0]
        NT['n']=len(out) if not [o_ for o_ in out[NT['n']:] if o_[0]>sec] else NT['n']
        if NT['up'] is not None and sec-NT['at']>=2:
            a_=max(t-t0-8000,int((NT['at']+.5)*1000)-t0); L_=''.join(c for q_,c,_ in s.evidence.letters(a_))
            if len(L_)>=10:
                sc_={k:SW(L_,v) for k,v in NT['tx'].items()}; up_=songs_[i][2].texts.get(NT['up'],''); same_={k for k in NT['tx'] if songs_[i][2].texts[k]==up_}|{NT['up']}; mine_=max((sc_.get(k,0) for k in same_),default=0); b_,k_n=max(((v,k) for k,v in sc_.items() if k not in same_),default=(0,None))
                if b_>=10 and b_>=mine_+6: out.append((sec,i,k_n,'net')); tl.append((sec,f'net {i+1}')); NT['up'],NT['at']=k_n,sec-.5; NT['n']=len(out)
    if heard and step.over: """)
        src=src.replace("GUESS=None; SUNG=False;","GUESS=None; NT={}; SUNG=False;")
    if level>=16:
        rep("    if svc.phase=='sermon' and svc.singing and sec-svc.since>=0 and not SUNG: svc.singing=False\n","""    if svc.phase=='sermon' and svc.singing and sec-svc.since>=0 and not SUNG: svc.singing=False
    if svc.phase=='sermon' and 'after-sermon' not in svc.done and sec-svc.since>18*60 and svc.R and 12<=sec-svc.R[-1]<60 and i>=set1:
        svc.say(sec,'after-sermon'); tl.append((sec,'after-sermon')); tl.append((sec,'12 s of silence ended the sermon')); svc.phase='communion' if svc.communion else 'response'; svc.pray=None
""")
    if level>=18:
        rep("import det7 as det4","import det8 as det4")
        # these two places say it themselves and do not hand on what the detector adds
        src=src.replace("svc.say(sec,'after-sermon'); tl.append((sec,'after-sermon'))","n_s=len(svc.out); svc.say(sec,'after-sermon'); tl.extend(svc.out[n_s:])")
    if level>=19:
        rep("tl.append((sec,f'song {i+1} left for {best[1]+1}')); i=best[1]; s=None","""tl.append((sec,f'song {i+1} left for {best[1]+1}')); j_=best[1]; p_=i+1 if heard else i
            for L_s in (songs_,TX,GP): L_s.insert(p_,L_s.pop(j_))
            SK.update(songs_[q][0] for q in range(p_+1,j_+1)); i=p_; s=None""")
        rep("svc=det4.Service(set1,len(songs_),comm);","""SK=set()
def EI(i):
    r_=range(i+1,set1) if i<set1 else (); return r_[-1] if r_ and all(songs_[q][0] in SK for q in r_) else i
svc=det4.Service(set1,len(songs_),comm); _so=svc.song; svc.song=lambda t,i,k:_so(t,EI(i) if k=='end' else i,k);""")
        rep("    if i>=len(songs_) or ('blessing' in svc.done and GUESS!=i): continue","""    if i>=set1 and i+1<len(songs_) and songs_[i+1][0] in SK and loose and svc.phase=='closing': i+=1; s=None; GUESS=i
    if set1<=i<len(songs_) and songs_[i][0] in SK and not heard: GUESS=i
    if set1<i<len(songs_) and not heard and svc.phase=='response' and 'blessing' not in svc.done and all(songs_[q][0] in SK for q in range(i,len(songs_))) and det4.BLESS.search(' '.join(k.lower() for _,k in words[max(0,wi-7):wi])): svc.phase='closing'; svc.since=sec; svc.bless=sec; svc.say(sec,'blessing'); tl.append((sec,'blessing')); GUESS=i
    if i>=len(songs_) or ('blessing' in svc.done and GUESS!=i): continue""")
    if level>=21:
        rep("        if m_[0]>=14:\n            i=-m_[1]; s=None;","""        if m_[0]>=14: HITS.append((sec,-m_[1]))
        if m_[0]>=14 and any(j_==-m_[1] and (5 if j_==set1 else 12)<=sec-a_<=(25 if j_==set1 else 40) for a_,j_ in HITS):
            j_=-m_[1]
            if j_>set1:
                for L_s in (songs_,TX,GP): L_s.insert(set1,L_s.pop(j_))
                SK.update(songs_[q][0] for q in range(set1+1,j_+1))
            i=set1; s=None;""")
        src=src.replace("GUESS=None; SUNG=False;","GUESS=None; HITS=[]; SUNG=False;")
    if level>=22:  # P118: a line two songs share started the next one, but the old one is sung on: go back
        rep("""            SK.update(songs_[q][0] for q in range(p_+1,j_+1)); i=p_; s=None""","""            SK.update(songs_[q][0] for q in range(p_+1,j_+1) if songs_[q][0]!=BH_); LEFT=dict(i=i,to=p_,at=sec,hit=[]) if heard else None; i=p_; s=None""")
        rep("""    # any later song of this part of the service, not only the next
""","""    if LEFT is not None and (sec-LEFT['at']>LF_[0] or i!=LEFT['to']): LEFT=None
    if LEFT is not None and svc.phase!='sermon':
        L_=''.join(c for _,c,_ in s.evidence.letters(t-t0-8000)); a_=SW(L_,TX[LEFT['i']]) if len(L_)>=8 else 0; b_=SW(L_,TX[i]) if len(L_)>=8 else 0
        if a_>=max(LF_[1],b_+LF_[2]): LEFT['hit'].append(sec)
        elif b_>=max(LF_[1],a_+LF_[2]): LEFT['hit']=[]
        if LEFT['hit'] and sec-LEFT['hit'][0]>=LF_[3]:
            i=LEFT['i']; s=None; fresh=True; lastjump=sec; svc.phase='set1' if i<set1 and svc.phase=='between' else svc.phase; tl.append((sec,f"song {i+1} sung again, back from {i+2}")); LEFT=None; OLD=None; RET=i; continue
    # any later song of this part of the service, not only the next
""")
        rep("j_=best[1]; p_=i+1 if heard else i\n","""j_=best[1]; short_=heard and HS is not None and sec-HS<45; p_=i+1 if heard and not short_ else i
            if short_: out[:]=[(o_[0],i+1,*o_[2:]) if o_[1]==i and o_[0]>=HS-3 else o_ for o_ in out]; tl.append((sec,f'put behind {i+2}')); heard=False; SK.discard(songs_[j_][0]); BH_=songs_[i][0]; svc.phase='set1' if i<set1 and svc.phase=='between' else svc.phase
            else: BH_=None
""")
        rep("""    if step.in_song and not heard and step.report.sure>.7:
        heard=True
""","""    if step.in_song and not heard and step.report.sure>.7:
        heard=True; HS=sec
""")
        rep("s,t0=new_session(i,t-1000); heard=loose=False; talk=far=0","s,t0=new_session(i,t-1000); heard=loose=False; talk=far=0; heard=RET==i; HS=sec-99 if heard else HS; RET=None")
        rep("""i+=1; s=None; fresh=s_next(step,sec)""","""i+=1; s=None; LEFT=dict(i=i-1,to=i,at=sec,hit=[]) if (i<set1 or i>set1) and i<len(songs_) else None; fresh=s_next(step,sec)""")
        src=src.replace("GUESS=None; HITS=[]; SUNG=False;","GUESS=None; HITS=[]; LEFT=None; RET=None; HS=None; LF_=[float(q) for q in os.environ.get('LF','90,14,6,6').split(',')]; SUNG=False;")
    if level>=23: rep("import det8 as det4","import det9 as det4")  # P119
    if level>=24:  # P121: communion goes: explained, a song, bread and cup, the last song, blessing
        rep("and svc.rate(sec,60)>=1.9 and not TABLE(sec): svc.phase='closing'","and svc.rate(sec,60)>=1.9 and not TABLE(sec) and not (svc.communion and 'communion' in svc.done and i==set1+1 and sec-svc.songend<270): svc.phase='closing'")
    if level>=25:  # P125: a jump that was taken back leaves no trace
        a_="        if best[1]>=0 and best[0]>=max(14,own+6):\n"
        rep(a_,a_+"""            if JT is not None and i<len(songs_) and JT[0]==songs_[i][0] and (not heard or HS is not None and sec-HS<45):
                tg_=songs_[best[1]][0]; cu_=JT[0]; e_=set1 if i<set1 else len(songs_); SK.difference_update(JT[1]); pm_=sorted(range(i,e_),key=lambda q:ORD.get(songs_[q][0],q))
                for L_s in (songs_,TX,GP): L_s[i:e_]=[L_s[q] for q in pm_]
                nm_=[x_[0] for x_ in songs_]; k_=nm_.index(cu_); best=(best[0],nm_.index(tg_)); out[:]=[(o_[0],k_,*o_[2:]) if o_[1]==i and o_[0]>=JT[2]-3 else o_ for o_ in out]; tl.append((sec,f'put behind {k_+1}')); heard=False; JT=None; svc.phase='set1' if i<set1 and svc.phase=='between' else svc.phase
""")
        rep("            SK.update(songs_[q][0] for q in range(p_+1,j_+1) if songs_[q][0]!=BH_); LEFT=","            JT=(songs_[p_][0],{songs_[q][0] for q in range(p_+1,j_+1)}-SK,sec); SK.update(songs_[q][0] for q in range(p_+1,j_+1) if songs_[q][0]!=BH_); LEFT=")
        src=src.replace("LEFT=None; RET=None; HS=None;","LEFT=None; RET=None; HS=None; JT=None; ORD={x_[0]:q for q,x_ in enumerate(songs_)};")
    if level>=26:  # P131: the words that announce the blessing count from 150 s after the sermon, whatever song Seeker believes in
        rep("        if BLES.search(tail) and svc.phase in('response','closing') and (i==len(songs_)-1 or not here) and 'blessing' not in svc.done and (not here or far>=.8*len(songs_[i][2].order)):",
            "        if 'after-sermon' in svc.done and (BLES.search(tail) or det4.BLESS.search(' '.join(k.lower() for _,k in words[max(0,wi-7):wi]))) and svc.phase in('response','closing') and i>=set1 and 'blessing' not in svc.done and a-next(t_ for t_,x_ in svc.out if x_=='after-sermon')>150:")
    return src
