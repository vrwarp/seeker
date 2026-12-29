from next8 import *; import re,lightgbm as lgb; from seeker_ears.learned import Trees
TAU=np.arange(-500,9500,100.); src=open(S_+'r6/train.py').read(); exec(src[src.index('def data('):src.index("if __name__")]); P['num_threads']=6
cols=Trees(Path(S_+'r6/npz/every.npz')).signals; D=[(a,b,c,[(now,T,None,F,0) for now,T,F,_ in r]) for a,b,c,r in pickle.load(open('r6/ds7.pkl','rb'))]; ix=list(range(len(cols)))
def export(m,out):
    s=m.model_to_string(); first=[];sig=[];lim=[];L=[];R=[];mis=[];leaf=[]
    for t in s.split('\nTree=')[1:]:
        g=lambda k,f:[f(x) for x in (re.search(rf'^{k}=(.*)$',t,re.M)[1].split() if re.search(rf'^{k}=(.*)$',t,re.M) else [])]
        lv=g('leaf_value',float); n0=len(sig); l0=len(leaf); leaf+=lv; f=g('split_feature',int)
        if not f: first.append(-1-l0); continue
        first.append(n0); sig+=f; lim+=g('threshold',float); c=lambda x: x+n0 if x>=0 else -1-(l0+(-x-1)); L+=[c(x) for x in g('left_child',int)]; R+=[c(x) for x in g('right_child',int)]
        for d in g('decision_type',int): q=(d>>2)&3; assert q!=1; mis.append(0 if q==0 else (1 if d&2 else 2))
    np.savez_compressed(out,signals=np.array(cols),first=np.array(first,np.int32),signal=np.array(sig,np.int16),limit=np.array(lim),left=np.array(L,np.int32),right=np.array(R,np.int32),missing=np.array(mis,np.int8),leaf=np.array(leaf))
six=('dec','hum','nov','n09','o26','o19'); eight=six+('o05','s28')
def score(tr,rows):
    ok=[];ll=[]
    for now,T,_,F,_ in rows:
        if not 1000<T-now<=2000: continue
        p=tr.chances(F.astype(float)); p=p/max(1,p.sum()); c=np.concatenate([[0],np.cumsum(p)]); e=np.concatenate([now+TAU-50,[now+TAU[-1]+50]]); s=now+np.arange(0,8000,50.); g=lambda x:np.interp(x,e,c)
        at=s[int((g(s+400)+.45*(1-g(s+1400))).argmin())]; ok.append(600<=T-at<=1200); ll.append(abs(T-at-900))
    return 100*np.mean(ok),np.median(ll),len(ok)
for name,sv in (('npz6',six),('npz8',eight)):
    Path('r6/'+name).mkdir(exist_ok=True)
    for x in (*sv,'every'):
        m=fit([d for d in D if d[0] in sv and d[0]!=x],cols,ix)['m']; export(m,f'r6/{name}/{x}.npz')
        if x=='nov': X=np.concatenate([r[3] for d in D[:3] for r in d[3][::9]]).astype(float); print(name,'export matches',np.abs(m.predict(X)-Trees(Path(f'r6/{name}/{x}.npz')).chances(X)).max())
for x in eight:
    rows=[r for d in D if d[0]==x and d[2]=='mlk0' for r in d[3]]; o=[]
    for k in ('npz','npz6','npz8'): f=Path(f'r6/{k}/{x}.npz'); o.append('%s %.0f%% off by %.0f ms'%((k,)+score(Trees(f if f.exists() else Path(f'r6/{k}/every.npz')),rows)[:2]))
    print(x,' | '.join(o),'| n',score(Trees(Path('r6/npz/every.npz')),rows)[2])
