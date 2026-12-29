"""The fresh services, once. NEWS must hold every service; only d14, n30, n16 are followed, with recordings of earlier dates only."""
from mix import *; import h, hashlib, time
DATE=dict(s28=928,o05=1005,o12=1012,o19=1019,o26=1026,hum=1102,n09=1109,n16=1116,nov=1122,n30=1130,d14=1214,dec=1220)
if __name__=='__main__':
    import seeker_ears.session as _s; assert 'ears-main' in _s.__file__ and not hasattr(_s,'Learned'),_s.__file__
    dry='dry' in sys.argv; lock=Path('r6/FINAL-DONE'); assert dry or not lock.exists(),'scored already'
    refs=json.load(open('r6/refs.json')); J=[j for j in jobs('true',('mlk0',)) if (j[0] in (('o05',) if dry else FRESH))]; use={}
    for sv,n,*_ in J: use[n]=[b for b in refs.get(n,[]) if b in SONGSV and DATE[SONGSV[b]]<DATE[sv]]
    for sv,n,*_ in J: print(sv,n[:40].ljust(42),'earlier recordings',[b[:30] for b in use[n]],'| later ones left out',[b[:22] for b in refs.get(n,[]) if b not in use[n]])
    for b in {b for v in use.values() for b in v}: assert list((LIB/b).glob('*.npz')),b
    V=[('before tonight',('',None)),('merged',('R',None)),('M music',('R','+music')),('M music+bars',('R','+music+bars'))]
    if not dry: lock.write_text(time.ctime()+' '+hashlib.sha1(Path('r6/models.pkl').read_bytes()).hexdigest())
    with Pool(6) as q: O=q.map(go,[(j,v,use[j[1]]) for _,v in V for j in J],chunksize=1)
    R={l:{(j[3],j[1]):O[i*len(J)+z] for z,j in enumerate(J)} for i,(l,_) in enumerate(V)}; pickle.dump((R,use),open('r6/final'+('-dry' if dry else '')+'.pkl','wb')); rows=score(R,'final'); json.dump(rows,open('r6/final'+('-dry' if dry else '')+'-rows.json','w'))
    N={j[1] for j in J}; rows=[r for r in rows if r['song'] in N]
    print('ALL'); table(rows); print('WITH'); table([r for r in rows if use[r['song']]]); print('WITHOUT'); table([r for r in rows if not use[r['song']]])
    print('PER SONG')
    for n in N: print(n); T=table([r for r in rows if r['song']==n],False); [print('   ',k[0].ljust(16),f"cost {t['cost']*100/t['c']:.1f} window {t['ok']*100/t['c']:.0f}% late {t['late']} never {t['never']} wrong {t['wrong']} of {t['c']}") for k,t in T.items() if k[1]!='all']
