"""What the past sermons seldom have: `python -m seeker_sync.stress [build|test]`.

Made from real ones. Cuts: a part of what was said is taken out. Off script: a minute and a half of another sermon
is put in. Also how far what is shown as sure is right. `HELP=0.9`: with somebody who is asked about the place
every ten seconds while it is not known, answers six seconds later, and is right so often. That is what a language
model could bring.
"""

import os
import random
import sys
from concurrent.futures import ProcessPoolExecutor

import numpy as np

from .follower import Follower, Habits
from .glossary import with_guide
from .library import Sermon, build, sermons
from .score import LEARN, SLIDES, WORKERS, guide_of, learned_for, pairs
from .script import Script
from .shorthand import Learned
from .slides import pair

NEAR = 30
"""Words of the script within which it is the right place."""
CUTS = [(0.15, 0.04), (0.3, 0.12), (0.45, 0.25), (0.6, 0.08), (0.75, 0.12)]
OFF = [0.2, 0.45, 0.7]
BESIDE = 220


class Help:
    """Stands in for a model that is asked where in the script this is."""

    def __init__(self, script: Script, seed: int):
        self._size, self._random = len(script.words), random.Random(seed)
        self._next, self._waiting = 0.0, None

    def second(self, now: float, follower: Follower, truth: int | None) -> None:
        if self._waiting and now >= self._waiting[0]:
            _, first = self._waiting
            self._waiting = None
            if first is not None:
                follower.expect(first, min(first + PASSAGE, self._size - 1), SHARE)
        if (
            self._waiting
            or now < self._next
            or follower.reading is not None
            or (follower.sure > 0.7 and follower.since < 30)
        ):
            return
        self._next = now + 10
        if self._random.random() > HELP:
            truth = self._random.randrange(self._size)
        self._waiting = now + 6, None if truth is None else max(0, truth - self._random.randrange(PASSAGE))


HELP, PASSAGE, SHARE = float(os.environ.get("HELP", 0)), 40, 0.3


def one(job: tuple[Sermon, Sermon, Habits | None, Learned | None]) -> dict:
    sermon, other, habits, learned = job
    learned = with_guide(learned, guide_of(sermon))
    script = sermon.read()
    start, end = sermon.about["starts_s"], sermon.about["ends_s"]
    words = [(t, w) for t, w in sermon.words if start <= t <= end]
    n = len(words)
    follower, right, sure, off = Follower(script, habits, learned), [], [], []
    if sermon.deck and SLIDES:
        follower.slides([[sermon.deck[k] for k in of] for of in pair(script, sermon.deck, learned)])
    stops = {int(n * where): None for where in [where for where, _ in CUTS] + OFF}
    for k, (_, w) in enumerate(words):
        if k in stops:
            stops[k] = follower.copy()
        follower.hear(w)
        right.append(follower.word)
        sure.append(follower.sure)
        off.append(follower.off > 0)
    found = {"off_wrongly": float(np.mean(off)), "cuts": [], "beside": []}
    times = pairs(sermon.slides, len(script.cues)) if sermon.slides else None
    if times:
        known = [(t, c) for t, c in zip(times, script.cues) if t is not None]
        found["sure"] = [
            (s, sum(t <= at for t, _ in known) == sum(c <= word for _, c in known))
            for (at, _), word, s in zip(words, right, sure)
            if all(abs(at - t) > 10 for t, _ in known)
        ]
    for where, size in CUTS:
        a, b = int(n * where), int(n * (where + size))
        follower, hint, there = stops[a].copy(), None, None
        helper = Help(script, a)
        for k, (t, w) in enumerate(words[b:]):
            follower.hear(w)
            if HELP:
                helper.second(t, follower, right[b + k])
            guess = follower.guess
            if hint is None and guess is not None and abs(guess - right[b + k]) <= NEAR:
                hint = t - words[b][0]
            if abs(follower.word - right[b + k]) <= NEAR:
                there = t - words[b][0]
                break
        found["cuts"].append((right[b] - right[a], there if hint is None else hint, there))
    aside = [w for _, w in other.words]
    aside = aside[len(aside) // 2 :][:BESIDE]
    for where in OFF:
        a = int(n * where)
        follower = stops[a].copy()
        held, told, helper = [], None, Help(script, a)
        for k, w in enumerate(aside):
            follower.hear(w)
            if HELP:
                helper.second(k / 2.5, follower, None)
            held.append(abs(follower.word - right[a]) <= NEAR)
            told = k + 1 if told is None and follower.off else told
        back, helper = None, Help(script, a + 1)
        for k, (t, w) in enumerate(words[a:]):
            follower.hear(w)
            if HELP:
                helper.second(t, follower, right[a + k])
            if abs(follower.word - right[a + k]) <= NEAR and not follower.off:
                back = t - words[a][0]
                break
        found["beside"].append((told, float(np.mean(held)), back))
    return found


def run(which: str, habits: Habits | None = None, pool: ProcessPoolExecutor | None = None) -> list[dict]:
    adjusted = build()
    some = [s for s in sermons() if s.words and s.slides and (s.about["date"] in adjusted) == (which == "build")]
    if pool is None:
        with ProcessPoolExecutor(WORKERS) as own:
            return run(which, habits, own)
    known = learned_for(some, pool) if LEARN else [None] * len(some)
    return list(pool.map(one, [(s, some[(i + 1) % len(some)], habits, k) for i, (s, k) in enumerate(zip(some, known))]))


def tell(rows: list[dict]) -> str:
    def spread(values: list) -> str:
        known = np.array([9999 if v is None else v for v in values], float)
        return "/".join(f"{x:.0f}" for x in np.percentile(known, [50, 80, 100]))

    cuts = [c for r in rows for c in r["cuts"]]
    beside = [b for r in rows for b in r["beside"]]
    sure = np.array([s for r in rows for s in r.get("sure", [])])
    bins = []
    for low, high in ((0, 0.5), (0.5, 0.8), (0.8, 0.95), (0.95, 1.01)):
        here = sure[(sure[:, 0] >= low) & (sure[:, 0] < high)]
        bins.append(f"{low:.2f}+: {here[:, 1].mean():.0%} right ({len(here) / len(sure):.0%})" if len(here) else "")
    return (
        f"cut, s until a guess {spread([c[1] for c in cuts])}, until the place {spread([c[2] for c in cuts])}\n"
        f"off script: told after {spread([b[0] for b in beside])} words, held {np.mean([b[1] for b in beside]):.0%}, "
        f"back after {spread([b[2] for b in beside])} s; said wrongly {np.mean([r['off_wrongly'] for r in rows]):.1%}\n"
        f"sure: {'; '.join(bins)}"
    )


if __name__ == "__main__":
    print("middle/80 %/worst")
    print(tell(run(sys.argv[1] if len(sys.argv) > 1 else "build")))
