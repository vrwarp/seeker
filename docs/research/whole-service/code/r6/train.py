"""Leave one service out. Models: named sets of signals."""
from fuse import *; import lightgbm as lgb
MU=('mu','mr','mt','md','same','path'); BT_=('dn','dq','db')
SETS={'today':lambda c:not c.startswith(MU+BT_+('bars',)),'+music':lambda c:not c.startswith(BT_+('bars',)),'+music+bars':lambda c:not c.startswith(BT_)}
def data(D,rng,neg=.12):
    X=[];y=[];w=[]
    for sv,n,c,rec in D:
        for now,T,old,F,_ in rec:
            t=now+TAU; pos=np.abs(t-T)<=100; soft=np.where(np.abs(t-T)<=50,1.,np.where(np.abs(t-T)<=150,.35,0)); near=np.abs(t-T)<1500; k=(soft>0)|(near&(rng.random(len(t))<.4))|(rng.random(len(t))<neg)
            X.append(F[k]); y.append(soft[k]/1.7); w.append(np.where(soft[k]>0,1.,np.where(near[k],1/(.4+.6*neg),1/neg)))
    return np.concatenate(X),np.concatenate(y),np.concatenate(w)
P=dict(objective='cross_entropy',learning_rate=.05,num_leaves=24,min_data_in_leaf=300,feature_fraction=.6,bagging_fraction=.7,bagging_freq=1,lambda_l2=20,verbose=-1,num_threads=7,seed=1)
def fit(D,cols,ix,rounds=220):
    X,y,w=data(D,np.random.default_rng(0)); return dict(m=lgb.train(P,lgb.Dataset(X[:,ix],y,weight=w),rounds),cols=cols)
if __name__=='__main__':
    D=pickle.load(open('r6/ds.pkl','rb')); names=D[0][3][0][4]; M={}
    for s,f in SETS.items():
        cols=[c for c in names if f(c)]; ix=[names.index(c) for c in cols]; line=[]
        for sv in [*SV,*NEWS]:
            M[(s,sv)]=m=fit([d for d in D if d[0]!=sv],cols,ix); ok=n=o=0; hit={}
            for _,_,_,rec in [d for d in D if d[0]==sv]:
                for now,T,old,F,_ in rec:
                    if not 700<T-now<=1700: continue   # the last step at which a slide can still be shown in time
                    p=m['m'].predict(F[:,ix]); p=p/max(1,p.sum()); c=np.concatenate([[0],np.cumsum(p)]); e=np.concatenate([now+TAU-50,[now+TAU[-1]+50]]); g=lambda x:np.interp(x,e,c); s_=now+np.arange(0,8000,50.); at=s_[int((g(s_+100)+.5*(1-g(s_+1100))).argmin())]
                    n+=1; ok+=100<T-at<=1100; o+=old[0] is not None and abs(old[0]-T)<500
            line.append(f'{sv} {100*ok/n:.0f}% (today {100*o/n:.0f}%, n {n})')
        print(s.ljust(12),' | '.join(line),flush=True)
    pickle.dump(M,open('r6/models.pkl','wb')); m=M[('all','nov')]; print(sorted(zip(m['m'].feature_importance('gain').round().astype(int),m['cols']),reverse=True)[:16])
