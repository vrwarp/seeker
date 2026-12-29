"""The operator of a 2025 service, from what the video shows; scored by the same rules as Seeker."""
import sys; cfg=sys.argv[1]; sys.argv=['x',cfg]; sys.path[:0]=['r13','r12']; src=open('r13/words25keyL.py').read(); exec(src[:src.index("if __name__=='__main__'")]); from swalign import sw
B=lambda s:np.frombuffer(cl(s).replace(' ','').encode('latin1','ignore'),np.uint8)
LK=json.load(open('r13/LOCKED.json')); LK=set(LK['y25']+LK['y24']); VD={}
for l in open(Y+'results.jsonl'): r=json.loads(l); VD[r['service'][:8]]=r['video']
def oper(day,q,off,L):
    s=json.load(open(q)); T={x['index']:B(x['text']) for x in s['slides'] if x['text']}; o=[]; up=0; hit=n=0
    for a,b,t in json.load(open(f'{Y}cap/{VD[day]}.json')):
        if b/1000<off-3 or a/1000>off+L/1000+3: continue
        h=cl(t).replace(' ',''); n+=1
        if len(h)<4: k=None
        else:
            sc=sorted(((sw(h,v),i) for i,v in T.items()),reverse=True); k=sc[0][1] if sc and sc[0][0]>=.6*min(len(h),len(T[sc[0][1]])) and sc[0][0]>=6 else None
            if k is not None:
                same=[i for v,i in sc if v>=sc[0][0]-1]; k=up if up in same else k; hit+=1
        if k is None and len(h)>=4: continue
        k=k or 0
        if k!=up: o.append((round(a-off*1000),k)); up=k
    return o,hit,n
if __name__=='__main__':
    N=[];A=[];O=[]
    for f in sorted(glob.glob('r13/e2e25-y25*-'+cfg+'.pkl')):
        d=os.path.basename(f).split('-')[1]; day='20'+d[1:]
        if day in LK or not os.path.exists(f'{Y}cap/{VD[day]}.json'): continue
        a,b=go(d,cfg); h=[0,0]; oo=[]
        for n in a:
            q=ME[n]['path']; nm=os.path.basename(os.path.dirname(q)); z=np.load(f'{Y}songs/{day}/{nm}.npz'); x,u,v=oper(day,q,int(z['offset']),len(z['letters'])*20); oo.append(x); h[0]+=u; h[1]+=v; add(q,f'{Y}songs/{day}/{nm}.npz',glob.glob(f"{Y}e2e/{d}/{nm[0]}-*/song.json")[0])
        N+=a; A+=b; O+=oo; print(day,'captions matched',h[0],'of',h[1],'changes by the operator',[len(x) for x in oo])
    sys.modules['linecost'].CACHE.clear()
    for nm,X in ((cfg,A),('operator',O)):
        R=score2(N,X,'op'+nm); print(nm.ljust(10),len(N),'songs',line(count(R)))
