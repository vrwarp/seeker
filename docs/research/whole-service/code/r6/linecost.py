"""Trial score (user's idea): 2 when the slide is left before the first word of its last line, or comes after its own first line was sung. Import after the package is chosen."""
import sys,collections; from boot import *; from measurecost import tag,use,cost1b,OLDC
HM,BM=sys.modules['h'],sys.modules['boot']; PATH={n:p for _,n,p in songs()}; CACHE={}; STAT=collections.Counter()
def lines(n):
    if n not in CACHE:
        s=load(PATH[n]); tx={x['index']:[len(clean(l).split()) for l in x['text'].split('\n') if clean(l)] for x in s['slides']}; o=[]
        for q in s['sung']:
            c=tx.get(q['slide'],[]); w=q.get('words') or []; r=None
            if len(c)>1 and len(w)>=len(c):
                same=len(w)==sum(c); STAT['word count same' if same else 'word count differs']+=1; f=len(w)/sum(c)
                a=max(1,round(c[0]*f)); b=min(len(w)-1,max(1,round((sum(c)-c[-1])*f))); r=(w[a-1]['end'],w[b]['t'])
            o.append((q['startMs'],r))
        CACHE[n]=o
    return CACHE[n]
def mark(rows):
    tag(rows)
    for r in rows:
        L=lines(r['song']); at={t:i for i,(t,_) in enumerate(L)}
        for x in r['rows']:
            x['much']=None; i=at.get(x['start'])
            if i is None or x['lead'] is None or x['arrival']=='never': continue
            t=x['start']-x['lead']; me=L[i][1]; prev=L[i-1][1] if i else None
            if me and t>me[0]: x['much']='way late'
            elif prev and t<prev[1]: x['much']='way early'
    return rows
def costl(r):
    k,v=cost1b(r); return (k,2) if k and r.get('much') else (k,v)
def lines_on(): HM.cost1=BM.cost1=costl
def show(rows,names,l,pair=None):
    mark(rows); print('##',l,len({r['song'] for r in rows if r['name'].split('@')[0]==names[0]}),'songs'); a=[]
    use(2); a.append(per(rows)); lines_on(); a.append(per(rows))
    for nm in names:
        v=[np.array([T[s][nm] for s in T if nm in T[s]]).sum(0) for T in a]; c=collections.Counter(); 
        for r in rows:
            if r['name'].split('@')[0]==nm:
                for x in r['rows']:
                    k,_=costl(x)
                    if k: c[(x['much'] or 'none',k)]+=1
        n=v[0][2]; print('  ',nm.ljust(16),'now %.1f -> lines %.1f'%(100*v[0][0]/n,100*v[1][0]/n),'| per 100: way early %.1f (was free after a pause %.1f)'%(100*sum(z for (m,k),z in c.items() if m=='way early')/n,100*c[('way early','long')]/n),'way late %.1f'%(100*sum(z for (m,k),z in c.items() if m=='way late')/n))
    if pair: BM.boot(a[1],*pair)
if __name__=='__main__':
    M,O='M music','operator'; s=[]
    for f in glob.glob(S_+'r6/tmp-sun-.out')+glob.glob(S_+'r6/tmp-sun-1.out'): s+=json.load(open(f))
    s=[r for r in s if SONGSV.get(r['song']) in('dec','nov')]; u=json.load(open(S_+'r6/replay-rows.json'))[1]
    show(s,(M,O),'Haiku plans, all'); show([r for r in s if u[r['song']]],(M,O),'with recording'); show([r for r in s if not u[r['song']]],(M,O),'no recording')
    rows=[r for r in json.load(open(S_+'r6/replay-rows.json'))[0] if r['song'] in SONGSV]
    show(rows,('before tonight','merged',M),'48 songs, true order',('merged',M)); print(dict(STAT))
