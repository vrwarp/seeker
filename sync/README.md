# Seeker Sync

Shows whoever runs the slides where the speaker is in the script, word by word, like karaoke. If they lose track, one glance
brings them back.

It only shows the place. **It changes no slides**: that stays with the person at the desk, and nothing in the program can do
it, whatever Seeker is set to.

It is a small app on Seeker's engine: the sound inputs, the journal, the console with its Listen button, the presenter's
slides, the listener for spoken words and the restart after a crash are [Seeker's](../README.md). Its own are the follower
in this folder and the page in [`src/sync/`](../src/sync). **It reads the speaker's script. Seeker's own sermon follower must
not**: there, scripts only check the answers.

- **The script stays as it was written**, shorthand and all. "evrythg" lights up when "everything" is said.
- **What was said is yellow.** The stronger the yellow, the surer the place.
- **A part that is left out:** the new place shows faintly first and gets stronger as it is confirmed. What was cut is grey.
- **Off script:** the last place is held, its yellow fades, and a tag says for how long. The speaker is looked for near that
  place first, then further on.
- **Reading:** verses that are on the slides and not in the script are recognised, and a tag says which they are.
- **The next mark** of the script, how many words away it is, and what comes up with it, are at the top. Small numbers
  in the script are its slides; the one that is up is filled.
- **Double-click a word** to say "here"; a single click does nothing. **From the top** starts again, for when the sermon begins.

Everything runs on this computer. No sound, no words and no script leave it. Two things can be allowed to, each by itself:
pictures of slides, see [Slides](#slides), and the script, see [Shorthand](#shorthand).

**In Chrome, without installing anything:** [`web/`](web/README.md) is the same app as a web page.

## Try it without a sermon

Once, in Seeker's folder. Needs Node 22, pnpm and [uv](https://docs.astral.sh/uv/):

```bash
pnpm install && uv sync --project sync
```

A made-up talk of two minutes, with a reading, an aside and a cut, and without any sound:

```bash
pnpm seeker sync sync/examples/lost-sheep.txt --speaker sync/examples/speaker.yaml --slides sync/examples/lost-sheep.slides.txt --said sync/examples/lost-sheep.words.json
```

Open `http://127.0.0.1:8585`.

## On a Sunday

Needs ffmpeg too (`brew install ffmpeg`). The first time it downloads the speech model, 132 MB, to where Seeker keeps it
too. List the sound inputs, then start with the id of the right one:

```bash
pnpm seeker devices
```

```bash
pnpm seeker sync "script.pdf" --speaker speaker.yaml --device 1
```

The script can also be opened in the page. macOS asks once whether the terminal may use the microphone. Press **From the top**
when the sermon begins.

To rehearse with a recording, from where the sermon begins in it. Press **Listen** in the page to hear it:

```bash
pnpm seeker sync "script.pdf" --speaker speaker.yaml --recording service.mp4 --start 20:27
```

With `--config seeker.config.yaml` it takes the sound input, the presenter and the `sync` section of
[Seeker's configuration](../seeker.config.example.yaml).

## The speaker's conventions

Every speaker marks a script in their own way. A small file says how, and [the example](examples/speaker.yaml) is one to copy:

```yaml
marks: # what the colour of a highlight in the PDF means: slide, time or nothing
  green: slide
  cyan: time
readings: # a slide mark that is nothing but this is read from the screen, and is not in the script
  - "[number]"
  - "[number-number]"
  - "[reference]"
said: # what is said for a word of the script that has other letters
  Main: big idea
```

`number` is a verse and `reference` a place in the Bible. After a mark such as `[Luke 15] The lost`, a green `[4-7]` is Luke
15:4-7. Without a file no colour means anything.

Scripts are PDF or text. In a text file a slide mark is `[[words]]` and a time `[@10:15]`, and headings begin with `#`: see
[the example](examples/lost-sheep.txt). Save a Word file as a PDF first.

## Shorthand

There is no list of abbreviations. A written word fits a spoken one that has its letters in order, and a digit in it is read
aloud, as in "b4". The rest, such as a single letter for a name, is learned: where a piece of the script was not made out but
its neighbours were, the word that is said there again and again is what it means. Each sermon that is followed teaches a
little more, unless somebody had to correct the place. In the same way it learns what the speaker says when a new slide comes.
It also learns during the talk, from the part it has followed. What is learned is kept in `shorthand/` in Seeker's data folder.

Past sermons in `data/` give a head start:

```bash
uv run --project sync python -m seeker_sync.teach .seeker/shorthand
```

For a speaker who is new, Claude Haiku can write a guide to the shorthand. With `sync.explainShorthand` in the configuration
it gets each script once and answers what its pieces stand for. **That sends the whole script to Anthropic**, and nothing
that is said. It is off unless it is asked for. It costs less than two cents a script and takes 10 to 80 s, while the script
is already followed; the answer is kept in `shorthand-guides/`, so open the script once before the sermon.

## Slides

With a presenter that Seeker can read, such as ordo, the words on the sermon's slides are matched to the marks in the script.
Verses are read word for word from the screen, so they say where the speaker is when the script does not.

Slides that are only a picture have no words. With `sync.readPictures` in the configuration, Claude Haiku reads them once
before the sermon. **That sends the pictures of those slides to Anthropic**, and nothing else: no script, no sound, no words
that were said. It is off unless it is asked for. Without a presenter, `--slides FOLDER` takes the pictures from a folder,
in the order of their names.

Haiku is not asked where the speaker is. It would not help: in tests with a
stand-in that always gave the right answer, the place was right 97.1 % of the time with it and without it.

## How well it works

Past sermons of one speaker, who writes everything in shorthand and keeps close to it, were played through it as words that
had been made out before. These are the 25 that the settings were chosen on, eight of 2024 and 2025 and 17 of 2021, each
followed with what the others taught.

A mark is reached in time from 1 s before it is said to 5 s after. The words themselves come 1.4 s after they are said, as they
do live.

|                                | Right stretch, between two marks |  Marks in time | Too early / late |
| ------------------------------ | -------------------------------: | -------------: | ---------------: |
| Nothing learned, no slides     |                           97.0 % |     212 of 276 |          29 / 35 |
| With what other sermons taught |                           97.2 % |     225 of 276 |          31 / 20 |
| **And with the slides**        |                       **97.9 %** | **243 of 276** |          12 / 21 |
| And a guide to the shorthand   |                           97.9 % |     245 of 276 |          12 / 19 |

With words that come after 2 s it is 237 of 276, 10 too early and 29 too late.

What was learned from other sermons matters most. While that is little, two things may help: a guide to the shorthand, and
learning during the talk from the part already followed. On average of three choices of the sermons it learned from:

| Learned from | With neither | Learning during the talk | And a guide |
| ------------ | -----------: | -----------------------: | ----------: |
| no sermon    |          222 |                      230 |         234 |
| 1 sermon     |          232 |                      234 |         237 |
| 2 sermons    |          238 |                      240 |         242 |
| 3 sermons    |          234 |                      236 |         238 |
| 5 sermons    |          242 |                        – |         241 |
| 24 sermons   |          243 |                        – |         245 |

It stops learning during the talk when it knows about five sermons: then that only did harm.

**That is not proven on other sermons.** On the eleven below learning during the talk changed nothing: 128 of 142 with nothing
learned before, with it and without it. The guide made it 129, and with what the 25 taught it stayed at 131. So the guide is
hardly worth it for a speaker like this one.

About once in a sermon a mark is reached and taken back within 5 s.

The countdown at the top warns before the mark is reached: at 25 words or less it was up at least 2 s before the slide for 93 % of
the marks, most often about 20 s before.

**Eleven other sermons are only for testing**: 98.5 % in the right stretch and **131 of 142 marks in time**, 5 too early
and 6 too late. They were scored whenever something was settled, not to choose between settings: 120 with the first
version, 128 after the next changes and 131 after the last one below, which was found by looking at the 25 only. In
made-up asides they held the place 99 % of the time, before 85 %.

What brought it from 205 to 237 of 276, with words that come after 2 s:

- It goes far only when it is at least half sure of the new place. In a prayer no place is likely, and the likeliest was shown.
- A mark is harder to pass in the middle of a sentence.
- What the speaker says when a new slide comes ("so the big idea is") is learned like the shorthand. It makes the next mark
  easier to pass; verses come up by it.
- Everyday words are learned as shorthand only with strong proof. Before that, it got worse with each sermon it learned from.
- While the speaker talks freely, a single word that fits counts for less.
- An everyday word alone, such as "by", does not carry the place over a mark into the middle of what is next. That was how many
  marks came far too early.

These did not help: having Haiku write out every line of the script, with the slides and the guide at hand or after the
learned shorthand was filled in, or write what will be said at each mark or in the whole talk; making a mark harder to
pass while words before it are unsaid; a trained model that got all of the same signs, waiting for more words before a
mark is passed, two speech recognizers at once, the words on slides that are not verses, the speaker's pace, pauses and
voice, the planned times in the script, and learning from each sermon twice. Words that come 3 s late hurt.

Real sermons seldom have big cuts and asides, so those were made from the 25: a part was taken out, or a minute and a half of
another sermon was put in.

|                                          | Middle | 8 of 10 within | Worst |
| ---------------------------------------- | -----: | -------------: | ----: |
| After a cut, the new place shows faintly |    7 s |           12 s |  24 s |
| It is taken for the place                |   11 s |           17 s |  66 s |
| Back on script, the place is right       |    0 s |            1 s |  14 s |

During the asides the place was held 97 % of the time. Off script is told after about 49 words, though now and then not at all, and it was up
2.4 % of the time in the unchanged sermons.

With a tenth of the words lost or wrong, 236 to 241 of 276 marks are still in time, in two tries. Of a new speaker it was
207 in the one try without a guide.

**Not tried yet:** a real service with a real microphone, and any other speaker. Somebody who strays more from the script will
be followed less well.

With the private data, the numbers come from these, in `sync/`:

```bash
uv run python -m seeker_sync.score test
```

```bash
uv run python -m seeker_sync.stress test
```

## The private data

This repository is public. **Scripts, the words of past sermons and recordings must never go into it**: they have personal
stories and names. They stay in `data/`, which git ignores, along with every PDF, Word, video and sound file.
[`tools/import_seeker.py`](tools/import_seeker.py) fills that folder. It takes only what was said in the sermon, so no lyrics,
and leaves out the Sundays in `data/closed.txt`, which are kept unread for Seeker's own test.

## How it works

| File                                                                         | What it does                                                                                                                                       |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`script.py`](seeker_sync/script.py)                                         | Reads the script, its marks and its shape                                                                                                          |
| [`shorthand.py`](seeker_sync/shorthand.py)                                   | Which spoken words a written one can stand for, and how surprising each match is                                                                   |
| [`words.py`](../ears/seeker_ears/words.py) in `ears/`                        | Sound to words, shared with Seeker: [Parakeet TDT-CTC 110M](https://huggingface.co/nvidia/parakeet-tdt_ctc-110m) by NVIDIA and Suno.ai (CC BY 4.0) |
| [`follower.py`](seeker_sync/follower.py)                                     | A belief over every place in the script, renewed with each word                                                                                    |
| [`learn.py`](seeker_sync/learn.py)                                           | What a speaker's own shorthand stands for                                                                                                          |
| [`leads.py`](seeker_sync/leads.py)                                           | What the speaker says when a new slide comes                                                                                                       |
| [`conventions.py`](seeker_sync/conventions.py)                               | How a speaker marks a script                                                                                                                       |
| [`announced.py`](seeker_sync/announced.py)                                   | Hears when verses are announced                                                                                                                    |
| [`slides.py`](seeker_sync/slides.py), [`reading.py`](seeker_sync/reading.py) | Which slides belong to which mark, and when they are read aloud                                                                                    |
| [`serve.py`](seeker_sync/serve.py)                                           | The process that Seeker's engine talks to, in the format of its listener                                                                           |
| [`src/sync/`](../src/sync)                                                   | The engine's side: the command, the slides, only to look at, and the page                                                                          |

`Follower` takes words and gives a `Place`: the word, how sure, a guess of a jump, and whether it is off script. The engine
writes it to the journal as it does any listener's, so Seeker could use it as one more signal.

## Working on it

```bash
uv run pytest
```

```bash
uv run ruff check . && uv run ruff format --check .
```
