import json,glob
D=dict(scandal='dec',endurance='SKIP')
key={'JpF_5w':'dec','tMg6ti':'hum','m-q0zd':'nov','OIIMPn':'n09','gnsfX9':'n16','dUnRtD':'o05','uTNw9l':'o19','tLgyOQ':'o26','v7wPtp':'s28','vHAgaM':'d14','sq3STF':'n30'}
def services():
    o={}
    for g in glob.glob('/SEEKER/golden-data/*/service.json'):
        s=json.load(open(g)); 
        for k,d in key.items():
            if k in s['source']['file']: o[d]=g[:-13]
    return o
if __name__=='__main__':
    for d,p in services().items():
        l=json.load(open(p+'/lower-third.json')); L=l if isinstance(l,list) else l.get('readings') or l.get('lines') or l
        if d=='dec': print(type(l),list(l)[:5] if isinstance(l,dict) else '',str(L[:2] if isinstance(L,list) else L)[:500])
        t=lambda x:' '.join(q if isinstance(q,str) else q.get('text','') for q in x.get('lines',[])) if isinstance(x,dict) and 'lines' in x else str(x.get('text') if isinstance(x,dict) else x)
        if isinstance(L,list): print(d,len(L),[(x.get('start_ms',x.get('at_ms')),x.get('end_ms'),t(x)[:40]) for x in L if 'OFFER' in t(x).upper()])
