/**
 * Stands in for the script guide's process in tests: speaks its format, follows nothing. The script's title says what it
 * was told. A script called `bad` cannot be read; the order `place` of word 1 ends the process.
 */
const say = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const words = ['One', 'two', 'three'].map((t, i) => ({ i, t, cue: i === 0 ? 0 : null, clock: false }));
let slides = [];
let title = '';
let at = -1;
let paused = false;
const script = () => ({
  type: 'script',
  title,
  blocks: [{ kind: 'text', words }],
  marks: [{ first: 0, last: 0, text: 'One', reading: null, slides: slides.map((_, k) => k) }],
});
const state = (spoken) => ({
  ...{ type: 'guide', at, mark: at < 0 ? -1 : 0, said: at < 0 ? [] : [at], sure: 1, firm: at, guess: null },
  ...{
    guessSure: 0,
    without: 0,
    offS: 0,
    reading: null,
    heard: spoken,
    quiet: false,
    paused,
    spoken,
    behind: 0,
  },
});
say({ type: 'ready', device: 'test', loadMs: 1 });
let rest = Buffer.alloc(0);
process.stdin.on('data', (data) => {
  rest = Buffer.concat([rest, data]);
  while (rest.length >= 5 && rest.length >= 5 + rest.readUInt32LE(1)) {
    const kind = rest.toString('latin1', 0, 1);
    const body = rest.subarray(5, 5 + rest.readUInt32LE(1));
    rest = rest.subarray(5 + body.length);
    if (kind !== 'J') continue;
    const order = JSON.parse(body.toString());
    if (order.type === 'script') {
      const name = order.path ?? order.name;
      if (name.includes('bad')) {
        say({ type: 'error', message: 'ValueError: only PDF and text files can be read' });
        continue;
      }
      title = name;
      say(script());
    } else if (order.type === 'slides') {
      slides = order.words;
      say(script());
    } else if (order.type === 'shorthand') {
      title = `${title} + ${order.guide.map(({ short }) => short).join()}`;
      say(script());
    } else if (order.type === 'place') {
      at = order.word;
      if (at === 1) process.exit(3);
    } else if (order.type === 'pause') paused = order.on;
    else if (order.type === 'heard') at = 2;
    say(state(order.type === 'heard' ? order.words.map(([, word]) => word).join(' ') : ''));
  }
});
