"""Hears when verses are announced: "Daniel chapter nine, verse one", "look at verse fifteen". They come up on the
screen then, not only once they are read."""

import re
from collections import deque
from collections.abc import Sequence

from .script import Mark
from .shorthand import ONES, TEENS, TENS, Lexicon, number, plain

AHEAD = 60
"""So many words of the script ahead at most is the reading that is announced."""
COUNTED = {*ONES, *TEENS, *TENS}
LABEL = re.compile(r"(?:(?P<book>.*?)\s)?(?:(?P<chapter>\d{1,3}):)?(?P<verse>\d{1,3})\D?.*")


class Announced:
    def __init__(self, marks: Sequence[Mark]):
        self._next: list[tuple[Mark, str, list[str], list[str]]] = []
        for mark in marks:
            if mark.reading and (found := LABEL.fullmatch(mark.reading)):
                chapter = number(found["chapter"]) if found["chapter"] else []
                self._next.append(
                    (mark, re.sub("[^a-z]", "", plain(found["book"] or "")), chapter, number(found["verse"]))
                )
        self._books = Lexicon(sorted({book for _, book, _, _ in self._next if book}))
        self._last: deque[str] = deque(maxlen=10)

    def hear(self, word: str, at: int) -> Mark | None:
        """The mark that is announced with this word. `at`: the word of the script where the speaker is."""
        self._last.append(word)
        said = list(self._last)
        for mark, book, chapter, verse in self._next:
            if not at < mark.first <= at + AHEAD:
                continue
            of = _after(said, ("chapter",))
            if of is not None and chapter and not _same(said[of:][: len(chapter)], chapter):
                continue  # another passage, only mentioned
            if (begins := _after(said, ("verse", "verses"))) is not None and _same(said[begins:], verse):
                return mark
            first = not any(c == chapter and m.first < mark.first for m, _, c, _ in self._next)
            if (
                first
                and book
                and of is not None
                and _same(said[of:], chapter)
                and self._named(book, said[max(0, of - 4) : of - 1])
            ):
                return mark
        return None

    def _named(self, book: str, said: list[str]) -> bool:
        return any(self._books.distinct[k] == book for word in said for k, _ in self._books.hear(word))


def _same(said: list[str], meant: list[str]) -> bool:
    """The end of a number is often clipped: "sevent" is seventeen."""
    return len(said) == len(meant) and all(
        one == other or (len(one) > 4 and one not in COUNTED and other.startswith(one))
        for one, other in zip(said, meant)
    )


def _after(said: list[str], names: tuple[str, ...]) -> int | None:
    """Where the words after the last of these begin."""
    names = (*names, *(name[1:] for name in names))  # and so is the beginning: "erse twelve"
    return next((i + 1 for i in range(len(said) - 1, -1, -1) if said[i] in names), None)
