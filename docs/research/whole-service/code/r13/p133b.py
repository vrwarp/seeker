import sys,wave,time,glob,os,numpy as np,sherpa_onnx; N=int(sys.argv[1]); D=glob.glob(os.path.expanduser('~/.cache/seeker-trials/parakeet110/sherpa*'))[0]
r=sherpa_onnx.OfflineRecognizer.from_nemo_ctc(model=D+'/model.int8.onnx',tokens=D+'/tokens.txt',num_threads=1); w=wave.open('r12/svc/wav/dec.wav'); x=np.frombuffer(w.readframes((N+400)*16000),np.int16).astype(np.float32)/32768; t0=time.time(); D=[]
for s in range(0,N,2):
    due=t0+s
    if time.time()<due: time.sleep(due-time.time())
    q=r.create_stream(); q.accept_waveform(16000,x[(300+s)*16000:(310+s)*16000]); r.decode_stream(q); D.append(time.time()-due)
print('words: median',round(float(np.median(D)),2),'95 %',round(float(np.percentile(D,95)),2),'worst',round(max(D),2))
