"""2025 services laid out for the whole-service engine.  prep | letters DAY... """
import sys,os,json,glob,pickle,re,wave,time,fcntl; import numpy as np
S0='/WORK/'; Y=os.path.expanduser('~/.cache/seeker-trials/y24/'); YO=os.path.expanduser('~/.cache/seeker-trials/y25/'); LK_=set(json.load(open('/WORK/r13/LOCKED.json'))['y24']) if os.environ.get('LOCKED_PREP')!='yes' else set(); SV=S0+'r12/svc/'
RES={}
for l in open(Y+'results.jsonl'): r=json.loads(l); RES[r['service'][:8]]=r
RES={k:v for k,v in RES.items() if k not in LK_ and k in os.environ.get('DAYS24','').split(',')}
IT={k[:8]:v for k,v in pickle.load(open(S0+'r13/items24.pkl','rb')).items() if 'Congregatio' not in k and 'Worship Nig' not in k}
def layout(day):
    """songs in plan order, how many before the sermon, communion planned?"""
    r=RES[day]; I=IT[day]; T=[(b or '').replace('.pro','').strip().lower() for a,b in I]; H=[a.lower() for a,_ in I]; k=next(i for i,h in enumerate(H) if h.startswith('sermon')); pos=[]
    last=-1
    for s in r['songs']:
        q=[i for i,t in enumerate(T) if t==s['song'].strip().lower() and i>last] or [i for i,t in enumerate(T) if t==s['song'].strip().lower()]; pos.append(q[0] if q else last+.5); last=pos[-1]
    return r,sum(p<k for p in pos),any('communion' in h or 'communion' in t for h,t in zip(H,T)),pos
def ranges(day):
    r,n,c,_=layout(day); S=[s for s in r['songs']]; A=[s['till'] for s in S[:n] if s.get('till')]; B=[s['at'] for s in S[n:] if s.get('at')]
    with wave.open(f'{Y}wav/{r["video"]}.wav') as w: T=w.getnframes()//16000
    e=max(A) if A else 1300; b=min([x for x in B if x>e+900] or [T-900]); return [(1,min(e+200,b-700)),(max(e+300,b-420),T)]
def prep():
    for day in sorted(RES):
        r,n,c,pos=layout(day); d='y'+day[2:]
        for i,s in enumerate(r['songs']):
            p=json.load(open(f'{Y}plans/{day}.json'))
            f=glob.glob(f'{Y}songs/{day}/{i}-*.npz'); t=[]
            if f: z=np.load(f[0]); sl=json.loads(str(z['slides'])); st=json.loads(str(z['starts'])); off=int(z['offset'])
            else:
                import subprocess
                sl=TX(p['songs'][i]); st=[]; off=0
            nm=f"{i}-{re.sub(r'[^a-z0-9]+','-',s['song'].lower()).strip('-')}"; q=f'{YO}e2e/{d}/{nm}'; os.makedirs(q,exist_ok=True)
            json.dump(dict(slides=[dict(index=0,text='')]+[dict(index=k+1,text=x) for k,x in enumerate(sl)],sung=[],plan=[k+1 for k in s['plan']],sections=s['sections'],title=s['song'],starts=[(sl.index(x)+1,off+ms/1000) for x,ms in st],at=s.get('at'),till=s.get('till'),kept=s.get('kept'),like=s.get('like_plan')),open(q+'/song.json','w'))
        json.dump(dict(set1=n,comm=c,video=r['video'],songs=len(r['songs'])),open(f'{YO}e2e/{d}/service.json','w'))
        for a,b in ((f'{Y}wav/{r["video"]}.wav',f'{SV}wav/{d}.wav'),(f'{Y}words/{r["video"]}.json',f'{SV}words/{d}.json')):
            if not os.path.lexists(b): os.symlink(a,b)
        print(d,r['video'].ljust(9),'before the sermon',n,'of',len(r['songs']),'communion' if c else '         ','ranges',ranges(day),'' if pos==sorted(pos) else 'ORDER?',[s['song'][:12] for s in r['songs']] if any(isinstance(x,float) for x in pos) else '')
def TX(s):
    sys.path.insert(0,'r13'); sys.argv=[sys.argv[0]]
    import one25,one24; from seeker_ears.letters import clean
    try: g,_=one25.groups(s['title'])
    except KeyError: g,_=one24.groups(s['title'])
    o=[]
    for k in s['groups']:
        for x in g[k][1]:
            if clean(x) and clean(x) not in o: o.append(clean(x))
    return o
def letters(days):
    sys.path.insert(0,'/SEEKER/ears'); from seeker_ears import listener; import torch; L=listener.Listener(listener.find()); LK=open(YO+'gpu.lock','w'); t0=time.time()
    for day in days:
        d='y'+day[2:]; w=wave.open(f'{Y}wav/{RES[day]["video"]}.wav'); x=np.concatenate([np.zeros(160000,np.float32),np.frombuffer(w.readframes(w.getnframes()),np.int16).astype(np.float32)/32768])
        for a,b in ranges(day):
            o=f'{SV}let/{d}-{a}.npz'
            if os.path.exists(o): continue
            T=list(range(a,min(b,len(x)//16000-10))); P=[]
            for i in range(0,len(T),4):
                if i%40==0:
                    if i: fcntl.flock(LK,fcntl.LOCK_UN); time.sleep(.4)
                    fcntl.flock(LK,fcntl.LOCK_EX)
                W=[x[t*16000:(t+10)*16000] for t in T[i:i+4]]; g=L._features(W,sampling_rate=16000,return_tensors='pt'); g={q:v.to(L.device,L._type) if v.is_floating_point() else v.to(L.device) for q,v in g.items()}
                with torch.inference_mode(): s=torch.log_softmax(L._model(**g).logits.float(),-1).cpu().numpy()
                P.append(np.where(L._columns>=0,s[:,:,L._columns],-20.)[:,-200:].astype(np.float16))
            fcntl.flock(LK,fcntl.LOCK_UN); np.savez_compressed(o,t=[t*1000 for t in T],p=np.concatenate(P)); print(d,a,b,'total',round(time.time()-t0),'s',flush=True)
if __name__=='__main__': prep() if sys.argv[1]=='prep' else letters(sys.argv[2:])
