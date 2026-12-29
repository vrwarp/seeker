"""Captions of the whole service: [(start s, end s, text)]"""
import json; from lt import services
def caps(d):
    L=json.load(open(services()[d]+'/lower-third.json'))['readings']; return [(x['startMs']/1000,x['endMs']/1000,' '.join(q['text'] for q in max(x['reads'],key=lambda r:sum(len(z['text']) for z in r),default=[]))) for x in L]
if __name__=='__main__':
    for d in ('s28','o05','o19','o26','hum','n09','n16','nov','n30','d14','dec'):
        C=caps(d); T=[c for c in C if c[2]]; print(d,'end',round(C[-1][1]),'OFFERING',[(c[0],c[1]) for c in C if 'OFFER' in c[2].upper()],'| gaps>40s without captions:',[(round(a[1]),round(b[0])) for a,b in zip([(0,0,'')]+T,T+[(C[-1][1],0,'')]) if b[0]-a[1]>40])
