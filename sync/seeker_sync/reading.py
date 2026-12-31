"""Notices when verses are read from the screen. The script lacks them, but the slides have them word for word."""

from collections.abc import Sequence

from .shorthand import plain

SOON = 6
"""So many words of the slide may be left out or misheard between two that are heard."""
MEMORY = 0.9
BEGINS, ENDS = 0.6, 0.35
"""Of the last ten words or so, how many are the next ones on the slide."""


class Reading:
    def __init__(self, slides: Sequence[Sequence[str]]):
        """`slides`: for every mark the words on the slides that are read there; none for a mark without a reading."""
        self._texts = [[word for part in text for each in part.split() if (word := plain(each))] for text in slides]
        self._at = [-1] * len(slides)
        self._share = [0.0] * len(slides)
        self.now: int | None = None
        """The mark whose slides are being read."""

    def hear(self, word: str) -> int | None:
        for k, text in enumerate(self._texts):
            if not text:
                continue
            at, hit = self._at[k], 0
            soon = text[at + 1 : at + 1 + SOON]
            if word in soon:
                self._at[k], hit = at + 1 + soon.index(word), 1
            elif self._share[k] < 0.3 and word in text:
                self._at[k] = text.index(word)
            self._share[k] = MEMORY * self._share[k] + (1 - MEMORY) * hit
        if self.now is not None and self._share[self.now] < ENDS:
            self.now = None
        if self.now is None:
            top = max(range(len(self._share)), key=self._share.__getitem__, default=None)
            if top is not None and self._share[top] >= BEGINS:
                self.now = top
        return self.now

    @property
    def verse_word(self) -> int | None:
        """How far the reading is, in words of the slides."""
        return None if self.now is None else self._at[self.now]
