"""Last checks before a slide changes: proof for a move nobody planned, that this is the song at all, and that nobody
is talking. And the other way round: a slide that is plainly sung comes up whatever the rest says."""

from collections import deque

from .follower import SLIDE_END, STEP_MS, Report
from .letters import Evidence, runs
from .timekeeper import AHEAD_MS, BREAK_MEASURES, Due, Timekeeper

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


class Plain:
    """A slide that is not up and is plainly being sung, for two steps in a row, is shown: whatever the plan, a planned
    break or `Proof` say. When a band leaves the plan, the right slide is often heard for seconds before those give way.

    The slide that was just left is heard on for a moment. It counts only when it was begun again, or when much of it
    is still to come and it has been gone for a while."""

    SURE, FIRST_WORD, LAST_WORDS = 0.8, 1, 2
    """How sure the follower must be, from which word on, and how many words before the end no longer count."""
    STEPS = 2
    RUN = 5
    """Letters in a row of the slide's own words that must have been heard."""
    BACK = 3
    """This many words further back than it had got, a slide was begun again."""
    LEFT, GONE_MS = 4, 1500
    """Words still to come after this one, and for how long it was gone, for a slide that was not begun again."""

    def __init__(self, words: dict[int, int], shown: int):
        self._words = words
        self._up = shown
        self._left: int | None = None
        """The slide that was up before this one, since when it is gone, and how far it had got."""
        self._left_at = self._left_word = 0
        self._again = False
        self._last: dict[int, int] = {}
        """The word each slide was last heard at."""
        self._slide: int | None = None
        self._steps = 0

    def hear(self, report: Report, heard: dict[int, int], in_song: InSong, talk: "Talk") -> int | None:
        """The slide to show, if there is one. `heard`: the longest run of each slide's letters in the last 8 s."""
        slide, word = report.slide, report.word
        if in_song.shown != self._up:
            self._left, self._left_at, self._again = self._up, report.now, False
            self._left_word = self._last.get(self._up, 0)
            self._up = in_song.shown
            self._slide, self._steps = None, 0
        count = self._words.get(slide, 1)
        sure = report.sure >= self.SURE and word < SLIDE_END
        if sure:
            got_to = max(self._last.get(slide, 0), self._left_word)
            if slide == self._left and word <= got_to - min(self.BACK, max(1, count - 2)):
                self._again = True
            self._last[slide] = word
        plain = sure and slide != self._up and self.FIRST_WORD <= word <= max(1, count - 1 - self.LAST_WORDS)
        plain = plain and not talk.on and not in_song.closed
        if plain and slide == self._left:
            goes_on = count - 1 - word >= self.LEFT and report.now - self._left_at >= self.GONE_MS
            plain = self._again or goes_on
        self._steps = (self._steps + 1 if slide == self._slide else 1) if plain else 0
        self._slide = slide if plain else None
        if self._steps < self.STEPS or heard.get(slide, 0) < self.RUN or not in_song.open or talk.doubt:
            return None
        return slide


class Rest:
    """Finds the place again when the singing stops. A chorus sung freely, or twice, can leave the follower at the wrong
    one, and the break marked after the right one is then never counted. When nobody has sung for two measures and the
    place is in doubt, a break after the slide last plainly heard is where the song is: the words come off, and the
    slide after the break comes up when it is over.

    A rest alone proves nothing: bands also rest where the plan does not say so."""

    MEASURES = 2
    """How long nobody sings before it is taken for the break."""
    SURE, FIRST_WORD = 0.7, 1

    def __init__(self, order: list[int], breaks: dict[int, float]):
        self._order, self._breaks = order, breaks
        self._sung: int | None = None
        """The slide last plainly heard."""
        self._done: set[int] = set()
        self._since = 0
        self._next: tuple[float, int] | None = None
        """When the break is over, and the place of the slide after it."""

    def forget(self) -> None:
        self._next = None

    def counting(self, quiet_since: int) -> bool:
        """The words are off for a break found here, and nobody has sung since."""
        return self._next is not None and quiet_since <= self._since

    def _break_after(self, at: int | None, place: int) -> int | None:
        """The place before the break, when the song may well be there. `at`: where in the plan the singing was
        heard last."""
        # A line sung freely may sound like another slide: then the slide on screen tells the place.
        at = next((q for q in (at, place) if q is not None and self._order[q : q + 1] == [self._sung]), None)
        if at is None:
            return None
        if at in self._breaks:  # the place is known, but the last words were not made out, and nobody began to count
            return at if place <= at and at not in self._done else None
        found = next((q for q in sorted(self._breaks) if q > at and self._order[q] == self._sung), None)
        if found is None or found in self._done:
            return None
        lost = place not in (at, at + 1)
        twice = all(k == self._sung for k in self._order[at:found])
        return found if lost or twice else None

    def hear(
        self, report: Report, quiet_since: int, place: int, measure: float | None, timekeeper: Timekeeper, held: bool
    ) -> tuple[bool, tuple[float, int] | None]:
        """Whether the words come off now, and the slide to show with its place in the plan. `quiet_since`: when the
        last letter was heard. `place`: the slide on screen, in the plan. `held`: somebody talks."""
        if report.sure > self.SURE and report.word >= self.FIRST_WORD:
            self._sung = report.slide
        if self._next and (quiet_since > self._since or held):
            self._next = None  # they sing on, or this is no break
        begins = False
        two = timekeeper.break_length(self.MEASURES / BREAK_MEASURES, measure)
        if self._next is None and not held and quiet_since > 0 and report.now - quiet_since >= two:
            at = self._break_after(timekeeper.place, place)
            after = self._order[at + 1] if at is not None else timekeeper.shown
            if after != timekeeper.shown and not timekeeper.resting_before(after):
                self._done.add(at)
                length = timekeeper.break_length(self._breaks[at], measure)
                self._since, self._next = quiet_since, (quiet_since + length - AHEAD_MS, at + 1)
                begins = True
        if self._next and self._next[0] < report.now + STEP_MS:
            until, at = self._next
            self._next = None
            return False, (max(float(report.now), until), at)
        return begins, None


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

    def anew(self) -> None:
        """It was no talk after all."""
        self.on, self.doubt = False, 0

    def _spoken(self, now: int, letters: list[tuple[int, str, float]]) -> bool:
        sure = [sure for at, _, sure in letters if at > now - self.WINDOW_MS]
        return len(sure) >= self.RATE * self.WINDOW_MS / 1000 and sum(sure) / len(sure) >= self.CLEAR
