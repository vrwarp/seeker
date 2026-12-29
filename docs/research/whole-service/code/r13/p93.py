import sys; sys.path[:0]=['r13','r12']; from p91b import *; from swalign import sw; from seeker_ears.letters import clean as _cl
import pickle; B_=lambda q:np.frombuffer(q.encode('latin1','ignore'),np.uint8)
def past_songs():
    f='r13/past93.pkl'
    if os.path.exists(f): return pickle.load(open(f,'rb'))
    R=[]; LK=json.load(open('r13/LOCKED.json')); LK=set(LK['y25']+LK['y24'])
    for yr in ('y24','y25'):
        for p in sorted(glob.glob(os.path.expanduser(f'~/.cache/seeker-trials/{yr}/songs/*/*.npz'))):
            z=np.load(p); st=json.loads(str(z['starts'])); day=p.split('/')[-2]
            if len(st)>=5: R.append((day,[nrm(x) for x,_ in st]))
    for d,q in dict(dec='1220',hum='1101',nov='1122',n09='1108',o26='1025',o19='1018',o05='1004',s28='0927').items():
        for s in songs26(d,'fullv14')[1]: R.append(('2026'+q,[nrm(s['tx'].get(k) or '') for _,_,k in s['sung']]))
    pickle.dump(R,open(f,'wb')); return R
DAY=dict(dec='1220',hum='1101',nov='1122',n09='1108',o26='1025',o19='1018',o05='1004',s28='0927')
def ways(d,S,R,past=True):
    """after slide a: every slide that has followed it, on today's sheet or on an earlier Sunday"""
    day='20'+d[1:] if d[0]=='y' else '2026'+DAY[d]; o=[]
    for s in S:
        tx={k:nrm(v or '') for k,v in s['tx'].items() if v}; W={}; P=s['plan']; first={}; [first.setdefault(v,k) for k,v in tx.items()]
        f=lambda x,c={}: c.setdefault(x,first.get(x) if x in first else next((k for k,v in tx.items() if al(v,x)),None))
        for a,b in zip(P,P[1:]): W.setdefault(a,set()).add(b)
        if past:
            n=0
            for dd,q in sorted((r for r in R if r[0]<day or (os.environ.get('ANYW') and r[0]!=day)),key=lambda r:-int(r[0])):
                m=[f(x) for x in q]
                if sum(x is not None for x in m)<.7*len(m) or len(set(m)-{None})<.5*len(set(P)): continue
                for a,b in zip(m,m[1:]):
                    if a is not None and b is not None: W.setdefault(a,set()).add(b)
                n+=1
                if n>=4: break
        o.append(W)
    return o
def prepare(d,get,R):
    T,S,s1=get(d)[:3]; A=screen(d,T,S,s1); return d,T,S,A,ways(d,S,R),{t:p for t,p in heard(d).items()},[{k:B_(_cl(v or '').replace(' ','')) for k,v in s['tx'].items() if v} for s in S]
def follow(Z,S0=1.5,P=7,L=4,U=4,LEN=10,own=True,strict=None,MIN=2,again=None):
    d,T,S,A,W,H,TP=Z; B=list(A); N=[]; cur=None; a=None; tu=0; jump=None; cache={}
    def letters(t0,t):
        o=[]
        for c in range(int(t0),int(t)):
            g=min(int(t),c+2)
            if g in H: p=H[g]; e=len(p)-50*(g-c-1); o.append(p[max(0,e-50):e])
        return text(np.concatenate(o)) if o else ''
    def pts(i,k,h):
        q=TP[i].get(k); return 0 if q is None else sw(h,q)
    for q in range(len(A)):
        u=A[q]; t=q/2
        if u!=cur:
            if u and u[0]!='open' and cur and cur[0]==u[0] and u[1]!=cur[1]: a=(jump or cur)[1]
            elif u and u[0]!='open' and (not cur or cur[0]!=u[0]): a=None
            cur=u; tu=t; jump=None
        if jump and again and q%2==0 and t-tu>=S0+MIN:
            i,k=jump; h=letters(max(tu+S0,t-again[2]),t)
            if len(h)>=again[0]:
                same=set(S[i]['same'].get(k,())); C={u[1]}|W[i].get(k,set()); C={c for c in C if c!=k and c not in same and c in TP[i]}; me=pts(i,k,h); r=sorted(((pts(i,c,h),c==u[1],c) for c in C),reverse=True)
                if r and r[0][0]>=again[0] and r[0][0]-me>=again[1]:
                    N.append((t,i,k,r[0][2],r[0][0],me)); tu=t; jump=None if r[0][2]==u[1] else (i,r[0][2])
                    if jump is None: a=k; B[q]=u; continue
        if jump: B[q]=jump; continue
        if not u or u[0]=='open' or a is None or q%2 or t-tu<S0+MIN: continue
        i,k=u; h=letters(max(tu+S0,t-LEN),t); 
        if len(h)<P: continue
        same=set(S[i]['same'].get(k,())); C=({a} if own else set())|W[i].get(a,set()); C={c for c in C if c!=k and c not in same and c in TP[i]}
        me=pts(i,k,h); nx=max([pts(i,c,h) for c in W[i].get(k,()) if c not in C] or [0])
        if C and me<=U:
            r=sorted(((pts(i,c,h),c) for c in C),reverse=True); p,c=r[0]
            if p>=P and p-max(me,nx)>=L: jump=(i,c); N.append((t,i,k,c,p,me)); B[q]=jump; tu=t; continue
        if strict:
            r=max(((pts(i,c,h),c) for c in TP[i] if c!=k and c not in same),default=(0,None))
            if r[0]>=strict[0] and r[0]-me>=strict[1]: jump=(i,r[1]); N.append((t,i,k,r[1],r[0],me)); B[q]=jump; tu=t
    return B,N
def wrongs(S,F):
    """wrong seconds on and off the sheet, right seconds"""
    on=off=0
    for i,s in enumerate(S):
        sg=s['sung']
        if len(sg)<4: continue
        tx={k:nrm(v or '') for k,v in s['tx'].items()}; pl=s.setdefault('_pl',places(s['plan'],[k for _,_,k in sg],tx)); n=len(s['plan']); last=True
        for x,(t0,t1,b) in enumerate(sg):
            w=sum(.5 for q in range(int((t0+1)*2),int((t1-.5)*2)) if not(q<len(F) and F[q] and F[q][0]==i and (F[q][1]==b or F[q][1] in s['same'].get(b,()) or al(tx.get(F[q][1],''),tx[b])))); st=x==0 or (pl[x]==pl[x-1]+1 and pl[x-1]<n)
            if st and last: on+=w
            else: off+=w
            last=st
    return on,off
def table(ZZ,cfgs):
    for nm,o in cfgs:
        a=b=n=good=bad=0
        for Z in ZZ:
            B,N=(Z[3],[]) if o is None else follow(Z,**o); F0=flat(Z[2],Z[3]); F=flat(Z[2],B); x,y=wrongs(Z[2],F); a+=x; b+=y; n+=len(N)
            for t,i,k,c,p,me in N:
                r=[z for z in Z[2][i]['sung'] if z[0]-1<=t+.5<=z[1]+1.5]; tx=Z[2][i]['tx']; e=lambda u:any(u==z[2] or u in Z[2][i]['same'].get(z[2],()) for z in r); good+=e(c); bad+=e(k) and not e(c)
        print(nm.ljust(34),f'wrong s: on the sheet {a:.0f}, off {b:.0f}, all {a+b:.0f} | jumps {n}, onto the right slide {good}, off a right one {bad}',flush=True)
SETS={'2024':(('y240915','y241006','y241027','y241103','y241117'),lambda d:songs25(d,os.environ.get('CFG25','fullqv21'))),'practice':(('dec','hum','nov','n09','o26','o19','o05','s28'),lambda d:songs26(d,os.environ.get('CFG26','fullv14'))),'2025':(('y250629','y250706','y250803','y251102','y251109','y251228','y250105','y251005','y250608'),lambda d:songs25(d,os.environ.get('CFG25','fullv19')))}
if __name__=='__main__':
    R=past_songs()
    for g in sys.argv[1].split(','):
        ZZ=[prepare(d,SETS[g][1],R) for d in SETS[g][0]]; print('==',g)
        table(ZZ,[('as is',None)]+[(c,eval(f'dict({c})')) for c in sys.argv[2:]])
