"""Two last checks before a slide changes: proof for a move nobody planned, and that this is the song at all."""

from collections import deque

from .timekeeper import Due

PROOF = 9
"""Letters in a row of a slide's own words, or of the song, that count as hearing it."""


class Proof:
    """A move the plan does not have waits until that slide's own words were heard. It lapses when something else is
    wanted."""

    def __init__(self, order: list[int], letters: dict[int, int], shown: int):
        self._planned = set(zip(order, order[1:]))
        self._letters = letters
        self.shown = self._want = shown
        self._before: int | None = None
        self._heard: dict[int, int] = {}
        self._why = ""

    def moved(self, slide: int) -> None:
        self.shown = self._want = slide
        self._before = None

    def _allowed(self) -> bool:
        step = (self.shown, self._want)
        if step in self._planned or (self._want == self._before and step[::-1] in self._planned):
            return True
        return self._heard.get(self._want, 0) >= min(PROOF, 0.8 * self._letters.get(self._want, 0)) > 0

    def _try(self, at: float) -> list[Due]:
        if self._want == self.shown or not self._allowed():
            return []
        self._before, self.shown = self.shown, self._want
        return [Due(at, self.shown, self._why)]

    def want(self, due: Due) -> list[Due]:
        self._want, self._why = due.slide, due.why
        return self._try(due.at)

    def hear(self, now: int, heard: dict[int, int]) -> list[Due]:
        self._heard = heard
        return self._try(now)


class InSong:
    """Nothing changes while people talk: some of the song's words must have been heard in the last half minute, or,
    once the last slide has been up, just now."""

    def __init__(self, order: list[int], shown: int):
        self._order = order
        self.shown = self._want = shown
        self._place = 0
        self._open = self._lately = False
        self._runs: deque[tuple[int, int]] = deque()
        self._why = ""

    def _find(self) -> None:
        self._place = next(
            (q for q in range(self._place + 1, len(self._order)) if self._order[q] == self._want), self._place
        )

    def moved(self, slide: int) -> None:
        if slide != self.shown:
            self._want = slide
            self._find()
        self.shown = self._want = slide

    @property
    def open(self) -> bool:
        return self._open or (self._lately and self._place < len(self._order) - 1)

    def _try(self, at: float) -> list[Due]:
        if self._want == self.shown or not self.open:
            return []
        self._find()
        self.shown = self._want
        return [Due(at, self.shown, self._why)]

    def want(self, due: Due) -> list[Due]:
        self._want, self._why = due.slide, due.why
        return self._try(due.at)

    def hear(self, now: int, run: int) -> list[Due]:
        self._runs.append((now, run))
        while self._runs[0][0] <= now - 30_000:
            self._runs.popleft()
        self._open = run >= PROOF
        self._lately = any(r >= PROOF for _, r in self._runs)
        return self._try(now)
