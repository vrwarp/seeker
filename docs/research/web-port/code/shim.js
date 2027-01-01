/** Answers Sync's page in the browser what its server answers otherwise: `/api/...` and the stream of events. */
{
  const real = window.fetch.bind(window);
  const source = { onmessage: null, onopen: null, onerror: null };
  window.EventSource = function EventSource() { return source; };
  const tell = (event) => source.onmessage?.({ data: JSON.stringify(event) });
  const guide = new Worker('/port/sync-worker.js', { type: 'module' });
  const asr = new Worker('/port/asr-worker.js', { type: 'module' });
  const line = new MessageChannel();
  const now = { script: null, state: null };
  const timing = (window.seekerTiming = { asrMs: [], stepMs: [], log: [], readyMs: 0, began: 0 });
  let opening = null;

  const ready = Promise.all([guide, asr].map((worker) => new Promise((done, failed) => {
    worker.addEventListener('message', ({ data }) => data.type === 'ready' ? done() : data.type === 'error' && failed(new Error(data.message)));
    worker.addEventListener('error', (error) => failed(new Error(error.message)));
  })));
  guide.addEventListener('message', ({ data }) => {
    if (data.type === 'script') { now.script = data; opening?.(null); tell({ type: 'brain.wire', event: { type: 'script' } }); }
    else if (data.type === 'guide') {
      now.state = data;
      if (timing.began && data.spoken) timing.log.push([Math.round(performance.now() - timing.began), data.mark, data.at, data.spoken]);
      tell({ type: 'brain.wire', event: data });
    } else if (data.type === 'timing') { timing.asrMs.push(data.asrMs); timing.stepMs.push(...data.stepMs); say(); }
    else if (data.type === 'error') { if (opening) opening(data.message); else tell({ type: 'error', where: 'audio', message: data.message }); }
  });
  guide.postMessage({ type: 'start', port: line.port1, speaker: '/examples/speaker.yaml' }, [line.port1]);
  asr.postMessage({ port: line.port2, threads: Math.min(4, Math.max(1, navigator.hardwareConcurrency >> 1)) }, [line.port2]);

  const order = (message) => guide.postMessage(message);
  const open = (body) => new Promise((done) => { opening = (error) => { opening = null; done(error); }; order({ type: 'script', ...body }); });
  const json = (value, status = 200) => new Response(JSON.stringify(value), { status });
  window.fetch = async (url, init) => {
    const path = String(url);
    if (!path.startsWith('/api/')) return real(url, init);
    const body = init?.body ? JSON.parse(init.body) : {};
    if (path === '/api/script' && init?.method === 'POST') { await ready; const error = await open(body); return error ? json({ error }, 400) : json({}); }
    if (path === '/api/script') return json({ ...now, slides: [] });
    if (path === '/api/screen') return json({ slide: null });
    if (path === '/api/place' || path === '/api/pause') { order({ type: path.slice(5), ...body }); return json({}); }
    return json({ error: 'not in the browser' }, 404);
  };

  // The sound: a microphone or sound card, or a recording to rehearse with.
  let playing = null;
  async function follow(connect) {
    await ready;
    await playing?.close();
    const context = (playing = new AudioContext({ sampleRate: 16_000 }));
    await context.audioWorklet.addModule('/port/mic.js');
    const pieces = new AudioWorkletNode(context, 'mic', { channelCount: 1, channelCountMode: 'explicit' });
    const from = timing.at ?? 0; // the clock goes on when the sound is changed
    pieces.port.onmessage = ({ data }) => {
      timing.at = from + data.at + 100;
      const peak = data.pcm.reduce((most, sample) => Math.max(most, Math.abs(sample)), 0);
      if (data.at % 1000 === 0) tell({ type: 'audio.level', peak });
      guide.postMessage({ type: 'sound', at: from + data.at, pcm: data.pcm }, [data.pcm.buffer]);
    };
    await connect(context, pieces);
    timing.began = performance.now();
  }
  const mic = () => follow(async (context, pieces) => {
    const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    context.createMediaStreamSource(await navigator.mediaDevices.getUserMedia({ audio })).connect(pieces);
  });
  const recording = (file) => follow(async (context, pieces) => {
    const sound = context.createBufferSource();
    sound.buffer = await context.decodeAudioData(await file.arrayBuffer());
    sound.connect(pieces);
    sound.connect(context.destination);
    sound.start();
  });

  const bar = document.createElement('div');
  bar.style.cssText = 'position:fixed;right:12px;bottom:72px;z-index:9;display:flex;gap:8px;align-items:center;font-size:14px;background:#191919;padding:6px 10px;border:1px solid #303030';
  bar.innerHTML = '<span id="port-note">Loading the models</span><button id="port-example">Example script</button><button id="port-mic">Microphone</button><label>Recording <input id="port-file" type="file" accept="audio/*,video/*"></label>';
  document.body.append(bar);
  const note = document.getElementById('port-note');
  const median = (list) => [...list].sort((a, b) => a - b)[list.length >> 1] ?? 0;
  const say = () => { note.textContent = `words ${median(timing.asrMs).toFixed(0)} ms, follower ${median(timing.stepMs).toFixed(1)} ms`; };
  const failed = (error) => { note.textContent = String(error.message ?? error); };
  ready.then(() => { timing.readyMs = performance.now(); note.textContent = `Ready in ${(timing.readyMs / 1000).toFixed(1)} s`; }, failed);
  document.getElementById('port-mic').onclick = () => mic().catch(failed);
  document.getElementById('port-file').onchange = ({ target }) => target.files[0] && recording(target.files[0]).catch(failed);
  document.getElementById('port-example').onclick = async () => {
    const text = await (await real('/examples/lost-sheep.txt')).arrayBuffer();
    await ready;
    await open({ name: 'lost-sheep.txt', data: btoa(String.fromCharCode(...new Uint8Array(text))) }).then((error) => error && failed(error));
  };
}
