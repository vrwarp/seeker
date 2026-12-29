import sys; sys.path[:0]=['r13','r12']; import re
src=open('r13/open7.py').read(); exec(src[:src.index("Y=os.path.expanduser")])
import base
def truth(d):
    o=[]
    for i,p in enumerate(sorted(glob.glob(D[d]+'/*/song.json'))):
        s=json.load(open(p)); c=json.load(open(os.path.dirname(p)+'/clip.json'))['clip'][0]; tx={x['index']:x['text'] for x in s['slides']}; S=[x for x in s['sung']]; n=p.split('/')[-2]
        if not [x for x in S if x['slide'] is not None]: continue
        op=[((x['t']+c)/1000,x['slide']) for x in (s.get('operator') or [])]; o.append(dict(n=n,tx=tx,sung=[((c+x['startMs'])/1000,(c+x['lastWordMs'])/1000,x['slide']) for x in S if x['slide'] is not None],op=op,clip=[v/1000 for v in json.load(open(os.path.dirname(p)+'/clip.json'))['clip']],p=p))
    return o
nrm=base.plans12.norm; alike=lambda a,b:a==b or (a and b and base.plans12.alike(nrm(a),nrm(b)))
def lanes(d,T,shows):
    """what is up each half second: Seeker, operator; text or None"""
    S=truth(d); N=int(max(max(x[1] for x in s['sung']) for s in S)+60)*2; A=[None]*N; O=[None]*N; PL={}
    new={os.path.realpath(v['path']):n for n,v in json.load(open('r6/new.json')).items()}
    TX=[]
    for s in S:
        nn=new.get(os.path.realpath(s['p']),s['n']); P12=base.plans12.P12
        if nn in P12: s['tx']={**s['tx'],**{int(k):v for k,v in P12[nn]['text'].items()}}
        s['same'],_=base.plans12.same(nn,s['p']); g=base.plans12.song(d,nn,s['p'],'haiku' if nn in base.plans12.P12 or d in('dec','nov') else 'true'); TX.append((g.texts,g.order,s))
    ev=sorted([(t,(i,k)) for t,i,k,_ in T[0]]+[(a,(i,'open')) for i,sh in shows.items() for a,b in sh]+[(b,(i,'shut')) for i,sh in shows.items() for a,b in sh]+[(t,(None,None)) for t,x in T[1] if re.match(r'song \d+ over|offering|sermon|communion|blessing|end',str(x))],key=lambda x:x[0]); cur=None; j=0
    for q in range(N):
        while j<len(ev) and ev[j][0]<=q/2:
            i,k=ev[j][1]; j+=1
            if i is None: cur=None if cur is None or cur[0]=='song' else cur
            elif k=='open': cur=('open',(i,TX[i][1][0])) if i<len(TX) else cur
            elif k=='shut': cur=None if cur and cur[0]=='open' else cur
            elif k is None: cur=None
            elif i<len(TX): cur=('song',(i,k))
        A[q]=cur[1] if cur else None
    for s in S:
        e=s['op']; 
        for (t,k),(u,_) in zip(e,e[1:]+[(s['clip'][1],None)]):
            for q in range(max(0,int(t*2)),min(N,int(u*2))): O[q]=(S.index(s),k) if k is not None and s['tx'].get(k) else None
    return S,A,O
def ok(S,s,u,k): return S[u[0]] is s and (u[1]==k or u[1] in s['same'].get(k,()))
def judge(d,S,L,W):
    w=sorted(t for t,_ in W); C=collections.Counter(); inside=lambda t:any(s['sung'][0][0]-1<=t<=s['sung'][-1][1]+1 for s in S); ser=None
    for s in S:
        for a,b,k in s['sung']:
            for q in range(int((a+1)*2),int((b-.5)*2)):
                C['sung']+=.5; u=L[q]; C['right' if u and ok(S,s,u,k) else 'empty' if not u else 'wrong slide']+=.5
    for q in range(len(L)):
        t=q/2
        if inside(t): continue
        if bisect.bisect_right(w,t+2.5)-bisect.bisect_right(w,t-2.5)>=8:
            C['talk']+=.5; C['lyrics under talk']+=.5*bool(L[q])
    return C
import collections
def seeker(d,f):
    T=pickle.load(open(f,'rb')); W=json.load(open(f'r12/svc/words/{d}.json')); S=gaps(d,0); PL=plans(d); tl=list(T[1])
    for i in range(len(S)):
        t=when(d,i,S,T,PL,4,16,4,.6,(S[i+1][0] if i+1<len(S) else S[i][1]+60))
        if t: tl.append((t,f'song {i+1} over'))
    R,_=run3(d,5,8,9999,(T[0],tl),W,S,SET1[d],{}); return T,{i:r[2] for i,r in enumerate(R)},W
if __name__=='__main__':
    Z=[collections.Counter() for _ in range(3)]
    for d in ('dec','hum','nov','n09','o26','o19','o05','s28'):
        T,sh,W=seeker(d,f'r12/svc/e2e-{d}.pkl'); r=[]
        for z,(nm,s) in enumerate((('before',{}),('with opening rule',sh),('operator',sh))):
            S,A,O=lanes(d,T,s); C=judge(d,S,O if z==2 else A,W); Z[z]+=C; r.append(f"{nm}: right {C['right']/C['sung']:.0%} empty {C['empty']:.0f}s wrong {C['wrong slide']:.0f}s talk-under {C['lyrics under talk']:.0f}s")
        print(d,f"sung {C['sung']:.0f}s",' | '.join(r),flush=True)
    for nm,C in zip(('Seeker before','Seeker + opening rule','operator'),Z): print(nm.ljust(24),f"sung {C['sung']/60:.0f} min: right {C['right']/C['sung']:.1%}, empty {C['empty']/8:.0f} s a service, wrong slide {C['wrong slide']/8:.0f} s, lyrics up under talk {C['lyrics under talk']/8:.0f} s (of {C['talk']/8:.0f} s of talk)")
