"""The user's scoring of Dec 27, 19:50: perfect .6-1.2 s ahead, .1-.6 good but tight, >1.2 early (harmless after one measure), <=.1 late. No total."""
from linecost import *
K=('wrong','never','late by a line','cut off','late','early','tight','perfect','early, long pause')
def kind(x):
    if x['arrival']=='never': return 'never'
    l=x['lead']
    if l is None: return None
    if x['much']=='way late': return 'late by a line'
    if x['much']=='way early': return 'cut off'
    if l<=100: return 'late'
    if l<600: return 'tight'
    if l<=1200: return 'perfect'
    return 'early, long pause' if x['pause']>=x['bar'] else 'early'
def parts2(rows,names,l):
    mark(rows); print('##',l); print(' '*22+' | '.join(K)+' | changes')
    for nm in names:
        c=collections.Counter(); n=0
        for r in rows:
            if r['name'].split('@')[0]!=nm: continue
            c['wrong']+=r['wrong']
            for x in r['rows']:
                k=kind(x)
                if k: n+=1; c[k]+=1
        if n: print('  ',nm.ljust(18),' | '.join(f'{100*c[k]/n:.1f} ({c[k]})' for k in K),'|',n)
