"""Which slides of the deck belong to which mark of the script.

Both are in order. A mark has one slide, and a reading that does not fit on one slide has more. A slide that is in no
mark, such as the title before the service, belongs to none.
"""

import math
import re
from collections.abc import Sequence

from .script import Mark, Script
from .shorthand import Learned, Lexicon, plain

VERSES = re.compile(r"(?:(\d{1,3})\s*:\s*)?(\d{1,3})[a-c]?(?:\s*[-\u2013\u2014]\s*(?:(\d{1,3})\s*:\s*)?(\d{1,3}))?")
SAME, NOT_SAME, ALONE, EMPTY = 6.0, -6.0, -1.0, -3.0
OTHER_CHAPTER = 3.0
"""A slide and a mark that name the same verses (a slip in the chapter does happen), or others; a slide that has no
mark; a mark that has no slide."""


def verses(text: str) -> tuple[int | None, int, int] | None:
    """Chapter, first and last verse."""
    found = VERSES.search(text)
    if not found:
        return None
    first = int(found[2])
    last = int(found[4]) if found[4] and not found[3] else first
    return (int(found[1]) if found[1] else None), first, max(first, last)


def _named_on(slide: str) -> tuple[int | None, int, int] | None:
    """A slide with verses has their place in the first words: "Luke 15:4-7 4 What man of you"."""
    found = re.match(r"\W*(?:[1-3]\s*)?[^\W\d_]+(?:\s+of\s+[^\W\d_]+)?\s+(\d{1,3}\s*:\s*\d.*)", slide)
    return verses(found[1]) if found else None


def pair(script: Script, slides: Sequence[str], learned: Learned | None = None) -> list[list[int]]:
    """For each mark the slides that belong to it, by their place in `slides`."""
    marks = script.marks
    if not marks:
        return []
    atoms, words = script.atoms(), len(script.words)
    ends = [mark.first for mark in marks[1:]] + [words]
    near = [[a for i, a in atoms if mark.first <= i < min(end, mark.last + 25)] for mark, end in zip(marks, ends)]
    lexicon = Lexicon(sorted({atom for of in near for atom in of}), learned)
    fits = [[_fit(mark, of, slide, lexicon) for slide in slides] for mark, of in zip(marks, near)]
    # best[s][m]: the slides before s are placed, and m is the last mark that was reached.
    best = [[-math.inf] * (len(marks) + 1) for _ in range(len(slides) + 1)]
    came: list[list[tuple[int, bool]]] = [[(0, False)] * (len(marks) + 1) for _ in range(len(slides) + 1)]
    best[0] = [EMPTY * m for m in range(len(marks) + 1)]
    for s in range(len(slides)):
        for m in range(len(marks) + 1):
            options = [(best[s][m] + ALONE, m, False)]
            if m:
                again = fits[m - 1][s] if marks[m - 1].reading else -math.inf
                options.append((best[s][m] + again, m, True))
                options += [(best[s][k] + EMPTY * (m - 1 - k) + fits[m - 1][s], k, True) for k in range(m)]
            best[s + 1][m], *step = max(options)
            came[s + 1][m] = (step[0], step[1])
    m = max(range(len(marks) + 1), key=lambda k: best[-1][k] + EMPTY * (len(marks) - k))
    found: list[list[int]] = [[] for _ in marks]
    for s in range(len(slides), 0, -1):
        before, placed = came[s][m]
        if placed:
            found[m - 1].insert(0, s - 1)
        m = before
    return found


def _fit(mark: Mark, atoms: list[str], slide: str, lexicon: Lexicon) -> float:
    on_slide = _named_on(slide)
    if mark.reading:
        asked = verses(mark.reading.rpartition(" ")[2])
        if not on_slide or not asked:
            return NOT_SAME
        if not (on_slide[1] <= asked[2] and asked[1] <= on_slide[2]):
            return NOT_SAME
        return SAME if asked[0] in (None, on_slide[0]) else OTHER_CHAPTER
    if on_slide:
        return NOT_SAME
    wanted, score = {lexicon.distinct.index(atom) for atom in atoms}, 0.0
    said = {plain(word) for word in slide.split()} - {""}
    for word in said:
        odds = max((how for i, how in lexicon.hear(word) if i in wanted), default=0.0)
        score += min(3.0, math.log(max(1.0, odds)) / 2)
    return min(SAME, 12 * score / (3 * max(6, len(said)))) - 1.0
