import numpy as np
def sw(h,t):
    """best local alignment of the letters h anywhere in t: +1 a match, -1 a wrong, missing or extra letter"""
    H=np.zeros(len(t)+1); ix=np.arange(len(t)+1.); b=0.
    for c in np.frombuffer(h.encode('latin1','ignore'),np.uint8):
        d=H[:-1]+np.where(t==c,1.,-1.); N=np.zeros_like(H); N[1:]=np.maximum(0,np.maximum(d,H[1:]-1)); H=np.maximum(N,np.maximum.accumulate(N+ix)-ix); b=max(b,float(H.max()))
    return b
