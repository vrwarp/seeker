/** Seeker Sync's own Python (`sync/` and `ears/words.py`), unchanged, in Pyodide. `glue.py` stands in for its process. */
import { loadPyodide } from '/build/pyodide/pyodide/pyodide.mjs';

let web;
let asr;
let took = [];

const bytes = async (url) => new Uint8Array(await (await fetch(url)).arrayBuffer());

async function start({ port, speaker }) {
  const python = await loadPyodide({ indexURL: '/build/pyodide/pyodide/' });
  await python.loadPackage(['numpy', 'pyyaml', 'pillow', 'cryptography', 'cffi', 'msgpack', 'regex', 'charset-normalizer'], { messageCallback: () => {} });
  python.unpackArchive(await bytes('/build/site.zip'), 'zip', { extractDir: python.runPython('import site; site.getsitepackages()[0]') });
  python.FS.writeFile('/speaker.yaml', await bytes(speaker));
  asr = port;
  python.globals.set('send_js', (text) => postMessage(JSON.parse(text)));
  python.globals.set('ask_js', (id, window) => asr.postMessage({ id, sound: window.toJs() }));
  asr.onmessage = ({ data }) => {
    postMessage({ type: 'timing', asrMs: data.ms, stepMs: took });
    took = [];
    web.answer(python.toPy(data.words), data.id);
  };
  await python.runPythonAsync(await (await fetch('/port/glue.py')).text());
  web = python.globals.get('web');
  web.start('/speaker.yaml');
  postMessage({ type: 'ready' });
}

onmessage = async ({ data }) => {
  try {
    if (data.type === 'start') await start(data);
    else if (data.type === 'sound') {
      const began = performance.now();
      web.sound(data.at, data.pcm);
      took.push(performance.now() - began);
    } else web.order(JSON.stringify(data));
  } catch (error) {
    postMessage({ type: 'error', message: String(error.message ?? error).trim().split('\n').at(-1) });
  }
};
