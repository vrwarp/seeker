"""Last night's whole-service engine, word for word, on a 2025 service. argv: dDAY config(frozen|lib|full|fullany). The tested service's own recordings are never loaded; 'any' also allows later Sundays."""
import sys,os; _A=list(sys.argv)
if len(_A)>2 and _A[2].startswith('full'): sys.path[:0]=['r13']; sys.argv=['x','practice']; from steady import *; sys.argv=_A
import sys,os,json,glob,pickle,datetime; USED=[]; S0='/WORK/'; Y=os.path.expanduser('~/.cache/seeker-trials/y25/'); D_,CFG=sys.argv[1],(sys.argv+['frozen'])[2]; M=json.load(open(f'{Y}e2e/{D_}/service.json')); DATE_='20'+D_[1:]; ANY='any' in CFG
import json as _j; _l=_j.load(open(S0+'r13/LOCKED.json')); assert os.environ.get('FINAL_LOCKED')=='yes' or '20'+sys.argv[1][1:] not in _l['y25']+_l['y24'],'this service is locked for the final test'
src=open(S0+'r12/svc/e2e_v10.py').read()
# the songs of the church as known names: 2026 and 2025
idt=open(S0+'r12/svc/ident.py').read().replace("sorted(glob.glob(G+'*/*/song.json'))","sorted(glob.glob(G+'*/*/song.json')+glob.glob(os.path.expanduser('~/.cache/seeker-trials/y25/e2e/*/*/song.json')))"); assert 'y25/e2e' in idt
open(S0+'r13/ident.py','w').write(idt)
sys.path.insert(0,S0+'r13'); from patches import patch; src=patch(src,int(CFG[-2:]) if CFG[-3:-2]=='v' else 10)
a=src.index("G_=sorted(glob.glob("); b=src.index("w=wave.open(f'wav/{day}.wav')"); c=src.index("print('KEY songs',key)")
if CFG.startswith('fullp') or CFG.startswith('fullq'):
    import past; past.O.update(on=True,M=3,R=7)
def song25(p):
    s=json.load(open(p)); tx={x['index']:x['text'] for x in s['slides'] if x['index']}; g=SS.Song(tx,list(s['plan']),{}); g.sections=[x for k,x in enumerate(s['sections']) if x<len(s['plan']) and (k+1==len(s['sections']) or s['sections'][k+1]!=x)]; g.meta=s
    if CFG.startswith('fullh'):
        h_=json.load(open(S0+'r13/habit.json')).get(p)
        if h_: g.order,g.sections=h_['order'],h_['sections']; print('HABIT',p.split('/')[-2],h_['changes'],flush=True)
    if CFG!='frozen':
        o=[]
        dt=lambda d:os.path.basename(d)[:8]; L=[d for d in sorted(glob.glob(Y+'one/*'),reverse=True) if os.path.exists(d+'/0.npz') and dt(d)!=DATE_ and (ANY or dt(d)<DATE_)]
        if ANY: L.sort(key=lambda d:abs((datetime.date(int(dt(d)[:4]),int(dt(d)[4:6]),int(dt(d)[6:]))-datetime.date(int(DATE_[:4]),int(DATE_[4:6]),int(DATE_[6:]))).days))
        for d in L:
            if len(o)>=3: break
            q=find(Path(d),list(tx.values()))[:1]; o+=q
            if q: USED.append(dt(d)); assert dt(d)!=DATE_ and DATE_ not in os.path.realpath(d+'/0.npz'),'own service in the library'
        g.earlier=SR.Dummy(o) if CFG.startswith('full') else o; g.past=len(o)
    return g
mid='''
songs_=[(p.split('/')[-2],p,song25(p),'true') for p in sorted(glob.glob(f'{Y}e2e/{D_}/*/song.json'))]; PJ0={}; STRESS=os.environ.get('STRESS'); ALL=list(songs_); key=[(g.meta['at'],g.meta['till']) for _,_,g,_ in songs_ if g.meta.get('at')]
if STRESS=='swap': songs_[0],songs_[1]=songs_[1],songs_[0]
if STRESS=='missing-middle': del songs_[1]; set1-=1
if STRESS and STRESS.startswith('extra'):
    q_=sorted(glob.glob(f"{Y}e2e/{'y251102' if D_!='y251102' else 'y251109'}/*/song.json")); mine_={n.split('-',1)[1] for n,_,_,_ in songs_}; p_=next(p for p in q_ if p.split('/')[-2].split('-',1)[1] not in mine_); X_=('X-'+p_.split('/')[-2],p_,song25(p_),'true')
    if STRESS=='extra-first': songs_.insert(1,X_); set1+=1
    if STRESS=='extra-response': songs_.insert(len(songs_)-1,X_)
if STRESS=='missing-last': del songs_[set1-1]; set1-=1
if STRESS=='missing-response': del songs_[set1]
if STRESS=='missing-end': del songs_[-1]
if STRESS=='swap-response' and len(songs_)-set1>=2: songs_[set1],songs_[set1+1]=songs_[set1+1],songs_[set1]
'''
sys.argv=['e2e',D_,str(M['set1'])]+(['comm'] if M['comm'] or (int(CFG[-2:]) if CFG[-3:-2]=='v' else 0)>=24 and int(D_[5:7])<=7 else [])
head=src[:a]
if CFG.startswith('full'):
    os.chdir(S0)
exec(compile(head,'head','exec')); 
if CFG.startswith('full'): SR.PART=.6; SS.Earlier=Both; speedfix.on()
sys.path.insert(0,S0+'r13'); sys.modules.pop('ident',None)
exec(compile(mid+src[b:c],'body','exec'))
print('library Sundays used:',sorted(set(USED)),'own date used:',DATE_ in USED)
print(D_,CFG,'| songs',[(n,g.meta['at'],g.meta['till'],getattr(g,'past',None)) for n,_,g,_ in ALL])
for a_,b_ in sorted(tl): print('  ',f'{int(a_)//60}:{int(a_)%60:02d}',round(a_),b_)
talk=[o for o in out if o[2] is not None and not any(a_-8<=o[0]<=b_+15 for a_,b_ in key)]; print('slides put up outside the known songs:',len(talk),[(round(o[0]),o[1]+1,o[3]) for o in talk][:20]); print('wrong names',badname)
pickle.dump((out,tl,[(n,p) for n,p,_,_ in songs_]),open(f'{S0}r13/{'st25/'+STRESS+'-' if STRESS else 'e2e25-'}{D_}-{CFG}.pkl','wb'))

if CFG[:5] in('fullp','fullq'): print('PAST',len(past.LOG),past.LOG[:20])
