# Golden and tuning sets from service videos

Videos of worship services in; for every song, its sound, its slides, when the operator showed them, and when
their words were sung. `seeker golden` then measures the operators and Seeker by the same rules.

Only songs for now. Sermons are recognised and left out.

> **What has and has not been checked.** The whole path has been run on a made-up service, with a synthetic singer and
> a generated band, where the truth is known (`seeker-golden selftest`), and on **one real service**, a 69-minute video in
> 360p. There it found the five songs by itself, and in 161 of the 167 times a slide was up for a second or more, it
> heard the start of that slide's words from 4 seconds before it came up to a second after it went. That says the right
> words are found in about the right place. It does **not** say how exact the timing is, which only marks made by ear
> can: see [the first service](#the-first-service). The settings were made on that same service, so expect other services to do less well.

## Install

Needs Python 3.11 or newer, ffmpeg, and Seeker's own `pnpm install`.

```bash
cd golden && uv venv && uv pip install -e . && cd ..
```

The models are fetched on first use into `~/.cache/seeker-golden` and checked against known checksums: about 6.3 GB on
a Mac with Apple silicon, 5.4 GB elsewhere. Extraction is done on this computer: there is no service to pay and no key.

It is made for a Mac with Apple silicon and 16 GB of memory or more. Elsewhere it runs on the processor, much slower,
and the voices are taken out of the mix by an older and less good model.

## The first service

Do one service and mark a few songs by hand before doing many.

1. Extract it. `--set` says which set the service belongs to, and it stays there.

   ```bash
   golden/.venv/bin/seeker-golden ingest "videos/2026-11-02.mp4" --set tuning
   ```

2. Look at `golden-data/2026-11-02/songs.yaml`: the stretches with words on screen, which were taken for songs, and
   where each begins and ends. Correct it and run the same command again; steps already done are kept. Two songs
   with less than 12 seconds without words between them come out as one, and need splitting here; a song whose
   instrumental is longer, with none of its earlier slides after it, comes out as two.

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

One bad file does not stop the others. The only cost is computer time; `service.json` records where it went. A
69-minute service with 26 minutes of songs took 17 minutes on a Mac with an M4: 10 to take out the voices, 4 to read the
lower third, 3 to hear and time the words. It is a few GB of memory there; the selftest needed 14 GB on the processor alone.


Give a video in 720p if there is a choice: larger pictures take longer to decode and read no better.

`seeker golden list` names the songs that something is wrong with (`doubtful`). They are left out of every
measurement until somebody looks and writes `review.json` beside the song: `{"verdict": "accepted"}` or
`{"verdict": "rejected", "note": "why"}`. When the doubt is only that lines are uncertain, answer for those lines
alone, by ear:

```bash
node bin/seeker.mjs golden review amazing
```

The page plays each such line and shows the machine's time only after you have tapped yours. Then say that it is right,
move it, or say that it is not sung or is another slide; a line that was missed can be added. Once all are settled the
song counts, as `partly_checked`: nobody has looked at its other lines. It also says when the same song is in both sets.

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

`--config FILE` takes the `engine:` settings, the follower and the timekeeper (and, for `live`, the brain) from a
Seeker configuration.
`--json` gives every passage, loss and wrong slide of every song.

### Comparing

```bash
node bin/seeker.mjs golden compare --ears perfect --follower tracker --timekeeper at-slide-end --arrangement
```

runs every combination of the ears, followers and timekeepers named (several with commas between them) over the same
songs and prints one line for each. It saves nothing and never listens to a model: ears are `perfect` or the name of
an earlier run. It takes the tuning set; the golden one has to be named with `--set golden`.

Things go wrong in real services, and `--case` puts them in, by name:

| Case             | What happens                                                                      | How often, roughly |
| ---------------- | --------------------------------------------------------------------------------- | ------------------ |
| `clean`          | Nothing. What counts most, and the default.                                       | 9 songs in 10      |
| `lyrics`         | 3% of the words on the slides are not quite what is sung.                         | most of the rest   |
| `order`          | A section of the planned order is skipped, repeated or swapped (`--arrangement`). | 1 in 30            |
| `missing`        | A whole stanza is sung that is on no slide and in no order.                       | 1 in 50            |
| `opening-prayer` | Half a minute of speech before the first line, with some of the song's words.     | common             |
| `closing-prayer` | The same after the last line.                                                     | common             |
| `encouragement`  | Words called out between and over lines, or the coming line said ahead.           | common             |

There is no right slide during a missing stanza or during speech, so those are not counted as late. A table of their own
says how often the slide changed, how often to a wrong one, and how soon the right one was up when the singing went on.

The hearing can be damaged too, alone or on top of a case: `--drop`, `--garble` and `--extra` in percent of the words,
`--delay` and `--jitter` in milliseconds. So can what the cases do: `--lyric-mistakes` and `--encouragement` in percent,
`--plan-mistakes` and `--missing-sections` in number, `--opening-prayer` and `--closing-prayer` in seconds. Mistakes
fall the same way every time; `--seeds N` (default 4) says how many different ways each song is tried.

```bash
node bin/seeker.mjs golden compare --case clean,encouragement --drop 10 --garble 10 --arrangement
```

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
   dropped, and the service cut where nothing was up for 12 seconds, unless earlier slides come back.
3. **The singing** ([`sound.py`](seeker_golden/sound.py), [`hear.py`](seeker_golden/hear.py)). The voices are taken out
   of the mix (Mel-Band RoFormer). One model writes down the words it hears (Qwen3-ASR 1.7B), another says how
   likely each letter is every 20 ms (wav2vec 2.0).
4. **Slides misread** ([`mend.py`](seeker_golden/mend.py)). Lost spaces and words that are no words are put right from
   what was heard. Real words stay as they were shown, whatever was sung.
5. **Which slide, and when** ([`align.py`](seeker_golden/align.py)). A search finds the walk over the song's slides that
   explains the words heard best; the letters then give each word its time. Any slide may follow any other, and
   there is a way to be on none. A few words that are also on some slide are not taken for it. It is never told
   what the operator showed when. The operator's mistakes therefore stay mistakes and do not become the truth.

### What is on disk

```
golden-data/<service>/service.json        the set it is in, the songs, where the time went
golden-data/<service>/songs.yaml          yours to correct
golden-data/<service>/lower-third.json    everything read, with times
golden-data/<service>/<song>/song.json    slides, `operator` and `sung`, on the clip's clock in milliseconds
golden-data/<service>/<song>/audio.wav    the song as Seeker hears it, 16 kHz mono; vocals.wav, the voices alone
golden-data/<service>/<song>/heard.json   what the words model wrote down, piece by piece
golden-data/<service>/<song>/marks.json   made by `seeker golden mark`
golden-data/<service>/<song>/checks.json  made by `seeker golden review`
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
- **English only.** The letters model knows no other language, and the words model is told to expect English. Chinese
  lower thirds can be read, but singing in Chinese is not timed.
- **Two slides with the same words are one here**, also when a word is repeated more often on one of them.
- **Lyrics quoted in a prayer** can be taken for singing.
- **Model licences.** Qwen3-ASR and wav2vec 2.0 are Apache 2.0, Mel-Band RoFormer is MIT. The separation model used where
  there is no Apple silicon comes from the Ultimate Vocal Remover project. Check their terms before using them for
  anything but this.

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
