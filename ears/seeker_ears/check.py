"""After the service: where was a song not sung as planned?

The recordings in the library say which slides were sung and in which order, and what the plan of the day was. This
looks for the fewest changes to the plan that make it what was sung, and says them in words. What a band does once is
the band's business. The same change on two days is probably a slip in the plan or the deck. Nothing here
changes a plan.
"""

import argparse
import json
from collections.abc import Iterator
from dataclasses import dataclass, field, replace
from difflib import SequenceMatcher
from itertools import pairwise, permutations
from pathlib import Path

import numpy as np

from .afterwards import alike
from .earlier import SHARED

SECTION, PART = 0.6, 0.8
"""What a change to a whole section costs, and one to a part of it, against 1 for each slide it explains."""
MOST = 8
"""With more changes than this, the song was not sung from this plan."""
DAYS = 2
"""On so many days a difference must have been there before a change is suggested, and on most of the days."""


@dataclass(frozen=True)
class Section:
    name: str
    slides: tuple[int, ...]


@dataclass(frozen=True)
class Change:
    """`kind`: count, order, without or added. `slides` are the words of the slides it is about."""

    kind: str
    section: str
    slides: tuple[str, ...]
    planned: int = 0
    sung: int = 0
    whole: bool = False
    """All of a section, not a part of it."""
    after: str = ""
    """The words of the slide before it, where the place matters."""
    near: str = ""
    """The section before it, when this one comes up elsewhere in the plan too. Only to say it."""


@dataclass
class Sung:
    """One day's recording of a song that has a plan."""

    day: str
    title: str
    slides: list[str]
    order: list[int]
    sections: list[tuple[int, str]]
    heard: list[int]


@dataclass
class Difference:
    change: Change
    days: list[str] = field(default_factory=list)
    """Of the days with a plan, those it was there on, and all of them."""
    of: int = 1

    @property
    def suggested(self) -> bool:
        return len(self.days) >= DAYS and 2 * len(self.days) > self.of


def same_words(a: str, b: str) -> bool:
    """No listener can tell these two slides apart: `find` in `earlier` is far less strict."""
    if a == b or (abs(len(a) - len(b)) <= 6 and (a in b or b in a)):
        return True
    return SequenceMatcher(None, a, b, autojunk=False).ratio() >= 0.9


def common(a: list[int], b: list[int]) -> int:
    """The length of the longest order that both have, one bit for each slide of `a`."""
    where: dict[int, int] = {}
    for i, x in enumerate(a):
        where[x] = where.get(x, 0) | 1 << i
    full = (1 << len(a)) - 1
    free = full
    for x in b:
        both = free & where.get(x, 0)
        free = ((free + both) | (free - both)) & full
    return len(a) - free.bit_count()


def flat(plan: list[Section]) -> list[int]:
    return [k for section in plan for k in section.slides]


def options(plan: list[Section], words: list[str]) -> Iterator[tuple[float, Change, list[Section]]]:
    """Every single change worth trying: its cost, what it is, and the plan after it."""

    def text(slides: tuple[int, ...]) -> tuple[str, ...]:
        return tuple(words[k] for k in slides)

    kinds = list({section.slides: section for section in plan}.values())
    at = 0
    while at < len(plan):  # a section so many times in a row
        here, end = plan[at], at
        while end < len(plan) and plan[end].slides == here.slides:
            end += 1
        for times in range(end - at + 4):
            if times != end - at:
                changed = plan[:at] + [here] * times + plan[end:]
                after = words[plan[at - 1].slides[-1]] if at else ""
                near = plan[at - 1].name if at and place(plan, at)[1] > end - at else ""
                change = Change("count", here.name, text(here.slides), end - at, times, True, after, near)
                yield SECTION, change, changed
        at = end
    for here in kinds:
        size = len(here.slides)
        if size <= 3:
            orders = [order for order in permutations(here.slides) if order != here.slides]
        else:
            orders = [
                here.slides[:i] + (here.slides[i + 1], here.slides[i]) + here.slides[i + 2 :] for i in range(size - 1)
            ]
        for order in orders:
            changed = [replace(s, slides=order) if s.slides == here.slides else s for s in plan]
            yield SECTION, Change("order", here.name, text(order)), changed
    for at, here in enumerate(plan):
        size = len(here.slides)
        for i in range(size):
            for j in range(i + 1, size + 1):
                if j - i < size:
                    round_, rounds = place(plan, at)
                    left = replace(here, slides=here.slides[:i] + here.slides[j:])
                    change = Change("without", here.name, text(here.slides[i:j]), rounds, round_)
                    yield PART, change, plan[:at] + [left] + plan[at + 1 :]
    for at in range(len(plan) + 1):
        for new in kinds:
            size = len(new.slides)
            for i in range(size):
                for j in range(i + 1, size + 1):
                    whole = j - i == size
                    part = Section(new.name, new.slides[i:j])
                    after = words[plan[at - 1].slides[-1]] if at else ""
                    change = Change("added", new.name, text(part.slides), whole=whole, after=after)
                    yield SECTION if whole else PART, change, plan[:at] + [part] + plan[at:]


def place(plan: list[Section], at: int) -> tuple[int, int]:
    """Which time through this section it is, and of how many."""
    same = [i for i, section in enumerate(plan) if section.slides == plan[at].slides]
    return same.index(at) + 1, len(same)


def runs_apart(order: list[int], heard: list[int]) -> list[tuple[int, int, int, int]]:
    blocks = SequenceMatcher(None, order, heard, autojunk=False).get_opcodes()
    return [(a, b, c, d) for kind, a, b, c, d in blocks if kind != "equal"]


def mend(order: list[int], heard: list[int]) -> None:
    """One slide in the place of one other is misheard far oftener than it is sung."""
    for a, b, c, d in runs_apart(order, heard):
        if b - a == d - c == 1:
            heard[c] = order[a]


def changes(song: Sung) -> list[Change] | None:
    """The fewest changes that make the plan what was sung. None when it was sung from no such plan."""
    words = song.slides
    first = [next(i for i in range(k + 1) if same_words(words[i], words[k])) for k in range(len(words))]
    order, heard = [first[k] for k in song.order], [first[k] for k in song.heard]
    starts = song.sections
    mend(order, heard)
    # The last slide again: nothing comes after it, so the screen is right either way.
    while len(heard) > 1 and heard[-1] == heard[-2]:
        heard.pop()
    while len(order) > 1 and order[-1] == order[-2]:
        order.pop()
    if not starts:
        found = []
        for a, b, c, d in runs_apart(order, heard):
            if b > a:
                found.append(Change("without", "", tuple(words[k] for k in order[a:b]), 1, 1))
            if d > c:
                before = words[heard[c - 1]] if c else ""
                found.append(Change("added", "", tuple(words[k] for k in heard[c:d]), after=before))
        return found if len(found) <= MOST else None
    edges = [at for at, _ in starts if at < len(order)] + [len(order)]
    plan = [Section(name, tuple(order[a:b])) for (_, name), (a, b) in zip(starts, pairwise(edges)) if b > a]
    if edges[0] > 0:
        plan.insert(0, Section("", tuple(order[: edges[0]])))
    found = []
    apart = len(order) + len(heard) - 2 * common(order, heard)
    while apart:
        best = None
        for cost, change, changed in options(plan, words):
            now = flat(changed)
            left = len(now) + len(heard) - 2 * common(now, heard)
            if left + cost < apart and (best is None or left + cost < best[0]):
                best = (left + cost, left, change, changed)
        if best is None:
            break
        _, _, change, plan = best
        order = flat(plan)
        mend(order, heard)  # now that the plan is nearer to it, more is seen to be misheard
        apart = len(order) + len(heard) - 2 * common(order, heard)
        found.append(change)
        if len(found) > MOST:
            return None
    return found


def agree(a: Change, b: Change) -> bool:
    """The same change, on two days whose decks need not be typed alike."""
    if (a.kind, a.planned, a.sung, a.whole, len(a.slides)) != (b.kind, b.planned, b.sung, b.whole, len(b.slides)):
        return False
    return all(map(alike, a.slides, b.slides)) and (a.after == b.after or alike(a.after, b.after))


def same_song(a: Sung, b: Sung) -> bool:
    return sum(any(alike(x, y) for y in b.slides) for x in a.slides) >= SHARED * len(a.slides)


def differences(days: list[Sung]) -> list[Difference] | None:
    """`days`: one song, newest first. Only what was different the last time counts: the rest was put right since, or
    the band did it once."""
    found = [changes(day) for day in days]
    if found[0] is None:
        return None
    out = []
    for change in found[0]:
        there = [d.day for d, theirs in zip(days, found) if any(agree(change, other) for other in theirs or [])]
        out.append(Difference(change, there, len(days)))
    return out


def recordings(library: Path) -> list[Sung]:
    """Those with a plan, newest first, and of one day the longest of each song."""
    out: list[Sung] = []
    for path in sorted(library.glob("[0-9]" * 8 + "-*.npz"), reverse=True):
        if path.name.endswith(".heard.npz"):
            continue
        try:
            with np.load(path) as kept:
                if "plan" not in kept:
                    continue
                plan, slides = json.loads(str(kept["plan"])), json.loads(str(kept["slides"]))
                heard = [slides.index(text) for text, _ in json.loads(str(kept["starts"]))]
                sections = [(int(at), str(name)) for at, name in plan["sections"]]
                song = Sung(path.name[:8], plan["title"], slides, plan["order"], sections, heard)
        except (OSError, ValueError, KeyError):  # half a file
            continue
        if not song.order or not song.heard:
            continue
        twin = next((i for i, other in enumerate(out) if other.day == song.day and same_song(song, other)), None)
        if twin is None:
            out.append(song)
        elif len(out[twin].heard) < len(song.heard):
            out[twin] = song
    return out


MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split()


def date(day: str) -> str:
    return f"{MONTHS[int(day[4:6]) - 1]} {int(day[6:])}, {day[:4]}"


def listed(things: list[str]) -> str:
    return things[0] if len(things) == 1 else f"{'; '.join(things[:-1])} and {things[-1]}"


def quoted(text: str) -> str:
    words = text.split()
    return '"' + " ".join(words[:5]) + ("…" if len(words) > 5 else "") + '"'


def times(count: int) -> str:
    return {0: "not at all", 1: "once", 2: "twice"}.get(count, f"{count} times")


def told(change: Change) -> tuple[str, str]:
    """What was sung, and what to change if that is how it is always sung."""
    name = change.section
    slides = listed([quoted(text) for text in change.slides[:3]]) + (" and more" if len(change.slides) > 3 else "")
    what = name or f"the part with {slides}"
    if change.kind == "count":
        fix = f"plan it {times(change.sung)}" if change.sung else "take it out of the plan there"
        what += f" after {change.near}" if name and change.near else ""
        return f"{what}: sung {times(change.sung)} where the plan has it {times(change.planned)}", fix
    if change.kind == "order":
        return f"{what}: its slides were sung in another order: {slides}", "put its slides in that order in the deck"
    if change.kind == "without":
        some = f"{len(change.slides)} slides left out" if len(change.slides) > 1 else "a slide left out"
        fix = (
            "give that time through its own section, without it"
            if change.planned > 1
            else "take it out of the plan there"
        )
        rounds = f", time {change.sung} of {change.planned}" if change.planned > 1 else ""
        where = f"{name}{rounds}: " if name else ""
        return f"{where}{some}: {slides}", fix
    where = f"after {quoted(change.after)}" if change.after else "at the start"
    if change.whole and name:
        return f"{name}: sung once more than planned, {where}", f"add it to the plan {where}"
    return f"{'part of ' + name if name else slides} sung again {where}" + (f": {slides}" if name else ""), (
        f"add it to the plan {where}"
    )


def report(library: Path) -> list[str]:
    songs = recordings(library)
    waiting = len(list(library.glob("*.heard.npz")))
    lines = [f"{waiting} songs are still being worked out: ask again in a minute.", ""] if waiting else []
    if not songs:
        return [
            *lines,
            "Nothing to compare yet: no song has been heard to its end with a plan.",
            "Songs kept before Seeker wrote the plan down with them, or learned from videos, cannot be compared.",
        ]
    as_planned = 0
    while songs:
        newest = songs[0]
        days = [song for song in songs if song is newest or same_song(newest, song)]
        songs = [song for song in songs if not any(song is day for day in days)]
        found = differences(days)
        if found == []:
            as_planned += 1
            continue
        lines.append(f"{newest.title or quoted(newest.slides[0])} ({date(newest.day)})")
        if found is None:
            lines.append("  - Sung too differently from the plan to say how.")
        for difference in found or []:
            what, fix = told(difference.change)
            lines.append(f"  - {what[0].upper()}{what[1:]}.")
            if difference.suggested:
                on = listed([date(day) for day in sorted(difference.days)])
                lines.append(f"    The same on {on}. Suggested: {fix}.")
            elif len(difference.days) > 1:
                lines.append(f"    On {len(difference.days)} of {difference.of} days. No change suggested.")
            else:
                lines.append("    Seen once. No change suggested.")
        lines.append("")
    lines.append(f"Sung as planned: {as_planned} {'song' if as_planned == 1 else 'songs'}.")
    return lines


def main() -> None:
    parser = argparse.ArgumentParser(prog="python -m seeker_ears.check", description=__doc__.split("\n")[0])
    parser.add_argument("library", type=Path)
    print("\n".join(report(parser.parse_args().library)))


if __name__ == "__main__":
    main()
