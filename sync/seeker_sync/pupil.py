"""A follower that goes on learning the speaker's shorthand while it follows.

It begins with what other sermons and a guide to this script told, and adds what the part that is already followed
shows. For a speaker who is new that is worth about as much as the guide, and the two add up.
"""

from collections.abc import Iterable, Mapping
from copy import copy

from .follower import Follower, Habits
from .glossary import with_guide
from .learn import Seen, look, meanings
from .script import Script
from .shorthand import pieces

FROM, EVERY = 200, 100
"""It learns anew after so many words, and then each time so many more were heard."""


class Pupil(Follower):
    def __init__(
        self, script: Script, habits: Habits | None = None, seen: Seen | None = None, guide: Iterable[Mapping] = ()
    ):
        """`seen`: what other sermons of this speaker showed. `guide`: see `glossary.py`."""
        self._script, self._others, self._guide = script, seen or Seen(), list(guide)
        self.heard: list[str] = []
        self.known = with_guide(meanings([self._others]), self._guide)
        super().__init__(script, habits, self.known)

    def explain(self, guide: Iterable[Mapping]) -> None:
        """A guide to the shorthand of this script came."""
        self._guide = list(guide)
        self._learn()

    def hear(self, spoken: str) -> None:
        for piece in pieces(spoken):
            super().hear(piece)
            self.heard.append(piece)
            if EVERY and len(self.heard) >= FROM and len(self.heard) % EVERY == 0:
                self._learn()

    def seen(self) -> Seen:
        """What this talk showed so far."""
        return look(self._script, self, self.heard)

    def _learn(self) -> None:
        self.known = with_guide(meanings([self._others, self.seen()]), self._guide)
        self.knows(self.known)

    def copy(self) -> "Pupil":
        other = super().copy()
        other.heard = copy(self.heard)
        return other
