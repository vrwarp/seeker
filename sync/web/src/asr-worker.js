/** Sound to words: Parakeet, on the graphics chip or on the processor. Ten seconds of sound in, words out. */
import { expand, fetchModel, unpacked } from './expand.js';
import { features, words } from './features.js';

const SECONDS = 10;
const RATE = 16_000;
/** So quick, and the graphics chip is used without asking how quick the processor is. */
const QUICK_MS = 150;
const ROOT = new URL('./', import.meta.url);
/** What the runtime for the graphics chip is made with. Without it there is another one, for the processor. */
const JSPI = 'Suspending' in WebAssembly;

let ort;
let manifest;
let tokens;
let port;
let session = null;
let on = null;
/** One thing after another: a window of sound must not meet a change of the model. */
let turn = Promise.resolve();

const tell = (message) => postMessage(message);

async function prepare() {
  manifest ??= await (await fetch(new URL('manifest.json', ROOT))).json();
  if (!ort) {
    const runtime = new URL(JSPI ? manifest.runtime : manifest.plain, ROOT);
    ort = await import(new URL(JSPI ? 'ort.jspi.bundle.min.mjs' : 'ort.wasm.bundle.min.mjs', runtime));
    ort.env.logLevel = 'error';
    ort.env.wasm.wasmPaths = runtime.href;
    ort.env.wasm.numThreads = self.crossOriginIsolated
      ? Math.min(4, Math.max(1, navigator.hardwareConcurrency >> 1))
      : 1;
  }
  tokens ??= (await (await fetch(new URL('tokens.txt', new URL(manifest.model.folder, ROOT)))).text())
    .split('\n')
    .map((line) => line.slice(0, line.lastIndexOf(' ')));
}

async function onProcessor(model) {
  return ort.InferenceSession.create(model, { executionProviders: ['wasm'] });
}

async function onGraphics(model, force) {
  if (!JSPI) throw new Error('This browser can only use the processor.');
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('The browser offers no graphics chip here.');
  // Chrome can imitate one on the processor. That is far slower than the processor itself.
  if (!force && (adapter.info.isFallbackAdapter || adapter.info.architecture === 'swiftshader'))
    throw new Error('There is no real graphics chip.');
  const bits = adapter.features.has('shader-f16') && typeof Float16Array !== 'undefined' ? 16 : 32;
  const [graph, weights] = await Promise.all([
    unpacked(new URL(`graph${bits}.onnx.bin`, ROOT)),
    fetch(new URL('weights.json', ROOT)).then((answer) => answer.json()),
  ]);
  return ort.InferenceSession.create(graph, {
    executionProviders: [{ name: 'webgpu', powerPreference: 'high-performance' }],
    externalData: [{ path: 'weights', data: expand(model, weights, bits) }],
  });
}

async function run(which, sound) {
  const { data, T } = features(sound);
  const { logprobs } = await which.run({
    audio_signal: new ort.Tensor('float32', data, [1, 80, T]),
    length: new ort.Tensor('int64', BigInt64Array.from([BigInt(T)]), [1]),
  });
  return words(await logprobs.getData(), logprobs.dims, tokens);
}

/** How long ten seconds of sound take. The first time builds the programs for the chip and does not count. */
async function pace(which, times = 3) {
  const noise = Float32Array.from({ length: SECONDS * RATE }, () => 0.02 * (Math.random() - 0.5));
  await run(which, noise);
  const took = [];
  for (let i = 0; i < times; i += 1) {
    const began = performance.now();
    await run(which, noise);
    took.push(performance.now() - began);
  }
  return took.sort((a, b) => a - b)[times >> 1];
}

/** `wanted`: `auto` takes whichever is quicker. */
async function load(wanted, { force = false } = {}) {
  await prepare();
  const model = await fetchModel(new URL(manifest.model.folder, ROOT), manifest.model, (share) =>
    tell({ type: 'loading', share }),
  );
  tell({ type: 'loading', share: 1 });
  const ways = [];
  let why = null;
  if (wanted !== 'processor') {
    try {
      const found = await onGraphics(model, force);
      ways.push({ on: 'graphics', session: found, ms: await pace(found, force ? 1 : 3) });
    } catch (error) {
      why = String(error.message ?? error);
      if (wanted === 'graphics') tell({ type: 'note', text: `The graphics chip cannot be used: ${why}` });
    }
  }
  if (ways.length === 0 || (wanted === 'auto' && ways[0].ms > QUICK_MS)) {
    const found = await onProcessor(model);
    ways.push({ on: 'processor', session: found, ms: await pace(found) });
  }
  ways.sort((a, b) => a.ms - b.ms);
  const [best, ...others] = ways;
  await session?.release();
  for (const other of others) await other.session.release();
  ({ session, on } = best);
  tell({ type: 'ready', on, ms: best.ms, tried: ways.map((way) => ({ on: way.on, ms: way.ms })), why });
}

async function hear({ id, sound }) {
  const began = performance.now();
  try {
    const heard = await run(session, sound);
    port.postMessage({ id, words: heard, ms: performance.now() - began });
  } catch (error) {
    const message = String(error.message ?? error);
    port.postMessage({ id, words: null, failed: message });
    // The graphics chip can be lost, as when the computer sleeps. The processor cannot.
    if (on === 'graphics') {
      tell({ type: 'note', text: `The graphics chip failed, going on with the processor: ${message}` });
      session = null;
      await load('processor');
    }
  }
}

const next = (what) => {
  turn = turn.then(what).catch((error) => tell({ type: 'error', message: String(error.message ?? error) }));
};

self.onmessage = ({ data }) => {
  if (data.port) {
    port = data.port;
    port.onmessage = ({ data: window }) => next(() => hear(window));
  }
  next(() => load(data.on ?? 'auto', data));
};
