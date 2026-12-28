"""Last checks before a slide changes: proof for a move nobody planned, that this is the song at all, and that nobody
is talking."""

from collections import deque

from .follower import SLIDE_END, Report
from .letters import Evidence, runs
from .timekeeper import Due

PROOF = 9
"""Letters in a row of a slide's own words, or of the song, that count as hearing it."""
SURE, SURE_WORD = 0.9, 1
"""How sure the follower must be of a slide, and from which word on, to need no nine letters in a row."""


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
    once the last slide has been up, just now.

    After a long instrumental nine letters in a row take a few seconds, and the slide would be late. When the follower
    is very sure of the slide that is wanted, that is enough."""

    def __init__(self, order: list[int], shown: int):
        self._order = order
        self.shown = self._want = shown
        self._place = 0
        self._open = self._lately = False
        self.closed = False
        """Somebody seems to be talking."""
        self._plain: int | None = None
        """The slide that is plainly being sung."""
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
        return not self.closed and (self._open or (self._lately and self._place < len(self._order) - 1))

    def follows(self, report: Report) -> None:
        """Where the follower is in this step."""
        plain = report.sure >= SURE and SURE_WORD <= report.word < SLIDE_END
        self._plain = report.slide if plain else None

    def _try(self, at: float) -> list[Due]:
        plain = self._want == self._plain and not self.closed
        if self._want == self.shown or not (self.open or plain):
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


class Talk:
    """Somebody prays or speaks: words are heard, and most of them are not the song's.

    A single run of letters does not tell: a prayer borrows the song's words. The share of all letters does. In singing
    it is 0.87 as a rule, in prayers, announcements and sermons 0.35. Singing heard badly comes as low, but it is slower
    than talk, and its letters are guesses."""

    WINDOW_MS, SHORT_MS = 8000, 5000
    ENOUGH, FEW = 25, 15
    """Letters in the long and the short window below which nothing is said either way."""
    SHORT_RUN = 4
    LOW, HIGH = 0.5, 0.6
    RATE, CLEAR = 4.5, 0.8
    """Letters a second, and how sure they are on average, from which on it may be talk."""
    SURE_STEPS = 4

    def __init__(self) -> None:
        self.doubt = 0
        """For how many seconds on end the words have not been the song's."""
        self.on = False
        self.singing = False
        """Most words of the last seconds are the song's."""

    def hear(self, now: int, evidence: Evidence) -> None:
        # A little more than the window: a run that reaches into it counts whole.
        letters = evidence.letters(now - self.WINDOW_MS - 2000)
        own = [False] * len(letters)
        for i, run in enumerate(runs("".join(c for _, c, _ in letters), evidence.song)):
            if run >= self.SHORT_RUN:
                own[i - run + 1 : i + 1] = [True] * run

        def share(window: int, least: int) -> float | None:
            within = [mine for (at, _, _), mine in zip(letters, own) if at > now - window]
            return sum(within) / len(within) if len(within) >= least else None

        long, short = share(self.WINDOW_MS, self.ENOUGH), share(self.SHORT_MS, self.FEW)
        self.singing = short is not None and short >= self.HIGH
        if self.singing:
            self.on, self.doubt = False, 0
        elif long is not None and long < self.LOW and self._spoken(now, letters):
            self.doubt += 1
        elif not self.on:
            self.doubt = 0
        self.on = self.on or self.doubt >= self.SURE_STEPS

    def _spoken(self, now: int, letters: list[tuple[int, str, float]]) -> bool:
        sure = [sure for at, _, sure in letters if at > now - self.WINDOW_MS]
        return len(sure) >= self.RATE * self.WINDOW_MS / 1000 and sum(sure) / len(sure) >= self.CLEAR
