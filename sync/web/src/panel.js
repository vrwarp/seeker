/** What the page needs besides in a browser: where the sound comes from, and the files of the speaker. */
import * as engine from './engine.js';
import { kept } from './kept.js';

const $ = (id) => document.getElementById(id);
const median = (list) => [...list].sort((a, b) => a - b)[list.length >> 1] ?? 0;
const ON = { graphics: 'the graphics chip', processor: 'the processor' };

document.querySelector('header .tools').insertAdjacentHTML(
  'afterbegin',
  `<button id="sound" type="button" disabled>Loading</button>
  <button id="settings" type="button">Settings</button>`,
);
document.body.insertAdjacentHTML(
  'beforeend',
  `<dialog id="panel" aria-labelledby="panel-title">
  <h2 id="panel-title">Settings</h2>
  <label>Sound input <select id="input"><option value="">The computer's own choice</option></select></label>
  <label>Speech model on
    <select id="where">
      <option value="auto">Whichever is quicker</option>
      <option value="graphics">The graphics chip</option>
      <option value="processor">The processor</option>
    </select></label>
  <p class="note" id="speed"></p>
  <h3>Files</h3>
  <label>How the speaker marks a script (.yaml) <input type="file" id="speaker" accept=".yaml,.yml"></label>
  <label>Words of the slides (.txt, an empty line between two) <input type="file" id="slides" accept=".txt"></label>
  <label>Shorthand learned on another computer (.json) <input type="file" id="shorthand" accept=".json" multiple></label>
  <h3>Rehearse</h3>
  <label>Begin at <input id="from" size="7" value="0:00" aria-describedby="from-help"> <span class="note" id="from-help">such as 20:27</span></label>
  <label>A recording <input type="file" id="recording" accept="audio/*,video/*"></label>
  <p><button id="example" type="button">Open the example script</button></p>
  <p class="note">Everything stays in this browser: the sound, the words, the script.</p>
  <p id="panel-said" role="status"></p>
  <p class="ends"><button id="forget" type="button">Forget the script and what was learned</button> <button id="close" type="button">Close</button></p>
</dialog>`,
);

const said = (text) => {
  $('panel-said').textContent = text;
};
/** Do it, and say what came of it. */
async function attempt(what, done = '') {
  said('');
  try {
    await what();
    said(done);
  } catch (error) {
    said(error.message);
    if (!$('panel').open) $('panel').showModal();
  }
}

/** 75, 1:15 or 1:02:03. */
function seconds(text) {
  if (!/^\d+(:\d{1,2}){0,2}$/.test(text.trim())) throw new Error(`"${text}" is no time, such as 20:27.`);
  return text.split(':').reduce((sum, part) => 60 * sum + Number(part), 0);
}

const button = (text, usable = true) => {
  $('sound').textContent = text;
  $('sound').disabled = !usable;
};

engine.on((event) => {
  if (event.type === 'loading')
    button(event.share < 1 ? `Loading ${Math.floor(100 * event.share)} %` : 'Preparing', false);
  else if (event.type === 'hears') {
    button(engine.isOn() ? 'Stop' : 'Start');
    speed(event);
  } else if (event.type === 'sound') button(event.what === null ? 'Start' : 'Stop');
  else if (event.type === 'timing') speed();
  else if (event.type === 'note') said(event.text);
});

let model = null;
function speed(event) {
  model = event ?? model;
  if (!model) return;
  const tried = model.tried.map(({ on, ms }) => `${ms.toFixed(0)} ms on ${ON[on]}`).join(', ');
  const live = engine.timing.wordsMs.length ? ` Now ${median(engine.timing.wordsMs).toFixed(0)} ms.` : '';
  $('speed').textContent = `It runs on ${ON[model.on]}. Ten seconds of sound took ${tried}.${live}`;
}

$('sound').addEventListener('click', () => {
  if (engine.isOn()) return void engine.stop();
  button('Starting', false);
  void attempt(async () => {
    try {
      await engine.listen((await kept.get('input')) || undefined);
    } catch (error) {
      button('Start');
      if (error.name === 'NotAllowedError')
        throw new Error('Chrome may not use the microphone. Allow it beside the address of this page.');
      if (error.name === 'OverconstrainedError' || error.name === 'NotFoundError')
        throw new Error('That sound input is not there. Choose another.');
      throw error;
    }
    await inputs();
  });
});

async function inputs() {
  const chosen = (await kept.get('input')) ?? '';
  const found = (await navigator.mediaDevices.enumerateDevices()).filter(
    ({ kind, deviceId }) => kind === 'audioinput' && deviceId,
  );
  $('input').replaceChildren(
    new Option("The computer's own choice", ''),
    ...found
      .filter(({ deviceId }) => deviceId !== 'default')
      .map(({ label, deviceId }) => new Option(label || 'An input', deviceId)),
  );
  $('input').value = chosen;
  if ($('input').selectedIndex < 0) $('input').value = '';
}
navigator.mediaDevices.addEventListener('devicechange', () => void inputs());

$('input').addEventListener('change', () =>
  attempt(async () => {
    await kept.set('input', $('input').value);
    if (engine.isOn()) await engine.listen($('input').value || undefined);
  }),
);
$('where').addEventListener('change', () => attempt(() => engine.useFor($('where').value)));

$('settings').addEventListener('click', async () => {
  said('');
  $('panel').showModal();
  await inputs();
  $('where').value = (await kept.get('on')) ?? 'auto';
});
$('close').addEventListener('click', () => $('panel').close());

/** A file input that does one thing with what it is given, and can be given the same again. */
function takes(id, use, done) {
  $(id).addEventListener('change', async () => {
    const files = [...$(id).files];
    if (files.length) await attempt(() => use(files), done);
    $(id).value = '';
  });
}
takes(
  'speaker',
  async ([file]) => engine.useSpeaker(await file.text()),
  'The script is read with these marks now.',
);
takes(
  'slides',
  async ([file]) => engine.useSlides(await file.text()),
  'The slides are matched to the marks.',
);
takes(
  'shorthand',
  async (files) =>
    engine.teach(
      await Promise.all(files.map(async (file) => ({ name: file.name, text: await file.text() }))),
    ),
  'Kept. It counts from the next time this page is loaded.',
);
takes('recording', async ([file]) => {
  await engine.play(file, seconds($('from').value));
  $('panel').close();
});

const text = async (name) => (await fetch(new URL(name, import.meta.url))).text();
const base64 = (words) => btoa(String.fromCharCode(...new TextEncoder().encode(words)));
$('example').addEventListener('click', () =>
  attempt(async () => {
    await engine.useSpeaker(await text('example/speaker.yaml'));
    await engine.openScript({ name: 'lost-sheep.txt', data: base64(await text('example/lost-sheep.txt')) });
    await engine.useSlides(await text('example/lost-sheep.slides.txt'));
    $('panel').close();
  }),
);
$('forget').addEventListener('click', () => {
  if (!confirm('Forget the script, the place in it, and what was learned about the shorthand?')) return;
  void attempt(async () => {
    await engine.forget();
    location.reload();
  });
});

await navigator.storage?.persist?.().catch(() => false);
engine.start().catch((error) => {
  button('Not working', false);
  said(error.message);
  $('panel').showModal();
});
