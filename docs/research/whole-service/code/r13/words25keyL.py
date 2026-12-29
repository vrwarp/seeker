"""Line and word times for the 2025 key: slide words lined up with the letters heard (letters saved with the import). Writes 'words' and slide line breaks into y25/gd/*/*/song.json copies (gdw)."""
import sys; sys.path.insert(0,'r13'); from svcslides import *; import difflib,shutil
from seeker_ears.listener import SYMBOLS as SY; from seeker_ears.letters import clean as cl
from seeker_ears.letters import longest_run,packed
longest_run_=lambda h,q: longest_run(h,packed(q))
def times(let,a,b):
    p=let[int(a/20):int(b/20)].argmax(1); o=[]
    for k,(q,r) in enumerate(zip(p,np.r_[-1,p[:-1]])):
        if q!=r and SY[q] and SY[q]!=' ': o.append((SY[q],a+k*20))
    return o
import pickle as _pk
LB={plans12.norm(v):v for v in _pk.load(open('r13/linebreaks.pkl','rb')).values()}
def add(path,npz,src):
    s=json.load(open(path)); z=np.load(npz); let=z['letters'].astype(np.float32); e=json.load(open(src)); T={plans12.norm(x['text']):x['text'] for x in e['slides'] if x['text']}; ok=n=0; T.update({k:v for k,v in LB.items() if k in T or any(plans12.alike(k,q) for q in T)})
    for x in s['slides']:
        t=T.get(plans12.norm(x['text'])) or next((v for k,v in sorted(T.items(),key=lambda a:-a[1].count('\n')) if plans12.alike(k,plans12.norm(x['text']))),None)
        if t: x['text']=t
    tx={x['index']:x['text'] for x in s['slides']}
    for i,q in enumerate(s['sung']):
        nx=s['sung'][i+1]['startMs'] if i+1<len(s['sung']) else q['lastWordMs']+500; H=times(let,q['startMs']-200,nx); W=[w for l in tx[q['slide']].split('\n') for w in cl(l).split()]; f=''.join(W); at=[None]*len(f)
        for a,b,m in difflib.SequenceMatcher(None,f,''.join(c for c,_ in H),autojunk=False).get_matching_blocks():
            if m>=2:
                for k in range(m): at[a+k]=H[b+k][1]
        have=[k for k,v in enumerate(at) if v is not None]; n+=1
        if len(have)<.45*len(f): q['words']=[]; continue
        ok+=1; full=np.interp(range(len(f)),have,[at[k] for k in have]); c=0; q['words']=[]
        for w in W: q['words'].append(dict(t=int(full[c]),end=int(full[c+len(w)-1])+60,text=w)); c+=len(w)
    json.dump(s,open(path,'w')); return ok,n
if __name__=='__main__':
    A=B=0; cfgs=sys.argv[1].split(','); days=[d for d in sorted({os.path.basename(f).split('-')[1] for f in glob.glob('r13/e2e25-y*-full.pkl')}) if all(os.path.exists(f'r13/e2e25-{d}-{c}.pkl') for c in cfgs)]
    for c in cfgs:
        N=[];O=[]
        for d in days: a,b=go(d,c); N+=a; O+=b
        if c==cfgs[0]:
            for n in N:
                m=ME[n]; nm=os.path.basename(os.path.dirname(m['path'])); g=f"{Y}songs/{m['date']}/{nm}.npz"; e=glob.glob(f"{Y}e2e/y{m['date'][2:]}/{nm[0]}-*/song.json")[0]; o,t=add(m['path'],g,e); A+=o; B+=t
            print('slides with line times',A,'of',B)
        R=score2(N,O,'w'+c); sys.modules['linecost'].CACHE.clear(); mark(R); print(c.ljust(9),len(days),'services',len(N),'songs',line(count(R)))
        K=collections.Counter(); KT=collections.Counter()
        for r in R:
            m=ME[r['song']]; s=json.load(open(m['path'])); S=s['sung']; tx={x['index']:x['text'] for x in s['slides']}; e=json.load(open(glob.glob(f"{Y}e2e/y{m['date'][2:]}/{os.path.basename(os.path.dirname(m['path']))[0]}-*/song.json")[0])); ex={x['index']:x['text'] for x in e['slides']}; P=[plans12.norm(ex.get(k,'')) for k in e['plan']]; let=None
            for w in r['wrongs']:
                t,k=w['t'],w['slide']; a=[x for x in S if x['startMs']<=t+1500]; b=[x for x in S if x['startMs']>t+1500]; nk=plans12.norm(tx.get(k,'')); pa=plans12.norm(tx[a[-1]['slide']]) if a else None; pb=plans12.norm(tx[b[0]['slide']]) if b else None
                if k==0 or not nk: K['blank before the first slide' if not a or t<=0 else 'blank'] +=1; continue
                if let is None: let=np.load(f"{Y}songs/{m['date']}/{os.path.basename(os.path.dirname(m['path']))}.npz")['letters'].astype(np.float32)
                h=''.join(c_ for c_,_ in times(let,max(0,t-500),min(len(let)*20,t+max(w.get('exposedMs') or 0,4000)+2500))); q=nk.replace(' ',''); run=longest_run_(h,q); own=run>=min(9,int(.5*len(q)))
                K['its words WERE sung then (key has a gap)' if own else 'not sung then: a real mistake']+=1
                if not own and c==cfgs[-1]: KT[(m['date'],os.path.basename(os.path.dirname(m['path']))[:16],round(t/1000),k,round((w.get('exposedMs') or 0)/1000,1))]+=1
        print('   ',dict(K),'| sum',sum(K.values()))
    print([k for k in KT])
