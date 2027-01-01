"""Where in the script the speaker is.

A belief over every place in the script, renewed with each word heard. A word was either said beside the script, and
the place stays, or it is one of the next pieces of the script, some of them skipped. Rarely the speaker goes back a
little or leaves out a part. A second pass keeps the single likeliest way through, which says what of the script was
really said.

When hardly anything that is heard is in the script near the place, the speaker is off script: the place is held
there and is looked for close by first and then further on.
"""

from collections import deque
from collections.abc import Sequence
from copy import copy, deepcopy
from dataclasses import dataclass

import numpy as np

from .announced import Announced
from .leads import Lately
from .reading import Reading
from .script import Script
from .shorthand import Learned, Lexicon, frequencies, pieces, plain, together


@dataclass(frozen=True)
class Habits:
    """How a speaker treats a script. Chosen on past sermons, see the README."""

    beside: float = 0.75
    """How many of the spoken words are not in the script."""
    skip: float = 0.85
    """After a piece was skipped, how likely the next one is skipped too."""
    reach: int = 60
    """So many pieces can be skipped without that being a jump."""
    back: float = 0.01
    cut: float = 1e-5
    """Leaving out a part and going on further ahead; less likely the further."""
    jump: float = 1e-8
    """To anywhere, also far back."""
    trust: float = 0.6
    """Below 1, matches count for less than they would if each word stood alone."""
    wait: int = 4
    """The place moves far once that was believed for so many words. Until then it is only a guess."""
    steady: int = 8
    """So many words for a step back, however short. A step ahead is shown at once."""
    window: int = 40
    """Off script is told from so many words."""
    few: float = 0.5
    """So few telling words of the script among them, and it is off script."""


@dataclass
class Place:
    word: int
    """The last word of the script that was reached; -1 before the first."""
    said: list[int]
    """The words of the script that were heard, in order."""
    sure: float
    """How much of the belief is around `word`, 0 to 1."""
    guess: int | None = None
    """Where the speaker may have jumped to."""
    guess_sure: float = 0.0
    off: int = 0
    """Off script since so many words; 0 when on script."""


READ_SHARE = 0.5
ANNOUNCED_SHARE = 0.6
"""How much it counts that verses are announced."""
FRONT = 40
"""A first mark among so many words is where the speaker begins: the title and the main idea above it are not said."""
OPENING, OPENING_SHARE = 5, 0.6
"""It is shown after so many words."""
MID_SENTENCE = 0.4
"""A new point seldom begins there: how likely a mark is passed then, beside how likely it is otherwise."""
FRESH = 4
"""So many words after a sentence began it is not yet its middle."""
EVERYDAY, CARRIES, BEGINS = 7e-4, 0.05, 2
"""A word that is said so often, such as "by", hardly carries the place over a mark into the middle of what is next:
there is always one somewhere. Among the first pieces after the mark it counts: "As we ..."."""
LEADS_NEAR = 20
"""What was just said may lead into the next slide, if its mark is among so many words ahead."""
LEADS, EASIER, EASIER_FOR = 6.0, 10.0, 8
"""When it speaks so much for that, the mark is so many times easier to pass, for so many words. That alone does not
pass it: "the big idea" is often said well before the idea."""
TURNS, TURNS_SHARE = 8.0, 0.5
"""Verses are shown before any of their words are said, so what leads into them is enough."""
FREELY = 0.4
"""When somebody talks freely, a word that fits the script does so by chance: it moves the place so much less."""
FLOW, FOLLOWS = 10, 0.2
"""The script is followed when so much of what was believed after each of so many last words was told by them."""
READ_BACK = 30
NEAR = 12
FAR = 60
BACK = 25
CUT = 150
TELLING = 20.0
"""A word tells the place when it is so many times likelier there than anywhere."""
WORTH_SHOWING = 0.2
FAR_SURE = 0.5
"""It moves far only when it is so sure of the new place. In a prayer, say, no place is likely, and the likeliest means
nothing."""


class Follower:
    def __init__(
        self,
        script: Script,
        habits: Habits | None = None,
        learned: Learned | None = None,
    ):
        """`learned`: what other sermons showed of this speaker, see `learn.py`."""
        self.habits = habits or Habits()
        self._words = [i for i, _ in script.atoms()]
        names = [atom for _, atom in script.atoms()]
        distinct = sorted(set(names))
        self._written = script.conventions.said
        self._lexicon = Lexicon(distinct, together(learned, self._written))
        index = {atom: k for k, atom in enumerate(distinct)}
        kind = np.array([index[atom] for atom in names])
        self._where = [np.flatnonzero(kind == k) + 1 for k in range(len(distinct))]
        self._size = len(names) + 1  # place 0 is before the first word
        h = self.habits
        ahead = h.skip ** np.arange(h.reach)
        self._ahead = (1 - h.beside) * ahead / ahead.sum()
        self._counts: dict[str, int] = {}
        self._heard = 0
        self._before: list[int] = []
        self._marks = script.marks
        self._reading: Reading | None = None
        self._announced = Announced(script.marks)
        self._lately = Lately()
        self._leads, self._turns = (learned.leads, learned.verses) if learned else ({}, {})
        firsts = [mark.first for mark in script.marks]
        self._passed = np.concatenate([[0], np.searchsorted(firsts, self._words, side="right")])
        """For each place, how many marks are before it."""
        self._begins = np.searchsorted(self._passed, np.arange(len(firsts) + 1))
        """The place of the first piece after so many marks."""
        self._easier = 0, 0
        """Which mark, counted from 1, and until how many words were heard."""
        self._start(0)

    def knows(self, learned: Learned) -> None:
        """More became known of how this speaker writes and talks. The place stays."""
        self._lexicon = Lexicon(self._lexicon.distinct, together(learned, self._written))
        self._leads, self._turns = learned.leads, learned.verses

    def slides(self, of_marks: Sequence[Sequence[str]]) -> None:
        """For every mark the words on its slides. Where they are read aloud, that says where the speaker is."""
        self._reading = Reading([text if mark.reading else [] for mark, text in zip(self._marks, of_marks)])

    @property
    def reading(self) -> int | None:
        """The mark whose slides are being read aloud."""
        return self._reading.now if self._reading else None

    def _start(self, at: int) -> None:
        self._belief = np.zeros(self._size)
        self._belief[at] = 1.0
        self._best = np.full(self._size, -np.inf)
        self._best[at] = 0.0
        self._from: list[tuple[int, np.ndarray, np.ndarray]] = []
        self._shown, self._sure, self._waited = at, 1.0, 0
        self._guess, self._guess_sure = at, 0.0
        self._telling: deque[float] = deque(maxlen=self.habits.window)
        self._since = 0
        self._elsewhere: deque[float] = deque(maxlen=FLOW)
        """What the last words told where the speaker may have jumped to, as `_telling` does where the place is."""

    def copy(self) -> "Follower":
        """One that goes on from here by itself."""
        other = copy(self)
        other._counts, other._from = dict(self._counts), list(self._from)
        other._reading, other._announced = deepcopy(self._reading), deepcopy(self._announced)
        other._lately = deepcopy(self._lately)
        other._telling = deque(self._telling, self._telling.maxlen)
        other._elsewhere = deque(self._elsewhere, self._elsewhere.maxlen)
        return other

    def put(self, word: int) -> None:
        """A person says that the speaker is at this word."""
        self._before = [w for w in self.place().said if w < word]
        self._start(int(np.searchsorted(self._words, word, side="right")))

    def expect(self, first: int, last: int, share: float) -> None:
        """Something else than the words says that the speaker is between these words of the script. `share`: how much
        that counts beside all that was heard. Said again, it counts more, while no words speak against it."""
        low = int(np.searchsorted(self._words, first)) + 1
        high = max(low + 1, int(np.searchsorted(self._words, last, side="right")) + 1)
        there = float(self._belief[low:high].sum())
        self._belief *= 1 - share
        if there > 0.01:  # it is known where between them
            self._belief[low:high] *= 1 + share / (1 - share) / there
        else:
            self._belief[low] += share
            if (score := self._best.max() + np.log(share)) > self._best[low]:
                self._from.append((self._heard, np.array([low]), np.array([int(self._best.argmax())])))
                self._best[low] = score
        self._settle()

    def hear(self, spoken: str) -> None:
        for piece in pieces(spoken):
            word = plain(piece)
            self._lately.hear(piece)
            announced = self._announced.hear(word, self.word) if ANNOUNCED_SHARE else None
            if not self._read(word):
                self._hear(word)
            self._led()
            if announced:
                self.expect(announced.last, announced.last, ANNOUNCED_SHARE)
            elif self._heard == OPENING and self._marks and self.word < self._marks[0].first <= FRONT:
                self.expect(self._marks[0].first, self._marks[0].first, OPENING_SHARE)

    def _led(self) -> None:
        """What was just said may lead into the next slide."""
        ahead = next((mark for mark in self._marks if mark.first > self.word), None)
        if ahead and ahead.first - self.word <= LEADS_NEAR:
            leads = self._turns if ahead.reading else self._leads
            speaks = sum(leads.get(sign, 0.0) for sign in self._lately.signs())
            if ahead.reading and speaks > TURNS:
                self.expect(ahead.first, ahead.first, TURNS_SHARE)
            elif not ahead.reading and speaks > LEADS:
                self._easier = self._marks.index(ahead) + 1, self._heard + EASIER_FOR

    def _passing(self, word: str, at: np.ndarray, origins: np.ndarray) -> np.ndarray:
        """How likely it is, beside otherwise, that `word` passed a mark on the way to each place `at`."""
        likely = 1.0 if self._lately.since <= FRESH else MID_SENTENCE
        now, before = self._passed[at][:, None], self._passed[origins]
        if frequencies().get(word, 0.0) >= EVERYDAY:
            likely = np.where(at[:, None] - self._begins[now] >= BEGINS, CARRIES * likely, likely)
        likely = np.where(now > before, likely, 1.0)
        mark, until = self._easier
        return np.where((before < mark) & (now == mark), EASIER * likely, likely) if self._heard <= until else likely

    def _read(self, word: str) -> bool:
        """Whether it was read from the screen, where words of the script say nothing about the place."""
        if not self._reading:
            return False
        before, now = self._reading.now, self._reading.hear(word)
        if now is None:
            return False
        mark = self._marks[now]
        if now != before and READ_SHARE and mark.first >= self.word - READ_BACK:
            self.expect(mark.last, mark.last, READ_SHARE)
        self._heard += 1
        self._since = 0
        self._telling.append(1.0)
        return True

    def _hear(self, word: str) -> None:
        h = self.habits
        self._heard += 1
        self._counts[word] = self._counts.get(word, 0) + 1
        # A word this speaker says all the time tells less than it would from anyone else.
        usual = self._lexicon.often.get(word, 1e-6)
        here = self._counts[word] / (self._heard + 300)
        often = max(1.0, here / max(usual, 2e-4)) ** 0.5
        belief = h.beside * self._belief
        best = self._best + np.log(h.beside)
        told = there = 0.0
        fits = self._lexicon.hear(word)
        if fits:
            at = np.concatenate([self._where[k] for k, _ in fits])
            how = np.concatenate([np.full(len(self._where[k]), (odds / often) ** h.trust) for k, odds in fits])
            # From each of the `reach` places before, to each place that fits.
            origins = at[:, None] - 1 - np.arange(h.reach)[None, :]
            real = origins >= 0
            origins = np.maximum(origins, 0)
            passing = self._passing(word, at, origins)
            steps = np.where(real, self._belief[origins], 0.0) * passing
            here, away = _follows(self._telling), _follows(self._elsewhere)
            come = (steps * np.where(np.abs(origins - self._shown) <= FAR, here, away)) @ self._ahead
            held = how * (steps @ self._ahead - come)
            returns = at[:, None] + np.arange(BACK)[None, :]
            inside = returns < self._size
            returns = np.minimum(returns, self._size - 1)
            come += np.where(inside, self._belief[returns], 0.0).sum(1) * h.back / BACK
            onward = at - self._shown
            leaps = h.jump + np.where(onward > 0, h.cut / (1 + np.maximum(onward, 0) / CUT), 0.0)
            gained = how * (come + leaps)
            belief[at] += gained
            strong = np.concatenate([np.full(len(self._where[k]), odds >= TELLING) for k, odds in fits])
            fitted = (gained + held) * strong
            told = float((fitted * (np.abs(onward) <= FAR)).sum() / (belief.sum() + held.sum()))
            around = np.arange(max(0, self._guess - BACK), min(self._size, self._guess + BACK + 1))
            there = float(fitted[np.isin(at, around)].sum() / (belief[around].sum() + 1e-30))
            paths = np.where(real, self._best[origins], -np.inf) + np.log(self._ahead * passing)
            step = paths.argmax(1)
            rows = np.arange(len(at))
            score, origin = paths[rows, step], origins[rows, step]
            back = np.where(inside, self._best[returns], -np.inf) + np.log(h.back / BACK)
            step = back.argmax(1)
            better = back[rows, step] > score
            score = np.where(better, back[rows, step], score)
            origin = np.where(better, returns[rows, step], origin)
            top = int(self._best.argmax())
            far = self._best[top] + np.log(leaps)
            origin = np.where(far > score, top, origin)
            score = np.maximum(score, far) + np.log(how)
            moved = score > best[at]
            best[at[moved]] = score[moved]
            self._from.append((self._heard - 1, at[moved], origin[moved]))
        self._belief = belief / belief.sum()
        self._best = best - best.max()
        self._telling.append(told)
        self._elsewhere.append(there)
        self._since = 0 if told > 0.5 else self._since + 1
        self._settle()

    def _settle(self) -> None:
        total = np.concatenate([[0.0], np.cumsum(self._belief)])
        low = np.maximum(np.arange(self._size) - NEAR, 0)
        high = np.minimum(np.arange(self._size) + NEAR + 1, self._size)
        around = total[high] - total[low]
        middle = int(around.argmax())
        at = int(low[middle] + self._belief[low[middle] : high[middle]].argmax())
        # Two places that are about as likely would else take turns, and the highlight would flicker.
        step = at - self._shown
        patience = self.habits.wait if abs(step) > FAR else self.habits.steady if step < 0 else 0
        if -FAR <= step < 0 and self._passed[at] < self._passed[self._shown]:
            patience = 0  # a slide that came too early is worse than a step back
        if abs(step) > FAR and around[middle] < FAR_SURE:
            self._waited = 0  # it can only be guessed
        elif patience == 0 or self._waited >= patience:
            self._shown, self._waited = at, 0
        else:
            self._waited += 1
        self._sure = float(total[high[self._shown]] - total[low[self._shown]])
        apart = np.abs(np.arange(self._size) - self._shown) > FAR
        self._guess = int(np.where(apart, around, 0.0).argmax())
        self._guess_sure = float(around[self._guess]) if apart[self._guess] else 0.0

    @property
    def word(self) -> int:
        """The last word of the script that was reached."""
        return self._words[self._shown - 1] if self._shown else -1

    @property
    def sure(self) -> float:
        return self._sure

    @property
    def since(self) -> int:
        """How many words were heard since the last one that told the place."""
        return self._since

    @property
    def guess(self) -> int | None:
        """Where the speaker may have jumped to, if that is likely enough to show."""
        return self._words[self._guess - 1] if self._guess and self._guess_sure >= WORTH_SHOWING else None

    @property
    def off(self) -> int:
        """Since how many words the speaker is off script, 0 if not."""
        full = len(self._telling) == self.habits.window
        return self._since if full and sum(self._telling) < self.habits.few else 0

    def way(self) -> list[tuple[int, int]]:
        """The likeliest way through the script: each piece of it that was said, and by which of the words heard."""
        way, now = [], self._shown
        for heard, places, origins in reversed(self._from):
            i = int(np.searchsorted(places, now)) if _sorted(places) else -1
            if i < 0:
                hit = np.flatnonzero(places == now)
                i = int(hit[0]) if len(hit) else len(places)
            if i < len(places) and places[i] == now:
                way.append((now - 1, heard))
                now = int(origins[i])
        return way[::-1]

    def place(self) -> Place:
        said = sorted(set(self._before) | {self._words[piece] for piece, _ in self.way()})
        return Place(self.word, said, self._sure, self.guess, self._guess_sure, self.off)


def _follows(told: deque[float]) -> float:
    """How much a word counts that fits: 1 while the script is followed, `FREELY` when nothing was told lately."""
    last = list(told)[-FLOW:]
    return FREELY + (1 - FREELY) * min(1.0, sum(last) / FLOW / FOLLOWS) if len(last) == FLOW else 1.0


def _sorted(places: np.ndarray) -> bool:
    return len(places) < 2 or bool((places[1:] > places[:-1]).all())
