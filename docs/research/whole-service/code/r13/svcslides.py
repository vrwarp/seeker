"""Slides within whole-service runs, scored like single songs (key = importer). No keys from golden."""
import sys; sys.path.insert(0,'r13'); from test46 import *
def go(d,cfg):
    out,tl,songs=pickle.load(open(f'r13/e2e25-{d}-{cfg}.pkl','rb')); day='20'+d[1:]; N=[];O=[]
    for i,(n,p) in enumerate(songs):
        f=f'{Y}songs/{day}/'+n+'.npz'; g=glob.glob(f'{Y}songs/{day}/{n[0]}-*.npz')
        if not g: continue
        z=np.load(g[0]); off=int(z['offset']); L=len(z['letters'])*20; nm=os.path.basename(g[0])[:-4]; id_=f'{d[:0]}{d}-{nm}'; q=f'{Y}gd/{day}/{nm}/song.json'
        if not os.path.exists(q): mk(z,q,L,nm)
        ME[id_]=dict(date=day,path=q); j=[(round((o[0]-off)*1000),o[2]) for o in out if o[1]==i and -5<=o[0]-off<=L/1000+5]; N.append(id_); O.append(j)
    return N,O
def mk(z,q,T,n):
    sl=json.loads(str(z['slides'])); st=json.loads(str(z['starts'])); let=z['letters'].astype(np.float32); on=np.flatnonzero(let.argmax(1)>4); sung=[]
    for k,(t,ms) in enumerate(st):
        e=st[k+1][1] if k+1<len(st) else min(T,ms+15000); w=on[(on*20>=ms)&(on*20<e-100)]; last=int(w[-1]*20) if len(w) else int(ms+500); sung.append(dict(slide=sl.index(t)+1,startMs=int(ms),lastWordMs=max(int(ms)+200,last),endMs=max(int(ms)+200,last)+20,confidence=.9,sure=True,words=[]))
    os.makedirs(os.path.dirname(q),exist_ok=True); D_=os.path.dirname(os.path.dirname(q)); c=json.load(open(f'{Y}gd/20251102/service.json'))
    if not os.path.exists(D_+'/service.json'): json.dump({k:(v.replace('20251102',os.path.basename(D_)) if isinstance(v,str) else [os.path.basename(x)[:-4] for x in sorted(glob.glob(f'{Y}songs/{os.path.basename(D_)}/*.npz'))] if k=='songs' else v) for k,v in c.items()},open(D_+'/service.json','w'))
    json.dump(dict(version=1,id=n,title=n[2:],clip=dict(startMs=0,endMs=T),slides=[dict(index=0,section='blank',text='')]+[dict(index=k+1,section='',text=t) for k,t in enumerate(sl)],operator=[],sung=sung,doubts=[]),open(q,'w'))
def score2(N,O,tag):
    R=[]
    for day in sorted({ME[n]['date'] for n in N}):
        f=f'{S_}r6/tmp-{tag}-{day}'; json.dump({'port@mlk0':{n.split('-',1)[1]:[dict(t=0,slide=0)]+[dict(t=max(1,a),slide=b) for a,b in o if b is not None] for n,o in zip(N,O) if ME[n]['date']==day}},open(f+'.json','w')); subprocess.run([NODE,'--experimental-strip-types','--no-warnings',S_+'r6/rows46.mts',f+'.json',f+'.out'],env={**os.environ,'SVC':day,'NOV':'1'},cwd=S_,check=True,stdout=subprocess.DEVNULL)
        R+=[{**r,'song':next(n for n in N if ME[n]['date']==day and n.split('-',1)[1]==r['song'])} for r in json.load(open(f+'.out')) if r['name'].startswith('port')]
    for n in N: sys.modules['linecost'].PATH[n]=ME[n]['path']; sys.modules['measurecost'].BAR.setdefault(n,3000.)
    mark(R); return R
if __name__=='__main__':
    days=sorted({os.path.basename(f).split('-')[1] for f in glob.glob('r13/e2e25-y*-full.pkl')}); 
    for cfg in (os.environ.get('CFGS') or 'full,fullv13,fullv14').split(','):
        N=[];O=[]
        for d in days:
            if os.path.exists(f'r13/e2e25-{d}-{cfg}.pkl'): a,b=go(d,cfg); N+=a; O+=b
        R=score2(N,O,'sv'+cfg); w=[(r['song'],x) for r in R for x in r['wrongs'] if not(x['t']<=0 and x['slide']==0)]; print(cfg.ljust(8),len(days),'services',len(N),'songs',line(count(R)),'| wrong without the blank at the start',len(w),flush=True)
        if len(sys.argv)>1:
            for d in days: print('     ',d,line(count([r for r in R if r['song'].startswith(d)])))
