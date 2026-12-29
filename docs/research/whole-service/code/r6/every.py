"""The model for services never seen: the frozen settings, trained on all six practice services."""
from train import *; import collections
D=pickle.load(open('r6/ds.pkl','rb')); C=collections.Counter(d[0] for d in D); print(C); assert set(C)=={'dec','hum','nov','n09','o26','o19'}
M=pickle.load(open('r6/models-frozen.pkl','rb')); print(list(M)); names=D[0][3][0][4]
for s in ('+music','+music+bars'):
    cols=[c for c in names if SETS[s](c)]; ix=[names.index(c) for c in cols]
    again=fit([d for d in D if d[0]!='nov'],cols,ix); F=D[0][3][0][3]; print(s,'refit of the nov model gives the same answer:',np.allclose(again['m'].predict(F[:,ix]),M[(s,'nov')]['m'].predict(F[:,ix])))
    M[(s,'every')]=fit(D,cols,ix)
pickle.dump(M,open('r6/models.pkl','wb'))
