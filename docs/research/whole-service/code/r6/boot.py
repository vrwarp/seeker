from mix import *
def per(rows):
    T={}
    for r in rows:
        nm=r['name'].split('@')[0]; c=w=n=ok=0
        for x in r['rows']:
            k,v=cost1(x)
            if k: n+=1; c+=v; ok+=k=='ok'
        T.setdefault(r['song'],{})[nm]=np.array([c+3*r['wrong'],ok,n,r['wrong']],float)
    return T
def boot(T,a,b,N=4000):
    S=[s for s in T if a in T[s] and b in T[s]]; A=np.array([T[s][a] for s in S]); B=np.array([T[s][b] for s in S]); r=np.random.default_rng(0); ix=r.integers(0,len(S),(N,len(S))); f=lambda Z,i:100*Z[ix,i].sum(1)/Z[ix,2].sum(1)
    for i,l in ((0,'cost'),(1,'window')):
        d=f(B,i)-f(A,i); print(f'  {a} -> {b}: {l} {100*A[:,i].sum()/A[:,2].sum():.1f} -> {100*B[:,i].sum()/B[:,2].sum():.1f}, change {100*B[:,i].sum()/B[:,2].sum()-100*A[:,i].sum()/A[:,2].sum():+.1f} (90% range {np.percentile(d,5):+.1f} to {np.percentile(d,95):+.1f}), {len(S)} songs')
    d=A[:,0]/A[:,2]-B[:,0]/B[:,2]; print('   songs better',(d>1e-9).sum(),'worse',(d<-1e-9).sum(),'same',(abs(d)<=1e-9).sum())
if __name__=='__main__':
    rows=score_all([('before tonight',('',None)),('merged',('R',None)),('M music',('R','+music'))],show=False); T=per(rows); json.dump(rows,open('r6/seven-rows.json','w'))
    for a,b in (('before tonight','merged'),('merged','M music'),('before tonight','M music'),('operator','merged')): boot(T,a,b)
    refs=json.load(open('r6/refs.json')); print('songs with a recording'); boot({s:v for s,v in T.items() if [b for b in refs.get(s,[]) if not b.startswith('hum-')]},'before tonight','merged')
