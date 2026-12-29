"""Live words on the processor: every 2 s the last 10 s are heard; words that ended 0.8-2.8 s ago are kept. argv: day"""
import sys,wave,json,time,numpy as np,sherpa_onnx,glob,os
d=sys.argv[1]; lim=int(sys.argv[2]) if len(sys.argv)>2 else 10**9; D=glob.glob(os.path.expanduser('~/.cache/seeker-trials/parakeet110/sherpa*'))[0]
r=sherpa_onnx.OfflineRecognizer.from_nemo_ctc(model=D+'/model.int8.onnx',tokens=D+'/tokens.txt',num_threads=1)
w=wave.open(f'wav/{d}.wav'); x=np.frombuffer(w.readframes(w.getnframes()),np.int16).astype(np.float32)/32768; out=[]; t0=time.time(); n=0; last=0.0
for t in range(4,min(len(x)//16000,lim),2):
    a=max(0,t-10); s=r.create_stream(); s.accept_waveform(16000,x[a*16000:t*16000]); r.decode_stream(s); q=s.result; words=[]
    for tok,ts in zip(q.tokens,q.timestamps):
        if tok.startswith((' ','▁')) or not words: words.append([a+ts,a+ts+.1,tok.strip(' ▁')])
        else: words[-1][2]+=tok; words[-1][1]=a+ts+.1
    for i,(b,e,k) in enumerate(words):
        if k and b>last+.05 and b<=t-.8 and b>t-4.5: out.append((round(b,2),k,t)); last=b
    n+=1
json.dump(out,open(f'words/{d}.json','w')); print(d,n,'steps',round((time.time()-t0)/n*1000),'ms each',len(out),'words')
