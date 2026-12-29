"""This autumn's songs with the whole library, two ways: past Sundays only | past + future. The tested Sunday itself is never used. argv: practice|heldback"""
import sys; sys.path.insert(0,'r13'); from left25 import *
def build(J,later):
    prep_=prep(J); W={}
    for j in J:
        n,day=j[1],dy(j[1]); own=[d for d in sorted(glob.glob(f'{S}r13/lib-auto/{n}/*'),key=lambda d:D2.get(d[-3:],'9999'),reverse=True) if D2.get(d[-3:],'9999')!=day and d[-3:]!=j[0] and (later or D2.get(d[-3:],'9999')<day)]
        old=[d for d in prep_[n] if '2025' in os.path.basename(d)[:4]]; W[n]=(own+old)[:3]
    return W
if __name__=='__main__':
    J=[j for j in plans12.jobs('haiku') if j[0] in('d14','n16')] if held else list(practice()); P=build(J,0); F=build(J,1); print(len(J),'songs; with a recording: past only',sum(bool(P[j[1]]) for j in J),'| past + future',sum(bool(F[j[1]]) for j in J)); m=STEPS[6][1]
    with Pool(3) as q: O=q.map(g4,[(j,[],{}) for j in J]+[(j,[],STEPS[1][1]) for j in J]+[(j,W[j[1]],m) for W in(P,F) for j in J],chunksize=1)
    n=len(J); X=[]
    for i,c in enumerate(('today, no library',"today's song",'past only','past + future')): R=[r for r in score(O[i*n:(i+1)*n],J,f'tw{i}{held}') if r['name'].startswith('port')]; X.append(R); print(c.ljust(20),line(count(R)),flush=True)
    pickle.dump((J,O[2*n:3*n],P,O[3*n:],F),open(f'r13/two-{sys.argv[1]}.pkl','wb'))
    Q=[[(x['t'],x['slide']) for x in (json.load(open(j[2])).get('operator') or [])] for j in J]; print('operator'.ljust(20),line(count([r for r in score(Q,J,'two') if r['name'].startswith('port')])))
