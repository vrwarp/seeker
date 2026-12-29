import sys; sys.path[:0]=['r13','r12']; from p93 import *; from slow import AB; from seeker_ears.letters import clean as _cl
o=pickle.load(open('r13/p127.pkl','rb')); L=pickle.load(open('r13/p127L.pkl','rb')); tx=lambda b:''.join(AB[q] for q,r in zip(b,np.r_[-1,b[:-1]]) if q!=r and AB[q] and AB[q]!=' ')
CO=json.load(open('r13/cols.json')); IN=np.zeros(256,int); [IN.__setitem__(c,i) for i,c in enumerate(CO) if 0<=c<256]
enc=lambda v:B_(_cl(v).replace(' ',''))
for P,M in ((6,4),(8,5)):
  for W in (10,5,3):
    for step in (1,.5,.25):
        V=[]; miss=0; false=0
        for (d,t,dur,A,b,w_),r in zip(o,L):
            ds=[]
            for ph in np.arange(0,step,.25):   # every possible beat of the listener
                hit=None
                for e in np.arange(.5+ph,min(7,max(dur,2.5)+.01),step):
                    q=r.get((W,round(float(e),2)))
                    if q is None: continue
                    keep=int(min(W,e+.3)*50); h=tx(IN[q[-keep:]]); 
                    if len(h)<P: continue
                    B=enc(h) if isinstance(h,str) else h; y=sw(h,enc(b)); n=max([sw(h,enc(a)) for a in A if a.strip()] or [0])
                    if y>=P and y-n>=M: hit=e; break
                ds.append(hit)
            for x in ds: V.append(x) 
        k=[x for x in V if x is not None]; print(f'need {P},{M} window {W:2d} s every {step}: told apart {len(k)/len(V):.0%}, median {np.median(k):.2f} s, mean with the rest at 6 s {np.mean([6 if x is None else x for x in V]):.2f} s')
