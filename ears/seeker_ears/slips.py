"""Before a song: is there a slip in the arrangement or the deck that came back every time it was sung? Two slides the
wrong way round, or one that is missing. The people at the desk know such places by heart. Here the earlier Sundays
tell.

This only says so. The slides and their order stay as they came: a person corrects them, or not. `check.py` looks at
whole sections after the service; this looks at single slides while there is time to do something.
"""

from collections.abc import Iterator

from .afterwards import alike
from .letters import clean
from .session import Song

LEAST_TIMES = 2
MOST_OF_THEM = 2 / 3
MOST_OF_IT = 0.6
"""So much of the planned slides must have been sung on a day that is to count."""
MOST_SLIPS = 4


def _steps(a: list[int], b: list[int]) -> int:
    """How many slides must be put in, taken out or replaced to make `b` of `a`."""
    row = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        new = [i]
        for j, y in enumerate(b, 1):
            new.append(min(row[j] + 1, new[-1] + 1, row[j - 1] + (x != y)))
        row = new
    return row[-1]


def _otherwise(order: list[int], pairs: set[tuple[int, int]], deck: list[int]) -> Iterator[tuple[str, list[int]]]:
    for a, b in sorted(pairs):
        other = {a: b, b: a}
        yield f"slides {a + 1} and {b + 1} came the other way round", [other.get(k, k) for k in order]
    before = dict(zip(deck[1:], deck))
    behind = dict(zip(deck, deck[1:]))
    for at, slide in enumerate(order):
        k = before.get(slide)
        if k is not None and (at == 0 or order[at - 1] != k):
            yield f"slide {k + 1} was sung before slide {slide + 1} and is missing there", [*order[:at], k, *order[at:]]
        k = behind.get(slide)
        if k is not None and (at + 1 == len(order) or order[at + 1] != k):
            yield (
                f"slide {k + 1} was sung after slide {slide + 1} and is missing there",
                [*order[: at + 1], k, *order[at + 1 :]],
            )


def slips(song: Song) -> list[str]:
    """Where the earlier Sundays agree that `song` was sung otherwise than its order says, for people to read.

    Each is said only when it brings the order nearer to most of the last times and further from none.
    """
    words = {k: clean(text) for k, text in sorted(song.texts.items())}
    words = {k: text for k, text in words.items() if text}
    firsts: dict[str, int] = {}
    same = {k: firsts.setdefault(text, k) for k, text in words.items()}
    """Slides with the same words are one."""
    if any(slide not in words for slide in song.order):
        return []  # a slide without words is a break: its place is not known to the earlier Sundays
    planned = {same[k] for k in song.order}
    past = []
    for recording in song.earlier:
        sung: list[int] = []
        for text, _ in recording.starts:
            slide = firsts[text] if text in firsts else next((same[k] for k in words if alike(words[k], text)), None)
            if slide is not None and (not sung or sung[-1] != slide):
                sung.append(slide)
        if len(set(sung)) >= MOST_OF_IT * len(planned):
            past.append(sung)
    if len(past) < LEAST_TIMES:
        return []

    def far(order: list[int]) -> list[int]:
        return [_steps([same[k] for k in order], sung) for sung in past]

    found = []
    order = song.order
    pairs = {(min(a, b), max(a, b)) for a, b in zip(order, order[1:]) if same[a] != same[b]}
    deck = [k for k in words if same[k] == k]
    for _ in range(MOST_SLIPS):
        now = far(order)
        best = 0
        for what, new in _otherwise(order, pairs, deck):
            gains = [a - b for a, b in zip(now, far(new))]
            helped = sum(gain > 0 for gain in gains)
            if min(gains) >= 0 and helped >= max(LEAST_TIMES, MOST_OF_THEM * len(gains)) and sum(gains) > best:
                best, chosen = sum(gains), (what, new)
        if not best:
            break
        found.append(chosen[0])
        order = chosen[1]
    return found
