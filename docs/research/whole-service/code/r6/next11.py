import next8; from next8 import *
K={"aim":900,"win":[400,1400],"P2":1,"stay":3,"S":[.9,1,1],"only":"song"}
b8=N7.build
def build11(g,opt,sv):
    s=b8(g,opt,sv); tk=s.timekeeper
    if not any(k in opt for k in('U','H','B')): return s
    w0=tk._weighed; res=[]; pred={}; done=set()
    def weighed(now,visit,to,measure,rule,why):
        d,w=w0(now,visit,to,measure,rule,why)
        if d is None or w!='learned': return d,w
        if 'B' in opt:
            vs=[v for v in tk._visits if tk._real(v)]
            for a,b in zip(vs,vs[1:]):
                if a.number in pred and a.number not in done and min(b.words.values())<now-1500:
                    done.add(a.number); e=tk._began(b)
                    if e is not None and abs(e-pred[a.number][0])<5000 and tk.chain[b.place]==pred[a.number][2]: res.append((pred[a.number][1:],e-pred[a.number][0]))
            if tk.shown==tk.chain[visit.place]: pred[visit.number]=(d,tk.shown,to)
            same=[r for k,r in res if k==(tk.shown,to)]
            if opt['B']=='pair': d+=.7*same[-1] if same else 0
            else: d+=.7*float(np.median([r for _,r in res[-6:]])) if len(res)>=3 else 0
        if tk._sure<opt.get('lim',.4):
            if 'U' in opt: d+=opt['U']
            if 'H' in opt and tk._waiting and tk._waiting[0]==to:
                r=tk._rep
                if r.slide==to and r.sure>.7 and 1<=r.word<SLIDE_END: d=min(d,now+TK.AHEAD_MS)
                else: d=max(d,tk._waiting[1]+opt['H']+TK.AHEAD_MS)
        return d,w
    tk._weighed=weighed; return s
N7.build=build11
def go11(a): return N7.run7(a)
