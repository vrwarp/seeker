/** The singing model needs a new answer every second. How long does it take here, with weights of 16 and of 4 bits? */
import * as ort from '/build/ort/package/dist/ort.webgpu.bundle.min.mjs';

const VARIANTS = [
  { name: '16 bits (1.16 GB)', graph: 'w2v-fp16.onnx.gz', bytes: 1_159_777_280 },
  { name: '4 bits (0.44 GB)', graph: 'w2v-q4f16.onnx.gz', bytes: 435_975_168 },
];
const $ = (id) => document.getElementById(id);
ort.env.wasm.wasmPaths = `${location.origin}/build/ort/package/dist/`;

/** Small numbers of 16 bits, so that nothing overflows. */
function weights(bytes) {
  const all = new Uint16Array(bytes / 2);
  const piece = Uint16Array.from({ length: 65_536 }, () => (Math.random() < 0.5 ? 0x8000 : 0) | (0x1800 + Math.floor(Math.random() * 0x0c00)));
  for (let at = 0; at < all.length; at += piece.length) all.set(piece.subarray(0, Math.min(piece.length, all.length - at)), at);
  return new Uint8Array(all.buffer);
}

async function measure({ name, graph, bytes }) {
  const packed = await fetch(graph);
  const model = await new Response(packed.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  let began = performance.now();
  const session = await ort.InferenceSession.create(new Uint8Array(model), {
    executionProviders: ['webgpu'],
    externalData: [{ path: 'weights', data: weights(bytes) }],
  });
  const load = performance.now() - began;
  const sound = Float32Array.from({ length: 499 * 160 }, () => Math.random() - 0.5);
  const times = [];
  for (let turn = 0; turn < 22; turn += 1) {
    began = performance.now();
    const { lp } = await session.run({ f: new ort.Tensor('float32', sound, [1, 499, 160]) });
    await lp.getData();
    if (turn > 1) times.push(performance.now() - began); // the first ones build the shaders
  }
  await session.release();
  times.sort((a, b) => a - b);
  const [middle, worst] = [times[10], times.at(-1)];
  const row = $('table').insertRow();
  for (const text of [name, `${(load / 1000).toFixed(1)} s`, `${middle.toFixed(0)} ms`, `${worst.toFixed(0)} ms`, `${(middle / 10).toFixed(0)}% busy`]) row.insertCell().textContent = text;
  return { name, load, middle, worst };
}

$('go').onclick = async () => {
  $('go').disabled = true;
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter?.features.has('shader-f16')) {
    $('log').textContent = 'Chrome offers no WebGPU with 16-bit numbers here.';
    return;
  }
  const { vendor, architecture } = adapter.info;
  const results = [];
  for (const variant of VARIANTS) {
    $('log').textContent = `Measuring ${variant.name}, up to a minute`;
    results.push(await measure(variant).catch((error) => ({ name: variant.name, error: String(error) })));
  }
  $('log').textContent = JSON.stringify({ vendor, architecture, chrome: navigator.userAgent.match(/Chrome\/\S+/)?.[0], results }, null, 1);
};
