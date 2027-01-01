/** What is new with every sermon, in one place: the script, and the words of its slides. */
import * as engine from './engine.js';

const $ = (id) => document.getElementById(id);

document.body.insertAdjacentHTML(
  'beforeend',
  `<dialog id="sermon" class="panel" aria-labelledby="sermon-title">
  <h2 id="sermon-title">Open a script</h2>
  <label>Script (PDF or text) <input type="file" id="script-file" accept=".pdf,.txt,.md"></label>
  <p class="note" id="script-now"></p>
  <h3><label for="slide-words">Words of the slides, if you have them</label></h3>
  <p class="note">Paste them here, with an empty line between two slides. They show which slide is next, and help while verses are read from the screen.</p>
  <textarea id="slide-words" rows="8" spellcheck="false"></textarea>
  <p class="row"><span class="note" id="slide-count"></span> <label class="file">or from a text file <input type="file" id="slides" accept=".txt"></label></p>
  <p id="sermon-said" class="wrong" role="alert"></p>
  <p class="ends"><button id="example" type="button">Open the example script</button>
    <span><button id="sermon-cancel" type="button">Cancel</button>
    <button id="sermon-open" type="button" class="main">Open</button></span></p>
</dialog>`,
);

const attempt = async (what) => {
  $('sermon-said').textContent = '';
  try {
    await what();
  } catch (error) {
    $('sermon-said').textContent = error.message;
  }
};

/** The words of the slides as they were when the window opened. */
let before = '';
function counted() {
  const { length } = engine.slidesOf($('slide-words').value);
  $('slide-count').textContent = length === 1 ? '1 slide' : length ? `${length} slides` : '';
}
function ready() {
  const [file] = $('script-file').files;
  const open = engine.openNow();
  $('script-now').textContent = open && !file ? `Open now: ${open.name}` : '';
  $('sermon-open').textContent = open && !file ? 'Save' : 'Open';
  $('sermon-open').disabled = !open && !file;
}

export function openSermon() {
  const open = engine.openNow();
  $('sermon-said').textContent = '';
  $('script-file').value = '';
  before = open?.slides ?? '';
  $('slide-words').value = before;
  counted();
  ready();
  $('sermon').showModal();
}

const base64 = (bytes) => {
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000)
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
};

$('script-file').addEventListener('change', () => {
  // Those of the last sermon do not belong to this one.
  if ($('script-file').files.length && before && $('slide-words').value === before) {
    $('slide-words').value = '';
    counted();
  }
  ready();
});
$('slide-words').addEventListener('input', counted);
$('slides').addEventListener('change', () =>
  attempt(async () => {
    const [file] = $('slides').files;
    if (file) $('slide-words').value = (await file.text()).replace(/\r\n/g, '\n');
    $('slides').value = '';
    counted();
  }),
);
$('sermon-cancel').addEventListener('click', () => $('sermon').close());
$('sermon-open').addEventListener('click', () =>
  attempt(async () => {
    const [file] = $('script-file').files;
    const slides = $('slide-words').value;
    $('sermon-open').disabled = true;
    try {
      if (file)
        await engine.openScript({
          name: file.name,
          data: base64(new Uint8Array(await file.arrayBuffer())),
        });
      if (file ? slides.trim() : slides !== before) await engine.useSlides(slides);
      $('sermon').close();
    } finally {
      $('sermon-open').disabled = false;
    }
  }),
);

const text = async (name) => (await fetch(new URL(name, import.meta.url))).text();
$('example').addEventListener('click', () =>
  attempt(async () => {
    const script = new TextEncoder().encode(await text('example/lost-sheep.txt'));
    await engine.openScript({ name: 'lost-sheep.txt', data: base64(script) });
    await engine.useSlides(await text('example/lost-sheep.slides.txt'));
    $('sermon').close();
  }),
);

// Before the page's own way, which asks for the script alone.
$('open').addEventListener(
  'click',
  (event) => {
    event.stopImmediatePropagation();
    if (document.body.classList.contains('more')) $('more').click();
    openSermon();
  },
  { capture: true },
);
