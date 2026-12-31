"""How a speaker leads into the next slide: "let's look at", "so here's the big idea".

Everybody has their own way of saying it, so none of it is written down here. It is learned from the sermons that were
followed, by counting which words were said where a mark was passed and which elsewhere, see `learn.py`.
"""

import math
from collections import Counter
from collections.abc import Iterable, Mapping

from .shorthand import plain

LAST = 6
"""So many words together lead into a slide."""
BEFORE, AFTER = 6, 4
"""They end among so many words before the mark was passed, and so many after."""
LEAST, DOUBT = 3, 8.0
"""Something that was said less often says nothing; and it has to be said more often than this to be believed."""


class Lately:
    """The last words, as what can be counted: each word, each two in a row, and how long ago the sentence began."""

    def __init__(self) -> None:
        self.since = 99
        """How many words ago the sentence began."""
        self._ended = True
        self._words: list[str] = []

    def hear(self, spoken: str) -> None:
        self.since = 0 if self._ended else self.since + 1
        self._ended = spoken.rstrip("\"'”’")[-1:] in (".", "?", "!")
        self._words = [*([] if self.since else ["^"]), *(self._words if self.since else []), plain(spoken)][-LAST:]

    def signs(self) -> set[str]:
        pairs = {f"{one} {next_}" for one, next_ in zip(self._words, self._words[1:])}
        return {*self._words, *pairs, f"#{min(self.since, 8)}"} - {""}


def count(heard: Iterable[str], passed: Iterable[int]) -> tuple[Counter[str], Counter[str]]:
    """The signs where marks were passed, and the others. `passed`: with which of the words `heard`."""
    near = {i for at in passed for i in range(at - BEFORE, at + AFTER)}
    lately, there, elsewhere = Lately(), Counter(), Counter()
    for i, word in enumerate(heard):
        lately.hear(word)
        (there if i in near else elsewhere).update([*lately.signs(), ""])  # "" counts the words themselves
    return there, elsewhere


def tell(there: Counter[str], elsewhere: Counter[str]) -> Mapping[str, float]:
    """How much each sign speaks for a new slide."""
    if not there[""] or not elsewhere[""]:
        return {}
    share = there[""] / (there[""] + elsewhere[""])
    found = {}
    for sign in there.keys() | elsewhere.keys():
        times = there[sign] + elsewhere[sign]
        if sign and times >= LEAST:
            here = (there[sign] + DOUBT * share) / (times + DOUBT)
            found[sign] = math.log(here / (1 - here)) - math.log(share / (1 - share))
    return found
