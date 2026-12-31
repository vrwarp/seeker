# Listening on this computer

`brain: { kind: ears }` follows songs without a key, without cost, and without sending any sound anywhere. It is a small
Python program that Seeker starts and talks to; the model it runs needs the graphics chip of a Mac with Apple silicon.

## Install

You need [uv](https://docs.astral.sh/uv/), which fetches Python 3.12 if it is not there. About 750 MB, and 2.3 GB for the model
([w2v-bert-2.0-music-lyrics-ctc](https://huggingface.co/mrfakename/w2v-bert-2.0-music-lyrics-ctc), MIT licence), which
goes to `~/.cache/seeker-ears`:

```bash
cd ears && uv venv --python 3.12 && uv pip install -e ".[model]" && .venv/bin/seeker-ears --download && cd ..
```

Then in `seeker.config.yaml`:

```yaml
brain:
  kind: ears
```

`node bin/seeker.mjs doctor` says whether the model loads and on what.

## The whole service

To follow [the whole service](../README.md#the-whole-service) and not only its songs, the listener also has to know what is
being said. Install it with one more part, about 200 MB with its model:

```bash
cd ears && uv venv --allow-existing --python 3.12 && uv pip install -e ".[model,service]" && .venv/bin/seeker-ears --download --service && cd ..
```

```yaml
brain:
  kind: ears
  wholeService: true
  # Only if your church has communion on the first Sunday of the month and the running order does not say so.
  communionOnFirstSundays: true
```

The words are made out by [Parakeet TDT-CTC 110M](https://huggingface.co/nvidia/parakeet-tdt_ctc-110m) by NVIDIA and Suno.ai, licensed
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), in the version that
[sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) (Apache 2.0) converted to eight bits. The download is checked against a
known fingerprint.

[`words.py`](seeker_ears/words.py) turns speech into words, [`parts.py`](seeker_ears/parts.py) tells from them and from the
songs which part of the service it is, [`leaving.py`](seeker_ears/leaving.py) hears when the band leaves the sheet, and
[`service.py`](seeker_ears/service.py) decides what is on the screen. On a
MacBook Air (M4) both models and all the rest take about a third of a second for each second of sound.

### The second ear

The quick model garbles many words, and one sentence tells where the announcements end and the sermon begins. With
`secondEar: true` under `brain`, a better model ([Qwen3-ASR 0.6B](https://huggingface.co/Qwen/Qwen3-ASR-0.6B-hf), Apache 2.0)
listens as well, from a minute after the announcements have begun until the sermon does. Whichever hears it first counts. It is
off unless you turn it on, and it has to be fetched once (1.6 GB):

```bash
ears/.venv/bin/seeker-ears --download --service --second-ear
```

It gets the sound in pieces of 5 to 10 seconds, cut where it is quietest ([`second_ear.py`](seeker_ears/second_ear.py)). It
takes about 1.6 GB of memory all the time, and the graphics chip only in those minutes: about a second for each piece on a
MacBook Air (M4) that was busy with other work too, so the listener is up to two seconds behind now and then, while nobody sings. On twelve recorded
services with nothing cut out, and with something following the slides of the announcements, the sermon was noticed within 20
seconds on nine with the quick model alone and on all twelve with both. These recordings were also used to tune it.

### The watcher

With `wholeService: true`, a second look is taken at the slide that is up ([`watcher.py`](seeker_ears/watcher.py)). It is on
unless you turn it off with `watcher: false` under `brain`. Two small learned models (175 KB, numpy only) weigh some fifty
weak signs together: how well each slide fits the letters and the spoken words, whether the chords are those of an earlier
Sunday, what usually follows, and what the follower itself believes.

- **While people sing**, a slide that is clearly likelier than the one shown goes up instead (70% sure). It comes down again when
  the signs turn against it.
- **In a pause**, a slide that is probably wrong comes off until somebody sings again. The first slide of a song never does.
  With no words to go by, the way of the band through the song counts too ([`path.py`](seeker_ears/path.py)): from where it was
  a second ago, by the song's earlier recordings and by what was played of it today, it is most likely a second further on.
- **It corrects only the screen.** What follows the song is not told, so its mistakes end at the latest with the next slide.
- **It keeps off** while something other than a song is up, and after a person changed the slide, until Seeker itself goes on.

Played through the sound of 62 recorded services, with it and without it (seconds a service that a really wrong slide is on
the screen; seconds the screen is empty although people sing):

| Services                  | Wrong without | Wrong with | Empty without | Empty with |
| ------------------------- | ------------: | ---------: | ------------: | ---------: |
| 12 it was built on        |          38.3 |       35.3 |          12.3 |       14.1 |
| 13 for checking           |          46.6 |       44.0 |          10.2 |       12.0 |
| 27 of 2024                |          49.3 |       44.0 |          11.9 |       14.5 |
| 10 never looked at before |          73.0 |       65.0 |          11.3 |       14.4 |

It is uneven: some services gain a lot, many nothing, a few lose a little. There are more wrong slides than before, but they are
up for a shorter time. Much of the empty time is in pauses, where the slide just sung comes off. It has not been tried in a
real service.

## How it works

Once a second it takes the last ten seconds of sound and goes through these steps. Each is one file and knows nothing of
those after it.

| Step       | File                                         | What it does                                                                                                                                                                                                                                                                                                                                  |
| ---------- | -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Listener   | [`listener.py`](seeker_ears/listener.py)     | How well does each 20 ms fit each letter? It guesses no words.                                                                                                                                                                                                                                                                                |
| Follower   | [`follower.py`](seeker_ears/follower.py)     | Where in the lyrics are we? A belief over every letter of every slide, in the planned order, with room for leaving the plan, more of it at the end of a section, and for not being in the song at all. It remembers how far the song got.                                                                                                     |
| Tempo      | [`tempo.py`](seeker_ears/tempo.py)           | How long is a measure now?                                                                                                                                                                                                                                                                                                                    |
| Earlier    | [`earlier.py`](seeker_ears/earlier.py)       | The same song on another day: when did the next slide begin after a moment that sounded like this one?                                                                                                                                                                                                                                        |
| Timekeeper | [`timekeeper.py`](seeker_ears/timekeeper.py) | When will the next slide's first word be sung? It should be up 0.9 s before.                                                                                                                                                                                                                                                                  |
| Checks     | [`checks.py`](seeker_ears/checks.py)         | A move nobody planned waits for nine letters in a row of that slide, or until it is plainly heard for two steps. Nothing moves while the song's words have not been heard for half a minute, unless the follower is very sure of the slide. While somebody prays or talks the words come off, and nothing moves until the song is sung again. |

`session.py` puts them together and `serve.py` is the conversation with Seeker.

## It remembers songs

What the listener hears of a song is kept in `songs/` in Seeker's data folder, about 250 KB a song: what the band played
as chord colours, the plan of the day, what was on the screen, and when each slide began and ended, which [`afterwards.py`](seeker_ears/afterwards.py) works out once the song is over.
**No sound is kept, but the words of the slides are**, so do not publish the folder. The next time a song with the same words
is opened, its three newest recordings tell when each slide is due, also in another key, and also for a slide that has
not been sung yet that day. A recording is believed only when its sound
is plainly the same and what it said of the last slides came true: with another song's music under the same words, Seeker did as
well as with no recording. `remember: false` under `brain`
turns it off.

A song that comes without an arrangement is followed in the order of the last time it was sung, not in that of the deck
([`last_time.py`](seeker_ears/last_time.py)). An arrangement always goes first, and is still the best: check the running order for songs that have none.
A deck that has a section again after another one, as ordo hands over a song with an arrangement, is such a plan itself.

Some slips in an arrangement or a deck come back every time: two slides the wrong way round, or one that is missing. When most of
the last times agree on it and none speaks against it, the log says so when the song or the service begins ([`slips.py`](seeker_ears/slips.py)).
Nothing is changed: the slides are followed as they came until a person corrects them.

### A look back before the service

Off unless you turn it on, and never used in a real service yet. Bands have habits that are on no sheet: a last chorus once more, a
verse left out. With

```yaml
brain:
  kind: ears
  wholeService: true
  lookBack:
    keyEnv: ANTHROPIC_API_KEY # or keyFile: a file with the key
    maxUsd: 0.25 # for one service; a song costs about a quarter of a cent
```

Claude Haiku 5.5 is asked about each planned song that was sung before, one after another, when the service is started: how was it
planned, sung and shown on up to four earlier Sundays, and in which order is it to be expected today?
**This sends the beginning of each slide of the song, today's order, and those of the earlier Sundays to Anthropic**, without the
title or a date. Seeker then listens for the song in the order of the answer ([`look_back.py`](seeker_ears/look_back.py)):

- The slides and their order in the presenter stay as they are, and so does what is written down for the check after the service.
- The answer is used only when it names slides there are, leaves none out without saying so, and is at most a third different from the
  sheet. Without an answer, or when it comes after the song has begun, the sheet counts.
- A song whose order is written in the plan file is left alone, and so is one that came without an order.
- The log says what is expected, such as `expects slide 4 again after slide 6, as on earlier Sundays`. The answer is kept in
  `song-orders/` in the data folder, so a restart does not ask again.

Measured on recordings of 36 services, in all but two of which it changed the order of a song. A slide was really wrong for 48.0
instead of 50.4 seconds a service in one half of them and for 45.8 instead of 49.2 in the other, and the right slide was up a little
more often (90.3 and 90.7% instead of 90.0 and 90.4%). For this it had only the coming order and the orders sung before, which is
all there is in a library learned from videos. With the earlier plans, the pauses and what was on the screen, which are kept from now
on, it was about the same. These recordings had been used for tests before. In 3 of 16 other services it changed an order, which made
no difference.

### Where it is kept

The folder is only on the computer that Seeker runs on. To use another one, copy it there while Seeker is not running, and keep a
copy somewhere private in case it is lost:

```bash
rsync -a --ignore-existing .seeker/songs/ OTHER-MAC:claude/seeker/.seeker/songs/
```

Which recordings are the newest is told by their file names, so keep the names. To forget a recording, delete its file.

Without such a recording, a small learned model (`learned.py`, 80 KB, numpy only) weighs every hint: the last words, the pace, whole
measures, how long slides take in this song, and where the music sounds as it did earlier in the song. Below 40% sure it does not
move a slide by itself.

A slide begins when a letter of its first word is heard, not when the follower expects it: in a rest the follower is on the next
slide already, and every rest would look short. Nothing is timed from a slide of one or two words heard out of its planned place,
because so few words are easily heard inside another slide.

A slide that is up 0.6 to 1.2 s before its first word is right. From 0.1 to 0.6 s is good but tight, more than 1.2 s is early, and
less than 0.1 s is late.

When the band repeats a section that the plan has only once, near the start, what follows sounds like what came after it the first
time. If it is also what the plan has after the furthest place reached, Seeker takes it for that later one, and goes on from there.
A place counts as reached once the follower was sure of it for three seconds; a glance at a slide that sounds alike does not count.
When a person changes the slide, the song is where they put it.

**When the band leaves the plan**, a slide that is plainly being sung comes up, whatever the plan, a marked break or the nine letters
say. Plainly means: the follower is 80% sure of it for two seconds in a row, from its second word on and not only in its last two,
five of its letters in a row were heard, and nobody seems to be talking. The slide that was just left is heard on for a moment, so it
counts only when it was begun again or when at least four of its words are still to come. A band that leaves the plan mostly does so at the end of
a section. Where Seeker knows the sections, it expects the plan to hold there 85 times in 100, inside a section 98 times, and it
expects the same section again or another one's start sooner than any other slide.

A library can be started from services that were already taken from their videos
([golden](../golden/README.md)), at about a minute a song:

```bash
ears/.venv/bin/seeker-ears --library .seeker/songs --learn golden-data/*/*/
```

## After the service: was it sung as planned?

```bash
pnpm seeker check
```

lists where the songs last heard were not sung as planned: a section sung more or fewer times, slides in another order, a slide
left out, a part sung again. It changes no plan and no deck.

```text
Amazing Grace (Nov 8, 2026)
  - Bridge: sung twice where the plan has it 4 times.
    The same on Oct 25, 2026 and Nov 8, 2026. Suggested: plan it twice.
  - Verse 1, time 2 of 2: a slide left out: "i once was lost but…".
    Seen once. No change suggested.
```

A difference seen once may be what the band did that day. A change is suggested only when the same difference was there on at least
two days, and on more than half of the days with a plan. Each recording is kept with the plan of its day for this. Songs kept by an
older Seeker, or learned from videos, have none and are passed over. With `remember: false` nothing new is kept.

**Its list has to be read with care.** On 33 songs of eight services, against what was sung by the answer key:

|                                  | Real | False | Missed |
| -------------------------------- | ---: | ----: | -----: |
| 22 songs with sections           |   23 |     8 |     11 |
| 11 songs without sections        |    7 |     9 |      5 |
| Suggested, of 7 songs sung again |    2 |     0 |      0 |

Two suggestions are too few to say how often one is wrong. The settings were made while looking at these songs. It is weakest where
a slide is sung again and again, or has the words of another one in it. Two slides with nearly the same words count as the same,
one slide heard in the place of one other counts as misheard, and the last slide sung again is not listed.

## What it needs from the plan

- **The order.** From the item's `arrangement`, or else the order of the deck. A deck that repeats its chorus as slides
  of its own, as presenters do for an arrangement, is a complete plan. Slides sung in an order nobody planned are found
  by their words, so they come up late.
- **The sections.** Each entry of the arrangement is one. Without an arrangement, a section is a run of slides with the same label,
  and begins again when its first words do. In a deck without labels, or with one label for everything, the plan is expected to hold
  equally well after every slide.
- **The breaks.** Put `Turnaround`, `Instrumental`, `Interlude` or `Solo` in the arrangement where the band plays alone:
  `V1, C, Turnaround, V2, C, Instrumental x2, B`. The words come off the screen when the break begins, and the next slide
  comes after four measures, or eight for `x2`. Bars that are written out count as written: `D/// | 2x` or `2 bars` is two
  measures. If the place in the song was in doubt, two measures without singing are taken for the break that follows the
  slide last heard. Without an arrangement, an empty slide between two different sections
  of the deck is such a break, of four measures. One between two rounds of the same section is not. In the recordings
  looked at, singing stopped at all ten of the first kind and went on at both of the second. Without either, no break is
  blanked.

## Between songs

When a song is over, Seeker opens what the presenter has next, so that nobody has to. Only while armed, and with a
presenter that can say what comes next: ordo can, ProPresenter cannot yet. `engine.nextSong: false` turns it off.

- **A song is over** when its last slide was sung and four seconds of quiet or somebody talking follow, or as soon as the
  next song is heard. If nearly all its slides have not been up, it is not over: a last chorus sounds like the first.
- **The next item is a song:** its empty first slide is shown, or no words when it has none. Its first slide comes up once it
  is sung.
- **It is something else**, such as the slide for the offering: the words come off, and it is opened when somebody says a long
  word (six letters or more) that is both in its name and on its slides. Of slides that each add to the one before, the
  last is shown. The song after it is listened for meanwhile.
- **It has no such word**, such as a trigger for the lights: it is left to a person.

## What is known about it

Measured on 15 songs of three services of one church, with the plan matching what was sung. "In time" is from 1.1 to
0.1 s before the first word.

|                                 | Nine songs its settings were made on | Six songs it had not seen | The operator, on those six |
| ------------------------------- | -----------------------------------: | ------------------------: | -------------------------: |
| Slides in time                  |                                  61% |                       52% |                        70% |
| Wrong slides over the six songs |                                      |                       5.3 |                          2 |

So it is **not yet as good as a person**. Start with `engine.armed: false` and watch it first.

- **With an earlier recording of the song, 91% of slides are in time instead of 71%** (eight songs of five services, each
  followed with what Seeker itself had kept of the same song on another day). All eight got better. The settings were
  made while looking at some of these songs.
- **Aiming 0.9 s ahead instead of 0.6 s**, going on from the furthest place, and not waiting for nine letters when very sure, on
  replays of whole songs: slides up 0.6 to 1.2 s before their first word went from 17% to 60% (11 songs with the plan as it was
  given, 282 changes) and from 21% to 65% (14 other songs, 396 changes). Late slides went from 22 to 17 and from 24 to 18, slides
  more than 1.2 s early from 16 to 21 and from 38 to 47. The 14 songs are not an independent check of the furthest place: a flaw in
  it was found on them.
- **Showing what is plainly heard, and expecting the band to leave the plan at the end of a section**, on replays of whole songs with
  the plan as it was given. On the 33 songs it was made on (927 changes), wrong slides went from 31 to 33 and slides never shown from
  25 to 17; late ones from 45 to 48. On 14 other songs (398 changes) wrong and never shown went from 14 and 11 to 13 and 10, which
  is less than the tenth that was asked for beforehand, and late ones from 27 to 30. With a song left open during a
  sermon, slides changed 50 times instead of 49.
- It takes about a third of the time of a second of sound on an M4. Seeker says so when a computer does not keep up.
- On the recordings, all nine changes from one song straight to another were made, none of them while a song was still
  being sung except for a last line repeated once. The first slide of the new song came 2 to 5 s after its first word, and in two
  of the nine it was missed and the second came up instead.
- While somebody talks, a slide stays up for about 6 s before it is taken off. After talking, the first slide is about 5 s
  late.
- Songs only. A sermon is left alone. English only: other letters on a slide are passed over.
- An instrumental is often longer than four measures; then the next slide comes too early.
- Tried on recordings, with Seeker's own screen, and once with ordo. The changes of songs and the blanks during talking have
  not been tried with ordo yet, and nothing has been tried in a room.

## Tests

```bash
cd ears && uv pip install -e ".[dev]" && .venv/bin/pytest -q && .venv/bin/ruff check .
```

They need neither the model nor sound: a made-up singer gives the letters.
