import sys,json,glob,os,re,math,collections; from det import words; from lt import services
G='/SEEKER/golden-data/'; n_=lambda s:re.sub("[^a-z ]",'',s.lower().replace("'",'').replace('\n',' ')).split()
L=[]; D=services()
for k_,v_ in dict(s21='*purity*',s13='unexpected*',s06='what-greatness*').items():
    D.setdefault(k_,(glob.glob(G+v_) or [''])[0])
for p in sorted(glob.glob(G+'*/*/song.json')+glob.glob(os.path.expanduser('~/.cache/seeker-trials/y25/e2e/*/*/song.json'))):
    s=json.load(open(p)); w=[n_(x['text']) for x in s['slides']]; g=set()
    for l in w: g|=set(zip(l,l[1:]))|set(zip(l,l[1:],l[2:]))
    if len(g)<15: continue
    c=os.path.dirname(p)+'/clip.json'; q=[z for z in s.get('sung',[]) if z['slide'] is not None]; t=None
    if os.path.exists(c) and q: a=json.load(open(c))['clip'][0]; t=((a+q[0]['startMs'])/1000,(a+q[-1]['endMs'])/1000)
    L.append([os.path.dirname(os.path.dirname(p)),p.split('/')[-2],g,t])
# one entry per song: the same lyrics on several Sundays are one
grp=[]
for x in L:
    for k in grp:
        if len(x[2]&k[0])>=.5*min(len(x[2]),len(k[0])): k[0]|=x[2]; k[1].append(x); break
    else: grp.append([set(x[2]),[x]])
df=collections.Counter(b for g,_ in grp for b in g); wt={b:math.log(1+len(grp)/c)*(1 if len(b)==2 else 2) for b,c in df.items()}
print(len(L),'recordings,',len(grp),'different songs')
def scan(W,a,b,win=45):
    """(t, best, score, second) each second, from words of the last `win` s, not before a"""
    W=[(t+2,w) for t,w in ((t,''.join(n_(w))) for t,w in W) if w and a-2<=t<=b]; o=[]
    for t in range(int(a)+4,int(b)):
        w=[k for x,k in W if t-win<x<=t]; h=set(zip(w,w[1:]))|set(zip(w,w[1:],w[2:])); s=sorted(((sum(wt[x] for x in h&g),i) for i,(g,_) in enumerate(grp)),reverse=True); o.append((t,s[0][1],s[0][0],s[1][0]))
    return o
def first(o,S,R): return next(((t,i) for t,i,s,z in o if s>=S and s>=R*max(z,1)),None)
def test(days):
    SONG=[];TALK=[]
    for d in days:
        W=words(d); mine=sorted((x[3],x[1]) for x in L if x[0]==D[d].rstrip('/') and x[3])
        for (a,b),n in mine: SONG.append((next(i for i,(g,l) in enumerate(grp) if any(x[1]==n and x[0]==D[d].rstrip('/') for x in l)),n,a,scan(W,a-3,b)))
        E=[0]+[b for (a,b),_ in mine]; B=[a for (a,b),_ in mine]+[W[-1][0]]
        for e,b in zip(E,B):
            if b-e>20: TALK.append((d,e,scan(W,e+3,b-3)))
    return SONG,TALK
def show(X,S,R):
    SONG,TALK=X; r=[(first(o,S,R),i,a) for i,n,a,o in SONG]; dl=sorted(f[0]-a for f,i,a in r if f and f[1]==i); 
    al=0; sec=0
    for d,e,o in TALK:
        last=-99; sec+=len(o)
        for t,i,s,z in o:
            if s>=S and s>=R*max(z,1): al+=t-last>60; last=t
    print(f'score {S} ahead x{R}: named right {len(dl)} of {len(SONG)}, wrong {sum(bool(f) and f[1]!=i for f,i,a in r)}, silent {sum(not f for f,i,a in r)} | after its first word: median {dl[len(dl)//2]:.0f} s, 80% within {dl[int(.8*len(dl))]:.0f}, worst {dl[-1]:.0f} | in {sec/60:.0f} min of talk: {al} false')
if __name__=='__main__':
    X=test('dec nov hum n09 o05 o19 o26 s28 s21 s13'.split())
    for S in (15,25,40,60): 
        for R in (1.5,2.5): show(X,S,R)
    import pickle; pickle.dump(X,open('ident.pkl','wb'))
