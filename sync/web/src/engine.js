/**
 * Seeker Sync without a server: answers Sync's page in the browser what `seeker sync` answers otherwise. The page is the
 * same one; it asks for `/api/...` and listens to a stream of events, and both end here.
 */
import { kept } from './kept.js';

const RATE = 16_000;
/** After so long away it is another day, and a talk begins at its beginning. */
const SAME_TALK_MS = 3 * 3600_000;
/** How often what the talk taught about the shorthand is written down. */
const KEEP_MS = 60_000;
const ROOT = new URL('./', import.meta.url);

const realFetch = window.fetch.bind(window);
const listeners = new Set();
/** What goes on, for the panel. */
export const on = (listener) => listeners.add(listener);
const say = (event) => {
  for (const listener of listeners) listener(event);
};

// The page's side -----------------------------------------------------------------------------------------

const stream = { onmessage: null, onopen: null, onerror: null };
window.EventSource = function EventSource() {
  return stream;
};
const tell = (event) => stream.onmessage?.({ data: JSON.stringify(event) });

const now = { script: null, state: null, slides: [] };
const json = (value, status = 200) => new Response(JSON.stringify(value), { status });

window.fetch = async (url, init) => {
  const path = String(url);
  if (!path.startsWith('/api/')) return realFetch(url, init);
  const body = init?.body ? JSON.parse(init.body) : {};
  try {
    if (path === '/api/script' && init?.method === 'POST') {
      await openScript(body);
      return json({});
    }
    if (path === '/api/script') return json(now);
    if (path === '/api/screen') return json({ slide: null });
    if (path === '/api/sound') return new Response(soundAlong(init?.signal));
    if (path === '/api/place') {
      guide.postMessage({ type: 'place', word: body.word });
      return json({});
    }
    if (path === '/api/pause') {
      guide.postMessage({ type: 'pause', on: body.on });
      return json({});
    }
    return json({ error: 'The browser has no such thing.' }, 404);
  } catch (error) {
    return json({ error: error.message }, 400);
  }
};

// The workers --------------------------------------------------------------------------------------------

const guide = new Worker(new URL('sync-worker.js', ROOT), { type: 'module' });
const asr = new Worker(new URL('asr-worker.js', ROOT), { type: 'module' });
/** How quick it is, for the panel and for tests. */
export const timing = { wordsMs: [], stepMs: [] };
const waiting = new Map();
let orders = 0;

/** An order to the guide, and what became of it. */
function order(message) {
  orders += 1;
  const id = orders;
  guide.postMessage({ ...message, id });
  return new Promise((done, failed) => waiting.set(id, { done, failed }));
}

const began = Promise.withResolvers();
const hears = Promise.withResolvers();
/** Scripts can be opened. */
export const ready = began.promise;
/** And words are heard. */
export const listens = hears.promise;
for (const promise of [ready, listens]) promise.catch(() => undefined);

const trouble = (message) => {
  tell({ type: 'error', where: 'audio', message });
  say({ type: 'trouble', message });
};

guide.onmessage = ({ data }) => {
  if (data.type === 'ready') began.resolve();
  else if (data.type === 'done') {
    const { done, failed } = waiting.get(data.id) ?? {};
    waiting.delete(data.id);
    if (data.error) failed?.(new Error(data.error));
    else done?.(data.result);
  } else if (data.type === 'script') {
    now.script = data;
    now.state = null;
    tell({ type: 'brain.wire', event: { type: 'script' } });
  } else if (data.type === 'guide') {
    now.state = data;
    tell({ type: 'brain.wire', event: data });
    remember(data);
    if (data.spoken) say({ type: 'spoken', state: data });
  } else if (data.type === 'timing') {
    if (data.wordsMs) timing.wordsMs = [...timing.wordsMs.slice(-99), data.wordsMs];
    timing.stepMs = [...timing.stepMs.slice(-999), ...data.stepMs];
    say({ type: 'timing' });
  } else if (data.type === 'error') {
    began.reject(new Error(data.message));
    trouble(data.message);
  }
};
guide.onerror = (error) =>
  trouble(`The guide stopped: ${error.message}. Load the page again: it goes on from here.`);

asr.onmessage = ({ data }) => {
  if (data.type === 'ready') hears.resolve(data);
  if (data.type === 'error') {
    hears.reject(new Error(data.message));
    trouble(data.message);
  }
  say(data.type === 'ready' ? { ...data, type: 'hears' } : data);
};
asr.onerror = (error) =>
  trouble(`The speech model stopped: ${error.message}. Load the page again: it goes on from here.`);

/** `auto`, `graphics` or `processor`. */
export async function useFor(where) {
  await kept.set('on', where);
  asr.postMessage({ type: 'load', on: where });
}

// Scripts, and going on after the page was closed ---------------------------------------------------------

let placed = { word: -1, at: 0 };

function remember(state) {
  const word = state.at < 0 ? -1 : Math.max(-1, Math.min(state.firm, state.at));
  if (word === placed.word && Date.now() - placed.at < 10_000) return;
  placed = { word, at: Date.now() };
  void kept.set('place', placed).catch(() => undefined);
}

/** `source`: a name, and the file in base64. */
export async function openScript(opened, { keep = true } = {}) {
  await ready;
  await order({ type: 'script', ...opened });
  source = opened;
  now.slides = [];
  slideText = '';
  if (!keep) return;
  await kept.set('script', opened);
  await kept.set('slides', null);
  await order({ type: 'keep' });
}

/** What is open, for the window that opens another. */
let source = null;
let slideText = '';
export const openNow = () => source && { name: source.name, slides: slideText };

/** A paragraph is a slide. */
export const slidesOf = (text) =>
  text
    .split(/\r?\n\s*\n/)
    .map((slide) => slide.trim())
    .filter(Boolean);

/** The words of the slides: a paragraph of the text for each. */
export async function useSlides(text) {
  await ready;
  if (!now.script) throw new Error('Open the script first.');
  const words = slidesOf(text);
  now.slides = words;
  slideText = text;
  await order({ type: 'slides', words });
  await kept.set('slides', text);
}

/** How the speaker marks a script. The script that is open is read again with it, and the place stays. */
export async function useSpeaker(text) {
  await ready;
  await order({ type: 'speaker', text });
  await kept.set('notation', text);
  if (!source) return;
  const slides = slideText;
  const word = now.state?.at ?? -1;
  await openScript(source, { keep: false });
  if (slides) await useSlides(slides);
  if (word >= 0) await order({ type: 'place', word });
}

/** How most scripts here are marked. It counts until a person says otherwise. */
export const usualNotation = async () => (await realFetch(new URL('example/speaker.yaml', ROOT))).text();
// Not under `speaker`: the button for the example used to keep the example's there.
export const speakerNow = async () => (await kept.get('notation')) ?? usualNotation();

/** For the editor: what a file of conventions says, the highlights in the script, and what would come of other ones. */
export const notation = (text) => order({ type: 'notation', text });
export async function highlights() {
  await ready;
  return source ? order({ type: 'highlights', ...source }) : [];
}
export const tryNotation = async (text) => (source ? order({ type: 'preview', text, ...source }) : null);

/** What was learned of the speaker's shorthand on another computer: the files of Seeker's `shorthand` folder. */
export async function teach(files) {
  await ready;
  for (const { name, text } of files) {
    const seen = /^[\w-]+\.json$/.test(name) ? parsed(text) : null;
    // A wrong one would be kept, and stop the follower at every start from then on.
    if (!['times', 'among', 'said', 'words'].every((part) => seen?.[part] && typeof seen[part] === 'object'))
      throw new Error(`${name} is not from Seeker's shorthand folder.`);
  }
  await order({ type: 'teach', files });
}

/** The same files, to take to another computer, with what this talk taught so far. */
export async function learned() {
  await ready;
  return order({ type: 'learned' });
}

const parsed = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** Everything that was kept: the script, the place, what was learned. The app itself stays. */
export async function forget() {
  await stop();
  await ready;
  await order({ type: 'forget' });
  await kept.clear();
}

async function goOn() {
  const [last, slides, place] = [await kept.get('script'), await kept.get('slides'), await kept.get('place')];
  if (!last) return;
  await openScript(last, { keep: false });
  if (slides) await useSlides(slides);
  if (place && place.word >= 0 && Date.now() - place.at < SAME_TALK_MS) {
    await order({ type: 'place', word: place.word });
    say({ type: 'went on' });
  }
}

export async function start() {
  const line = new MessageChannel();
  const [where, speaker] = [await kept.get('on'), await speakerNow()];
  const force = new URLSearchParams(location.search).has('force');
  guide.postMessage({ type: 'start', port: line.port1, speaker }, [line.port1]);
  asr.postMessage({ type: 'load', on: where ?? 'auto', port: line.port2, force }, [line.port2]);
  await ready;
  await goOn();
}

// The sound ---------------------------------------------------------------------------------------------

/** The clock of the sound goes on when another sound is followed. */
let clockMs = 0;
let playing = null;
let awake = null;
let keeping = null;
const along = new Set();

export const isOn = () => playing !== null;

async function follow(what, connect) {
  await stop();
  await Promise.all([ready, listens]);
  const context = new AudioContext({ sampleRate: RATE });
  const mine = { context, what, close: () => undefined };
  playing = mine;
  try {
    await context.audioWorklet.addModule(new URL('mic.js', ROOT));
    const pieces = new AudioWorkletNode(context, 'mic', { channelCount: 1, channelCountMode: 'explicit' });
    const from = clockMs;
    let loudest = 0;
    pieces.port.onmessage = ({ data: { at, pcm } }) => {
      if (playing !== mine) return;
      clockMs = from + at + 100;
      const peak = pcm.reduce((most, each) => Math.max(most, Math.abs(each)), 0);
      loudest = Math.max(loudest, peak);
      say({ type: 'level', peak });
      // The loudest of a whole second: a breath between two words is no silence.
      if (at % 1000 === 900) {
        tell({ type: 'audio.level', peak: loudest });
        loudest = 0;
      }
      for (const listener of along) listener(pcm);
      guide.postMessage({ type: 'sound', at: from + at, pcm }, [pcm.buffer]);
    };
    await connect(context, pieces, mine);
    await context.resume();
  } catch (error) {
    await stop();
    throw error;
  }
  // What was wrong with the sound before is over.
  tell({ type: 'brain.status', status: 'listening' });
  tell({ type: 'engine.state', state: 'running' });
  keeping = setInterval(() => void order({ type: 'keep' }).catch(() => undefined), KEEP_MS);
  await stayAwake();
  say({ type: 'sound', what });
}

/** A screen that goes dark helps nobody at the desk. Chrome lets go of it when the page is out of sight. */
async function stayAwake() {
  awake = await navigator.wakeLock?.request('screen').catch(() => null);
}
document.addEventListener('visibilitychange', () => {
  if (playing && document.visibilityState === 'visible') {
    void stayAwake();
    // A phone stops the sound while another app is in front.
    void playing.context.resume().catch(() => undefined);
  }
});

export async function stop() {
  const was = playing;
  playing = null;
  clearInterval(keeping);
  await awake?.release().catch(() => undefined);
  awake = null;
  if (!was) return;
  was.close();
  await was.context.close().catch(() => undefined);
  tell({ type: 'engine.state', state: 'stopped' });
  say({ type: 'sound', what: null });
  void order({ type: 'keep' }).catch(() => undefined);
}

/** A microphone or a sound card. Chrome's own filters are made for calls, and would spoil the sound of a desk. */
export async function listen(deviceId) {
  const audio = {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
  };
  const input = await navigator.mediaDevices.getUserMedia({ audio });
  const [track] = input.getAudioTracks();
  const end = () => track.stop();
  await follow(track.label, async (context, pieces, mine) => {
    mine.close = end;
    context.createMediaStreamSource(input).connect(pieces);
    track.onended = () => {
      if (playing !== mine) return;
      void stop().then(() => trouble('The sound input is gone. Press Start when it is back.'));
    };
  }).catch((error) => {
    end();
    throw error;
  });
}

/** To rehearse: a recording, from `startS` seconds in it. */
export async function play(file, startS = 0) {
  const url = URL.createObjectURL(file);
  const player = new Audio(url);
  await follow(file.name, async (context, pieces, mine) => {
    mine.close = () => {
      player.pause();
      URL.revokeObjectURL(url);
    };
    context.createMediaElementSource(player).connect(pieces);
    player.currentTime = startS;
    player.onended = () => playing === mine && void stop();
    await player.play();
  });
}

/** The sound that is followed, for the page's Listen button: 16-bit samples, as Seeker's server sends them. */
function soundAlong(signal) {
  let listener;
  return new ReadableStream({
    start(controller) {
      listener = (pcm) =>
        controller.enqueue(
          new Uint8Array(Int16Array.from(pcm, (each) => Math.max(-1, Math.min(1, each)) * 32_767).buffer),
        );
      along.add(listener);
      signal?.addEventListener('abort', () => along.delete(listener));
    },
    cancel: () => along.delete(listener),
  });
}
