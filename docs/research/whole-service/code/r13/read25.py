"""Second pass: only the sung stretches, 7 s kept of every 10 heard."""
import sys,os,glob,time,wave,json; import numpy as np; sys.path.insert(0,'/SEEKER/ears'); from seeker_ears import listener; import torch
Y=os.path.expanduser('~/.cache/seeker-trials/y25/'); L=listener.Listener(listener.find()); os.makedirs(Y+'let',exist_ok=True); t0=time.time(); B=6
def hear(W):
    g=L._features(W,sampling_rate=16000,return_tensors='pt'); g={k:v.to(L.device,L._type) if v.is_floating_point() else v.to(L.device) for k,v in g.items()}
    with torch.inference_mode(): s=torch.log_softmax(L._model(**g).logits.float(),-1).cpu().numpy()
    return np.where(L._columns>=0,s[:,:,L._columns],-20.)[:,-500:]
for n,spans in json.load(open(sys.argv[1])):
    out=Y+f'let/{n}.npz'
    if os.path.exists(out): continue
    D={}; t1=time.time()
    with wave.open(Y+f'wav/{n}.wav') as w:
        N=w.getnframes()
        for a,b in spans:
            w.setpos(max(0,(a-2))*16000); lead=max(0,a-2); x=np.frombuffer(w.readframes((b+3-lead)*16000),'<i2').astype(np.float32)/32768; x=np.concatenate([np.zeros((2-(a-lead))*16000,np.float32),x,np.zeros(160000,np.float32)]); T=(b-a)*50; S=list(range(0,T,350)); R=[]
            # window begins 1.5 s before what is kept
            for i in range(0,len(S),B): R+=[r[75:425] for r in hear([x[8000+s*320:8000+s*320+160000] for s in S[i:i+B]])]
            D[f's{a}']=np.concatenate(R)[:T].astype(np.float16)
    np.savez(out,**D); print(n,sum(b-a for a,b in spans)//60,'min read in',round(time.time()-t1),'s; total',round(time.time()-t0),flush=True)
