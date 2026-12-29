# How the experiments were done

Enough to do them again with your own services. You need recordings of services, their slides with lyrics, and the
planned order of each song. Ours are in a private repository, because the lyrics belong to other people.

## What you need

- A Mac with Apple silicon. Ours was a MacBook Air with 32 GB of memory and no fan.
- Seeker's [`ears`](../../../ears/README.md) and [`golden`](../../../golden/README.md), installed as their pages say.
- The letter model, [w2v-bert-2.0-music-lyrics-ctc](https://huggingface.co/mrfakename/w2v-bert-2.0-music-lyrics-ctc),
  which `seeker-ears --download` fetches.
- A small word recognizer for speech: Parakeet CTC 110M, run by sherpa-onnx on the processor.
- For every service: the video, the ProPresenter playlist, and the arrangement sheet.

The scripts in [`code/`](code) hold fixed paths and short names from our work. Treat them as the exact description of
each step, not as a program to install.

## 1. Turn old services into recordings to follow

| Step | Script in `code/r13` |
| --- | --- |
| Find which service a video is, by matching short samples with the words of the year's songs | `match25.py` |
| Hear the letters where people sing | `read25.py` |
| Line the letters up with the planned slides, to get each slide's start; keep the chord colours | `one25.py`, `one24.py` |

A song was kept when its slides fitted the letters by 0.6 or more, and at least half of its planned slides were heard.
From 2024 and 2025 that gave 451 recordings. The start times come from a program, not from an ear.

## 2. Train the timing model

The model says when the next slide's first word will come. It learned from 26 songs in six services.

1. `golden` finds when every slide was really sung.
2. Seeker follows each song. Once a second, it writes down 31 signals for each of 100 possible times, from half a
   second ago to 9.4 seconds ahead (`code/r6/ds.py`, `fuse.py`; `rec7.py` does the same with Seeker's own code).
3. `code/r6/train.py` trains 220 trees with LightGBM. The answer is 1 at the true time, 0.35 next to it, 0 elsewhere.
   Each service is tested by a model that never saw it.
4. `every.py` trains on all six, and `export.py` writes the model as `timing.npz`.

The signals hold no words, but making them takes the letters, the chords and the lyrics.

Our first training table was lost. We made it again with newer code: on services left out, 75% of slides were in time.
It doesn't give exactly the `timing.npz` in `ears`.

## 3. Play a whole service

| Step | Script |
| --- | --- |
| Hear the spoken words, every 2 seconds, from the last 10 | `code/r12/svc/asr.py` |
| Lay out the service: songs in planned order, sermon, communion | `code/r13/svc25.py`, `svc24.py` |
| Run the whole-service program | `code/r13/e2e25.py DAY fullqv26` |
| Work out what is on screen | `code/r13/whole1.py`, `one.py`, `p93.py`, `start2.py` |

`fullqv26` means every rule up to level 26 in `patches.py`, with only earlier Sundays in the library. `fullqanyv21`
also allows later Sundays. `frozen` is Sunday night's version. The recording of the tested service is never loaded.

## 4. Keep the tests fair

- For the first test, 14 services were locked early, and the program refused to run them (`LOCKED.json`, checked in
  `e2e25.py`). The later tests used services that had not been played.
- The expected result was written down before the first run.
- The key for the parts of a service was made from recognized words alone, without seeing what Seeker did.
- The figures come from the first time a test was played. What went wrong was repaired and tried in the **next** test.
- Ten services from 2025 and two from 2026 have not been played. They are kept for a last test.
- Where a test was not fully blind, the [report](report.html) says so.

## 5. Score

**Slides** (`code/r13/tab.py`). A slide should be up 0.6 to 1.2 seconds before its first word.

| Name | Meaning |
| --- | --- |
| Perfect | 0.6 to 1.2 s before the first word |
| Tight | 0.1 to 0.6 s before |
| Too early | More than 1.2 s before. After a pause of a measure or more it is harmless, and counted apart |
| Late | Less than 0.1 s before, or after |
| Late by a line, cut off, never shown, wrong | The worse mistakes, worst last |

There is no single total, so a small gain can't hide a bad loss. A song's first slide is counted with the openings.

**Real mistakes.** The key has gaps. A wrong slide counts as real only if its own words can't be found in the letters
heard while it was up. The same rule is used for Seeker and the operator.

**The operator.** Their changes were read from the words shown in the video (`cap25.py`, `oper25.py`), so they are when
the video changed, not the screen in the room.

**Parts of the service** (`code/r13/judge25.py`), in seconds around the key:

| Part | Right when |
| --- | --- |
| Song | A slide of it is up from 15 before to 40 after its first slide's time |
| Offering | 10 before to 30 after |
| Hand-over to the preacher | 5 before the earliest to 5 after the latest sensible moment |
| Taking back after the sermon | 20 before to 30 after its end |
| Communion | 15 before to 45 after |
| Blessing | 15 before to 30 after |

## 6. Check that it can run live

`code/r13/p133a.py` hears a service at the speed it happens, one step a second, while `p133b.py` recognizes words
beside it. Over 63 minutes the middle answer took 0.29 s and the slowest 0.38 s.

## What may come out differently

A different copy of a video, another computer, or newer versions of the models can move times a little. A different
church, band or way of singing can change the results a lot: everything here comes from one church.
