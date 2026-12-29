# Following a whole service: experiments of December 2026

What was tried to let Seeker run the slides of a whole service by itself, and how well it worked.

- [`report.html`](report.html): the results. Four fair tests on 38 services never played before, a
  comparison with the human operator, what is still weak, and an appendix with every idea, why it failed
  and what would make it worth another look. Open it in a browser.
- [`METHOD.md`](METHOD.md): how it was done, step by step, to do it again with your own services.
- [`code/`](code): the experiment scripts, kept as a record. **None of this is part of Seeker**, it isn't
  tested, and it was written to be tried quickly, not to be read.

## Where the final version is

The scripts read best in this order:

| File | What it does |
| --- | --- |
| `code/r12/svc/e2e_v10.py` | The whole-service program as it stood on Sunday night |
| `code/r13/patches.py` | The rules added to it since, by level. The last one is 26 |
| `code/r12/svc/det9.py` | Offering, sermon, communion and blessing, from the words spoken |
| `code/r13/one.py` | What is on screen each half second: opening slides, blank under talk, the communion song |
| `code/r13/p93.py`, `start2.py` | Changing to a slide off the sheet; timing a song's second slide |
| `code/r13/past.py` | What the band did on earlier Sundays |
| `code/r13/whole1.py`, `whole3.py`, `tab.py`, `judge25.py` | Putting it together, and scoring it |

## What is left out

The recordings, lyrics, song sheets, set lists, transcripts, answer keys and raw logs are not here: the songs belong to
other people. The scripts can't run without them. `/WORK` and `/SEEKER` stand for the
working folder and this repository, and `CHURCH` for the church's name.
