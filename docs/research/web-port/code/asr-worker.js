/** Parakeet on the processor: ten seconds of sound in, words out. */
import * as ort from '/build/ort/package/dist/ort.wasm.bundle.min.mjs';
import { features, words } from './features.js';

const FOLDER = '/build/parakeet/sherpa-onnx-nemo-parakeet_tdt_ctc_110m-en-36000-int8/';
ort.env.wasm.wasmPaths = `${location.origin}/build/ort/package/dist/`;
let session;
let tokens;
let port;

async function hear({ data: { id, sound } }) {
  const began = performance.now();
  const { data, T } = features(sound);
  const { logprobs } = await session.run({
    audio_signal: new ort.Tensor('float32', data, [1, 80, T]),
    length: new ort.Tensor('int64', BigInt64Array.from([BigInt(T)]), [1]),
  });
  port.postMessage({ id, words: words(logprobs.data, logprobs.dims, tokens), ms: performance.now() - began });
}

onmessage = async ({ data }) => {
  try {
    port = data.port;
    ort.env.wasm.numThreads = data.threads;
    session = await ort.InferenceSession.create(`${FOLDER}model.int8.onnx`, { executionProviders: ['wasm'] });
    tokens = (await (await fetch(`${FOLDER}tokens.txt`)).text()).split('\n').map((line) => line.slice(0, line.lastIndexOf(' ')));
    port.onmessage = (message) => hear(message).catch((error) => postMessage({ type: 'error', message: String(error) }));
    postMessage({ type: 'ready' });
  } catch (error) {
    postMessage({ type: 'error', message: `the recognizer: ${error}` });
  }
};
