/** The script guide's page. It shows the script as it was written, and where in it the speaker is. */

import { listenAlong } from './listen.js';

const $ = (id) => document.getElementById(id);
const SOON = 15; // words before a mark
const NEAR = 12; // words before the place that are as unsure as the place
const PATIENT = 15; // so many words that are not in the script are nothing special; then the highlight fades
const FADES = 50; // within so many more
const GAP = 3; // so many words that were not heard between two that were still look said
const FAINTEST = 0.3;

let words = [];
let marks = [];
let slides = [];
/** By its place in the deck, the number of each slide in the script. */
let chips = new Map();
let at = -2;
let follows = true;
let last = null;

async function load() {
  const told = await (await fetch('/api/script')).json();
  const script = told.script ?? { blocks: [], marks: [] };
  marks = script.marks;
  slides = told.slides;
  chips = new Map();
  words = [];
  at = -2;
  document.title = script.title ? `${script.title} · Seeker Sync` : 'Seeker Sync';
  const blocks = script.blocks.map((block) => {
    const element = document.createElement(block.kind === 'heading' ? 'h2' : 'p');
    element.className = block.kind;
    for (const word of block.words) {
      const span = document.createElement('span');
      span.className = `w${word.cue === null ? '' : ' cue-word'}${word.clock ? ' clock' : ''}`;
      span.textContent = word.t;
      span.dataset.i = word.i;
      words.push(span);
      const mark = marks.find(({ first }) => first === word.i);
      if (mark?.slides.length) element.append(chip(mark.slides));
      element.append(span, ' ');
    }
    return element;
  });
  $('script').replaceChildren(...blocks);
  document.body.classList.toggle('empty', !words.length);
  if (told.state) show(told.state);
  else if (!script.title) setState('Open a script to begin');
}

/** The slides that belong to a mark, by their numbers. */
function chip(of) {
  const span = document.createElement('span');
  span.className = 'slide';
  span.textContent = of.length > 1 ? `${of[0] + 1}\u2013${of.at(-1) + 1}` : of[0] + 1;
  span.title = of.map((at) => slides[at]).join('\n');
  for (const at of of) chips.set(at, span);
  return span;
}

function center(smooth = true) {
  const word = words[Math.max(at, 0)];
  if (!word) return;
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  window.scrollTo({
    top: word.getBoundingClientRect().top + scrollY - innerHeight * 0.4,
    behavior: smooth && !calm ? 'smooth' : 'auto',
  });
}

/** How strongly the place is shown: as sure as it is, and fading while nothing of the script is heard. */
function strength(state) {
  const fade = Math.min(1, Math.max(0, (state.without - PATIENT) / FADES));
  return Math.max(FAINTEST, state.sure * (1 - fade));
}

/** The parts that were said. A small word that was not made out leaves no hole in them; a part that was cut does. */
function runs(heard) {
  const said = new Set(heard);
  heard.forEach((i, n) => {
    if (n > 0 && i - heard[n - 1] <= GAP + 1) for (let k = heard[n - 1] + 1; k < i; k += 1) said.add(k);
  });
  return said;
}

function show(state) {
  last = state;
  const said = runs(state.said);
  const k = strength(state);
  const firm = k >= 0.9 ? state.at : Math.min(state.firm, state.at - NEAR);
  document.body.style.setProperty('--k', k.toFixed(2));
  document.body.style.setProperty('--g', state.guessSure);
  words.forEach((word, i) => {
    const heard = said.has(i) && i <= state.at;
    word.classList.toggle('said', heard);
    word.classList.toggle('soft', heard && i > firm);
    word.classList.toggle('passed', i <= firm && !heard);
    word.classList.toggle('at', i === state.at);
    word.classList.toggle('guess', i === state.guess);
  });
  document.querySelector('.maybe')?.classList.remove('maybe');
  if (state.guess !== null) words[state.guess]?.parentElement.classList.add('maybe');
  if (state.at !== at) {
    const first = at === -2;
    at = state.at;
    document.querySelector('.here')?.classList.remove('here');
    words[at]?.parentElement.classList.add('here');
    if (follows) center(!first);
  }
  $('heard').textContent = state.heard;
  $('pause').textContent = state.paused ? 'Go on' : 'Pause';
  $('off').hidden = !state.offS;
  $('off').textContent =
    `Off script ${Math.floor(state.offS / 60)}:${String(state.offS % 60).padStart(2, '0')}`;
  $('reading').hidden = state.reading === null;
  $('reading').textContent = `Reading ${state.reading}`;
  next();
  setState(...status(state));
}

function setState(text, bad = false) {
  $('state').textContent = text;
  $('state').classList.toggle('bad', bad);
}

/** What the engine says of itself, besides where the speaker is. */
const engine = { trouble: null, over: false, silent: false };

function status(state) {
  if (engine.trouble) return [engine.trouble, true];
  if (engine.over) return ['The sound is over', false];
  if (state.paused) return ['Paused', false];
  if (engine.silent) return ['No sound is coming in', true];
  if (!words.length) return ['Listening. Open a script to follow it', false];
  if (state.quiet) return ['Waiting for speech', false];
  if (state.guess !== null)
    return [state.guess > state.at ? 'May have jumped ahead' : 'May have gone back', false];
  if (state.reading) return ['Read from the screen', false];
  if (state.offS) return ['Holding the place', false];
  return [state.sure < 0.5 ? 'Not sure of the place' : 'Following', false];
}

/** What the next green mark in the script is. When to change the slide is up to whoever is at the desk. */
function next() {
  const n = marks.findIndex((mark) => mark.first > at);
  const far = (marks[n]?.first ?? 0) - at;
  $('next').classList.toggle('soon', n >= 0 && far <= SOON);
  $('count').textContent = n < 0 ? '' : `Mark ${n + 1} of ${marks.length}`;
  $('cue').textContent = !words.length
    ? 'Open a script to begin'
    : !marks.length
      ? 'This script has no marks for slides'
      : n < 0
        ? 'No more marks'
        : `${marks[n].reading ?? marks[n].text}${slideWords(marks[n])}`;
  $('far').textContent = n < 0 ? '' : `in ${far} words`;
}

/** What comes up with a mark, where the slides are known. */
function slideWords(mark) {
  const text = mark.slides.length ? slides[mark.slides[0]].replace(/\s+/g, ' ').trim() : '';
  return text && !mark.reading ? ` \u2192 ${text}` : '';
}

async function send(path, body) {
  const answer = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!answer.ok) alert((await answer.json()).error);
}

// Not a single click: one by accident would take the place away in the middle of a sermon.
$('script').addEventListener('dblclick', (event) => {
  const i = event.target.dataset?.i;
  if (i === undefined) return;
  getSelection().removeAllRanges(); // the browser has marked the word
  follows = true;
  $('back').hidden = true;
  send('/api/place', { word: Number(i) });
});
$('pause').addEventListener('click', () => send('/api/pause', { on: !last?.paused }));
$('top').addEventListener('click', () => {
  follows = true;
  $('back').hidden = true;
  send('/api/place', { word: -1 });
});
$('open').addEventListener('click', () => $('file').click());
// On a small screen only: the buttons that are seldom needed.
const more = (on) => {
  document.body.classList.toggle('more', on);
  $('more').setAttribute('aria-expanded', on);
  $('more').textContent = on ? 'Less' : 'More';
};
$('more').addEventListener('click', () => more(!document.body.classList.contains('more')));
for (const id of ['top', 'open']) $(id).addEventListener('click', () => more(false));
$('file').addEventListener('change', async () => {
  const [file] = $('file').files;
  if (file) await send('/api/script', { name: file.name, data: await base64(file) });
  $('file').value = '';
});
$('back').addEventListener('click', () => {
  follows = true;
  $('back').hidden = true;
  center();
});
for (const kind of ['wheel', 'touchmove', 'keydown'])
  addEventListener(
    kind,
    (event) => {
      if (kind === 'keydown' && !/^(Arrow(Up|Down)|Page|Home|End)/.test(event.key)) return;
      if (!words.length) return;
      follows = false;
      $('back').hidden = false;
    },
    { passive: true },
  );

$('listen').addEventListener('click', listenAlong);

const base64 = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(',') + 1));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

/** Which slide is up. Only to be seen: the page has nothing that changes it. */
async function look() {
  const { slide } = await (await fetch('/api/screen')).json();
  for (const span of chips.values()) span.classList.toggle('up', span === chips.get(slide));
}
setInterval(() => void look().catch(() => undefined), 1000);

const events = new EventSource('/api/events?wire=1');
let turn = load();
events.onmessage = (message) => {
  const event = JSON.parse(message.data);
  turn = turn.then(() => take(event)).catch(() => undefined);
};
async function take(event) {
  if (event.type === 'brain.wire' && event.event.type === 'script') return load();
  if (event.type === 'brain.wire' && event.event.type === 'guide') return show(event.event);
  if (event.type === 'audio.level') engine.silent = event.peak < 0.0005;
  else if (event.type === 'engine.state') engine.over = event.state === 'stopped';
  else if (event.type === 'brain.status')
    engine.trouble = event.status === 'reconnecting' ? `Starting again: ${event.detail}` : null;
  else if (event.type === 'error' && event.where === 'audio') engine.trouble = event.message;
  else return;
  if (last) show(last);
}
let lost = false;
// Another run of the program may have another script, and what the last one said of itself is over.
events.onopen = () => {
  if (lost) Object.assign(engine, { trouble: null, over: false, silent: false });
  if (lost) turn = turn.then(load).catch(() => undefined);
  lost = false;
};
events.onerror = () => {
  lost = true;
  setState('Seeker Sync is not running', true);
};
