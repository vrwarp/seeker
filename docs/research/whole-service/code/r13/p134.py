import sys,os; sys.path[:0]=['r13','r12']; sys.argv=['x']; from whole1 import *
K=os.path.expanduser('~/.cache/seeker-trials/y25/key/')
def f(d):
    k=json.load(open(f'{K}20{d[1:]}.json')); 
    if not k.get('sermon_end'): return None
    T,S,s1,B,N=whole(d,'fullqv26'); a=next((t for t,x in T[1] if x=='after-sermon'),None)
    if a is None: return d,None,None,0,k['sermon_end']
    e=k['sermon_end']; so=[s for s in k['songs'] if s and s[0]>e-60]; up=[q/2 for q in range(int(a*2),len(B)) if B[q]]; bad=sum(.5 for t in up if t<e-15); r=[]; p=0
    for t in up:
        if t<e-15 and t-p>.6: r.append((round(t-a),B[int(t*2)][0]))
        p=t
    return d,round(a-e),round(up[0]-e) if up else None,bad,e,r[:4]
if __name__=='__main__':
    from multiprocessing import Pool
    D=sorted({os.path.basename(x).split('-')[1] for x in glob.glob('r13/e2e25-y*-fullqv26.pkl')}); D=[d for d in D if os.path.exists(f'{K}20{d[1:]}.json')]
    with Pool(3) as p: R=[r for r in p.map(f,D,chunksize=1) if r]
    pickle.dump(R,open('r13/p134.pkl','wb')); print(len(R),'services; take-back more than 30 s early:',sum(r[1] is not None and r[1]<-30 for r in R),'| something really on the screen more than 15 s before the sermon ended:',sum(r[3]>0 for r in R),'seconds',sum(r[3] for r in R))
    for r in R:
        if r[1] is None or r[1]<-30 or r[3]>0: print(r)
