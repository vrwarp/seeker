import sys,time; sys.path.insert(0,'r13'); from nightlib import *; from seeker_ears.afterwards import align,was_sung,Keeper; from any import others; import any as an
MH=pickle.load(open('r13/meta-hb.pkl','rb')); DAY=dict(dec='1220',hum='1101',nov='1122',n09='1108',o26='1025',o19='1018',o05='1004',s28='0927',s21='0920',s13='0913')
class NC: rows=np.zeros((0,24),np.float32)
def stitch(f):
    o=f'{S}r13/svc-{os.path.basename(f)[:-4]}.npy'
    if os.path.exists(o): return o
    z=np.load(f); k=Keeper(Path('/tmp'),{1:'a'},[1],NC()); t0=int(z['t'][0])-1000
    for t,r in zip(z['t'],z['p']): k.hear(int(t)-t0,r.astype(np.float32))
    k._take(*k._last,k._last[0]//20); np.save(o,np.concatenate(k._rows).astype(np.float16)); return o
def need(b):
    j={x[1]:x for x in practice()}[b]; g=make(j); sl=[]
    for k in g.order:
        t=clean(g.texts[k])
        if t and t not in sl: sl.append(t)
    return sl,[sl.index(clean(g.texts[k])) for k in g.order if clean(g.texts[k])]
OT={}
def oth(b):
    if b not in OT: OT[b]=set(others(b))
    return OT[b]
BUILT={}
def look(a):
    b,svc=a; best=None
    if b not in BUILT: BUILT[b]=need(b)
    sl,o=BUILT[b]
    for f in sorted(glob.glob(f'{S}r13/svc-{svc}-*.npy')):
        l=np.load(f).astype(np.float32)
        if not was_sung(l,sl): continue
        st=align(l,sl,o); t=[x[1] for x in st]; i=0; C=[]
        for k in range(1,len(st)+1):
            if k==len(st) or t[k]-t[k-1]>90000: C.append(st[i:k]); i=k
        c=max(C,key=lambda c:(len({x[0] for x in c}),len(c)))
        c=[(sl[x],ms) for x,ms in c]
        if len({x for x,_ in c})>=.5*len(sl) and (best is None or len(c)>len(best[1])): best=(os.path.basename(f)[4:-4],c)
    return b,svc,best
if __name__=='__main__':
    t=time.time(); F=[f for s in DAY for f in glob.glob(f'{S}r12/svc/let/{s}-*.npz')]
    with Pool(3) as q: q.map(stitch,F,chunksize=1)
    print('stitched',round(time.time()-t)); J=[j[1] for j in practice() if j[1] in M]; sung={(b,s) for b in J for s in DAY for a in M if DAY[s]==M[a]['day'] and (M[a]['day']==M[b]['day'] and a==b or a in oth(b))}
    A=[(b,s) for b in J for s in DAY if DAY[s]!=M[b]['day']]
    with Pool(3) as q: R=q.map(look,A,chunksize=2)
    pickle.dump(R,open('r13/imp.pkl','wb')); y=[r for r in R if r[2]]; print('looked',len(A),'took',round(time.time()-t)); print('sung there',sum((r[0],r[1]) in sung for r in R),'found',sum((r[0],r[1]) in sung for r in y),'found though not known to be sung',[(r[0][:20],r[1],len(r[2][1]),round(r[2][1][0][1]/1000)) for r in y if (r[0],r[1]) not in sung]); print('missed',[(r[0][:20],r[1]) for r in R if (r[0],r[1]) in sung and not r[2]])
