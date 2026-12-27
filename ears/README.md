# Listening on this computer

`brain: { kind: ears }` follows songs without a key, without cost, and without sending any sound anywhere. It is a small
Python program that Seeker starts and talks to; the model it runs needs the graphics chip of a Mac with Apple silicon.

## Install

Python 3.11 or newer, and [uv](https://docs.astral.sh/uv/). About 750 MB, and 2.3 GB for the model
([w2v-bert-2.0-music-lyrics-ctc](https://huggingface.co/mrfakename/w2v-bert-2.0-music-lyrics-ctc), MIT licence), which
goes to `~/.cache/seeker-ears`:

```bash
cd ears && uv venv && uv pip install -e ".[model]" && .venv/bin/seeker-ears --download && cd ..
```

Then in `seeker.config.yaml`:

```yaml
brain:
  kind: ears
```

`node bin/seeker.mjs doctor` says whether the model loads and on what.

## How it works

Once a second it takes the last ten seconds of sound and goes through these steps. Each is one file and knows nothing of
those after it.

| Step       | File                                         | What it does                                                                                                                                                         |
| ---------- | -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Listener   | [`listener.py`](seeker_ears/listener.py)     | How well does each 20 ms fit each letter? It guesses no words.                                                                                                       |
| Follower   | [`follower.py`](seeker_ears/follower.py)     | Where in the lyrics are we? A belief over every letter of every slide, in the planned order, with room for leaving the plan and for not being in the song at all.    |
| Tempo      | [`tempo.py`](seeker_ears/tempo.py)           | How long is a measure now?                                                                                                                                           |
| Timekeeper | [`timekeeper.py`](seeker_ears/timekeeper.py) | When will the next slide's first word be sung? It should be up 0.6 s before.                                                                                         |
| Checks     | [`checks.py`](seeker_ears/checks.py)         | A move nobody planned waits for nine letters in a row of that slide. Nothing moves while the song's words have not been heard for half a minute, as during a prayer. |

`session.py` puts them together and `serve.py` is the conversation with Seeker.

## What it needs from the plan

- **The order.** From the item's `arrangement`, or else the order of the deck. A deck that repeats its chorus as slides
  of its own, as presenters do for an arrangement, is a complete plan. Slides sung in an order nobody planned are found
  by their words, so they come up late.
- **The breaks.** Put `Turnaround`, `Instrumental`, `Interlude` or `Solo` in the arrangement where the band plays alone:
  `V1, C, Turnaround, V2, C, Instrumental x2, B`. The words come off the screen when the break begins, and the next slide
  comes after four measures, or eight for `x2`. Without an arrangement, an empty slide between two different sections
  of the deck is such a break, of four measures. One between two rounds of the same section is not. In the recordings
  looked at, singing stopped at all ten of the first kind and went on at both of the second. Without either, nothing is blanked.

## What is known about it

Measured on 15 songs of three services of one church, with the plan matching what was sung. "In time" is from 1.1 to
0.1 s before the first word.

|                                 | Nine songs its settings were made on | Six songs it had not seen | The operator, on those six |
| ------------------------------- | -----------------------------------: | ------------------------: | -------------------------: |
| Slides in time                  |                                  61% |                       52% |                        70% |
| Wrong slides over the six songs |                                      |                       5.3 |                          2 |

So it is **not yet as good as a person**. Start with `engine.armed: false` and watch it first.

- It takes about a third of the time of a second of sound on an M4. Seeker says so when a computer does not keep up.
- Songs only. A sermon is left alone. English only: other letters on a slide are passed over.
- An instrumental is often longer than four measures; then the next slide comes too early.
- Tried on recordings, with Seeker's own screen. Not yet in a room, nor with a real ordo or ProPresenter showing the
  slides.

## Tests

```bash
cd ears && uv pip install -e ".[dev]" && .venv/bin/pytest -q && .venv/bin/ruff check .
```

They need neither the model nor sound: a made-up singer gives the letters.
