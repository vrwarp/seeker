"""One 2025 video at a time.  look VIDEO | take VIDEO PLAN.json"""
import sys,subprocess,datetime; sys.path.insert(0,'r13'); from match25 import *; import json,wave,re,glob,time
from spans25 import spans; from pathlib import Path; from difflib import SequenceMatcher as SM
sys.path.insert(0,B+'pro'); PL=dict(P); SH='/SEEKER/videos/2025-arrangements/'; Q=lambda s:re.sub(r'\W+','-',s.lower()).strip('-')
import zipfile; from pro import song as readsong
def groups(title):
    z=zipfile.ZipFile('/SEEKER/videos/2024.proPlaylist'); s=readsong(z.read(title+'.pro')); u=list(s['groups']); a=next(iter(s['arrangements'].values()),None)
    return [(s['groups'][k]['name'],[' '.join(x['text']).strip() for x in s['groups'][k]['slides']]) for k in u],([u.index(g) for g in a['groups'] if g in u] if a else None)
def fits(l,c):
    b=l.argmax(1); o=[]
    for i,(x,ms) in enumerate(c):
        e=c[i+1][1] if i+1<len(c) else ms+12000; w=b[max(0,ms//20-10):min(e,ms+15000)//20+10]; h=''.join(nm.get(int(q),'') for q,p in zip(w,np.r_[BLANK,w[:-1]]) if q!=p and q>4).replace(' ',''); t=x.replace(' ',''); o.append(sum(m.size for m in SM(None,h,t,autojunk=False).get_matching_blocks() if m.size>=3)/max(1,len(t)))
    return o
def impchk_cut(l,c,low=.45,gap=60000):
    f=fits(l,c); k=[(x,ms,v) for (x,ms),v in zip(c,f) if v>=low]; C=[];i=0
    for q in range(1,len(k)+1):
        if q==len(k) or k[q][1]-k[q-1][1]>gap: C.append(k[i:q]); i=q
    return max(C,key=lambda c:sum(v for _,_,v in c)) if C else []
def length(v):
    with wave.open(Y+f'wav/{v}.wav') as w: return w.getnframes()//16000
def look(v):
    pr,ev,R=service(Y+f'probe/{v}.npz'); print('VIDEO',v,length(v)//60,'min'); 
    for a in R[:3]: print(f'  service {a[3]}: score {a[0]:.2f}, planned songs heard {a[1]:.2f}, others {a[2]:.1f}')
    n=R[0][3]; print('PLANNED SONGS of',n)
    for i,s in enumerate(PL[n]):
        at=[t for t,c,_ in pr if c[s['title']]>=2]; print(f' [{i}] "{s["title"]}" evidence {ev[s["title"]]:.0f}, heard at',[f'{t//60}:{t%60:02d}' for t in at])
        if re.search('communion',s['title'],re.I): continue
        g,a=groups(s['title']); print('     groups:',' '.join(f'{k}={x[0]}({len([t for t in x[1] if t])})' for k,x in enumerate(g))); print('     standard arrangement:',a)
    pl={s['title'] for s in PL[n]}; print('heard but not planned:',[(s,round(x)) for s,x in ev.most_common(12) if s not in pl and x>=25]); d=f'{n[:4]}-{n[4:6]}-{n[6:8]}'; F=[f for f in sorted(os.listdir(SH)) if f.startswith(d)]; print('SHEETS for',d,':',F)
    for f in F: print('-----',f); print(subprocess.run(['pdftotext','-layout',SH+f,'-'],capture_output=True,text=True).stdout[:6000])
def take(v,pf):
    from seeker_ears.afterwards import align; from seeker_ears.chords import Chords
    p=json.load(open(pf)); n=p['service']; T=length(v); sp=spans(Y+f'probe/{v}.npz',[s['title'] for s in p['songs']],T); f=f'{B}r13/y25/span-{v}.json'; json.dump([[v,sp]],open(f,'w'))
    if not os.path.exists(Y+f'let/{v}.npz'):
        r=subprocess.run(['python3',B+'r13/gpu.py','/SEEKER/ears/.venv/bin/python',B+'r13/read25.py',f],capture_output=True,text=True); print(r.stdout[-300:]); 
        if not os.path.exists(Y+f'let/{v}.npz'): print(r.stderr[-800:]); return
    z=np.load(Y+f'let/{v}.npz'); D=Path(Y+f'songs/{n[:8]}'); D.mkdir(parents=True,exist_ok=True); rows=[]
    for i,s in enumerate(p['songs']):
        g,_=groups(s['title']); sl=[];order=[];secs=[]
        for k in s['groups']:
            secs.append(len(order))
            for x in g[k][1]:
                if not clean(x): continue
                if clean(x) not in sl: sl.append(clean(x))
                order.append(sl.index(clean(x)))
        best=None
        for k in z.files:
            l=z[k].astype(np.float32)
            if len(l)<3000: continue
            c=impchk_cut(l,[(sl[a],ms) for a,ms in align(l,sl,order)])
            if c and (best is None or sum(x[2] for x in c)>sum(x[2] for x in best[1])): best=(int(k[1:]),c)
        row=dict(song=s['title'],sheet=s.get('sheet_title'),plan=order,sections=secs)
        if best:
            t0,c=best; a0=max(0,c[0][1]//1000-8); e=c[-1][1]//1000+15; ch=Chords()
            with wave.open(Y+f'wav/{v}.wav') as w: w.setpos((t0+a0)*16000); x=np.frombuffer(w.readframes((e-a0)*16000),'<i2').astype(np.float32)/32768
            for t in range(1,len(x)//16000+1): ch.hear(t*1000,x[(t-1)*16000:t*16000])
            sung=[sl.index(q[0]) for q in c]; fit=float(np.mean([q[2] for q in c])); cov=len(set(sung))/len(set(order)); m=SM(None,order,sung,autojunk=False).ratio(); row.update(at=t0+c[0][1]//1000,till=t0+c[-1][1]//1000,fit=round(fit,2),slides_heard=round(cov,2),sung=sung,like_plan=round(m,2),kept=bool(fit>=.6 and cov>=.5)); print(f"{s['title'][:28]:28} {row['at']//60}:{row['at']%60:02d}-{row['till']//60}:{row['till']%60:02d} fit {fit:.2f} slides {cov:.2f} like the plan {m:.2f}",'KEPT' if row['kept'] else 'NOT KEPT'); print('    plan',*order); print('    sung',*sung)
            if row['kept']: np.savez_compressed(D/f"{i}-{Q(s['title'])}.npz",chords=ch.rows,starts=json.dumps([[q[0],int(q[1]-a0*1000)] for q in c]),slides=json.dumps(sl),order=order,sections=secs,offset=t0+a0,letters=z[f's{t0}'][a0*50:e*50])
        else: print(s['title'][:28],'NOT FOUND')
        rows.append(row)
    with open(Y+'results.jsonl','a') as w: w.write(json.dumps(dict(video=v,service=n,sheet=p.get('sheet'),match=p.get('match'),notes=p.get('notes',''),songs=rows))+'\n')
if __name__=='__main__': os.chdir(B); look(sys.argv[2]) if sys.argv[1]=='look' else take(sys.argv[2],sys.argv[3])
