"""One graphics job at a time. python3 gpu.py command...  While the whole-service letters job runs, others take turns with it: one of them for each half service it finishes."""
import sys,fcntl,subprocess,os,time,glob
Y=os.path.expanduser('~/.cache/seeker-trials/y25/'); LET='/WORK/r12/svc/let/y*.npz'; TURN=Y+'gpu.turn'; t=time.time()
n=lambda:len(glob.glob(LET)); alive=lambda:subprocess.run(['pgrep','-f','r13/svc25.py letters'],capture_output=True).returncode==0
last=int(open(TURN).read()) if os.path.exists(TURN) else -1
while n()<=last and alive() and time.time()-t<2400: time.sleep(5)
open(TURN,'w').write(str(n()))
f=open(Y+'gpu.lock','w'); fcntl.flock(f,fcntl.LOCK_EX); print('waited',round(time.time()-t),'s for the graphics chip',flush=True)
sys.exit(subprocess.call(['python3',os.path.expanduser('~/.cache/seeker-trials/night/sp/guard.py'),'10',*sys.argv[1:]]))
