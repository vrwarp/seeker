/** Seeker Sync's own Python, unchanged, in Pyodide. `glue.py` stands in for its process. */

const ROOT = new URL('./', import.meta.url);
const PACKAGES = [
  'numpy',
  'pyyaml',
  'pillow',
  'cryptography',
  'cffi',
  'msgpack',
  'regex',
  'charset-normalizer',
];

let python;
let web;
let asr;
let turn = Promise.resolve();
let took = [];

const bytes = async (name) => {
  const answer = await fetch(new URL(name, ROOT));
  if (!answer.ok) throw new Error(`${name} could not be fetched (${answer.status}).`);
  return new Uint8Array(await answer.arrayBuffer());
};
/** Between the files Python sees and those the browser keeps. `true`: from the browser. */
const synced = (fromBrowser) =>
  new Promise((done, failed) => {
    python.FS.syncfs(fromBrowser, (error) => (error ? failed(error) : done()));
  });
/** What went wrong in Python, without the way there. */
const lastLine = (error) =>
  String(error.message ?? error)
    .trim()
    .split('\n')
    .at(-1)
    .replace(/^\w+Error: /, '');

async function start({ port, speaker }) {
  const manifest = JSON.parse(new TextDecoder().decode(await bytes('manifest.json')));
  const folder = new URL(manifest.python, ROOT).href;
  const { loadPyodide } = await import(`${folder}pyodide.mjs`);
  python = await loadPyodide({ indexURL: folder });
  await python.loadPackage(PACKAGES, { messageCallback: () => undefined });
  const site = python.runPython('import site; site.getsitepackages()[0]');
  python.unpackArchive(await bytes('site.zip'), 'zip', { extractDir: site });
  python.FS.mkdirTree('/library');
  python.FS.mount(python.FS.filesystems.IDBFS, {}, '/library');
  await synced(true);
  asr = port;
  asr.onmessage = ({ data }) => {
    postMessage({ type: 'timing', wordsMs: data.ms, stepMs: took });
    took = [];
    next(() => web.answer(data.id, data.words ?? undefined, data.failed));
  };
  python.registerJsModule('page', {
    send: (text) => postMessage(JSON.parse(text)),
    ask: (id, window) => {
      const sound = window.toJs();
      asr.postMessage({ id, sound }, [sound.buffer]);
    },
  });
  python.runPython(new TextDecoder().decode(await bytes('glue.py')));
  web = python.globals.get('web');
  if (speaker) web.speaker(speaker);
  postMessage({ type: 'ready' });
}

const orders = {
  start,
  sound({ at, pcm }) {
    const began = performance.now();
    web.sound(at, pcm);
    took.push(performance.now() - began);
  },
  speaker: ({ text }) => web.speaker(text),
  notation: ({ text }) => JSON.parse(web.notation(text)),
  highlights: ({ name, data }) => JSON.parse(web.highlights(name, data)),
  preview: ({ text, name, data }) => JSON.parse(web.preview(text, name, data)),
  /** What this talk taught about the speaker's shorthand. */
  async keep() {
    web.keep();
    await synced(false);
  },
  async teach({ files }) {
    for (const { name, text } of files) python.FS.writeFile(`/library/${name}`, text);
    await synced(false);
  },
  async learned() {
    await orders.keep();
    const names = python.FS.readdir('/library').filter((name) => name.endsWith('.json'));
    return names.map((name) => ({
      name,
      text: python.FS.readFile(`/library/${name}`, { encoding: 'utf8' }),
    }));
  },
  async forget() {
    for (const name of python.FS.readdir('/library'))
      if (name.endsWith('.json')) python.FS.unlink(`/library/${name}`);
    await synced(false);
  },
};

const next = (what) => {
  turn = turn.then(what).catch((error) => postMessage({ type: 'error', message: lastLine(error) }));
  return turn;
};

self.onmessage = ({ data: { id, ...order } }) =>
  next(async () => {
    try {
      const own = orders[order.type];
      const result = await (own ? own(order) : web.order(JSON.stringify(order)));
      if (id) postMessage({ type: 'done', id, result: own ? result : undefined });
    } catch (error) {
      if (!id) throw error;
      postMessage({ type: 'done', id, error: lastLine(error) });
    }
  });
