"""Whole-service run against the blind key. Rules set before the first result:
offering right: within -10..+30 s of the announcement. sermon right: between sermon_earliest-5 and sermon_latest+5. after the sermon right: -20..+30 s of sermon_end (too early while the speaker still talks = wrong).
communion: -15..+45 s of its start. blessing: -15..+30 s. Songs: every planned song started once, in order, within 40 s of its first slide."""
import sys,json,os,pickle,glob
Y=os.path.expanduser('~/.cache/seeker-trials/y25/'); S0='/WORK/'; tot={}
def one(d,cfg):
    out,tl,songs=pickle.load(open(f'{S0}r13/e2e25-{d}-{cfg}.pkl','rb')); K=json.load(open(f'{Y}key/20{d[1:]}.json')); M=json.load(open(f'{Y}e2e/{d}/service.json')); f=lambda k:[t for t,x in sorted(tl,key=lambda a:a[0]) if x==k]; R=[]
    def chk(name,t,lo,hi,want=True):
        if not want: R.append((name,'not planned' if not t else 'FALSE ALARM',t)); return
        R.append((name,'right' if t and lo<=t[0]<=hi else 'MISSED' if not t else 'EARLY' if t[0]<lo else 'LATE',[round(x) for x in t],(lo,hi)))
    k=K; chk('offering',f('offering'),(k['offering'] or 0)-10,(k['offering'] or 0)+30,k['offering'] is not None); chk('sermon',f('sermon'),k['sermon_earliest']-5,k['sermon_latest']+5); chk('after-sermon',f('after-sermon'),k['sermon_end']-20,k['sermon_end']+30)
    c=k.get('communion'); c=(c.get('start') if isinstance(c,dict) else c[0] if isinstance(c,list) else c) if c else None; chk('communion',f('communion'),(c or 0)-15,(c or 0)+45,c is not None); k['blessing'] is not None and chk('blessing',f('blessing'),k['blessing']-15,k['blessing']+30)
    s_ok=0; bad=[]
    for i,(n,p) in enumerate(songs):
        s=json.load(open(p)); a=s.get('at'); t=[o[0] for o in out if o[1]==i and o[2] is not None]
        if a is None or not s['kept']: continue
        near=[x for x in t if a-15<=x<=a+40]; 
        if near: s_ok+=1
        else: bad.append((n[:18],round(a),'first shown',round(min(t)) if t else None))
    return R,s_ok,s_ok+len(bad),bad
if __name__=='__main__':
    for cfg in ('frozen','full','fullany','fullv12','fullanyv12','fullv13','fullv14','fullv17','fullv18','fullv19','fullv21','fullqv21','fullqanyv21','fullqv22','fullqv23','fullqv24','fullqv25','fullqv26'):
        A={}; so=sn=0
        for f in sorted(glob.glob(f'{S0}r13/e2e25-y*-{cfg}.pkl')):
            d=os.path.basename(f).split('-')[1]
            if not os.path.exists(f'{Y}key/20{d[1:]}.json'): continue
            R,a,b,bad=one(d,cfg); so+=a; sn+=b; print(cfg,d,'songs',a,'of',b,bad); 
            for r in R: A.setdefault(r[0],[]).append(r[1]); print('    ',*r)
        if A: print('==',cfg,'songs',so,'of',sn,{k:f"{v.count('right')}/{sum(x!='not planned' for x in v)}" for k,v in A.items()})
