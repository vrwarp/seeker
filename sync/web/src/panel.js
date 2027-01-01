/** What the page needs besides in a browser: where the sound comes from, and the files of the speaker. */
import * as engine from './engine.js';
import { kept } from './kept.js';
import { opened, zip } from './zip.js';

const $ = (id) => document.getElementById(id);
const median = (list) => [...list].sort((a, b) => a - b)[list.length >> 1] ?? 0;
const ON = { graphics: 'the graphics chip', processor: 'the processor' };

document.querySelector('header .tools').insertAdjacentHTML(
  'afterbegin',
  `<button id="sound" type="button" disabled>Loading</button>
  <button id="settings" type="button">Settings</button>`,
);
// "Listen" beside a microphone reads as if it began to listen to the speaker. It plays the sound on this device.
Object.assign($('listen').dataset, { off: 'Play the sound', on: 'Playing' });
$('listen').textContent = 'Play the sound';
for (const id of ['listen', 'pause']) $(id).hidden = true;
document.body.insertAdjacentHTML(
  'beforeend',
  `<dialog id="panel" aria-labelledby="panel-title">
  <h2 id="panel-title">Settings</h2>
  <label>Sound input <select id="input"><option value="">The device's own choice</option></select></label>
  <p class="try"><button id="try" type="button" disabled>Loading</button>
    <meter id="level" min="-60" max="0" low="-40" high="-3" optimum="-20" value="-60" aria-label="How loud it is"></meter>
    <span class="note" id="loud"></span></p>
  <p class="note" id="words">Press Start and speak: what is heard comes here.</p>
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
  <label>Shorthand learned on another computer (.zip or .json) <input type="file" id="shorthand" accept=".zip,.json" multiple></label>
  <p><button id="export" type="button">Export the learned shorthand</button></p>
  <h3>Rehearse</h3>
  <label>Begin at <input id="from" size="7" value="0:00" aria-describedby="from-help"> <span class="note" id="from-help">such as 20:27</span></label>
  <label>A recording <input type="file" id="recording" accept="audio/*,video/*"></label>
  <p><button id="example" type="button">Open the example script</button></p>
  <p class="note">Everything stays in this browser: the sound, the words, the script. <a href="./credits.txt" target="_blank">Made with</a></p>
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
  for (const id of ['sound', 'try']) {
    $(id).textContent = text;
    $(id).disabled = !usable;
  }
  if (text === 'Start') $('sound').textContent = 'Start listening';
};

engine.on((event) => {
  if (event.type === 'loading')
    button(event.share < 1 ? `Loading ${Math.floor(100 * event.share)} %` : 'Preparing', false);
  else if (event.type === 'hears') {
    button(engine.isOn() ? 'Stop' : 'Start');
    speed(event);
  } else if (event.type === 'sound') {
    button(event.what === null ? 'Start' : 'Stop');
    if (event.what === null) level(null);
    // It plays what is followed, so there has to be something.
    if (event.what === null && $('listen').getAttribute('aria-pressed') === 'true') $('listen').click();
    for (const id of ['listen', 'pause']) $(id).hidden = event.what === null;
  } else if (event.type === 'level') level(event.peak);
  else if (event.type === 'spoken') $('words').textContent = event.state.heard;
  else if (event.type === 'timing') speed();
  else if (event.type === 'note') said(event.text);
});

/** The loudest lately, which sinks slowly, so that it can be read. */
let loud = -60;
function level(peak) {
  loud = peak === null ? -60 : Math.max(20 * Math.log10(peak), loud - 2, -60);
  $('level').value = loud;
  const words = loud <= -55 ? 'No sound' : loud < -40 ? 'Very quiet' : loud > -1 ? 'Too loud' : 'Good';
  $('loud').textContent = engine.isOn() ? words : '';
}

let model = null;
function speed(event) {
  model = event ?? model;
  if (!model) return;
  const tried = model.tried.map(({ on, ms }) => `${ms.toFixed(0)} ms on ${ON[on]}`).join(', ');
  const live = engine.timing.wordsMs.length ? ` Now ${median(engine.timing.wordsMs).toFixed(0)} ms.` : '';
  $('speed').textContent = `It runs on ${ON[model.on]}. Ten seconds of sound took ${tried}.${live}`;
}

/** What to do about it, when a microphone cannot be used. */
function microphoneTrouble({ name, message }) {
  if (name === 'NotAllowedError' && /system/i.test(message))
    return 'The computer does not let Chrome use the microphone. On a Mac: System Settings, Privacy & Security, Microphone, turn on Google Chrome, and start Chrome again.';
  if (name === 'NotAllowedError')
    return 'This page may not use the microphone. Press the sign beside the address, allow the microphone, and press Start again. On a phone, its own settings must allow it for the browser too.';
  if (name === 'NotFoundError') return 'This computer has no sound input. Plug one in and press Start again.';
  if (name === 'OverconstrainedError') return 'The sound input that was chosen is not there. Choose another.';
  if (name === 'NotReadableError') return 'The sound input does not answer. Another program may be using it.';
  return message;
}

async function listen() {
  // Chrome hands microphones only to pages from this computer or over HTTPS.
  if (!navigator.mediaDevices)
    throw new Error(
      'Browsers give a microphone only to pages at http://localhost or with https in the address.',
    );
  button('Starting', false);
  try {
    await inputs();
    try {
      await engine.listen((await kept.get('input')) || undefined);
    } catch (error) {
      if (error.name !== 'OverconstrainedError') throw error;
      // Chrome may have given it another number. It tells the names while any input is open, so look for it by name.
      const any = await navigator.mediaDevices.getUserMedia({ audio: true });
      await inputs();
      for (const track of any.getTracks()) track.stop();
      await engine.listen(await kept.get('input'));
    }
  } catch (error) {
    throw new Error(microphoneTrouble(error));
  } finally {
    button(engine.isOn() ? 'Stop' : 'Start');
  }
  await inputs(); // Chrome tells their names only now
}
for (const id of ['sound', 'try'])
  $(id).addEventListener('click', () => void (engine.isOn() ? engine.stop() : attempt(listen)));

async function inputs() {
  if (!navigator.mediaDevices) return;
  let chosen = (await kept.get('input')) ?? '';
  const found = (await navigator.mediaDevices.enumerateDevices()).filter(
    ({ kind, deviceId }) => kind === 'audioinput' && deviceId,
  );
  $('input').replaceChildren(
    new Option("The device's own choice", ''),
    ...found
      .filter(({ deviceId }) => deviceId !== 'default')
      .map(({ label, deviceId }) => new Option(label || 'An input', deviceId)),
  );
  const name = await kept.get('input name');
  const same = found.find(({ deviceId, label }) => label && label === name && deviceId !== 'default');
  if (chosen && same && !found.some(({ deviceId }) => deviceId === chosen)) {
    chosen = same.deviceId;
    await kept.set('input', chosen);
  }
  // Until it is used again Chrome may not say that it is there, and it is still the one that Start takes.
  if (chosen && !found.some(({ deviceId }) => deviceId === chosen)) {
    const shown = name || 'The one chosen before';
    $('input').add(new Option(found.some(({ label }) => label) ? `${shown} (not there)` : shown, chosen));
  }
  $('input').value = chosen;
}
navigator.mediaDevices?.addEventListener('devicechange', () => void inputs());

$('input').addEventListener('change', () =>
  attempt(async () => {
    await kept.set('input', $('input').value);
    await kept.set('input name', $('input').selectedOptions[0].text);
    if (engine.isOn()) await listen();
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
  async (files) => engine.teach(await opened(files, (name) => name.endsWith('.json'))),
  'Kept. It counts from the next time this page is loaded.',
);
$('export').addEventListener('click', () =>
  attempt(async () => {
    const files = await engine.learned();
    if (!files.length)
      throw new Error('No shorthand has been learned yet. It comes from talks that were followed.');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(zip(files, 'shorthand'));
    link.download = `seeker-shorthand-${new Date().toLocaleDateString('sv')}.zip`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
  }, 'The ZIP is among the downloads. It has words of your scripts and talks in it.'),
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
