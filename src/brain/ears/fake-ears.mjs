/**
 * Stands in for the listener's process in tests: speaks its format, hears nothing. What it was told goes back out on
 * `heard` lines' text, so that a test can look at it. `--fail`: ends before it is ready. `--die`: ends at the first sound.
 * `--slips`: says that the order of a song is probably wrong. A song with `lookBack` was sung before; the answer is used
 * for the first one and not for the others.
 */
const say = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
if (process.argv.includes('--fail')) {
  process.stderr.write('Loading\nthe listening model is not on this computer\n');
  process.exit(1);
}
say({ type: 'ready', device: 'test', loadMs: 1 });
let rest = Buffer.alloc(0);
let song = 0;
let told = [];
let samples = 0;
process.stdin.on('data', (data) => {
  rest = Buffer.concat([rest, data]);
  while (rest.length >= 5 && rest.length >= 5 + rest.readUInt32LE(1)) {
    const kind = rest.toString('latin1', 0, 1);
    const body = rest.subarray(5, 5 + rest.readUInt32LE(1));
    rest = rest.subarray(5 + body.length);
    if (kind === 'J') {
      const order = JSON.parse(body.toString());
      told.push(order);
      if (order.type === 'start') {
        song = order.song;
        samples = 0;
        say({ type: 'started', song });
      }
      if (order.type === 'service') {
        song = null;
        samples = 0;
        say({ type: 'started', song });
        for (const each of order.songs.filter(({ lookBack }) => lookBack))
          say({ type: 'past', song: each.song, slides: ['words'], sheet: [1, each.song], days: [] });
      }
      if (order.type === 'expect')
        say({
          type: 'expects',
          song: order.song,
          became: order.song === 0 ? 'used' : 'late',
          what: order.song === 0 ? ['slide 2 again after slide 3', 'no slide 1 at the beginning'] : [],
        });
      if (process.argv.includes('--slips') && (order.type === 'start' || order.type === 'service'))
        say({
          type: 'slips',
          title: 'Grace',
          what: [
            'slides 5 and 6 came the other way round',
            'slide 2 was sung before slide 3 and is missing there',
          ],
        });
      continue;
    }
    if (process.argv.includes('--die')) process.exit(3);
    samples += (body.length - 8) / 2;
    if (samples % 16_000 !== 0) continue;
    const at = body.readDoubleLE(0) + 100;
    if (song === null) {
      say({
        ...{ type: 'service', at, took: 300, behind: 0, heard: 'amazing', spoken: JSON.stringify(told) },
        ...{ song: 0, slide: 0, word: 1, sure: 0.9, inSong: false, measure: null },
        due: [{ at: at + 100, song: 1, slide: 2, why: 'opening' }],
        parts: [{ at, part: 'sermon' }],
      });
      told = [];
      continue;
    }
    const due = [
      { at: at + 250, slide: 1, why: 'measures', after: null },
      { at: at + 700, slide: null, why: 'break', after: 1 },
    ];
    say({
      ...{ type: 'step', song, at, took: 950, behind: 0, heard: JSON.stringify(told), slide: 0, word: 3 },
      ...{ sure: 0.9, off: 0, inSong: true, measure: 2400, due },
    });
    told = [];
  }
});
