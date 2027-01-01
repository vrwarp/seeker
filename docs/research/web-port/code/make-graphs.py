"""Graphs of the singing model without its weights, for the speed test: the page fills in random ones."""
import sys,gzip,json,onnx,numpy as np
from onnx import TensorProto as TP
from onnxruntime.quantization.matmul_nbits_quantizer import MatMulNBitsQuantizer
from onnxconverter_common import float16
S,src,tag=sys.argv[1:4]
def strip(m,name):
    at=0; kept=0
    for t in m.graph.initializer:
        n=int(np.prod(t.dims)) if t.dims else 1
        bits={TP.FLOAT:32,TP.FLOAT16:16,TP.UINT8:8,TP.INT8:8}.get(t.data_type)
        if not bits or n*bits//8<4096: kept+=1; continue
        size=n*bits//8
        for f in ('raw_data','float_data','int32_data'): t.ClearField(f)
        del t.external_data[:]
        t.data_location=TP.EXTERNAL
        for k,v in (('location','weights'),('offset',str(at)),('length',str(size))): e=t.external_data.add(); e.key=k; e.value=v
        at+=size+(-size)%16
    b=m.SerializeToString(); open(f'{S}/work/m/{name}.onnx.gz','wb').write(gzip.compress(b,9)); print(name,'graph',len(b),'gz',len(gzip.compress(b,9)),'weights MB',at/1e6,'kept',kept, {t.data_type for t in m.graph.initializer})
m=onnx.load(src)
f16=float16.convert_float_to_float16(onnx.load(src),keep_io_types=True,disable_shape_infer=True); strip(f16,tag+'-fp16'); del f16
q=MatMulNBitsQuantizer(m,bits=4,block_size=32,is_symmetric=True,accuracy_level=4); q.process(); qm=q.model.model
if tag=='small': onnx.save(qm,S+'/work/m/small-q4.onnx')
else: strip(onnx.ModelProto.FromString(qm.SerializeToString()) if qm.ByteSize()<2e9 else qm,tag+'-q4')
q16=float16.convert_float_to_float16(qm,keep_io_types=True,disable_shape_infer=True); strip(q16,tag+'-q4f16')
