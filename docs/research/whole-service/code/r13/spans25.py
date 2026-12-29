import sys; sys.path.insert(0,'r13'); from match25 import *; import json
def spans(f,titles,T):
    pr=probes(f); hit=[]
    for t,c,_ in pr:
        v=sum(c[s] for s in titles)
        if v>=2: hit.append(t)
    o=[]
    for t in hit:
        a,b=max(0,t-45),min(T,t+60)
        if o and a<=o[-1][1]+30: o[-1][1]=b
        else: o.append([a,b])
    return [x for x in o if x[1]-x[0]>110]       # one lonely probe is talk
if __name__=='__main__':
    import wave; out=[]; tot=0
    for n,a,b,ev in pickle.load(open(B+'r13/match25.pkl','rb')):
        with wave.open(Y+f'wav/{n}.wav') as w: T=w.getnframes()//16000
        t=[s['title'] for s in dict(P)[a[3]]]; s=spans(Y+f'probe/{n}.npz',t,T); out.append((n,s)); tot+=sum(y-x for x,y in s); print(n,a[3][:14],[(x//60,y//60) for x,y in s],sum(y-x for x,y in s)//60,'of',T//60,'min')
    json.dump(out,open(sys.argv[1],'w')); print('to read',tot//60,'min')
