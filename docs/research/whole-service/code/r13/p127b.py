"""letters round each unplanned move, every .25 s, with windows of 10, 5 and 3 s"""
import sys,pickle,wave,numpy as np,time,fcntl,os; sys.path.insert(0,'/SEEKER/ears'); from seeker_ears import listener; import torch
o=pickle.load(open('r13/p127.pkl','rb')); L=listener.Listener(listener.find()); X={}; LK=open(os.path.expanduser('~/.cache/seeker-trials/y25/gpu.lock'),'w'); out=[]; t0=time.time(); n=0
for d,t,dur,A,b,w_ in o:
    if d not in X: w=wave.open(f'r12/svc/wav/{d}.wav'); assert w.getframerate()==16000; X[d]=np.frombuffer(w.readframes(w.getnframes()),np.int16).astype(np.float32)/32768
    x=X[d]; r={}
    for W in (10,5,3):
        ends=[t+.25*k for k in range(2,27)]
        for i in range(0,len(ends),5):
            fcntl.flock(LK,fcntl.LOCK_EX); c=[x[max(0,int((e-W)*16000)):int(e*16000)] for e in ends[i:i+5]]; c=[np.r_[np.zeros(W*16000-len(v),np.float32),v] if len(v)<W*16000 else v[-W*16000:] for v in c]
            g=L._features(c,sampling_rate=16000,return_tensors='pt'); g={q:v.to(L.device,L._type) if v.is_floating_point() else v.to(L.device) for q,v in g.items()}
            with torch.inference_mode(): s=L._model(**g).logits.argmax(-1).cpu().numpy()
            fcntl.flock(LK,fcntl.LOCK_UN)
            for e,q in zip(ends[i:i+5],s): r[W,round(e-t,2)]=q.astype(np.uint8)
    out.append(r); n+=1
    if n%8==0: print(n,round(time.time()-t0),flush=True)
pickle.dump(out,open('r13/p127L.pkl','wb')); print('done',round(time.time()-t0))
