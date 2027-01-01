"""Makes the speech model's graph for the graphics chip, once; the results are in this folder.

WebGPU has no kernels for sums of whole numbers, which the 8-bit model is made of. In this graph they are ordinary ones
again. It has no weights: `weights.json` says where each lies in the 8-bit file, and the page turns them back into
fractions after the download. So there is one file to fetch, for the processor and for the graphics chip.

    uv run --with onnx --with onnxruntime --with onnxconverter-common python sync/web/model/make.py MODEL.int8.onnx
"""

import gzip
import json
import sys
import warnings
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper
from onnxconverter_common import float16

HERE = Path(__file__).parent
SMALL = 1024
"""Weights with fewer numbers stay in the graph."""


def plain(model: onnx.ModelProto) -> dict[str, dict]:
    """Replaces the sums of whole numbers. Returns how to get each weight back from its eight bits."""
    graph = model.graph
    for node in [n for n in graph.node if n.op_type == "Constant" and n.attribute[0].name == "value"]:
        graph.initializer.append(node.attribute[0].t)
        graph.initializer[-1].name = node.output[0]
        graph.node.remove(node)
    del graph.value_info[:]
    values = {each.name: each for each in graph.initializer}
    makes = {out: node for node in graph.node for out in node.output}
    takes: dict[str, list] = {}
    for node in graph.node:
        for name in node.input:
            takes.setdefault(name, []).append(node)
    weights: dict[str, dict] = {}
    for node in [n for n in graph.node if n.op_type in ("MatMulInteger", "ConvInteger")]:
        cast = only(takes[node.output[0]])
        scaled = only(takes[cast.output[0]])
        assert (cast.op_type, scaled.op_type) == ("Cast", "Mul"), node.name
        scales = makes[next(name for name in scaled.input if name != cast.output[0])]
        assert scales.op_type == "Mul"
        inputs = []
        for place in (0, 1):
            name = node.input[place]
            if name in values:
                scale = next(s for s in scales.input if s in values)
                zero = node.input[place + 2] if len(node.input) > place + 2 else ""
                weights[name] = {"scale": scale, "zero": zero}
                inputs.append(name + "_plain")
            else:
                quantize = makes[name]
                assert quantize.op_type == "DynamicQuantizeLinear" and quantize.output[1] in scales.input
                inputs.append(quantize.input[0])
        new = helper.make_node(
            node.op_type.removesuffix("Integer"), inputs, [scaled.output[0]], name=node.name + "_plain"
        )
        new.attribute.extend(node.attribute)
        at = list(graph.node).index(scaled)
        graph.node.remove(scaled)
        graph.node.insert(at, new)
    for name, how in weights.items():
        stored = values[name]
        scale, zero = (numpy_helper.to_array(values[how[k]]) if how[k] else np.zeros(1) for k in ("scale", "zero"))
        assert scale.size == 1 and zero.size == 1, "one scale for each weight"
        how.update(scale=float(scale.reshape(-1)[0]), zero=int(zero.reshape(-1)[0]), dims=list(stored.dims))
        how["signed"] = stored.data_type == TensorProto.INT8
        how["bytes"] = numpy_helper.to_array(stored).tobytes()
        whole = np.frombuffer(how["bytes"], np.int8 if how["signed"] else np.uint8).reshape(how["dims"])
        fraction = ((whole.astype(np.float32) - how["zero"]) * np.float32(how["scale"])).astype(np.float32)
        graph.initializer.append(numpy_helper.from_array(fraction, name + "_plain"))
    drop_unused(graph)
    return weights


def constants(model: onnx.ModelProto):
    """Each under the name of what it makes, as `plain` keeps it."""
    for node in model.graph.node:
        if node.op_type == "Constant" and node.attribute[0].name == "value":
            each = onnx.TensorProto()
            each.CopyFrom(node.attribute[0].t)
            each.name = node.output[0]
            yield each


def only(nodes: list):
    (node,) = nodes
    return node


def drop_unused(graph: onnx.GraphProto) -> None:
    while True:
        used = {name for node in graph.node for name in node.input} | {out.name for out in graph.output}
        idle = [node for node in graph.node if not used & set(node.output)]
        for node in idle:
            graph.node.remove(node)
        for each in [each for each in graph.initializer if each.name not in used]:
            graph.initializer.remove(each)
        if not idle:
            return


def halved(model: onnx.ModelProto) -> onnx.ModelProto:
    """In numbers of 16 bits."""
    casts = {node.name for node in model.graph.node if node.op_type == "Cast"}
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        half = float16.convert_float_to_float16(model, keep_io_types=True, disable_shape_infer=True)
    for node in half.graph.node:
        if node.name in casts and node.attribute[0].i == TensorProto.FLOAT:
            node.attribute[0].i = TensorProto.FLOAT16
    return half


def without_weights(model: onnx.ModelProto, weights: dict[str, dict], file: bytes) -> tuple[bytes, list[dict]]:
    """The graph alone, and where in `file`, the 8-bit model, each weight is."""
    parts, at = [], 0
    width = 2 if any(w.data_type == TensorProto.FLOAT16 for w in model.graph.initializer) else 4
    for each in model.graph.initializer:
        count = int(np.prod(each.dims))
        if count < SMALL or each.data_type not in (TensorProto.FLOAT, TensorProto.FLOAT16):
            continue
        how = weights.get(each.name.removesuffix("_plain"))
        raw = how["bytes"] if how else ORIGINAL[each.name]
        start = file.find(raw)
        assert start >= 0, each.name
        part = {"from": start, "count": count}
        if how:
            part |= {"scale": how["scale"], "zero": how["zero"], "signed": how["signed"]}
        parts.append(part)
        for field in ("raw_data", "float_data", "int32_data"):
            each.ClearField(field)
        each.data_location = TensorProto.EXTERNAL
        for key, value in {"location": "weights", "offset": at, "length": count * width}.items():
            entry = each.external_data.add()
            entry.key, entry.value = key, str(value)
        at += count * width + -count * width % 16
    return model.SerializeToString(), parts


if __name__ == "__main__":
    path = Path(sys.argv[1])
    file = path.read_bytes()
    model = onnx.load(path)
    ORIGINAL = {
        each.name: numpy_helper.to_array(each).tobytes()
        for each in [*model.graph.initializer, *constants(model)]
        if each.data_type == TensorProto.FLOAT
    }
    weights = plain(model)
    half = halved(model)
    full = onnx.load(path)
    plain(full)
    if len(sys.argv) > 2:  # whole models, to compare them without a browser
        onnx.save(full, Path(sys.argv[2]) / "plain32.onnx")
        onnx.save(half, Path(sys.argv[2]) / "plain16.onnx")
    told = {}
    for name, made in (("16", half), ("32", full)):
        graph, parts = without_weights(made, weights, file)
        (HERE / f"graph{name}.onnx.gz").write_bytes(gzip.compress(graph, 9, mtime=0))
        told[name] = parts
    assert told["16"] == told["32"]
    (HERE / "weights.json").write_text(json.dumps(told["16"], separators=(",", ":")) + "\n")
    print(f"{len(told['16'])} weights, {sum(part['count'] for part in told['16']) / 1e6:.1f} million numbers")
