"""Operator's captions of every 2025 video. Not the one of 12_27_26."""
import sys,os,json,time,glob; import numpy as np; sys.path.insert(0,'/SEEKER/golden')
from pathlib import Path; from seeker_golden import media; from seeker_golden.lowerthird import *; from seeker_golden.extract import enlargement
Y=os.path.expanduser('~/.cache/seeker-trials/y25/'); V='/SEEKER/videos/2025-videos/'; first=sys.argv[1].split(',') if len(sys.argv)>1 else []
N={}
for f in glob.glob(V+'*.mp4'):
    b=os.path.basename(f)[:-4]
    if '12_27_26' in b: continue
    N[b.replace('CHURCH Worship Service - ','x').replace('videoplayback','v').replace('(','').replace(')','')]=f
R=TextReader(3); print(len(N),flush=True)
PR=['v7','v17','v6','v15','v18','v','v36','x10_5_25','v21','v12','v4','v3']
first=PR
for n in first+[x for x in sorted(N) if x not in first]:
    o=f'{Y}cap/{n}.json'
    if os.path.exists(o): continue
    t0=time.time(); p=Path(N[n]); info=media.probe(p); T=np.linspace(0,info.duration_s,42)[1:-1]; q=find_region((x for t in T if (x:=media.picture(p,float(t))) is not None),R)
    if q is None: print(n,'no captions found',flush=True); json.dump([],open(o,'w')); continue
    g=media.Region(*q[0]); L=watch(media.frames(p,info,g,8,enlargement(q[1],g.w*info.width)),R); json.dump([[r.start_ms,r.end_ms,' '.join(l.text for l in max(r.reads,key=lambda z:sum(len(l.text) for l in z),default=[]))] for r in L],open(o,'w')); print(n,str(g),len(L),'readings',round(time.time()-t0),'s',flush=True)
