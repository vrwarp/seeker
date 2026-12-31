"""How well the follower keeps the place on past sermons: `python -m seeker_sync.score [build|test|all]`.

`LEARN=0` goes without what was learned from other sermons, `SLIDES=0` without the slides and `GUIDE=0` without the
guides to the shorthand. The words come 2 s after they were said, or `LATE` seconds; live it is about 1.4. A sermon's
slide times say when the speaker reached each green mark, so between them it is known which stretch of the script is
right.
"""

import os
import re
import sys
import time
from concurrent.futures import Executor, ProcessPoolExecutor

import numpy as np

from .follower import Follower, Habits
from .glossary import with_guide
from .learn import Seen, look, meanings
from .library import Sermon, build, sermons
from .shorthand import Learned, pieces
from .slides import pair

LATE_S = float(os.environ.get("LATE", 2.0))
STEP_S = 0.25
EARLY_S, SOON_S = 1.0, 5.0
"""A mark is reached in time from so long before it is said to so long after."""
LEARN = os.environ.get("LEARN", "1") != "0"
GUIDE = os.environ.get("GUIDE", "1") != "0"
SLIDES = os.environ.get("SLIDES", "1") != "0"
WORKERS = int(os.environ.get("WORKERS", 4))


def pairs(slides: list[dict], marks: int) -> list[float | None] | None:
    """The time of each green mark. A long reading has more slides than marks: its first slide is the marked one."""
    firsts = [s for s in slides if not s.get("further")]
    return [s["t"] for s in firsts] if len(firsts) == marks else None


def seen_in(sermon: Sermon) -> tuple[str, Seen] | None:
    """What one sermon teaches about the shorthand."""
    if not sermon.words:
        return None
    script, about = sermon.read(), sermon.about
    follower, heard = Follower(script, learned=with_guide(None, guide_of(sermon))), []
    for at, word in sermon.words:
        if about.get("starts_s", 0) <= at <= about.get("ends_s", 1e9):
            for piece in pieces(word):
                heard.append(piece)
                follower.hear(piece)
    return sermon.folder.name, look(script, follower, heard)


def replay(job: tuple[Sermon, Learned | None], habits: Habits | None = None) -> dict | None:
    sermon, learned = job
    learned = with_guide(learned, guide_of(sermon))
    script = sermon.read()
    times = pairs(sermon.slides, len(script.cues)) if sermon.slides else None
    if times is None or not sermon.words:
        return None
    start, end = sermon.about["starts_s"], sermon.about["ends_s"]
    words = [(t, w) for t, w in sermon.words if start <= t <= end]
    follower = Follower(script, habits, learned)
    if sermon.deck and SLIDES:
        follower.slides([[sermon.deck[k] for k in of] for of in pair(script, sermon.deck, learned)])
    seen: list[tuple[float, int]] = []
    began, i = time.time(), 0
    for now in np.arange(start, end, STEP_S):
        while i < len(words) and words[i][0] + LATE_S <= now:
            follower.hear(words[i][1])
            i += 1
        seen.append((now, follower.word))
    took = time.time() - began
    cues = script.cues
    known = [(t, c) for t, c in zip(times, cues) if t is not None]
    right = ahead = behind = 0
    for now, word in seen:
        want = sum(1 for t, _ in known if t <= now)
        have = sum(1 for _, c in known if c <= word)
        right, ahead, behind = right + (have == want), ahead + (have > want), behind + (have < want)
    late = []
    for t, c in known:
        reached = next((now for i, (now, word) in enumerate(seen) if word >= c and _stays(seen, i, c)), None)
        late.append(reached - t if reached is not None else 999.0)
    n = len(seen)
    return dict(
        right=right / n,
        ahead=ahead / n,
        behind=behind / n,
        late=late,
        took=took,
        said=len(follower.place().said) / len(script.words),
    )


def learned_for(chosen: list[Sermon], pool: Executor) -> list[Learned]:
    """A sermon that is only for testing teaches nothing, and none is followed with what it taught itself."""
    adjusted = build()
    teachers = [s for s in sermons() if _date(s) in adjusted or not (s.slides and s.words)]
    taught = dict(filter(None, pool.map(seen_in, teachers)))
    return [meanings(seen for name, seen in taught.items() if name != s.folder.name) for s in chosen]


def guide_of(sermon: Sermon) -> list[dict]:
    return sermon.guide if GUIDE else []


def _in_time(late: list[float]) -> int:
    return sum(-EARLY_S <= x <= SOON_S for x in late)


def _stays(seen: list, i: int, cue: int) -> bool:
    """A glance does not count: five seconds."""
    return all(word >= cue for _, word in seen[i : i + int(5 / STEP_S)])


def _date(sermon: Sermon) -> str:
    return re.match(r"[\d-]{10}", sermon.folder.name)[0]


def main() -> None:
    which = sys.argv[1] if len(sys.argv) > 1 else "build"
    rows = []
    adjusted = build()
    chosen = [s for s in sermons() if which == "all" or (_date(s) in adjusted) == (which == "build")]
    with ProcessPoolExecutor(WORKERS) as pool:
        known = learned_for(chosen, pool) if LEARN else [None] * len(chosen)
        found = list(pool.map(replay, zip(chosen, known)))
    for sermon, row in zip(chosen, found):
        date = _date(sermon)
        if row is None:
            continue
        rows.append(row)
        near = _in_time(row["late"])
        print(
            f"{date}  right {row['right']:4.0%}  ahead {row['ahead']:4.0%}  behind {row['behind']:4.0%}  "
            f"marks in time {near:2}/{len(row['late']):2}  said {row['said']:.0%}  {row['took']:.0f} s"
        )
    if rows:
        late = [x for row in rows for x in row["late"]]
        print(
            f"\n{len(rows)} sermons: right {np.mean([r['right'] for r in rows]):.1%}, "
            f"ahead {np.mean([r['ahead'] for r in rows]):.1%}, behind {np.mean([r['behind'] for r in rows]):.1%}; "
            f"marks in time {_in_time(late)}/{len(late)}, "
            f"{sum(x < -EARLY_S for x in late)} too early, {sum(x > SOON_S for x in late)} too late "
            f"(from 5 s before to 10 s after: {sum(-5 <= x <= 10 for x in late)}), "
            f"middle one {np.median(late):.1f} s after it was said"
        )


if __name__ == "__main__":
    main()
