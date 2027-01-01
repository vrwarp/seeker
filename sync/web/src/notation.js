/** The editor for how a speaker marks a script: what the file `speaker.yaml` says, without writing one. */
import * as engine from './engine.js';
import { written } from './speaker-file.js';
import { save } from './zip.js';

const $ = (id) => document.getElementById(id);
const COLORS = {
  green: '#7fe08a',
  cyan: '#7fe3ea',
  yellow: '#ffe96b',
  orange: '#ffb867',
  red: '#ff8a80',
  pink: '#ff9ad5',
  purple: '#c9a2ff',
  blue: '#8fb4ff',
};
const MEANINGS = { slide: 'New slide', time: 'Planned time', nothing: 'Nothing' };
/** What can be read from the screen, each as it may stand in a script. */
const KINDS = { number: '4', 'number-number': '4-7', reference: 'Luke 15:4-7' };
const AROUND = { brackets: ['[', ']'], parentheses: ['(', ')'], plain: ['', ''] };
const USUAL = Object.values(AROUND).flatMap(([a, b]) => Object.keys(KINDS).map((kind) => `${a}${kind}${b}`));
const example = (form) => form.replace(/number-number|number|reference/, (kind) => KINDS[kind]);

const make = (name, props = {}, ...children) => {
  const element = Object.assign(document.createElement(name), props);
  element.append(...children);
  return element;
};

function colorRow(name, meaning, found) {
  const swatch = make('span', { className: 'swatch' });
  swatch.style.background = found
    ? `rgb(${found.rgb.map((x) => Math.round(255 * x)).join(' ')})`
    : COLORS[name];
  const choice = make(
    'select',
    { name },
    ...Object.entries(MEANINGS).map(([value, words]) => new Option(words, value, false, value === meaning)),
  );
  choice.setAttribute('aria-label', `What ${name} means`);
  const words = make(
    'span',
    { className: 'note' },
    found ? found.words.map((each) => `“${each}”`).join(', ') : '',
  );
  return make(
    'div',
    { className: 'color' },
    swatch,
    make('span', { className: 'name' }, name),
    choice,
    words,
  );
}

function saidRow(short = '', full = '') {
  const row = make('div', { className: 'said' });
  const input = (value, label) => {
    const element = make('input', { value, placeholder: label, autocomplete: 'off' });
    element.setAttribute('aria-label', label);
    return element;
  };
  const gone = make('button', { type: 'button', textContent: 'Remove' });
  gone.addEventListener('click', () => {
    row.remove();
    changed();
  });
  row.append(input(short, 'In the script'), input(full, 'The speaker says'), gone);
  return row;
}

function fill({ marks, readings, said }, found) {
  const inScript = new Map(found.map((each) => [each.color, each]));
  const first = Object.keys(COLORS).filter((color) => inScript.has(color));
  const others = Object.keys(COLORS).filter((color) => !inScript.has(color));
  const row = (color) => colorRow(color, marks[color] ?? 'nothing', inScript.get(color));
  $('colors').replaceChildren(...first.map(row));
  $('other-colors').replaceChildren(...others.map(row));
  $('others').open = !first.length;
  $('others').firstElementChild.textContent = first.length ? 'Colors that are not in this script' : 'Colors';
  $('forms').replaceChildren(
    ...[...new Set([...USUAL, ...readings])].map((form) =>
      make(
        'label',
        {},
        make('input', { type: 'checkbox', value: form, checked: readings.includes(form) }),
        example(form),
      ),
    ),
  );
  $('saids').replaceChildren(...Object.entries(said).map(([short, full]) => saidRow(short, full)));
}

/** What the editor shows now. */
function shown() {
  const marks = {};
  for (const { name, value } of $('notation').querySelectorAll('.color select'))
    if (value !== 'nothing') marks[name] = value;
  const readings = [...$('forms').querySelectorAll(':checked')].map(({ value }) => value);
  const said = [...$('saids').children]
    .map((row) => [...row.querySelectorAll('input')].map(({ value }) => value.trim()))
    .filter(([short, full]) => short && full);
  return written({ marks, readings, said });
}

let found = [];
let asked = 0;
let soon;
/** What comes of it in the script that is open, before anything is kept. */
async function preview() {
  const mine = ++asked;
  try {
    const result = await engine.tryNotation(shown());
    if (mine !== asked) return;
    $('notation-said').textContent = '';
    $('outcome').textContent = !result
      ? 'Open a script to see what comes of this.'
      : result.marks.length
        ? `In this script: ${result.marks.length} slide marks, ${result.times} planned times.`
        : 'In this script: no slide marks.';
    $('outcome-marks').replaceChildren(
      ...(result?.marks ?? []).map(({ text, reading }) =>
        make(
          'li',
          {},
          text,
          reading ? make('span', { className: 'note' }, ` reads ${reading} from the screen`) : '',
        ),
      ),
    );
  } catch (error) {
    if (mine === asked) $('notation-said').textContent = error.message;
  }
}
function changed() {
  clearTimeout(soon);
  soon = setTimeout(() => void preview(), 300);
}

async function show(text) {
  fill(await engine.notation(text), found);
  await preview();
}

document.body.insertAdjacentHTML(
  'beforeend',
  `<dialog id="notation" class="panel" aria-labelledby="notation-title">
  <h2 id="notation-title">How the speaker marks a script</h2>
  <h3>Highlights in a PDF</h3>
  <div id="colors"></div>
  <details id="others"><summary>Colors</summary><div id="other-colors"></div></details>
  <p class="note">In a text file, [[words]] are a new slide and [@10:05] is a planned time, whatever is chosen here.</p>
  <h3>Verses read from the screen</h3>
  <p class="note">A slide mark that is nothing but this is read aloud from the slide, and is not in the script.</p>
  <div id="forms"></div>
  <h3>Words that are said another way</h3>
  <p class="note">Only where the letters do not tell: “Main” for “big idea”. Shorthand such as “ppl” is learned by itself.</p>
  <div id="saids"></div>
  <p><button id="add-said" type="button">Add a word</button></p>
  <h3>What comes of it</h3>
  <p id="outcome" role="status"></p>
  <ol id="outcome-marks"></ol>
  <p id="notation-said" class="wrong" role="alert"></p>
  <p class="ends">
    <span><button id="usual" type="button">Back to the usual</button>
    <button id="notation-export" type="button">Export</button>
    <button id="notation-import" type="button">Import</button></span>
    <input id="speaker" type="file" accept=".yaml,.yml" hidden>
    <span><button id="notation-cancel" type="button">Cancel</button>
    <button id="notation-save" type="button" class="main">Save</button></span></p>
</dialog>`,
);

/** Do it, and say here what went wrong. */
const attempt = async (what) => {
  $('notation-said').textContent = '';
  try {
    await what();
  } catch (error) {
    $('notation-said').textContent = error.message;
  }
};

export async function editNotation() {
  found = [];
  fill({ marks: {}, readings: [], said: {} }, found);
  $('outcome').textContent = 'Looking at the script';
  $('outcome-marks').replaceChildren();
  $('notation').showModal();
  await attempt(async () => {
    found = await engine.highlights();
    await show(await engine.speakerNow());
  });
}

$('notation').addEventListener('input', (event) => event.target.type !== 'file' && changed());
$('add-said').addEventListener('click', () => {
  $('saids').append(saidRow());
  $('saids').lastElementChild.querySelector('input').focus();
});
$('usual').addEventListener('click', () => attempt(async () => show(await engine.usualNotation())));
$('notation-import').addEventListener('click', () => $('speaker').click());
$('speaker').addEventListener('change', () =>
  attempt(async () => {
    const [file] = $('speaker').files;
    if (file) await show(await file.text());
    $('speaker').value = '';
  }),
);
$('notation-export').addEventListener('click', () => save(new Blob([shown()]), 'speaker.yaml'));
$('notation-cancel').addEventListener('click', () => $('notation').close());
$('notation-save').addEventListener('click', () =>
  attempt(async () => {
    await engine.useSpeaker(shown());
    $('notation').close();
  }),
);
