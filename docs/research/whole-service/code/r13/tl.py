import sys,pickle,glob,os,re
a,b=sys.argv[1:3]
for f in sorted(glob.glob(f'r13/e2e2*-{b}.pkl')):
    g=f.replace(b,a)
    if not os.path.exists(g): continue
    A=[(round(t),str(x)) for t,x in pickle.load(open(g,'rb'))[1]]; B=[(round(t),str(x)) for t,x in pickle.load(open(f,'rb'))[1]]; d=os.path.basename(f).split('-')[1]; oa=pickle.load(open(g,'rb'))[0]; ob=pickle.load(open(f,'rb'))[0]
    if A==B: print(d,'same','' if oa==ob else 'slides differ'); continue
    print(d,'CHANGED'); [print('    -',*x) for x in A if x not in B][:0]; print('   -',[x for x in A if x not in B][:12]); print('   +',[x for x in B if x not in A][:12])
