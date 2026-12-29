"""The band leaves the sheet: what is plainly heard is another slide than the one that is up.

A `Session` goes on with the sheet and needs long proof to leave it. This only looks at the last seconds, and only at
slides that may well come here: those that have followed the slide before this one, on today's sheet or on an earlier
Sunday. The session is told nothing: as soon as it has a new slide itself, that one is up. Telling it was tried, and it
did worse; so did looking at every slide of the song, which put up more wrong ones.
"""

from collections.abc import Callable
from functools import cached_property

import numpy as np

from .afterwards import alike
from .letters import SYMBOLS, clean, packed
from .session import Song

SECOND = 50
"""Rows."""
LATELY_S = 10
SETTLED_S = 0.5
"""What is heard so soon after a slide came up may still be the one before."""
LEAST_S = 1.5
LEAST, MORE, STILL = 9, 5, 4
"""Points a likely slide must have, how many more than the slide that is up, and what that one may have at most."""
ON_LEAST, ON_MORE, ON_LATELY_S = 5, 3, 5
"""The same once the sheet is left: from there on slides are found by ear."""


class Ways:
    """Which slides have followed which."""

    def __init__(self, song: Song):
        self._song = song
        texts = {k: clean(text) for k, text in song.texts.items()}
        self.texts = {k: packed(text) for k, text in texts.items() if text}
        self._words = {k: text for k, text in texts.items() if text}

    @cached_property
    def _after(self) -> dict[int, set[int]]:
        after: dict[int, set[int]] = {}
        order = [k for k in self._song.order if k in self._words]
        orders = [order]
        firsts: dict[str, int] = {}
        for k, text in self._words.items():
            firsts.setdefault(text, k)
        known: dict[str, int | None] = dict(firsts)
        for recording in self._song.earlier:
            for text, _ in recording.starts:
                if text not in known:
                    known[text] = next((k for k, mine in self._words.items() if alike(mine, text)), None)
            sung = [known[text] for text, _ in recording.starts]
            of_today = [k for k in sung if k is not None]
            if len(of_today) >= 0.7 * len(sung) and len(set(of_today)) >= 0.5 * len(set(order)):
                orders.append(sung)
        for each in orders:
            for a, b in zip(each, each[1:]):
                if a is not None and b is not None:
                    after.setdefault(a, set()).add(b)
        return after

    def after(self, slide: int) -> set[int]:
        return self._after.get(slide, set())

    def others(self, slide: int) -> set[int]:
        """Every slide with other words than this one."""
        return {k for k, text in self._words.items() if text != self._words.get(slide)}


class Leaving:
    """Tell it what should be up with `follow`, and once a second what was heard with `hear`. Seconds."""

    def __init__(self, likeness: Callable[[str, np.ndarray], float]):
        self._likeness = likeness
        self._heard: dict[int, np.ndarray] = {}
        self._ways: dict[int, Ways] = {}
        self._now: tuple[int, int] | None = None
        """The song and the slide that should be up."""
        self._before: int | None = None
        self._since = 0.0
        self.instead: int | None = None
        """The slide that is up in its place."""

    def rows(self, now: int, rows: np.ndarray) -> None:
        """The last second is heard badly at first: it is read once more a second later."""
        for back in (2, 1):
            part = rows[len(rows) - back * SECOND : len(rows) - (back - 1) * SECOND]
            if len(part):
                self._heard[now - back] = part.argmax(1)
        self._heard = {at: top for at, top in self._heard.items() if at >= now - LATELY_S - 2}

    def _letters(self, since: float, now: int) -> str:
        seconds = [self._heard[at] for at in range(int(since), now) if at in self._heard]
        if not seconds:
            return ""
        top = np.concatenate(seconds)
        new = np.concatenate([[True], top[1:] != top[:-1]])
        return "".join(SYMBOLS[s] for s in top[new] if (SYMBOLS[s] or " ") != " ")

    def follow(self, now: float, song: int | None, slide: int | None) -> None:
        """This slide is due now, or nothing, or something that is not sung."""
        should = (song, slide) if song is not None and slide is not None else None
        if should == self._now:
            return
        same_song = should and self._now and should[0] == self._now[0]
        self._before = (self._now[1] if self.instead is None else self.instead) if same_song else None
        self._now, self._since, self.instead = should, now, None

    def forget(self) -> None:
        """Somebody decided what is up."""
        self._now = self._before = self.instead = None

    def hear(self, now: int, number: int, song: Song) -> bool:
        """Whether another slide has to come up: `instead`, or none again."""
        if self._now is None or self._now[0] != number or now - self._since < LEAST_S:
            return False
        ways = self._ways.setdefault(id(song), Ways(song))
        slide = self._now[1]
        if slide not in ways.texts:
            return False
        if self.instead is not None:
            return self._go_on(now, slide, ways)
        if self._before is None:
            return False
        heard = self._letters(max(self._since + SETTLED_S, now - LATELY_S), now)
        if len(heard) < LEAST:
            return False
        up = self._likeness(heard, ways.texts[slide])
        if up > STILL:
            return False
        likely = ways.after(self._before) & ways.others(slide)
        points, best = self._best(heard, likely, ways)
        # What may come next anyway is the session's to find.
        coming, _ = self._best(heard, ways.after(slide) - likely, ways)
        return points >= LEAST and points - max(up, coming) >= MORE and self._put_up(now, best)

    def _go_on(self, now: int, slide: int, ways: Ways) -> bool:
        heard = self._letters(max(self._since + SETTLED_S, now - ON_LATELY_S), now)
        if len(heard) < ON_LEAST:
            return False
        up = self._likeness(heard, ways.texts[self.instead])
        points, best = self._best(heard, ({slide} | ways.after(self.instead)) & ways.others(self.instead), ways)
        if points < ON_LEAST or points - up < ON_MORE:
            return False
        if best == slide:
            self._before, self._since, self.instead = self.instead, now, None
            return True
        return self._put_up(now, best)

    def _best(self, heard: str, slides: set[int], ways: Ways) -> tuple[float, int | None]:
        points = ((self._likeness(heard, ways.texts[k]), k) for k in slides)
        return max(points, default=(0.0, None))

    def _put_up(self, now: int, slide: int | None) -> bool:
        self.instead, self._since = slide, now
        return True
