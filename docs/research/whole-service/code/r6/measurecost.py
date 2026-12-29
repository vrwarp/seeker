"""The user's scoring from Dec 27 evening: too early costs 1 like late; 0 after a pause of 3 s or more."""
import sys,collections; from boot import *
HM,BM=sys.modules['h'],sys.modules['boot']; OLDC=HM.cost1; assert BM.per is per
def cost1n(r):
    k,v=OLDC(r); return k,{'early':1,'over':1,'long':0}.get(k,v)
BAR=json.load(open(S_+'r6/bars.json')); BAR['o05-0-54-56-amazing-grace-how-sweetthe-sound']=2000.
def tag(rows): # each change knows its song's measure
    for r in rows:
        for x in r['rows']: x['bar']=BAR[r['song']]
    return rows
def cost1b(r):
    k,v=OLDC({**r,'pause':3000 if r['pause']>=r['bar'] else 0}); return k,{'early':1,'over':1,'long':0}.get(k,v)
def use(new): HM.cost1=BM.cost1=(OLDC,cost1n,cost1b)[int(new)]
def outs(tag):
    R=[]; 
    for nov in ('','1'):
        f=f'{S_}r6/tmp-{tag}-{nov}.out'
        if os.path.exists(f): R+=json.load(open(f))
    for d in NEWS:
        f=f'{S_}r6/tmp-{tag}-{d}.out'
        if os.path.exists(f): R+=[{**r,'song':d+'-'+r['song']} for r in json.load(open(f))]
    return [r for r in R if r['song'] in SONGSV]
def tot(rows,names,l):
    print('##',l,len({r['song'] for r in rows if r['name'].split('@')[0]==names[0]}),'songs'); a=[]
    tag(rows)
    for n in (1,2): use(n); a.append(per(rows))
    for nm in names:
        v=[np.array([T[s][nm] for s in T if nm in T[s]]).sum(0) for T in a]; v and print('  ',nm.ljust(26),'3 s',round(100*v[0][0]/v[0][2],1),'-> measure',round(100*v[1][0]/v[1][2],1))
    return a[1]
if __name__=='__main__':
    B,G,M,O='before tonight','merged','M music','operator'; rows,refuse=json.load(open('r6/replay-rows.json')); rows=[r for r in rows if r['song'] in SONGSV]; no30=[r for r in rows if not r['song'].startswith('n30')]
    T=tot(rows,(B,G,M),'all in date order'); boot_=BM.boot; boot_(T,B,G); boot_(T,G,M)
    tot([r for r in rows if refuse[r['song']]],(B,G,M),'with earlier recording'); 
    F=[r for r in rows if SONGSV[r['song']] in FRESH]; T=tot(F,(B,G,M),'never used before'); boot_(T,G,M)
    tot(no30,(B,G,M,O),'without n30')
    s=[r for r in outs('sun') if SONGSV[r['song']] in('dec','nov')]; T=tot(s,(B,G,M,O),'Haiku plans dec+nov')
    for sv in ('dec','nov'): tot([r for r in s if SONGSV[r['song']]==sv],(B,G,M,O),'Haiku '+sv)
    tot([r for r in s if refuse[r['song']]],(B,G,M,O),'Haiku, recording'); tot([r for r in s if not refuse[r['song']]],(B,G,M,O),'Haiku, none')
    tot([r for r in rows if SONGSV[r['song']] in('dec','nov') and not refuse[r['song']]],(B,G,M,O),'true order dec+nov, none')
    T=tot(outs('al'),('old times','new times'),'saved-times fix, earlier dates'); boot_(T,'old times','new times')
    a=outs('aim'); tot(a,sorted({r['name'].split('@')[0] for r in a if r['name']!='operator'}),'aim sweep')
    use(2); table([r for r in s if r['name'].split('@')[0] in (M,O)])
