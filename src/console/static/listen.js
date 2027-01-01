/** Listening along: the sound Seeker hears, played on this device. For every page that has the button. */

const SOUND_RATE = 16_000;
/** Sound kept ready, seconds, so that an uneven network is not heard; and the most, before it is thrown away. */
const SOUND_READY = 0.3;
const SOUND_MOST = 0.8;
/** Seeker passes sound on in pieces of this many seconds, each once it is over. */
const SOUND_PIECE = 0.1;

const listening = { on: false, stop: null };

function listenWords(note) {
  const button = document.getElementById('listen');
  button.setAttribute('aria-pressed', String(listening.on));
  // A page where these words could be taken for another thing has its own.
  const { on = 'Listening', off = 'Listen' } = button.dataset;
  button.textContent = listening.on ? on : off;
  document.getElementById('listen-note').textContent = note;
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

/** Begin, or stop. */
export function listenAlong() {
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
