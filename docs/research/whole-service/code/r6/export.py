"""lightgbm -> timing.npz. argv: service left out ('every' for all), out file"""
import sys,re,pickle,numpy as np
M=pickle.load(open('r6/models.pkl','rb'))[('+music',sys.argv[1])]; s=M['m'].model_to_string(); first=[];sig=[];lim=[];L=[];R=[];mis=[];leaf=[]
for t in s.split('\nTree=')[1:]:
    g=lambda k,f: [f(x) for x in (re.search(rf'^{k}=(.*)$',t,re.M)[1].split() if re.search(rf'^{k}=(.*)$',t,re.M) else [])]
    lv=g('leaf_value',float); n0=len(sig); l0=len(leaf); leaf+=lv; f=g('split_feature',int)
    assert not int(re.search(r'num_cat=(\d+)',t)[1])
    if not f: first.append(-1-l0); continue
    first.append(n0); sig+=f; lim+=g('threshold',float); c=lambda x: x+n0 if x>=0 else -1-(l0+(-x-1)); L+=[c(x) for x in g('left_child',int)]; R+=[c(x) for x in g('right_child',int)]
    for d in g('decision_type',int): m=(d>>2)&3; assert m!=1; mis.append(0 if m==0 else (1 if d&2 else 2))
np.savez_compressed(sys.argv[2],signals=np.array(M['cols']),first=np.array(first,np.int32),signal=np.array(sig,np.int16),limit=np.array(lim),left=np.array(L,np.int32),right=np.array(R,np.int32),missing=np.array(mis,np.int8),leaf=np.array(leaf))
sys.path[:0]=['/SEEKER/ears']; from pathlib import Path; from seeker_ears.learned import Trees
r=np.random.default_rng(0); D=pickle.load(open('r6/ds.pkl','rb')); names=D[0][3][0][4]; ix=[names.index(c) for c in M['cols']]; X=np.concatenate([q[3] for d in D[::9] for q in d[3][::11]])[:,ix].astype(float); X[r.random(X.shape)<.05]=np.nan
a=M['m'].predict(X); b=Trees(Path(sys.argv[2])).chances(X); print('rows',len(X),'largest difference',np.abs(a-b).max(),'file KB',Path(sys.argv[2]).stat().st_size//1024)
