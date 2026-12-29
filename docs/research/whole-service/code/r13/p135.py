import sys,os; sys.path[:0]=['r13','r12']; sys.argv=['x']; from whole1 import *; import one
K=os.path.expanduser('~/.cache/seeker-trials/y25/key/'); CS=[dict(),dict(SB=10),dict(SB=15),dict(SB=20),dict(SB=10,SR=55),dict(SB=15,SR=55),dict(SB=10,SR=85)]
def f(d):
    k=json.load(open(f'{K}20{d[1:]}.json')); 
    if not k.get('sermon_end'): return None
    T,S,s1=songs25(d,'fullqv26')[:3]; e=k['sermon_end']; a=next((t for t,x in T[1] if x=='after-sermon'),None); r=[]
    for c in CS:
        A=screen(d,T,S,s1,**c); bad=sum(.5 for q in range(int((a or 0)*2),int((e-15)*2)) if q<len(A) and A[q]) if a else 0; sg=S[s1]['sung'] if s1<len(S) else []; ok=None
        if sg: q=int((sg[0][0]-.1)*2); ok=q<len(A) and bool(A[q]) and A[q]==('open',s1) or q<len(A) and bool(A[q]) and A[q][0]==s1
        r.append((bad,ok))
    return d,r
if __name__=='__main__':
    from multiprocessing import Pool
    D=[r[0] for r in pickle.load(open('r13/p134.pkl','rb'))]
    with Pool(3) as p: R=[r for r in p.map(f,D,chunksize=1) if r]
    for i,c in enumerate(CS): print(str(c).ljust(24),'on screen before the end of the sermon',sum(r[1][i][0] for r in R),'s in',sum(r[1][i][0]>0 for r in R),'services | first song after the sermon: opening up in time',sum(bool(r[1][i][1]) for r in R),'of',sum(r[1][i][1] is not None for r in R))
    for d,r in R:
        if len(set(r))>1: print(d,r)
