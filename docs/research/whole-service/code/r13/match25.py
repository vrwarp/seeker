"""Which service is each video? Letters of the probes against the words of all songs of the year."""
import sys,os,glob,pickle,collections; import numpy as np; B='/WORK/'; sys.path[:0]=['/SEEKER/ears']
from seeker_ears.letters import clean; from seeker_ears.afterwards import INDEX,BLANK
Y=os.path.expanduser('~/.cache/seeker-trials/y25/'); P=pickle.load(open(B+'r13/plans25.pkl','rb')); nm={c:x for x,c in INDEX.items()}; G=8
SONG={}
for n,L in P:
    for s in L: SONG.setdefault(s['title'],[clean(x).replace(' ','') for x in s['slides'] if clean(x)])
grams=collections.defaultdict(set)
for t,sl in SONG.items():
    a=''.join(sl)
    for i in range(len(a)-G+1): grams[a[i:i+G]].add(t)
def greedy(p): b=p.argmax(1); return ''.join(nm.get(int(q),'') for q,r in zip(b,np.r_[BLANK,b[:-1]]) if q!=r and q>4).replace(' ','')
def probes(f):
    z=np.load(f); o=[]
    for t,p in zip(z['t'],z['p']):
        h=greedy(p.astype(np.float32)); c=collections.Counter()
        for i in range(len(h)-G+1):
            s=grams.get(h[i:i+G]); 
            if s:
                for x in s: c[x]+=1/len(s)
        o.append((int(t)//1000,c,len(h)))
    return o
def service(f):
    pr=probes(f); ev=collections.Counter()
    for t,c,_ in pr:
        for s,v in c.items():
            if v>=2: ev[s]+=min(v,12)
    R=[]
    for n,L in P:
        T={s['title'] for s in L}
        if not T: continue
        inn=sum(min(ev[t],25)/25 for t in T)/len(T); out=sum(min(v,25)/25 for s,v in ev.items() if s not in T and v>=8); R.append((inn-.25*out,inn,out,n))
    R.sort(reverse=True); return pr,ev,R
if __name__=='__main__':
    used=collections.defaultdict(list); rows=[]
    for f in sorted(glob.glob(Y+'probe/*.npz')):
        n=os.path.basename(f)[:-4]; pr,ev,R=service(f); a,b=R[:2]; used[a[3]].append(n); rows.append((n,a,b,ev)); print(n.ljust(5),a[3][:24].ljust(24),f'{a[0]:.2f} (songs heard {a[1]:.2f}, others {a[2]:.1f})  next: {b[3][:20]} {b[0]:.2f}','| heard',', '.join(f'{s[:14]} {v:.0f}' for s,v in ev.most_common(7)))
    print('twice:',{k:v for k,v in used.items() if len(v)>1}); pickle.dump(rows,open(B+'r13/match25.pkl','wb'))
