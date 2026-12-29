"""Where are we in the service? Live-capable: only words up to now are used. States follow the plan of the day.
Words come with a delay LAG (heard in a window, 2 s). A song counts as sung when its lyrics fit (given here by the lyric captions' song spans, in Seeker by the follower)."""
import json,re,sys
from cap import caps
LAG=2.0
OFFER=re.compile(r"\b(offering|offerings|tithes?|ushers?|giving to|time to give|give back|obligated to give|feel obligated)\b")
PRAY=re.compile(r"\b(heavenly father|father god|dear god|dear lord|lord god|dear jesus|let'?s pray|let us pray|let me pray|pray with me|we pray|i pray|in your name|jesus'? name|we thank you|we ask|father we|lord we|god we|thank you lord|thank you god)\b")
AMEN=re.compile(r"\bamen\b")
def words(d): return [(t,re.sub(r"[^a-z' ]",'',k.lower())) for t,k in json.load(open(f'words/{d}.json'))]
def songs(d):
    """Stretches with captions, as (start, end); offering captions left out."""
    C=[c for c in caps(d) if c[2] and 'OFFER' not in c[2].upper()]; o=[]
    for a,b,t in C:
        if o and a-o[-1][1]<40: o[-1][1]=b
        else: o.append([a,b])
    return o
def text(W,a,b): return ' '.join(k for t,k in W if a<=t<b)
