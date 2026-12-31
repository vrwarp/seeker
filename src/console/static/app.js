/**
 * Seeker's operator console.
 *
 * One page, no framework. Two things feed it:
 *
 * - `/api/status`, asked for every second and again whenever something happens, is the only source of what
 *   Seeker is doing right now: following or not, armed or not, which slide. Nothing on the page works that out
 *   from events, so the page cannot drift away from the truth.
 * - The event stream fills the views that show what led up to now (captions, the timeline, the tracker, the
 *   problems, the debug drawer) and says when to ask for the status again.
 *
 * Everything that comes from the server (lyrics, transcripts, error messages) goes into the page as text, never
 * as markup.
 */

// ---------------------------------------------------------------------------------------------------------
// Small tools
// ---------------------------------------------------------------------------------------------------------

/** An element of the page by id. The page and this file are written together, so a miss is a bug. */
function $(id) {
  const node = document.getElementById(id);
  if (!node) throw new Error(`index.html has no #${id}`);
  return node;
}

/** A new element. `text` and string children become text nodes. */
function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === null || value === undefined || value === false) continue;
    if (name === 'class') node.className = value;
    else if (name === 'text') node.textContent = value;
    else node.setAttribute(name, value === true ? '' : String(value));
  }
  for (const child of children) {
    if (child !== null && child !== undefined && child !== '') node.append(child);
  }
  return node;
}

function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

function setAttr(node, name, value) {
  if (node.getAttribute(name) !== value) node.setAttribute(name, value);
}

function setHidden(node, hidden) {
  if (node.hidden !== hidden) node.hidden = hidden;
}

const two = (value) => String(value).padStart(2, '0');

/** The time of day of an event, on this device's clock face. */
function clockTime(at, milliseconds = false) {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return '';
  const time = `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`;
  return milliseconds ? `${time}.${String(date.getMilliseconds()).padStart(3, '0')}` : time;
}

function duration(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  return hours > 0 ? `${hours}:${two(minutes)}:${two(total % 60)}` : `${minutes}:${two(total % 60)}`;
}

function dollars(usd) {
  if (usd > 0 && usd < 0.005) return 'under $0.01';
  return `$${usd.toFixed(2)}`;
}

/** A length of time as one would say it: "8 s", "3 min". */
function span(ms) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  return seconds < 90 ? `${seconds} s` : `${Math.round(seconds / 60)} min`;
}

function plural(count, one, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`;
}

/** A slide's words on one line, for a list. */
const oneLine = (text) => text.replace(/\s*\n\s*/g, ' / ');

// ---------------------------------------------------------------------------------------------------------
// Plain words for what the server says in codes
// ---------------------------------------------------------------------------------------------------------

const ENGINE_WORDS = {
  idle: 'Not following',
  starting: 'Starting',
  following: 'Following',
  stopping: 'Stopping',
  stopped: 'Stopped',
  failed: 'Failed',
};

const BRAIN_WORDS = {
  idle: 'Idle',
  connecting: 'Connecting',
  listening: 'Listening',
  reconnecting: 'Reconnecting',
  closed: 'Closed',
  failed: 'Failed',
};

/**
 * What came of a request for a slide. `kind` sets how loud its row in the timeline is: a change is loud, the two
 * refusals that mean "working as designed" are quiet, a guard stepping in is in between, and a presenter that did
 * not do as asked is a problem. `told` is the sentence for the person who asked from this page.
 */
const OUTCOMES = {
  ok: { kind: 'shown', after: 'shown' },
  noop_already_current: { kind: 'quiet', after: 'already showing' },
  disarmed: {
    kind: 'quiet',
    after: 'would have shown (only watching)',
    told: 'Not shown: Seeker is only watching',
  },
  operator_override: {
    kind: 'held',
    after: 'held back (a person had just moved the slide)',
    told: 'Not shown: a person had just moved the slide',
  },
  // The model names a slide once it has been sung. By then the screen has usually moved on.
  already_sung: { kind: 'quiet', after: 'not needed (it had just been sung, and the screen had moved on)' },
  out_of_range: {
    kind: 'held',
    after: 'refused (there is no such slide)',
    told: 'Not shown: there is no such slide',
  },
  jump_too_large: {
    kind: 'held',
    after: 'refused (too far from the slide on screen)',
    told: 'Not shown: too far from the slide on screen',
  },
  stale_item: {
    kind: 'held',
    after: 'refused (its item is no longer followed)',
    told: 'Not shown: that item is no longer being followed',
  },
  // The presenter held the slide back on purpose: nothing was sent, and it is not a fault.
  desk_in_charge: {
    kind: 'held',
    after: 'held back (the people at the desk are driving the screens)',
    told: 'Not shown: the people at the desk are driving the screens',
  },
  presenter_error: {
    kind: 'problem',
    after: 'failed (the presenter did not show it)',
    told: 'Not shown: the presenter did not do it',
  },
};

const TRACKER_WHY = {
  slide_end: 'the slide before had ended',
  arrangement_next: 'planned next',
  repeat_section: 'repeat of the section',
  section_jump: 'jump to a section',
  slide_jump: 'jump to a slide within a section',
};

const OPERATOR_WHY = {
  requested: 'asked for in the console',
  next: 'Next button',
  previous: 'Previous button',
};

/** What the tracker thinks the words heard could mean, for a narrow column; the long form is in the tooltip. */
const HYPOTHESIS_WORDS = {
  current: ['Still here', 'still the slide on screen'],
  arrangement_next: ['Planned next', 'the planned next slide'],
  repeat_section: ['A repeat', 'the section being sung again from its first slide'],
  section_jump: ['A jump', 'a jump to the first slide of another section'],
  slide_jump: ['A jump', 'a jump to a slide in the middle of a section'],
};

const ERROR_PLACES = {
  presenter: 'the presenter',
  audio: 'the sound input',
  reconcile: 'reading the presenter',
  item: 'changing item',
};

/** Who armed or disarmed Seeker, as a sentence for the timeline. */
function armedWords(event) {
  if (event.by === 'start') return event.armed ? 'Started armed' : 'Started only watching';
  // Seeker takes its own hands off when it finds that it cannot trust the presenter's slide numbers.
  if (event.by === 'safety')
    return event.armed ? 'Seeker armed itself' : 'Seeker set itself to only watch, to be safe';
  const by = event.by === 'console' ? 'from the console' : `by ${event.by}`;
  return event.armed ? `Armed ${by}` : `Set to only watch ${by}`;
}

// ---------------------------------------------------------------------------------------------------------
// Listening along: the sound Seeker hears, on this device
// ---------------------------------------------------------------------------------------------------------

const SOUND_RATE = 16_000;
/** Sound kept ready, seconds, so that an uneven network is not heard; and the most, before it is thrown away. */
const SOUND_READY = 0.3;
const SOUND_MOST = 0.8;
/** Seeker passes sound on in pieces of this many seconds, each once it is over. */
const SOUND_PIECE = 0.1;

const listening = { on: false, stop: null };

function listenWords(note) {
  const button = $('listen');
  setAttr(button, 'aria-pressed', String(listening.on));
  setText(button, listening.on ? 'Listening' : 'Listen');
  setText($('listen-note'), note);
}

/** Play what comes until it ends. The sound is behind the slides by the time it takes to get here: say how much. */
async function playSound(context, signal) {
  const response = await fetch('/api/sound', { cache: 'no-store', signal });
  if (!response.ok || !response.body) throw new Error('no sound');
  listenWords('waiting for sound');
  const reader = response.body.getReader();
  let rest = new Uint8Array(0);
  let next = 0;
  let told = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    const bytes = new Uint8Array(rest.length + value.length);
    bytes.set(rest);
    bytes.set(value, rest.length);
    const count = bytes.length >> 1;
    rest = bytes.slice(count * 2);
    if (count === 0) continue;
    const view = new DataView(bytes.buffer);
    const buffer = context.createBuffer(1, count, SOUND_RATE);
    const samples = buffer.getChannelData(0);
    for (let i = 0; i < count; i += 1) samples[i] = view.getInt16(2 * i, true) / 32768;
    const now = context.currentTime;
    if (next > now + SOUND_MOST) continue; // too far behind: leave this piece out
    // On a whole sample: a piece that starts between two is interpolated, and clicks where it meets the next.
    if (next < now) next = Math.ceil((now + SOUND_READY) * SOUND_RATE) / SOUND_RATE;
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    source.start(next);
    const late = SOUND_PIECE + next - now + (context.outputLatency || context.baseLatency || 0);
    next += buffer.duration;
    if (now - told > 2 || told === 0) {
      told = now;
      listenWords(`${late.toFixed(1)} s behind the slides`);
    }
  }
}

function listenAlong() {
  if (listening.on) {
    listening.on = false;
    listening.stop?.();
    listenWords('');
    return;
  }
  // At the sound's own rate, so that the browser converts the whole stream at once. At the device's rate it
  // would convert each piece by itself, and every join, ten a second, would be a click.
  const context = new AudioContext({ sampleRate: SOUND_RATE });
  const controller = new AbortController();
  listening.on = true;
  listening.stop = () => {
    controller.abort();
    void context.close();
  };
  listenWords('connecting');
  const keep = async () => {
    // A service that ends and starts again is picked up again, until the button is pressed.
    while (!controller.signal.aborted) {
      try {
        await playSound(context, controller.signal);
      } catch {
        // said below
      }
      if (controller.signal.aborted) return;
      listenWords('no sound, trying again');
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  };
  void context.resume();
  void keep();
}

// ---------------------------------------------------------------------------------------------------------
// Talking to the server
// ---------------------------------------------------------------------------------------------------------

/** A request that did not do what was asked. `status` is 0 when the server could not be reached at all. */
class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function request(path, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let response;
    try {
      response = await fetch(path, { ...options, cache: 'no-store', signal: controller.signal });
    } catch {
      throw new ApiError('Could not reach Seeker.', 0);
    }
    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    if (!response.ok) {
      const said =
        typeof body?.error === 'string' ? body.error : `Seeker answered with error ${response.status}.`;
      throw new ApiError(said, response.status);
    }
    return { body: body ?? {}, served: response.headers.get('date') };
  } finally {
    clearTimeout(timer);
  }
}

function post(path, payload, timeoutMs) {
  return request(
    path,
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) },
    timeoutMs,
  );
}

const failureWords = (error) => (error instanceof ApiError ? error.message : 'That did not work.');

// ---------------------------------------------------------------------------------------------------------
// What the page knows
// ---------------------------------------------------------------------------------------------------------

const state = {
  /**
   * `connecting` until the server has answered once; then `ok`, `lost` (no answer) or `refused` (it answers,
   * but will not talk to this page: a missing token, a wrong host name).
   */
  contact: 'connecting',
  refusal: '',
  /** When the server was last heard from, on this device's clock. */
  heardAt: 0,
  /** The last answer of `/api/status`, and when it arrived (`performance.now()`). */
  status: null,
  statusAt: 0,
  statusOk: false,
  /** The server's clock minus this device's, so that the age of an event can be told on a tablet. */
  skewMs: 0,
  plan: null,
};

/** Every item seen in a plan, by id: a row about an item that is over still needs its slide numbers. */
const knownItems = new Map();

const serverNow = () => Date.now() + state.skewMs;

function engineOf() {
  return state.status?.engine ?? null;
}

function followedItem() {
  const id = engineOf()?.item?.id;
  if (!id) return null;
  return state.plan?.items.find((item) => item.id === id) ?? knownItems.get(id) ?? null;
}

/** A slide as people count them: its place in the item's list, from 1. `index` is the deck's own number. */
function slideWords(itemId, index) {
  const item = knownItems.get(itemId ?? engineOf()?.item?.id ?? '');
  const at = item ? item.cues.findIndex((cue) => cue.index === index) : -1;
  if (at < 0) return { number: index + 1, name: `Slide ${index + 1}`, label: '' };
  const cue = item.cues[at];
  return { number: at + 1, name: `Slide ${at + 1}`, label: cue.label || cue.reference || '' };
}

// ---------------------------------------------------------------------------------------------------------
// Drawing: at most once a frame, and only what changed
// ---------------------------------------------------------------------------------------------------------

let drawQueued = false;

function invalidate() {
  if (drawQueued) return;
  drawQueued = true;
  const run = () => {
    if (!drawQueued) return;
    drawQueued = false;
    render();
  };
  requestAnimationFrame(run);
  // A tab in the background gets no animation frames, but its title should still tell the truth.
  setTimeout(run, 150);
}

// ---------------------------------------------------------------------------------------------------------
// The status and the plan
// ---------------------------------------------------------------------------------------------------------

let statusBusy = false;
let statusAgain = false;
let statusFailures = 0;
let planBusy = false;
let planAgain = false;
/** The plan the status described when the plan was last asked for, so that it is asked for once per change. */
let planAskedFor = null;

const statusPlanKey = (status) => {
  const plan = status?.engine?.plan;
  return plan ? `${plan.id}|${plan.items.map((item) => `${item.id}:${item.cues}`).join(',')}` : '';
};

const planKey = (plan) =>
  plan ? `${plan.id}|${plan.items.map((item) => `${item.id}:${item.cues.length}`).join(',')}` : '';

async function refreshStatus() {
  if (statusBusy) {
    statusAgain = true;
    return;
  }
  statusBusy = true;
  try {
    const { body, served } = await request('/api/status', {}, 4000);
    state.status = body;
    state.statusAt = performance.now();
    state.statusOk = true;
    state.refusal = '';
    state.heardAt = Date.now();
    statusFailures = 0;
    const servedAt = served ? Date.parse(served) : Number.NaN;
    // The header counts whole seconds, so the middle of the second is the best guess.
    if (Number.isFinite(servedAt)) state.skewMs = servedAt + 500 - Date.now();
    const described = statusPlanKey(body);
    if (described !== planKey(state.plan) && described !== planAskedFor) void refreshPlan();
  } catch (error) {
    statusFailures += 1;
    if (error instanceof ApiError && error.status !== 0) {
      state.refusal = error.message;
      state.statusOk = false;
    } else if (statusFailures >= 2 || state.status === null) {
      // One slow answer is not a lost server; two in a row is.
      state.statusOk = false;
    }
  } finally {
    statusBusy = false;
  }
  updateContact();
  invalidate();
  if (statusAgain) {
    statusAgain = false;
    void refreshStatus();
  }
}

async function refreshPlan() {
  if (planBusy) {
    planAgain = true;
    return;
  }
  planBusy = true;
  planAskedFor = statusPlanKey(state.status);
  try {
    const { body } = await request('/api/plan');
    state.plan = body.plan ?? null;
    for (const item of state.plan?.items ?? []) knownItems.set(item.id, item);
    // Slide numbers come from the plan: what was drawn without it, or with an older one, is drawn again.
    relabelTimeline();
    tracker.drawn = undefined;
  } catch {
    planAskedFor = null;
  } finally {
    planBusy = false;
  }
  invalidate();
  if (planAgain) {
    planAgain = false;
    void refreshPlan();
  }
}

function updateContact() {
  let next = 'lost';
  if (state.refusal) next = 'refused';
  else if (stream.open && state.statusOk) next = 'ok';
  else if (state.contact === 'connecting' && stream.attempts === 0 && statusFailures === 0)
    next = 'connecting';
  if (next === state.contact) return;
  state.contact = next;
  document.body.dataset.contact = next;
  invalidate();
}

// ---------------------------------------------------------------------------------------------------------
// The event stream
// ---------------------------------------------------------------------------------------------------------

const RETRY_MS = [500, 1000, 2000, 3000];

const stream = {
  source: null,
  open: false,
  /** Failed attempts since the stream was last open. */
  attempts: 0,
  timer: 0,
  wire: false,
  messageAt: 0,
};

/**
 * Open the stream, replacing the one there is.
 *
 * The browser's own reconnection is never used. It resumes with `Last-Event-ID`, and the server numbers events
 * from 1 again each time it starts, so after a restart (the case Seeker is built to survive) that would ask for
 * events "after 5000" of a server that has sent 30, and get none of them. Instead every connection asks for
 * everything the server still holds, and what this page has already seen is recognised and skipped.
 */
function connect() {
  clearTimeout(stream.timer);
  stream.source?.close();
  const query = new URLSearchParams({ since: '0' });
  if (stream.wire) query.set('wire', '1');
  const source = new EventSource(`/api/events?${query}`);
  stream.source = source;
  source.onopen = () => {
    const recovered = !stream.open;
    stream.open = true;
    stream.attempts = 0;
    stream.messageAt = performance.now();
    if (recovered) {
      // Back in contact: what is on the page may be old.
      planAskedFor = null;
      void refreshStatus();
      void refreshPlan();
    }
    updateContact();
  };
  source.onmessage = (message) => {
    let event;
    try {
      event = JSON.parse(message.data);
    } catch {
      return;
    }
    if (typeof event?.type !== 'string') return;
    stream.messageAt = performance.now();
    state.heardAt = Date.now();
    if (!firstSight(event)) return;
    debugAdd(event);
    handle(event);
  };
  source.onerror = () => {
    if (stream.source !== source) return;
    source.close();
    stream.source = null;
    stream.open = false;
    stream.timer = setTimeout(connect, RETRY_MS[Math.min(stream.attempts, RETRY_MS.length - 1)]);
    stream.attempts += 1;
    updateContact();
  };
}

const seen = new Set();
const seenOrder = [];

/** False for an event this page has already handled (a replay after reconnecting). */
function firstSight(event) {
  // These two kinds are never replayed, and are far too many to remember.
  if (event.type === 'audio.level' || event.type === 'brain.wire') return true;
  const key = `${event.seq}|${event.at}|${event.type}`;
  if (seen.has(key)) return false;
  seen.add(key);
  seenOrder.push(key);
  if (seenOrder.length > 8000) {
    for (const old of seenOrder.splice(0, 2000)) seen.delete(old);
  }
  return true;
}

/** Events after which the status is certainly different. */
const STATUS_CHANGERS = new Set([
  'engine.state',
  'engine.armed',
  'item.start',
  'item.end',
  'brain.status',
  'decision',
  'presenter.observed',
  'presenter.check',
  'blank',
  'operator.override',
  'usage',
]);

/** The item being followed at this point of the stream, for events that do not name theirs. */
let streamItemId = null;
let brainInTrouble = false;
/** True while the event just handled was a screen check that found the presenter's numbers wrong. */
let checkJustFailed = false;

function handle(event) {
  const afterFailedCheck = checkJustFailed;
  checkJustFailed = false;
  switch (event.type) {
    case 'audio.level':
      level.rms = event.rms;
      level.peak = event.peak;
      level.at = performance.now();
      if (event.rms > 0 || event.peak > 0) level.silentSince = 0;
      else if (level.silentSince === 0) level.silentSince = level.at;
      // The meter must not make a screen check and the error that explains it look unrelated.
      checkJustFailed = afterFailedCheck;
      break;
    case 'transcript':
      hear(event);
      lifeSign(event);
      break;
    case 'tracker':
      tracker.view = { hypotheses: event.hypotheses, nearBoundary: event.nearBoundary, itemId: streamItemId };
      break;
    case 'proposal':
      if (event.proposal.source === 'model') lifeSign(event);
      break;
    case 'decision': {
      const { decision } = event;
      addRow({ at: event.at, describe: () => describeDecision(decision) });
      if (decision.fired) settle('error:presenter', 'error:reconcile');
      break;
    }
    case 'operator.override': {
      const itemId = streamItemId;
      addRow({ at: event.at, describe: () => describeOverride(event, itemId) });
      settle('error:reconcile');
      break;
    }
    case 'blank': {
      const { result } = event;
      if (result.fired) {
        addNote(event.at, 'Words taken off the screen');
        settle('error:presenter', 'error:reconcile');
      }
      break;
    }
    case 'presenter.observed':
      settle('error:reconcile');
      break;
    case 'presenter.check':
      checkJustFailed = event.verdict === 'mismatch';
      break;
    case 'item.start':
      streamItemId = event.itemId;
      captions.open.clear();
      tracker.view = null;
      brainInTrouble = false;
      numbering.detail = '';
      settle('error:item', 'brain.error');
      addNote(event.at, `Now following “${event.title}” (${event.kind}, ${plural(event.cues, 'slide')})`);
      planAskedFor = null;
      void refreshPlan();
      break;
    case 'item.end':
      streamItemId = null;
      captions.open.clear();
      tracker.view = null;
      numbering.detail = '';
      break;
    case 'engine.armed':
      if (event.by === 'safety' && !event.armed) {
        addRow({ at: event.at, describe: () => ({ kind: 'held', who: 'Seeker', said: armedWords(event) }) });
      } else addNote(event.at, armedWords(event));
      break;
    case 'engine.state':
      engineDetail[event.state] = event.detail ?? '';
      if (event.state === 'starting') problems.clear();
      if (event.state === 'stopped')
        addNote(event.at, `Seeker stopped${event.detail ? `: ${event.detail}` : ''}`);
      if (event.state === 'failed') {
        const said = `Failed${event.detail ? `: ${event.detail}` : ''}`;
        addRow({ at: event.at, describe: () => ({ kind: 'problem', who: 'Seeker', said }) });
      }
      break;
    case 'brain.status': {
      brainDetail[event.status] = event.detail ?? '';
      const trouble = event.status === 'reconnecting' || event.status === 'failed';
      if (trouble) {
        const said = `Model session ${event.status}${event.detail ? `: ${event.detail}` : ''}`;
        const kind = event.status === 'failed' ? 'problem' : 'held';
        addRow({ at: event.at, collapse: said, describe: () => ({ kind, who: 'model', said }) });
      } else if (event.status === 'listening') {
        if (brainInTrouble) addNote(event.at, 'Model session listening again');
        settle('brain.error');
      }
      brainInTrouble = trouble;
      break;
    }
    case 'brain.error': {
      const said = `${event.message}${event.code ? ` (${event.code})` : ''}`;
      raise('brain.error', {
        level: event.fatal ? 'critical' : 'warning',
        text: event.fatal ? 'The model session has failed' : 'The model reported an error',
        detail: said,
        at: Date.parse(event.at),
        fatal: event.fatal,
      });
      const kind = event.fatal ? 'problem' : 'held';
      addRow({
        at: event.at,
        collapse: `brain.error ${said}`,
        describe: () => ({ kind, who: 'model', said: `Error: ${said}` }),
      });
      break;
    }
    case 'error': {
      const where = ERROR_PLACES[event.where] ?? event.where;
      if (event.where === 'presenter' && afterFailedCheck) {
        // The explanation of a numbering mismatch. The status says for how long it holds, so it is shown from
        // there and not as a problem of its own that the next slide change would seem to cure.
        numbering.detail = event.message;
      } else {
        raise(`error:${event.where}`, {
          level: 'critical',
          text: `Problem with ${where}`,
          detail: event.message,
          at: Date.parse(event.at),
        });
      }
      addRow({
        at: event.at,
        collapse: `error ${event.where} ${event.message}`,
        describe: () => ({ kind: 'problem', who: 'Seeker', said: `Problem with ${where}: ${event.message}` }),
      });
      break;
    }
    case 'audio.gap':
      addRow({
        at: event.at,
        collapse: 'audio.gap',
        describe: () => ({
          kind: 'note',
          who: '',
          said: `A gap in the sound: ${event.missingMs} ms missing`,
        }),
      });
      break;
    case 'note':
      addNote(event.at, event.text);
      break;
    case 'usage':
      lifeSign(event);
      break;
    default:
      break;
  }
  if (STATUS_CHANGERS.has(event.type)) void refreshStatus();
  invalidate();
}

// ---------------------------------------------------------------------------------------------------------
// The input level
// ---------------------------------------------------------------------------------------------------------

const level = {
  rms: 0,
  peak: 0,
  /** When the last reading arrived, and since when readings have been exactly zero (`performance.now()`). */
  at: 0,
  silentSince: 0,
  /** Since when this page has been expecting readings. */
  watchedSince: 0,
};

const SILENCE_MS = 3000;

/** Loudness on the meter: decibels below full scale, from -60 (empty) to 0 (full). */
const onMeter = (amplitude) =>
  amplitude <= 0 ? 0 : Math.min(1, Math.max(0, 1 + (20 * Math.log10(amplitude)) / 60));

/**
 * What the meter shows. Silence of exactly zero does not happen with a live microphone, so a few seconds of it
 * (or of no readings at all) means no sound is arriving: a fault, and shown as one.
 */
function levelView() {
  const now = performance.now();
  const idle = { tone: 'idle', rms: 0, peak: 0, text: '–', silent: false };
  if (state.contact !== 'ok' || engineOf()?.state !== 'following') {
    level.watchedSince = 0;
    return idle;
  }
  if (level.watchedSince === 0) level.watchedSince = now;
  const silent = { tone: 'warn', rms: 0, peak: 0, text: 'No sound', silent: true };
  if (now - level.at > SILENCE_MS + 500) return now - level.watchedSince > SILENCE_MS + 500 ? silent : idle;
  if (level.silentSince !== 0) {
    return now - level.silentSince >= SILENCE_MS ? silent : { ...idle, tone: 'ok', text: 'Silent' };
  }
  const tooLoud = level.peak >= 0.99;
  const decibels = Math.round(20 * Math.log10(Math.max(level.peak, 0.001)));
  return {
    tone: tooLoud ? 'bad' : 'ok',
    rms: onMeter(level.rms),
    peak: onMeter(level.peak),
    text: tooLoud ? 'Too loud' : `${decibels === 0 ? '0' : `−${Math.abs(decibels)}`} dB`,
    silent: false,
  };
}

// ---------------------------------------------------------------------------------------------------------
// Captions: what Seeker hears
// ---------------------------------------------------------------------------------------------------------

const captions = {
  /** Lines in the order they began. A line is one utterance: one `streamId` of one speaker. */
  lines: [],
  /** Utterances that may still grow, by speaker and stream id. Stream ids start again with each item. */
  open: new Map(),
  dirty: false,
};

const MAX_LINES = 80;
/** A guess that nothing has confirmed or replaced for this long belonged to an utterance that is over. */
const GUESS_MS = 4000;

/** Put two pieces of one utterance together, with a space unless one of them brings its own. */
function joinPieces(before, piece) {
  if (before === '') return piece.trimStart();
  if (piece === '') return before;
  if (/\s$/.test(before) || /^[\s.,;:!?)\]}'’”%-]/.test(piece)) return before + piece;
  return `${before} ${piece}`;
}

function hear(event) {
  const key = `${event.source}\n${event.streamId}`;
  let line = captions.open.get(key);
  if (!line) {
    // A new utterance from this speaker: the guesses left on its earlier ones will never be confirmed now.
    for (const other of captions.open.values()) {
      if (other.source === event.source) other.guess = '';
    }
    line = { source: event.source, at: event.at, text: '', guess: '', touched: 0, node: null };
    captions.open.set(key, line);
    captions.lines.push(line);
    if (captions.open.size > 12) captions.open.delete(captions.open.keys().next().value);
    while (captions.lines.length > MAX_LINES) captions.lines.shift().node?.remove();
  }
  if (event.final) {
    line.text = joinPieces(line.text, event.text);
    line.guess = '';
  } else {
    // A provisional piece replaces the one before it; an empty one takes the guess back.
    line.guess = event.text;
  }
  line.touched = performance.now();
  captions.dirty = true;
}

function dropOldGuesses() {
  const now = performance.now();
  for (const line of captions.lines) {
    if (line.guess !== '' && now - line.touched > GUESS_MS) {
      line.guess = '';
      captions.dirty = true;
    }
  }
}

function renderCaptions() {
  if (!captions.dirty) return;
  captions.dirty = false;
  const box = $('captions');
  const atBottom = box.hidden || box.scrollHeight - box.scrollTop - box.clientHeight < 32;
  let shown = 0;
  for (const line of captions.lines) {
    const empty = line.text === '' && line.guess === '';
    if (!line.node) {
      if (empty) continue;
      line.words = el('span', { class: 'text' });
      line.tail = el('span', { class: 'tail' });
      const who = line.source === 'model' ? el('span', { class: 'who', text: 'model' }) : null;
      line.node = el(
        'p',
        { class: 'line', 'data-source': line.source },
        el('time', { text: clockTime(line.at) }),
        el('span', {}, who, line.words, line.tail),
      );
      box.append(line.node);
    }
    setHidden(line.node, empty);
    if (!empty) shown += 1;
    setText(line.words, line.text);
    // The guess follows the words that are certain, with the space it needs.
    setText(line.tail, line.guess === '' ? '' : joinPieces(line.text, line.guess).slice(line.text.length));
  }
  setHidden($('captions-empty'), shown > 0);
  setHidden(box, shown === 0);
  if (atBottom) box.scrollTop = box.scrollHeight;
}

// ---------------------------------------------------------------------------------------------------------
// The tracker's view
// ---------------------------------------------------------------------------------------------------------

const tracker = { view: null, drawn: undefined };

const HYPOTHESIS_ROWS = 5;

function renderTracker() {
  const { view } = tracker;
  if (tracker.drawn === view) return;
  tracker.drawn = view;
  const rows = (view?.hypotheses ?? []).slice(0, HYPOTHESIS_ROWS).map((hypothesis) => {
    const slide = slideWords(view.itemId, hypothesis.index);
    const fill = el('span', { class: 'bar-fill' });
    fill.style.setProperty('--v', String(Math.min(1, Math.max(0, hypothesis.score))));
    const [means, meansInFull] = HYPOTHESIS_WORDS[hypothesis.reason] ?? [
      hypothesis.reason,
      hypothesis.reason,
    ];
    const sum = `evidence ${hypothesis.evidence} × how likely the move is (${hypothesis.prior}) = score ${hypothesis.score}`;
    return el(
      'tr',
      {
        'data-current': String(hypothesis.reason === 'current'),
        title: `Slide ${slide.number}: ${meansInFull}; ${sum}`,
      },
      el('td', { text: `${slide.number}${hypothesis.label ? ` · ${hypothesis.label}` : ''}` }),
      el('td', { class: 'why', text: means }),
      el('td', { class: 'num', text: hypothesis.evidence.toFixed(2) }),
      el(
        'td',
        {},
        el('span', { class: 'score' }, el('span', { class: 'bar' }, fill), hypothesis.score.toFixed(2)),
      ),
    );
  });
  if (rows.length === 0) {
    const nothing = 'The tracker has not weighed anything yet.';
    rows.push(el('tr', {}, el('td', { colspan: 4, class: 'why', text: nothing })));
  }
  // Always the same number of rows, so that the panel never changes height.
  while (rows.length < HYPOTHESIS_ROWS) rows.push(el('tr', {}, el('td', { colspan: 4 })));
  $('tracker').replaceChildren(...rows);
  const near = view?.nearBoundary === true;
  $('boundary').dataset.on = String(near);
  const words = near ? 'Near the end of this slide' : 'Not near its end yet';
  setText($('boundary-text'), view ? words : '');
}

// ---------------------------------------------------------------------------------------------------------
// The timeline: why it did what it did
// ---------------------------------------------------------------------------------------------------------

const timeline = { rows: [] };

const MAX_ROWS = 250;

function describeDecision(decision) {
  const { proposal } = decision;
  const outcome = OUTCOMES[decision.reason] ?? { kind: 'held', after: `refused: ${decision.reason}` };
  const slide = slideWords(proposal.itemId, proposal.index);
  const reason = proposal.reason ?? '';
  const why = [slide.label];
  if (proposal.source === 'tracker') why.push(TRACKER_WHY[reason] ?? reason);
  else if (proposal.source === 'operator') why.push(OPERATOR_WHY[reason] ?? reason);
  else why.push(reason);
  if (typeof proposal.confidence === 'number') why.push(`evidence ${proposal.confidence.toFixed(2)}`);
  if (typeof proposal.margin === 'number') why.push(`lead ${proposal.margin.toFixed(2)}`);
  return {
    kind: outcome.kind,
    who: proposal.source,
    said: `${slide.name} ${outcome.after}`,
    took: typeof decision.latencyMs === 'number' ? `${decision.latencyMs} ms` : '',
    sub: why.filter((part) => part !== '').join(' · '),
  };
}

function describeOverride(event, itemId) {
  const to = slideWords(itemId, event.to);
  const from = event.from === null ? '' : `from ${slideWords(itemId, event.from).name.toLowerCase()}`;
  const wait = `Seeker holds back for ${Math.round(event.yieldMs / 1000)} s`;
  return {
    kind: 'person',
    who: 'person',
    said: `A person moved to ${to.name.toLowerCase()}`,
    sub: [to.label, from, wait].filter((part) => part !== '').join(' · '),
  };
}

function addNote(at, text) {
  addRow({ at, collapse: `note ${text}`, describe: () => ({ kind: 'note', who: '', said: text }) });
}

/** Add a row, newest first. A row that only repeats the one before it is counted, not added. */
function addRow(row) {
  const newest = timeline.rows[timeline.rows.length - 1];
  if (row.collapse !== undefined && newest?.collapse === row.collapse) {
    newest.count += 1;
    newest.at = row.at;
    fillRow(newest);
    return;
  }
  row.count = 1;
  row.node = el('li', { class: 'row' });
  fillRow(row);
  timeline.rows.push(row);
  $('timeline').prepend(row.node);
  while (timeline.rows.length > MAX_ROWS) timeline.rows.shift().node.remove();
  setHidden($('timeline-empty'), true);
  setHidden($('timeline'), false);
}

function fillRow(row) {
  const view = row.describe();
  row.node.dataset.kind = view.kind;
  const took = row.count > 1 ? `×${row.count}` : (view.took ?? '');
  row.node.replaceChildren(
    el('time', { text: clockTime(row.at) }),
    el('span', { class: 'mark', 'data-kind': view.kind }),
    el('span', { class: 'by', text: view.who }),
    el(
      'div',
      { class: 'what' },
      el(
        'p',
        { class: 'main' },
        el('span', { class: 'said', text: view.said }),
        took ? el('span', { class: 'took', text: took }) : null,
      ),
      view.sub ? el('p', { class: 'sub', text: view.sub }) : null,
    ),
  );
}

function relabelTimeline() {
  for (const row of timeline.rows) fillRow(row);
}

// ---------------------------------------------------------------------------------------------------------
// Problems
// ---------------------------------------------------------------------------------------------------------

/** Problems reported by events, by kind. Each stays until something shows it is over. */
const problems = new Map();
/** The detail that came with the last change to each state, for the strip. */
const engineDetail = {};
const brainDetail = {};
/** The engine's own explanation of a numbering mismatch on the item being followed. */
const numbering = { detail: '' };

const LEVEL_ORDER = { critical: 0, warning: 1, notice: 2 };

const NUMBERING_WORDS = "Slide numbers do not match the presenter's list";

function raise(key, problem) {
  const before = problems.get(key);
  problems.set(key, { ...problem, key, count: (before?.count ?? 0) + 1, alive: false, dismissable: true });
}

function settle(...keys) {
  for (const key of keys) problems.delete(key);
}

/** The model session did something after an error: if it keeps doing so, the error is behind us. */
function lifeSign(event) {
  const problem = problems.get('brain.error');
  if (problem && !problem.fatal && Date.parse(event.at) > problem.at) problem.alive = true;
}

/** Whether a problem that no event will ever call off has had its time. */
function over(problem, now) {
  // The presenter is read every second or so: no new complaint for a while means it is being read again.
  if (problem.key === 'error:reconcile') return now - problem.at > 10_000;
  // A passing complaint of the model is shown long enough to be seen, and goes once the session carries on.
  if (problem.key === 'brain.error' && !problem.fatal) return problem.alive && now - problem.at > 20_000;
  return false;
}

/** Everything that is wrong right now, the worst first. */
function currentProblems() {
  const list = [];
  const engine = engineOf();
  if (state.contact === 'lost') {
    const quiet = state.heardAt === 0 ? 0 : Math.max(0, Date.now() - state.heardAt);
    const ended = engine === null ? state.status?.service?.status === 'ended' : engine.state === 'stopped';
    const stale = ended
      ? 'The service had ended, so it may simply have shut down.'
      : 'What is shown is the last known state.';
    list.push({
      key: 'contact',
      level: 'critical',
      text: 'Lost contact with Seeker; retrying',
      detail:
        state.status === null
          ? 'This page has not reached it yet.'
          : `Nothing heard for ${span(quiet)}. ${stale}`,
    });
  }
  if (state.contact === 'refused') {
    list.push({
      key: 'contact',
      level: 'critical',
      text: 'Seeker will not talk to this page',
      detail: state.refusal,
    });
  }
  if (engine?.state === 'failed') {
    list.push({
      key: 'engine',
      level: 'critical',
      text: 'Seeker has failed',
      detail: engineDetail.failed ?? '',
    });
  }
  if (engine?.state === 'following' && engine.brain === 'reconnecting') {
    list.push({
      key: 'brain',
      level: 'warning',
      text: 'The model session dropped; reconnecting',
      detail: brainDetail.reconnecting || 'Seeker hears nothing until it is back.',
    });
  }
  if (engine?.state === 'following' && engine.brain === 'failed') {
    list.push({
      key: 'brain',
      level: 'critical',
      text: 'The model session has failed',
      detail: brainDetail.failed || 'Seeker is not hearing the room.',
    });
  }
  if (engine?.numbering === 'mismatch') {
    const consequence = engine.armed
      ? 'Slides Seeker shows by number may be the wrong ones.'
      : 'Seeker has stopped changing slides.';
    list.push({
      key: 'numbering',
      level: 'critical',
      text: NUMBERING_WORDS,
      detail: numbering.detail || consequence,
    });
  }
  const now = serverNow();
  for (const problem of problems.values()) {
    if (over(problem, now)) continue;
    // The session's own state already says it has failed; the error adds the reason.
    const session =
      problem.key === 'brain.error' && problem.fatal ? list.find((other) => other.key === 'brain') : null;
    if (session) session.detail = problem.detail;
    else list.push(problem);
  }
  if (levelView().silent) {
    list.push({
      key: 'silence',
      level: 'notice',
      text: 'No sound is arriving',
      detail: 'The input level is at zero. Seeker can only follow what it hears.',
    });
  }
  return list.sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]);
}

const health = { open: false, drawn: '', known: new Set() };

const withCount = (problem) => (problem.count > 1 ? `${problem.text} (×${problem.count})` : problem.text);

function renderHealth() {
  const list = currentProblems();
  const top = list[0] ?? null;
  const strip = $('health');
  const detail = $('health-detail');
  if (top) {
    strip.dataset.level = top.level;
    setText($('health-text'), withCount(top));
    setText(detail, top.detail ?? '');
  } else {
    const connecting = state.contact === 'connecting';
    strip.dataset.level = connecting ? 'quiet' : 'ok';
    setText($('health-text'), connecting ? 'Connecting to Seeker…' : 'No problems');
    setText(detail, '');
  }
  detail.title = top?.detail ?? '';

  // The strip is one line. Anything it cannot hold (more problems, a long explanation) opens below it.
  const cut = detail.scrollWidth > detail.clientWidth + 1;
  if (list.length === 0 || (list.length === 1 && !cut && !health.open)) health.open = false;
  const more = $('health-more');
  setHidden(more, !(health.open || list.length > 1 || cut));
  setText(more, health.open ? 'Hide' : list.length > 1 ? `and ${list.length - 1} more` : 'Read it all');
  setAttr(more, 'aria-expanded', String(health.open));
  setHidden($('health-dismiss'), !(top?.dismissable && list.length === 1));
  setHidden($('health-list'), !health.open);

  const drawn = health.open
    ? JSON.stringify(list.map((problem) => [problem.key, withCount(problem), problem.detail]))
    : '';
  if (health.open && drawn !== health.drawn) {
    $('health-list').replaceChildren(
      ...list.map((problem) =>
        el(
          'li',
          { class: 'health-item' },
          el('span', { class: 'mark', 'data-kind': problem.level === 'critical' ? 'problem' : 'held' }),
          el('p', { class: 'head', text: withCount(problem) }),
          problem.dismissable
            ? el('button', {
                type: 'button',
                class: 'btn btn-small',
                'data-dismiss': problem.key,
                text: 'Dismiss',
              })
            : el('span'),
          el('p', { class: 'detail', text: problem.detail ?? '' }),
        ),
      ),
    );
  }
  health.drawn = drawn;

  // Say a new problem aloud once, for someone who is not looking.
  const serious = list.filter((problem) => problem.level !== 'notice');
  for (const problem of serious) {
    if (!health.known.has(problem.key)) setText($('announce'), `${problem.text}. ${problem.detail ?? ''}`);
  }
  health.known = new Set(serious.map((problem) => problem.key));
  return top;
}

// ---------------------------------------------------------------------------------------------------------
// The top bar and the three big panels
// ---------------------------------------------------------------------------------------------------------

/** One word for whether Seeker is following, with how good that is. */
function stateView() {
  const engine = engineOf();
  // Out of contact, this page cannot say what Seeker is doing; the panels below show what it last knew.
  if (state.contact === 'lost' || state.contact === 'refused') return { word: 'No contact', tone: 'bad' };
  if (state.status === null)
    return { word: state.contact === 'connecting' ? 'Connecting' : 'No contact', tone: 'idle' };
  if (!engine || engine.state === 'idle') return { word: ENGINE_WORDS.idle, tone: 'idle' };
  if (engine.state === 'failed') return { word: ENGINE_WORDS.failed, tone: 'bad' };
  if (engine.state !== 'following') return { word: ENGINE_WORDS[engine.state] ?? engine.state, tone: 'idle' };
  if (engine.brain === 'reconnecting') return { word: 'Reconnecting', tone: 'warn' };
  if (engine.brain === 'failed') return { word: 'Failed', tone: 'bad' };
  // Started before the service: nothing to follow until the presenter opens a deck.
  if (!engine.item) return { word: 'Waiting for a deck', tone: 'idle' };
  return { word: ENGINE_WORDS.following, tone: 'good' };
}

/** The elapsed time as last worked out. It stops when Seeker does, although the server's count carries on. */
let elapsedMs = null;

function elapsedText() {
  const engine = engineOf();
  if (!engine) {
    elapsedMs = null;
    const service = state.status?.service;
    if (!service?.startedAt || !service.endedAt) return '–';
    return duration(Date.parse(service.endedAt) - Date.parse(service.startedAt));
  }
  if (engine.state === 'idle') {
    elapsedMs = null;
    return '–';
  }
  const running = engine.state === 'starting' || engine.state === 'following' || engine.state === 'stopping';
  // Between two answers the clock is carried forward here. Out of contact, it stands still.
  if (running && state.contact === 'ok') elapsedMs = engine.elapsedMs + (performance.now() - state.statusAt);
  elapsedMs ??= engine.elapsedMs;
  return duration(elapsedMs);
}

function renderVitals() {
  const engine = engineOf();
  const service = state.status?.service ?? null;
  setText($('plan-title'), engine?.plan.title ?? service?.planTitle ?? '');

  const view = stateView();
  $('state').dataset.tone = view.tone;
  setText($('state-text'), view.word);

  const brain = engine?.brain ?? null;
  const tones = { listening: 'good', reconnecting: 'warn', failed: 'bad' };
  $('brain').dataset.tone = tones[brain] ?? 'idle';
  setText($('brain-text'), brain === null ? '–' : (BRAIN_WORDS[brain] ?? brain));

  setText($('elapsed'), elapsedText());
  const cost = engine ? (engine.usage?.estimatedCostUsd ?? 0) : (service?.costUsd ?? null);
  setText($('cost'), cost === null ? '–' : dollars(cost));

  const heard = levelView();
  $('level').dataset.tone = heard.tone;
  const meter = $('meter');
  meter.style.setProperty('--rms', heard.rms.toFixed(3));
  meter.style.setProperty('--peak', heard.peak.toFixed(3));
  meter.style.setProperty('--peak-shown', heard.peak > 0 ? '1' : '0');
  setAttr(meter, 'aria-valuenow', String(Math.round(heard.rms * 100)));
  setAttr(meter, 'aria-valuetext', heard.text);
  setText($('level-text'), heard.text);
}

/** The big switch: whether Seeker changes slides itself, in the words the desk uses. */
function modeView() {
  const engine = engineOf();
  const off = {
    mode: 'off',
    word: '–',
    says: '',
    hint: '',
    note: '',
    tone: 'none',
    armed: false,
    usable: false,
  };
  if (state.status === null) return off;
  if (!engine || (engine.state !== 'following' && engine.state !== 'starting')) {
    const word = engine ? (ENGINE_WORDS[engine.state] ?? engine.state) : ENGINE_WORDS.idle;
    return { ...off, word: word.toUpperCase(), says: 'Seeker is not changing slides' };
  }
  // One more thing to know about the mode, the most serious first.
  let note = '';
  let tone = 'none';
  if (engine.numbering === 'mismatch') {
    note = `${NUMBERING_WORDS}. ${engine.armed ? 'Seeker may show the wrong slide.' : 'Seeker has stopped changing slides.'}`;
    tone = 'bad';
  } else if (engine.brain === 'failed') {
    note = 'Not hearing: the model session has failed';
    tone = 'bad';
  } else if (engine.brain === 'reconnecting') {
    note = 'Not hearing right now: the model session is reconnecting';
    tone = 'warn';
  } else if (engine.yielding) {
    note = 'Holding back: a person just moved the slide';
    tone = 'warn';
  } else if (engine.numbering === 'ok') {
    note = 'Slide numbers checked';
    tone = 'ok';
  }
  if (engine.armed) {
    return {
      mode: 'armed',
      word: 'ARMED',
      says: 'Seeker is changing slides',
      hint: 'Press to make it only watch',
      note,
      tone,
      armed: true,
      usable: true,
    };
  }
  return {
    mode: 'watching',
    word: 'WATCHING',
    says: 'Seeker is only watching',
    // With numbers that cannot be trusted, pressing is possible but not something to suggest.
    hint: engine.numbering === 'mismatch' ? '' : 'Press to let it change slides',
    note,
    tone,
    armed: false,
    usable: true,
  };
}

function renderMode() {
  const view = modeView();
  const arm = $('arm');
  $('mode').dataset.mode = view.mode;
  $('mode').dataset.tone = view.tone;
  setText($('mode-word'), view.word);
  setText($('mode-says'), view.says);
  setText($('mode-hint'), view.hint);
  setText($('mode-note'), view.note);
  $('mode-note').dataset.tone = view.tone;
  setAttr(arm, 'aria-checked', String(view.armed));
  arm.disabled = !view.usable;
  return view;
}

const SIZES = ['l', 'm', 's', 'xs'];
const fitted = new WeakMap();

/** Put a slide's words in a box of fixed size, in the largest of four sizes at which they fit. */
function fitText(node, text, placeholder) {
  const key = `${placeholder}\n${node.clientWidth}x${node.clientHeight}\n${text}`;
  if (fitted.get(node) === key) return;
  fitted.set(node, key);
  setText(node, text);
  node.dataset.empty = String(placeholder);
  node.dataset.size = 'l';
  if (placeholder) return;
  for (const size of SIZES) {
    node.dataset.size = size;
    if (node.scrollHeight <= node.clientHeight + 1) break;
  }
}

function showLabel(node, label) {
  setText(node, label);
  setHidden(node, label === '');
}

/** What a cue is listened for by, when that is not what its slide shows. */
function showCue(node, cue) {
  const heard = cue?.display !== undefined && cue.display !== cue.text ? oneLine(cue.text) : '';
  setText(node, heard === '' ? '' : `Listens for: ${heard}`);
  node.title = heard;
  setHidden(node, heard === '');
}

/** What to say in place of a slide when there is none to show. */
function nothingOnScreen(engine, following, cues) {
  if (state.status === null) return '';
  if (!engine) {
    const service = state.status.service;
    if (service?.status !== 'ended') return 'Seeker is not following a service.';
    const error = service.lastError ? ` The last error was: ${service.lastError}` : '';
    return `The service has ended. ${plural(service.fired, 'slide')} changed.${error}`;
  }
  if (engine.state === 'stopped') return 'Seeker has stopped.';
  if (engine.state === 'failed') return 'Seeker has failed.';
  if (!following) {
    return engine.state === 'following'
      ? 'Waiting for the presenter to open a deck.'
      : 'No item is being followed.';
  }
  if (engine.currentIndex === null) return 'No slide is showing yet.';
  const shown = `Slide ${engine.currentIndex + 1} of the deck is showing.`;
  return cues.length === 0 ? shown : `${shown} It is not one of this item's slides.`;
}

function renderNowNext() {
  const engine = engineOf();
  const following = engine?.item ?? null;
  const cues = followedItem()?.cues ?? [];
  const live = engine?.state === 'following';
  const at =
    engine && engine.currentIndex !== null ? cues.findIndex((cue) => cue.index === engine.currentIndex) : -1;
  const now = at >= 0 ? cues[at] : null;
  // With no known place in the list, "next" is where the Next button would go: the first slide.
  const next = at >= 0 ? (cues[at + 1] ?? null) : (cues[0] ?? null);

  setText($('item-title'), following?.title ?? '');

  setText($('now-number'), now ? String(at + 1) : '–');
  setText($('now-of'), now ? `of ${cues.length}${engine.blanked ? ' (blank)' : ''}` : '');
  showLabel($('now-label'), now ? now.label || now.reference || '' : '');
  fitText($('now-text'), now ? (now.display ?? now.text) : nothingOnScreen(engine, following, cues), !now);
  showCue($('now-cue'), now);

  setText($('next-number'), next ? String(at >= 0 ? at + 2 : 1) : '–');
  showLabel($('next-label'), next ? next.label || next.reference || '' : '');
  const last = now && !next ? 'This is the last slide of the item.' : '';
  fitText($('next-text'), next ? (next.display ?? next.text) : last, !next);
  showCue($('next-cue'), next);

  $('blank').disabled = !live || at < 0 || engine.blanked === true;
  $('prev').disabled = !live || cues.length === 0 || at === 0;
  $('next').disabled = !live || cues.length === 0 || (at >= 0 && at === cues.length - 1);
}

// ---------------------------------------------------------------------------------------------------------
// The slides of the item, and the items of the plan
// ---------------------------------------------------------------------------------------------------------

const slides = {
  drawn: '',
  current: undefined,
  buttons: new Map(),
  /** While the pointer or a finger is on the list it does not move by itself: a slide must not slip from under a tap. */
  hover: false,
  touchedAt: 0,
};

function renderSlides() {
  const engine = engineOf();
  const item = followedItem();
  const live = engine?.state === 'following';
  const list = $('slides');
  const cueKey = (cue) => `${cue.index}\t${cue.label}\t${cue.reference ?? ''}\t${cue.display ?? cue.text}`;
  const drawn = item ? `${item.id}\n${item.cues.map(cueKey).join('\n')}` : '';
  if (drawn !== slides.drawn) {
    slides.drawn = drawn;
    slides.buttons.clear();
    slides.current = undefined;
    let labelBefore = null;
    const rows = (item?.cues ?? []).map((cue, at) => {
      const label = cue.label || cue.reference || '';
      const words = oneLine(cue.display ?? cue.text);
      const button = el(
        'button',
        {
          type: 'button',
          class: 'slide',
          'data-index': cue.index,
          title: cue.display ?? cue.text,
          'aria-label': `Show slide ${at + 1}${label ? `, ${label}` : ''}: ${words}`,
        },
        el('span', { class: 'n', text: String(at + 1) }),
        // A section is named once, on its first slide.
        el('span', { class: 'l', text: label === labelBefore ? '' : label }),
        el('span', { class: 't', text: words }),
      );
      labelBefore = label;
      slides.buttons.set(cue.index, button);
      return el('li', {}, button);
    });
    list.replaceChildren(...rows);
  }
  setHidden(list, !item);
  setHidden($('slides-empty'), Boolean(item));
  setText($('slides-count'), item ? item.title : '');

  const current = live ? (engine.currentIndex ?? null) : null;
  for (const [index, button] of slides.buttons) {
    setAttr(button, 'aria-current', String(index === current));
    button.disabled = !live;
  }
  if (current !== slides.current) {
    slides.current = current;
    keepCurrentInView();
  }
}

/** Scroll the list, and only the list, so that the slide on screen and the one after it can be seen. */
function keepCurrentInView() {
  if (slides.hover || performance.now() - slides.touchedAt < 2000) return;
  const button = slides.buttons.get(slides.current);
  if (!button) return;
  const list = $('slides');
  const box = list.getBoundingClientRect();
  const row = button.getBoundingClientRect();
  const room = Math.min(row.height, 48);
  if (row.top < box.top) list.scrollTop -= box.top - row.top;
  else if (row.bottom + room > box.bottom) {
    list.scrollTop += Math.min(row.bottom + room - box.bottom, row.top - box.top);
  }
}

let planDrawn = '';

function renderPlan() {
  const engine = engineOf();
  const items = engine?.plan.items ?? [];
  const followed = engine?.item?.id ?? null;
  const live = engine?.state === 'following';
  setHidden($('plan-empty'), items.length > 0);
  const drawn = JSON.stringify([items, followed, live]);
  if (drawn === planDrawn) return;
  planDrawn = drawn;
  $('plan-items').replaceChildren(
    ...items.map((item) => {
      const current = item.id === followed;
      const meta = current ? `following · ${item.kind}` : `${item.kind} · ${plural(item.cues, 'slide')}`;
      return el(
        'li',
        {},
        el(
          'button',
          {
            type: 'button',
            class: 'plan-item',
            'data-id': item.id,
            'data-title': item.title,
            'aria-current': String(current),
            disabled: !live || current,
          },
          el('span', { class: 'title', text: item.title }),
          el('span', { class: 'meta', text: meta }),
        ),
      );
    }),
  );
}

// ---------------------------------------------------------------------------------------------------------
// The foot, and the page as a whole
// ---------------------------------------------------------------------------------------------------------

let infoDrawn = '';

function renderFoot() {
  const engine = engineOf();
  const info = state.status?.info ?? {};
  const drawn = JSON.stringify(info);
  if (drawn !== infoDrawn) {
    infoDrawn = drawn;
    $('info').replaceChildren(
      ...Object.entries(info).map(([name, value]) =>
        el('div', {}, el('dt', { text: name }), el('dd', { text: String(value) })),
      ),
    );
  }
  setHidden($('screen-link'), !state.status?.screen);
  $('stop').disabled = !(engine && (engine.state === 'following' || engine.state === 'starting'));

  const copilot = state.status?.copilot === true;
  setHidden($('copilot'), !copilot);

  const counts = engine?.counts;
  const tally = counts
    ? `${plural(counts.fired, 'change')} · ${counts.refused} not made · ${counts.overrides} by a person`
    : '';
  setText($('counts'), tally);
}

function render() {
  renderVitals();
  const mode = renderMode();
  renderNowNext();
  renderSlides();
  renderPlan();
  renderCaptions();
  renderTracker();
  renderFoot();
  renderDebug();
  const worst = renderHealth();
  // The tab's name says the one thing that matters, for when the page is behind another window.
  let lead = mode.usable ? mode.word : '';
  if (worst && worst.level !== 'notice') lead = worst.key === 'contact' ? 'NO CONTACT' : 'PROBLEM';
  const title = lead ? `${lead} · Seeker` : 'Seeker';
  if (document.title !== title) document.title = title;
}

// ---------------------------------------------------------------------------------------------------------
// The controls
// ---------------------------------------------------------------------------------------------------------

const fading = new WeakMap();

/** Say briefly what came of something the person asked for. */
function say(node, text, tone) {
  setText(node, text);
  node.dataset.tone = tone;
  clearTimeout(fading.get(node));
  fading.set(
    node,
    setTimeout(() => setText(node, ''), tone === 'bad' ? 10_000 : 5000),
  );
}

/** What came of asking for a slide, in a sentence. */
function sayDecision(node, decision) {
  const slide = slideWords(decision.proposal.itemId, decision.proposal.index);
  if (decision.fired) say(node, `${slide.name} shown`, 'good');
  else if (decision.reason === 'noop_already_current') say(node, `${slide.name} is already showing`, 'quiet');
  else say(node, OUTCOMES[decision.reason]?.told ?? `Not shown: ${decision.reason}`, 'bad');
}

/** Do what a control asks for; say so beside it when that fails; then look at the status again. */
async function act(node, work) {
  try {
    await work();
  } catch (error) {
    say(node, failureWords(error), 'bad');
  }
  void refreshStatus();
}

function confirmWith({ title, body, action, danger = false }) {
  const dialog = $('confirm');
  if (typeof dialog.showModal !== 'function') return Promise.resolve(window.confirm(`${title}\n\n${body}`));
  setText($('confirm-title'), title);
  setText($('confirm-body'), body);
  setText($('confirm-ok'), action);
  dialog.dataset.danger = String(danger);
  dialog.returnValue = '';
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), { once: true });
    dialog.showModal();
  });
}

/** The button a click landed on, if it is one of `selector` and may be pressed. */
function pressed(click, selector) {
  const button = click.target instanceof Element ? click.target.closest(selector) : null;
  return button && !button.disabled ? button : null;
}

function wireControls() {
  const arm = $('arm');
  arm.addEventListener('click', () => {
    const engine = engineOf();
    if (!engine || arm.getAttribute('aria-busy') === 'true') return;
    const armed = !engine.armed;
    arm.setAttribute('aria-busy', 'true');
    void act($('arm-result'), async () => {
      try {
        const { body } = await post('/api/arm', { armed });
        // Seeker's own answer is shown at once; the next status confirms it.
        if (state.status?.engine) state.status.engine.armed = body.armed === true;
        setText($('arm-result'), '');
      } catch (error) {
        throw new ApiError(`${failureWords(error)} Nothing was changed.`, 0);
      } finally {
        arm.removeAttribute('aria-busy');
        invalidate();
      }
    });
  });

  for (const [id, delta] of [
    ['prev', -1],
    ['next', 1],
  ]) {
    $(id).addEventListener('click', () => {
      void act($('step-result'), async () => {
        const { body } = await post('/api/step', { delta });
        sayDecision($('step-result'), body.decision);
      });
    });
  }

  $('listen').addEventListener('click', listenAlong);
  $('blank').addEventListener('click', () => {
    void act($('step-result'), async () => {
      const { result } = (await post('/api/blank', {})).body;
      if (result.fired) say($('step-result'), 'Blanked', 'good');
      else if (result.reason === 'noop_already_current') say($('step-result'), 'Already blank', 'quiet');
      else if (result.reason === 'unsupported') say($('step-result'), 'Cannot blank this presenter', 'bad');
      else say($('step-result'), OUTCOMES[result.reason]?.told ?? `Not blanked: ${result.reason}`, 'bad');
    });
  });

  const list = $('slides');
  list.addEventListener('click', (click) => {
    const button = pressed(click, 'button.slide');
    if (!button) return;
    void act($('slides-result'), async () => {
      const { body } = await post('/api/goto', { index: Number(button.dataset.index) });
      sayDecision($('slides-result'), body.decision);
    });
  });
  list.addEventListener('pointerenter', (pointer) => {
    if (pointer.pointerType === 'mouse') slides.hover = true;
  });
  list.addEventListener('pointerleave', () => {
    slides.hover = false;
    keepCurrentInView();
  });
  const touched = () => {
    slides.touchedAt = performance.now();
  };
  list.addEventListener('pointerdown', touched);
  list.addEventListener('scroll', touched, { passive: true });

  $('plan-items').addEventListener('click', (click) => {
    const button = pressed(click, 'button.plan-item');
    if (!button) return;
    const title = button.dataset.title ?? '';
    const leaving = engineOf()?.item?.title;
    void act($('plan-result'), async () => {
      const sure = await confirmWith({
        title: `Follow “${title}” now?`,
        body: leaving
          ? `Seeker stops following “${leaving}” and starts listening for this item instead.`
          : 'Seeker starts listening for this item.',
        action: 'Follow this item',
      });
      if (!sure) return;
      await post('/api/item', { id: button.dataset.id });
      say($('plan-result'), `Following “${title}”`, 'good');
    });
  });

  $('stop').addEventListener('click', async () => {
    const sure = await confirmWith({
      title: 'End the service?',
      body: 'Seeker stops listening and stops changing slides. It cannot be started again from this page.',
      action: 'End the service',
      danger: true,
    });
    if (!sure) return;
    try {
      await post('/api/stop', {});
    } catch (error) {
      raise('stop', {
        level: 'critical',
        text: 'The service could not be ended from here',
        detail: failureWords(error),
        at: serverNow(),
      });
    }
    void refreshStatus();
  });

  $('health-more').addEventListener('click', () => {
    health.open = !health.open;
    invalidate();
  });
  $('health-dismiss').addEventListener('click', () => {
    problems.clear();
    invalidate();
  });
  $('health-list').addEventListener('click', (click) => {
    const button = pressed(click, 'button[data-dismiss]');
    if (!button) return;
    settle(button.dataset.dismiss);
    invalidate();
  });

  wireCopilot();
  wireDebug();

  window.addEventListener('resize', invalidate);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void refreshStatus();
  });
}

// ---------------------------------------------------------------------------------------------------------
// The copilot
// ---------------------------------------------------------------------------------------------------------

function wireCopilot() {
  const form = $('copilot-form');
  const input = $('copilot-question');
  const send = $('copilot-send');
  const log = $('copilot-log');
  const clear = $('copilot-clear');
  let waiting = false;
  // The exchange takes room from the timeline above it: clearing it gives the room back.
  clear.addEventListener('click', () => {
    if (waiting) return;
    log.replaceChildren();
    setHidden(log, true);
    setHidden(clear, true);
  });
  form.addEventListener('submit', async (submit) => {
    submit.preventDefault();
    const question = input.value.trim();
    if (question === '' || waiting) return;
    waiting = true;
    send.disabled = true;
    setText(send, 'Asking…');
    form.setAttribute('aria-busy', 'true');
    input.value = '';
    const answer = el('p', { class: 'a', 'data-state': 'waiting', text: 'Waiting for the copilot…' });
    log.append(el('li', {}, el('p', { class: 'q', text: question }), answer));
    while (log.children.length > 20) log.firstElementChild.remove();
    setHidden(log, false);
    setHidden(clear, false);
    log.scrollTop = log.scrollHeight;
    try {
      // A model is thinking: this may take a while.
      const { body } = await post('/api/ask', { question }, 120_000);
      const said = typeof body.answer === 'string' ? body.answer.trim() : '';
      answer.dataset.state = 'answered';
      setText(answer, said === '' ? '(The copilot said nothing.)' : said);
    } catch (error) {
      answer.dataset.state = 'failed';
      setText(answer, error instanceof ApiError ? error.message : 'The copilot did not answer.');
    }
    waiting = false;
    send.disabled = false;
    setText(send, 'Ask');
    form.removeAttribute('aria-busy');
    log.scrollTop = log.scrollHeight;
    // The copilot can change the slide.
    void refreshStatus();
  });
}

// ---------------------------------------------------------------------------------------------------------
// The debug drawer: the raw stream
// ---------------------------------------------------------------------------------------------------------

const debug = {
  open: false,
  paused: false,
  filter: '',
  /** Everything held, oldest first: what the download contains. */
  held: [],
  /** Events not yet drawn. */
  waiting: [],
  types: new Set(),
  redraw: false,
};

/** How many events are kept for the download, and how many of them are in the page at once. */
const HELD_EVENTS = 5000;
const DRAWN_EVENTS = 400;

function debugAdd(event) {
  debug.held.push(event);
  if (debug.held.length > HELD_EVENTS) debug.held.splice(0, debug.held.length - HELD_EVENTS);
  if (!debug.types.has(event.type)) {
    debug.types.add(event.type);
    const select = $('debug-type');
    select.replaceChildren(
      el('option', { value: '', text: 'All types' }),
      ...[...debug.types].sort().map((name) => el('option', { value: name, text: name })),
    );
    select.value = debug.filter;
  }
  if (debug.open && !debug.paused) debug.waiting.push(event);
}

function debugRow(event) {
  const json = el('code', { class: 'json', text: JSON.stringify(event) });
  const row = el(
    'li',
    { class: 'debug-row' },
    el('time', { text: clockTime(event.at, true) }),
    el('span', { class: 'type', text: event.type }),
    json,
  );
  row.addEventListener('click', () => {
    // Open a row to read it in full. Selecting text in an open row does not close it.
    if (row.classList.contains('open') && String(window.getSelection()) !== '') return;
    const open = row.classList.toggle('open');
    setText(json, open ? JSON.stringify(event, null, 2) : JSON.stringify(event));
  });
  return row;
}

function renderDebug() {
  if (!debug.open) return;
  const list = $('debug-rows');
  const wanted = (event) => debug.filter === '' || event.type === debug.filter;
  const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
  if (debug.redraw) {
    debug.redraw = false;
    debug.waiting = [];
    list.replaceChildren(...debug.held.filter(wanted).slice(-DRAWN_EVENTS).map(debugRow));
    list.scrollTop = list.scrollHeight;
  } else if (debug.waiting.length > 0) {
    const fresh = debug.waiting.filter(wanted).slice(-DRAWN_EVENTS);
    debug.waiting = [];
    list.append(...fresh.map(debugRow));
    while (list.children.length > DRAWN_EVENTS) list.firstElementChild.remove();
    if (atBottom) list.scrollTop = list.scrollHeight;
  }
  const held = `${debug.held.length.toLocaleString('en')} held`;
  const shown = debug.paused ? 'paused: new events are kept but not shown' : `at most ${DRAWN_EVENTS} shown`;
  setText($('debug-count'), `${held} · ${shown}`);
}

function wireDebug() {
  const drawer = $('debug');
  const toggle = $('debug-toggle');
  const open = (wanted) => {
    debug.open = wanted;
    debug.redraw = wanted;
    setHidden(drawer, !wanted);
    setAttr(toggle, 'aria-expanded', String(wanted));
    document.body.classList.toggle('debug-open', wanted);
    if (!wanted) $('debug-rows').replaceChildren();
    invalidate();
  };
  toggle.addEventListener('click', () => open(!debug.open));
  $('debug-close').addEventListener('click', () => {
    open(false);
    toggle.focus();
  });
  $('debug-type').addEventListener('change', (change) => {
    debug.filter = change.target.value;
    debug.redraw = true;
    invalidate();
  });
  $('debug-pause').addEventListener('click', () => {
    // What came in before is drawn now, so that nothing is added once it says it is paused.
    renderDebug();
    debug.paused = !debug.paused;
    setAttr($('debug-pause'), 'aria-pressed', String(debug.paused));
    setText($('debug-pause'), debug.paused ? 'Resume' : 'Pause');
    // On resuming, what arrived meanwhile is drawn from what is held.
    if (!debug.paused) debug.redraw = true;
    invalidate();
  });
  $('debug-wire').addEventListener('change', (change) => {
    // Wire frames are only sent to a stream that asked for them, so the stream is opened again.
    stream.wire = change.target.checked;
    connect();
  });
  $('debug-download').addEventListener('click', () => {
    const lines = debug.held.map((event) => `${JSON.stringify(event)}\n`);
    const url = URL.createObjectURL(new Blob(lines, { type: 'application/x-ndjson' }));
    const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
    const link = el('a', { href: url, download: `seeker-events-${stamp}.jsonl` });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  });
}

// ---------------------------------------------------------------------------------------------------------
// Going
// ---------------------------------------------------------------------------------------------------------

/** Things that change with time alone: the clock, a guess gone stale, a problem that has had its time. */
function tick() {
  dropOldGuesses();
  // A stream that is open but silent while Seeker is following has died without saying so (a tablet that
  // slept, a network that changed): the meter alone sends an event every second.
  const quietFor = performance.now() - stream.messageAt;
  if (stream.open && state.statusOk && engineOf()?.state === 'following' && quietFor > 20_000) connect();
  invalidate();
}

wireControls();
render();
void refreshStatus();
connect();
setInterval(() => void refreshStatus(), 1000);
setInterval(tick, 500);
