from fuse import *
if __name__=='__main__':
    J=jobs('true'); init(); 
    for _,n,_ in songs(): beatgrid(n)
    old=pickle.load(open('r6/ds.pkl','rb')) if 'more' in sys.argv else []; have={(a[1],a[2]) for a in old}; J=[j for j in J if (j[1],j[3]) not in have]
    with Pool(6) as q: R=q.map(record,J,chunksize=1)
    pickle.dump(old+[(j[0],j[1],j[3],r) for j,r in zip(J,R)],open('r6/ds.pkl','wb')); n=sum(map(len,R)); e=np.array([o[2][0]-o[1] for r in R for o in r if o[2][0] is not None and 0<o[1]-o[0]<3000]); print(n,'moments; today within .5 s when <3 s away',np.mean(abs(e)<500),len(e))
