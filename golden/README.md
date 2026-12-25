# Golden and tuning sets from service videos

Videos of worship services in; for every song, its sound, its slides, when the operator showed them, and when
their words were sung. `seeker golden` then measures the operators and Seeker by the same rules.

Only songs for now. Sermons are recognised and left out.

> **What has and has not been checked.** The whole path has been run on a made-up service, with a synthetic
> singer and a generated band, where the truth is known (`seeker-golden selftest`). It has **not** been run on a real
> service or on real singing. How well real singing is timed is for the [first service](#the-first-service) to
> show, before anything is run in bulk.

## Install

Needs Python 3.11 or newer, ffmpeg, and Seeker's own `pnpm install`.

```bash
cd golden && uv venv && uv pip install -e . && cd ..
```

The models (about 390 MB) are fetched on first use into `~/.cache/seeker-golden` and checked against known checksums.
Nothing else leaves the computer: there is no service to pay and no key.

## The first service

Do one service and mark a few songs by hand before doing many.

1. Extract it. `--set` says which set the service belongs to, and it stays there.

   ```bash
   golden/.venv/bin/seeker-golden ingest "videos/2026-11-02.mp4" --set tuning
   ```

2. Look at `golden-data/2026-11-02/songs.yaml`: the stretches with words on screen, which were taken for songs, and
   where each begins and ends. Correct it and run the same command again; steps already done are kept. Two songs
   with no gap between them come out as one, and need splitting here.

3. See what can be trusted, and mark three or four songs, different in tempo and band:

   ```bash
   node bin/seeker.mjs golden list
   ```

   ```bash
   node bin/seeker.mjs golden mark amazing
   ```

   The page plays the song; press Space as each slide's first word is sung, then nudge the marks. It does not show
   the machine's timing or the operator's, so the marks are independent of both. Mark what is sung, repeats
   included, and `N` for words that are on no slide.

4. Compare:

   ```bash
   node bin/seeker.mjs golden check
   ```

   The rules turn on half a second. If nine in ten are within a quarter of a second, the machine's timing can carry
   them. If it is steadily early or late, or passages are missing, say so before running in bulk: that is worth
   fixing in one place. A song marked by hand is measured by its marks from then on.

## In bulk

```bash
golden/.venv/bin/seeker-golden ingest videos/tuning/*.mp4 --set tuning
```

One bad file does not stop the others. The only cost is computer time. On 4 ordinary processor cores
and no graphics card, taking out the voices took 0.4 of a song's length and timing the words 0.15; reading the lower third
depends on how busy the picture is. For a 75-minute service with half an hour of songs, expect something like half an
hour to 40 minutes, a few GB of memory and 120 MB on disk. That is an estimate from a four-minute video; `service.json` records where the
time really went.

Give a video in 720p if there is a choice: larger pictures take longer to decode and read no better.

`seeker golden list` names the songs that something is wrong with (`doubtful`). They are left out of every
measurement until somebody looks and writes `review.json` beside the song: `{"verdict": "accepted"}` or
`{"verdict": "rejected", "note": "why"}`. It also says when the same song is in both sets.

Keep the golden set for measuring. Try changes on the tuning set.

## Measuring

```bash
node bin/seeker.mjs golden score --set golden
```

measures the operators. To put Seeker beside them, have it follow the songs first:

| Ears                         | What it is                                                                                                    | Cost                      |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------- |
| `--ears perfect`             | Seeker is given the sung words, each 0.4 s after it ends. How good the tracker is when hearing is no problem. | nothing; a moment         |
| `--ears live --budget 5`     | The configured model listens, in real time. No song is started that would pass the budget, in dollars.        | $0.09 a minute; real time |
| `--ears NAME --name ANOTHER` | What run NAME's model heard, heard again. For trying tracker and engine settings on the same hearing.         | nothing; a moment         |

```bash
node bin/seeker.mjs golden replay --set tuning --ears perfect
```

```bash
node bin/seeker.mjs golden score --set tuning perfect
```

`--config FILE` takes the `engine:` settings (and, for `live`, the brain) from a Seeker configuration.
`--json` gives every passage, loss and wrong slide of every song.

### The rules

In [`src/golden/measure.ts`](../src/golden/measure.ts), with the first word of a passage sung at S:

- **On time**: its slide is up by S + 0.5 s ("the mark"). _Half a second ahead_ is up by S - 0.5 s. A passage that
  needs no change, because its slide is already up, is not counted.
- **Wrong slide**: one that was up while words were sung and was not right at any time while it was up. The slide
  before staying too long is late, not wrong; the next one coming too soon is counted as time, not as wrong.
  Slides passed through in under half a second are not counted.
- **Recovery**: from a missed mark to the moment the screen is right again, for whatever is being sung by then.
- **Never recovered**: not right again before the last word of the song. Counted in two rows: when words that are
  on no slide came just before or during the loss, and when they did not.
- Between a passage's last word starting and the next mark, nothing is held against the screen.

Seeker starts each replay on the first slide, as when somebody opens the song, and gets no credit for it.

## How it works

1. **The lower third** ([`lowerthird.py`](seeker_golden/lowerthird.py)). Finds where the words are, then looks at
   that part ten times a second. The letters are compared with the last ones read, and text is only read when
   they change, plus now and then to be sure. When the words turn out different, the change is dated by going back
   through the pictures.
2. **Songs** ([`deck.py`](seeker_golden/deck.py)). Readings of the same slide are put together, logos and credits
   dropped, and the service cut where nothing was up for 25 seconds, unless earlier slides come back.
3. **The singing** ([`align.py`](seeker_golden/align.py)). The voices are taken out of the mix, a model hears letters
   every 20 ms, and a search finds the walk over the song's slides that explains them best. Any slide may follow
   any other, and there is a way to be on none. It is never told what the operator showed when. The operator's
   mistakes therefore stay mistakes and do not become the truth.

### What is on disk

```
golden-data/<service>/service.json        the set it is in, the songs, where the time went
golden-data/<service>/songs.yaml          yours to correct
golden-data/<service>/lower-third.json    everything read, with times
golden-data/<service>/<song>/song.json    slides, `operator` and `sung`, on the clip's clock in milliseconds
golden-data/<service>/<song>/audio.wav    the song as Seeker hears it, 16 kHz mono; vocals.wav, the voices alone
golden-data/<service>/<song>/marks.json   made by `seeker golden mark`
golden-data/<service>/<song>/review.json  yours: accepted or rejected
golden-data/runs/<name>/...               a journal for every song Seeker followed
```

`golden-data/` is ignored by git. It holds other people's recordings and lyrics; keep it out of the repository.

## What to keep in mind

- **Lower thirds are not the slides in the room.** Everything here is measured on the lower third: when _it_ changed,
  and how _it_ breaks lines. If the room's slides change at other moments or are cut differently, the operator's
  numbers describe the stream and not the room. One service run disarmed beside the operator settles it: its
  journal has the room's own changes to compare with that service's `operator` track.
- **The deck is what was shown.** A slide the operator never put up is not known here, so words on it count as
  words on no slide.
- **Section names are guessed**, from which slides always follow one another; the video does not say "Chorus". Seeker is
  not given the planned order either. `--arrangement` gives it the order that was really sung, which is better than
  any plan. A real service lies between the two.
- **The sound is the stream's mix**, which is cleaner than a microphone in the room may be.
- **Letters are read by machine.** Now and then a lone "I" is dropped or a letter added.
- **Languages.** The acoustic model covers many languages, and Chinese and English lower thirds can be read, but
  only English has been tried. When two languages are on screen at once, both are taken as words to be sung.
- **Model licences.** The letters model (Omnilingual ASR) is Apache 2.0. The separation model comes from the
  Ultimate Vocal Remover project. Check their terms before using them for anything but this.

## Development

```bash
cd golden && uv pip install -e '.[dev,selftest]' && .venv/bin/ruff check . && .venv/bin/pytest
```

`.venv/bin/seeker-golden selftest` makes a four-minute service with every kind of operator mistake in it, takes it
through all of the above and compares the result with the truth. It needs `espeak-ng` and takes about five minutes.

The tests need `ffmpeg`. They take a half-minute video through all of `ingest`, reading its words for real, with
stand-ins for the models that hear (`tests/service.py`).

On GitHub, `ci.yml` runs them for every push. `golden-pipeline.yml` runs the selftest with the real models when a
part of the pipeline changes, then replays and scores the result with `seeker golden` and checks that the
operator's planted mistakes are what the measures say. To do the same here:

```bash
golden/.venv/bin/seeker-golden selftest --keep /tmp/selftest
SEEKER_GOLDEN_SELFTEST=/tmp/selftest pnpm vitest run test/golden.e2e.test.ts
```
