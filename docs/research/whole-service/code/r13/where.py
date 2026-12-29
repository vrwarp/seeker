import sys; sys.path[:0]=['r13','r12']; from screen import *
def runs(d,L,S,W):
    o=[]; 
    for si,s in enumerate(S):
        for x,(a,b,k) in enumerate(s['sung']):
            for q in range(int((a+1)*2),int((b-.5)*2)):
                u=L[q]; r=bool(u and ok(S,s,u,k))
                if not r:
                    kind='empty' if not u else 'late (slide before)' if x and ok(S,s,u,s['sung'][x-1][2]) else 'early (slide after)' if x+1<len(s['sung']) and ok(S,s,u,s['sung'][x+1][2]) else 'other song' if S[u[0]] is not s else 'elsewhere in the song'
                    if x==0: kind+=' [opening]'
                    if o and o[-1][0]==(si,x,kind) and q/2-o[-1][2]<1.1: o[-1][2]=q/2
                    else: o.append([(si,x,kind),q/2,q/2])
    return [(d,S[k[0]]['n'][8:28],k[1],k[2],round(a),b-a+.5) for k,a,b in o]
if __name__=='__main__':
    A=[];B=[]
    for d in ('dec','hum','nov','n09','o26','o19','o05','s28'):
        T,sh,W=seeker(d,f'r12/svc/e2e-{d}.pkl'); S,a,o=lanes(d,T,sh); A+=runs(d,a,S,W); B+=runs(d,o,S,W)
    for nm,X in (('SEEKER',A),('OPERATOR',B)):
        c=collections.Counter(); n=collections.Counter()
        for x in X: c[x[3]]+=x[5]; n[x[3]]+=1
        print(nm,[(k,f'{v:.0f}s',n[k],'times') for k,v in c.most_common()]); [print('    ',*x) for x in sorted(X,key=lambda x:-x[5])[:26 if nm=='SEEKER' else 10]]
