"""Where are we in the service? Live rules on words (each known LAG after it was said) and on songs being heard.
Plan: number of songs in the first set, offering before its last song, announcements or not, communion or not, response songs.
Events out: (time shown, what). what: offering | sermon (hand over to the speaker) | after-sermon (take back) | communion | blessing | end."""
import json,re,glob,os,sys; from det import words; from lt import services
EXTRA={'o26':[(3788.,4030.)]}  # a response song the answer key lacks
THICK=7.; LAG=2.0; MIN_SERMON=18*60
OFF=re.compile(r"\b(time of (free ?\w* )?offering|(in|of|our|your|the|through) (tithes and )?offerings?|offering (this|if|bag)|give (our|your|his|my)? ?tithes|obligated to give)\b"); OFFW=re.compile(r"\b(offerings?|tithes?|ushers?|obligated)\b")
OPEN=re.compile(r"\b(let'?s pray|let us pray|let me pray|join me in prayer|pray with me|(bow|close) (your|our) (heads?|eyes)|(heavenly|dear|gracious|holy|healy|heavely|hevenly|healin) (father|god|lord|jesus)|father god|lord god|father we|lord we|lord jesus|god we (just )?(thank|pray|ask|come))\b")
AMEN={'amen','amenen','aen','aman','ayen','aamen'}
CLOSE=re.compile(r"\b(a?amen|aen|aman|in (your|jesus'?|his|the|christ'?s?)( \w+){0,3} name( we)?( \w+)? (pray|amen|aen)|name of jesus|jesus'? name)\b")
COMM=re.compile(r"\b(communion|bread and( \w+){0,2} cup|lord'?s (table|supper)|(taking|take|receive) the bread)\b")
BLESS=re.compile(r"\b(benediction|receive (a|this|the|god'?s|his|our)( \w+){0,2} (blessing|word|benediction)|word of scripture|(a|the|final|closing) blessing|close our time|may the lord bless|the lord bless you|go in peace)\b")
WELC=re.compile(r"\b(welcome to CHURCH|my name is|(some|few|couple)( \w+)? announcements?|upcoming events?|qr code)\b")
GIVE={'offering':2,'offerings':2,'tithes':2,'tithe':2,'ushers':1.5,'usher':1.5,'obligated':1.5,'visiting':1,'give':.7,'bags':1,'bag':1,'pass':.5,'passing':.7,'free':.3,'will':.1,'portion':.7,'church':.3,'guest':.7,'generosity':1}
PR={'lord':1,'father':1,'heavenly':1,'god':.5,'jesus':.5,'you':.3,'your':.4,'thank':.7,'pray':1,'we':.1,'us':.1}
YOU={'you','your','lord','father','thank'}
def songs(d):
    o=[]
    for f in sorted(glob.glob(services()[d]+'/*/song.json')):
        p=os.path.dirname(f); c=json.load(open(p+'/clip.json'))['clip'][0]; s=[q for q in json.load(open(f))['sung'] if q['slide'] is not None]
        o.append((round((c+s[0]['startMs'])/1000,1),round((c+s[-1]['endMs'])/1000,1)))
    return sorted(o+EXTRA.get(d,[]))
NAME=re.compile(r"\b(in|this|by|the)( \w+'?s?){0,3} name( of)?( jesus| christ)?$|\bname (we|i) pray$|\bpray this$")
class Service:
    """Feed words in order with .word(t_known, w) and song news with .song(t_known, i, 'start'|'end')."""
    def __init__(s,set1,total,communion=False,announce=False): s.set1,s.total,s.communion,s.announce=set1,total,communion,announce; s.phase='set1'; s.i=-1; s.singing=False; s.out=[]; s.W=[]; s.offered=False; s.pray=None; s.since=0; s.songend=0; s.done=set(); s.named=-99; s.off=s.sure=False; s.low=0; s.bless=0; s.Y=[]; s.R=[]
    def rate(s,t,w):
        """Words a second over the last w seconds: singing 0.9, talk 2.5, whatever is sung."""
        return sum(a>t-w for a in s.R)/w
    cm=-999; soft=-999
    def say(s,t,k):
        s.out.append((round(t,1),k)); s.done.add(k)
        if k=='after-sermon' and s.communion and t-s.cm<300 and 'communion' not in s.done: s.out.append((round(t,1),'communion')); s.done.add('communion')
    #  what was said of communion inside the sermon counts once the screen is taken back
    def song(s,t,i,k):
        s.singing=k=='start'
        if k=='start':
            s.i=i; s.pray=None
            if s.phase in('sermon','communion') and i>=s.set1: s.phase='response'; 'after-sermon' in s.done or s.say(t,'after-sermon')
        else:
            s.songend=t
            if i==s.set1-1 and s.phase=='set1': s.phase='between'; s.since=t
            if i==s.total-1 and i>=s.set1: s.phase='closing'; s.since=t
    def tick(s,t):
        """Once a second: what silence says. Only words that arrived count."""
        if 'blessing' in s.done and 'end' not in s.done and not s.sure:
            g=t-s.bless; w=min(30,g); k=sum(a>t-w for a in s.R)
            if not s.off:
                s.low=s.low+1 if g>=15 and k/w<1.4 and k>=6 else 0
                if s.low>=5: s.off=True; s.out.append((round(t,1),'withdrawn'))
            elif s.rate(t,20)>=1.9: s.off=False; s.low=0; s.bless=t-15; s.out.append((round(t,1),'blessing-again'))
        if not s.W or s.singing: return
        q=t-s.W[-1][0]; w=sum(PR.get(k,0) for a,k in s.W if a>s.W[-1][0]-25)
        if s.pray is not None and (q>=10 and s.W[-1][0]-s.pray>=6 and w>=3.5 or q>=3 and s.W[-1][0]-s.named<=1.5):
            if s.phase=='between' and s.W[-1][0]>s.songend+4: s.phase='sermon'; s.since=t; s.say(t,'sermon'); s.pray=None
            elif s.phase=='sermon' and t-s.since>MIN_SERMON: 'after-sermon' in s.done or s.say(t,'after-sermon'); s.phase='communion' if s.communion else 'response'; s.pray=None
        if s.phase=='closing' and 'blessing' in s.done and not s.off and 'end' not in s.done and q>=10 and s.W[-1][0]-s.since>40 and s.rate(s.W[-1][0],20)>=1.5: s.say(t,'end')
    def word(s,t,w):
        s.R.append(t); s.R=[x for x in s.R if x>t-200]
        if 'blessing' in s.done and re.search(r'\b(benediction|receive (a|the) (blessing|benediction))$',' '.join(k for _,k in s.W[-5:])+' '+w):
            s.sure=True
            if s.off: s.off=False; s.bless=t; s.out.append((round(t,1),'blessing-again'))
        s.W.append((t,w)); s.W=[x for x in s.W if x[0]>t-40]; s.Y=[x for x in s.Y if x>t-240]+[t]*(w.strip("'") in YOU)
        tail=lambda n:' '.join(k for _,k in s.W[-n:]); you=sum(k in YOU for a,k in s.W if a>t-20)
        if s.phase=='set1' and not s.offered and not s.singing and s.i<s.set1:
            m=OFF.search(tail(6))
            if m or sum(GIVE.get(k,0) for k in {k for a,k in s.W if a>max(t-22,s.songend-2)})>=3: s.offered=True; s.say(t,'offering')
        if s.pray is not None and t-s.pray>=6 and NAME.search(tail(6)): s.named=t
        # prayers
        if s.pray is None and OPEN.search(tail(5)) : s.pray=t
        dens=sum(PR.get(k,0) for a,k in s.W if a>t-20); 
        if s.pray is None and dens>=(8 if s.phase!='sermon' else 9): s.pray=t-15
        ended=s.pray is not None and t-s.pray>=6 and CLOSE.search(tail(7))
        if s.pray is None and CLOSE.search(tail(7)):  # the opening was not made out: what was said in the last 40 s tells
            if sum(PR.get(k,0) for a,k in s.W if k!='we' and k!='us')>=THICK and sum(k in YOU for a,k in s.W)>=4: s.pray=t-30; ended=True
        if s.pray is not None and t-s.pray>240: s.pray=None
        if s.phase=='between':
            if s.announce and WELC.search(tail(8)) and 'announcements' not in s.done: s.say(t,'announcements'); s.pray=None
            if s.named>s.songend+4 and t-s.named>3: ended=True  # early costs nothing here: the speaker presses the button
            if s.rate(t,15)>=1.3 and (ended or tail(1) in AMEN and t-s.songend>4) or t-s.since>(600 if 'announcements' in s.done else 60) and s.rate(t,20)>=1.8: s.phase='sermon'; s.since=t; s.say(t,'sermon'); s.pray=None
            return
        if s.phase=='sermon' and t-s.since>MIN_SERMON:
            if ended and sum(a>s.pray-1 for a in s.Y)>=5:
                s.pray=None; 'after-sermon' in s.done or s.say(t,'after-sermon'); s.phase='communion' if s.communion else 'response' if s.total>s.set1 else 'closing'; s.since=t if s.phase=='closing' else s.since; return
            if ended: s.soft=t  # a prayer closed, but too few words of it were heard to be sure
        if s.communion and 'communion' not in s.done and COMM.search(tail(6)):
            if s.phase=='sermon' and 'after-sermon' not in s.done:
                s.cm=t
                if t-s.soft<60: s.phase='communion'; s.pray=None; s.say(t,'after-sermon'); return
            elif s.phase in('communion','response') and not s.singing: s.say(t,'communion'); return
        if s.phase=='closing' and t-s.since>1:
            if 'blessing' not in s.done and (BLESS.search(tail(7)) or OPEN.search(tail(5)) and s.rate(t,8)>=1.5 or sum(a>max(s.since+1,t-8) for a,k in s.W)>=12 and (s.rate(t,15)>=1.8 or t-s.since<15)): (s.say(t,'blessing'),setattr(s,'bless',t))
            if 'end' not in s.done and 'blessing' in s.done and not s.off and t-s.bless>8 and tail(1) in AMEN and s.rate(t,20)>=1.3: s.say(t,'end')
        if ended: s.pray=None
def run(d,set1,communion=False,announce=False,lag=LAG,log=False):
    S=songs(d); W=words(d); s=Service(set1,len(S),communion,announce); ev=[(t+lag,1,w) for t,w in W]+[(a+2.5,0,(i,'start')) for i,(a,b) in enumerate(S)]+[(b+1.0,0,(i,'end')) for i,(a,b) in enumerate(S)]; ev+=[(float(x),2,None) for x in range(0,int(ev and max(e[0] for e in ev))+15)]; ev.sort(key=lambda x:x[:2])
    for t,k,v in ev: s.tick(t) if k==2 else s.word(t,v) if k else s.song(t,*v)
    return s.out,S
if __name__=='__main__':
    P=dict(dec=(3,),nov=(4,),hum=(4,True),n09=(3,),s28=(4,),o05=(3,),o19=(3,),o26=(4,))
    for d in sys.argv[1:]: o,S=run(d,*P[d]); print(d,'songs',S,'\n    ',o)
