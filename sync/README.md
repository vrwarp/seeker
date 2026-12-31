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

Everything runs on this computer. No sound, no words and no script leave it. One thing can be allowed to: pictures of slides,
see [Slides](#slides).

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
little more, unless somebody had to correct the place. What is learned is kept in `shorthand/` in Seeker's data folder.

Past sermons in `data/` give a head start:

```bash
uv run --project sync python -m seeker_sync.teach .seeker/shorthand
```

## Slides

With a presenter that Seeker can read, such as ordo, the words on the sermon's slides are matched to the marks in the script.
Verses are read word for word from the screen, so they say where the speaker is when the script does not.

Slides that are only a picture have no words. With `sync.readPictures` in the configuration, Claude Haiku reads them once
before the sermon. **That sends the pictures of those slides to Anthropic**, and nothing else: no script, no sound, no words
that were said. It is off unless it is asked for. Without a presenter, `--slides FOLDER` takes the pictures from a folder,
in the order of their names.

Haiku is not asked where the speaker is. That would mean sending it the script, and it would not help: in tests with a
stand-in that always gave the right answer, the place was right 97.1 % of the time with it and without it.

## How well it works

Past sermons of one speaker, who writes everything in shorthand and keeps close to it, were played through it as words that
had been made out before. These are the eight that the settings were chosen on.

A mark is reached in time from 1 s before it is said to 5 s after. The words themselves come up to 2 s after they are said.

|                                                                 | Right stretch, between two marks | Ahead / behind | Marks in time |
| --------------------------------------------------------------- | -------------------------------: | -------------: | ------------: |
| Learned shorthand and the slides                                |                           97.2 % |    0.6 / 2.2 % |     75 of 104 |
| And verses count once they are announced ("look at verse nine") |                           97.3 % |    0.6 / 2.1 % |     79 of 104 |
| And "big idea" is said for "Main:"                              |                           97.4 % |    0.6 / 2.0 % |     83 of 104 |
| **And it begins at the first mark, not at the title**           |                       **97.6 %** |    0.7 / 1.8 % | **85 of 104** |

Of the other 19, 11 come too early and 8 too late. To wait for more words before a mark is passed made it worse: it saved
few of the early ones and made many more late. Words that come twice as fast would hardly help.

In the wider window of 5 s before to 10 s after, which was used at first, a hand-made list of 100 abbreviations without
slides reached 82 of 104, learning instead of the list 83, with the slides 88, and all of the above 93.

The other eleven are only for testing. Before the learning, the conventions and the slides were added they came to 97.3 %, 0.5 / 2.2 % and
125 of 142 in the wider window; they have not been scored again since.

Real sermons seldom have big cuts and asides, so those were made from the eight: a part was taken out, or a minute and a half of
another sermon was put in.

|                                          | Middle | 8 of 10 within | Worst |
| ---------------------------------------- | -----: | -------------: | ----: |
| After a cut, the new place shows faintly |    7 s |           11 s |  21 s |
| It is taken for the place                |   11 s |           16 s |  65 s |
| Back on script, the place is right       |    1 s |            4 s |  11 s |

Off script is told after about 53 words. During the asides the place was held 90 % of the time, and "off script" was up 1.6 % of the time
in the unchanged sermons.

- Words come about 1.4 s after they are said.
- The slides were matched to the right mark for all 104 marks.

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
