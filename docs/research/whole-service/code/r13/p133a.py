"""letters, once a second in real time, for N seconds: how late is each answer?"""
import sys,wave,time,numpy as np; sys.path.insert(0,'/SEEKER/ears'); from seeker_ears import listener
import torch; N=int(sys.argv[1]); L=listener.Listener(listener.find()); w=wave.open('r12/svc/wav/dec.wav'); x=np.frombuffer(w.readframes((N+400)*16000),np.int16).astype(np.float32)/32768; g=L._features([x[:160000]],sampling_rate=16000,return_tensors='pt')
def run(v):
    g=L._features([v],sampling_rate=16000,return_tensors='pt'); g={q:v.to(L.device,L._type) if v.is_floating_point() else v.to(L.device) for q,v in g.items()}
    with torch.inference_mode(): return torch.log_softmax(L._model(**g).logits.float(),-1).cpu().numpy()
for _ in range(4): run(x[:160000])
t0=time.time(); D=[]; C=[]
for s in range(N):
    due=t0+s
    if time.time()<due: time.sleep(due-time.time())
    a=time.time(); run(x[(300+s)*16000:(310+s)*16000]); b=time.time(); D.append(b-due); C.append(b-a)
for a in range(0,N,120): d=np.array(D[a:a+120]); print(f'minute {a//60}-{a//60+2}: answer after {np.median(d):.2f} s typical, {np.percentile(d,95):.2f} s at 95 %, worst {d.max():.2f}',flush=True)
print('all: median',round(float(np.median(D)),2),'95 %',round(float(np.percentile(D,95)),2),'worst',round(max(D),2),'over 1 s:',sum(q>1 for q in D),'of',N)
