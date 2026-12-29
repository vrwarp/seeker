import sys; sys.path.insert(0,'r13'); from steady import *
def prep(J):
    for f in glob.glob(Y+'songs/*/*.npz'):
        d=f'{Y}one/{os.path.basename(os.path.dirname(f))}-{os.path.basename(f)[:-4]}'; os.makedirs(d,exist_ok=True)
        if not os.path.lexists(d+'/0.npz'): os.symlink(f,d+'/0.npz')
    L={}
    for j in J:
        t=list(make(j).texts.values()); w=[]
        for d in sorted(glob.glob(Y+'one/*'),reverse=True):
            if len(w)<3 and os.path.exists(d+'/0.npz') and find(Path(d),t): w.append(d)
        L[j[1]]=w
    return {j[1]:(libs(j[1],dy(j[1]))+L[j[1]])[:3] for j in J}
def cats(J,O,W,show=1):
    R={r['song']:r for r in score(O,J,'lf') if r['name'].startswith('port')}; c=collections.defaultdict(collections.Counter); D=[]
    A=lambda a,x: plans12.alike(plans12.norm(a),plans12.norm(x))
    for j in J:
        g=make(j); fix(g,[rd(d) for d in W[j[1]]]); tx={k:clean(t) for k,t in g.texts.items()}; order=[tx[k] for k in g.order]; nxt=set(zip(order,order[1:])); past=[rd(d) for d in W[j[1]]]; pp={(a[0],b[0]) for r in past for a,b in zip(r,r[1:])}; one={a[0] for r in past for a in r}; seen=set(); rows=R[j[1]]['rows']; same=lambda a,b,P:any(A(a,x) and A(b,y) for x,y in P)
        for i in range(1,len(rows)):
            a,b=tx.get(rows[i-1]['slide'],''),tx.get(rows[i]['slide'],''); k=kind(rows[i])
            if k: q='a off the plan' if not same(a,b,nxt) else 'b this step on a past Sunday' if same(a,b,pp) else 'c step sung before today' if (a,b) in seen else 'd slide known, step new' if any(A(b,x) for x in one) else 'e slide not in library'; c[q][k]+=1; D.append((j[1],i,q,k,rows[i]))
            seen.add((a,b))
    ks=['never','late by a line','cut off','late','early','tight','perfect','early, long pause']
    if show:
        print(' '*30,*[k[:9].rjust(9) for k in ks],'all')
        for k,v in sorted(c.items()): print(k.ljust(30),*[str(v[x]).rjust(9) for x in ks],sum(v.values()),f"perfect {100*v['perfect']/sum(v.values()):.0f}%")
    return D
if __name__=='__main__':
    J=[j for j in practice()]; W=prep(J); print(len(J),'songs,',sum(bool(w) for w in W.values()),'with a past;',len(set(glob.glob(Y+'songs/*'))),'services of 2025')
    m=STEPS[6][1]
    with Pool(3) as q: O=q.map(g4,[(j,W[j[1]],m) for j in J],chunksize=1)
    pickle.dump((J,O,W),open('r13/left25.pkl','wb')); print('all',line(count([r for r in score(O,J,'lf') if r['name'].startswith('port')]))); D=cats(J,O,W); print(D[0][4])
    pickle.dump(D,open('r13/left25d.pkl','wb'))
