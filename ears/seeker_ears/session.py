"""One song, from letter scores to slides: evidence, follower, timekeeper, and the checks.

A deck that repeats its chorus has the same words on several slides. In here they are one slide, known by the first of
them; which of them to show is settled last, by the place in the order.
"""

from dataclasses import dataclass, field

import numpy as np

from .checks import InSong, Proof, Talk
from .follower import STEP_MS, Follower, Report
from .letters import Evidence, clean
from .tempo import Tempo
from .timekeeper import Due, Timekeeper

OVER_MS = 3000
"""How long after its last word a song is over."""


@dataclass
class Song:
    texts: dict[int, str]
    """The words of each slide, by its number in the deck."""
    order: list[int]
    """The slides in the order planned, repeats included."""
    breaks: dict[tuple[int, int], int] = field(default_factory=dict)
    """Between a slide and the next planned one: how many times four measures nobody sings."""


@dataclass
class Step:
    report: Report
    due: list[Due]
    """What to show from now on until the next step, in order. A `slide` of None takes the words off."""
    in_song: bool
    over: bool
    """The last slide of the plan was sung to its end, and nothing of the song came after it."""
    measure: float | None


class Session:
    def __init__(self, song: Song, shown: int | None = None):
        texts = {k: clean(text) for k, text in song.texts.items()}
        texts = {k: text for k, text in texts.items() if text}
        if not texts:
            raise ValueError("no slide of this song has words Seeker can listen for")
        firsts: dict[str, int] = {}
        self._same = {k: firsts.setdefault(texts[k], k) for k in sorted(texts)}
        self._deck_order = [k for k in song.order if k in texts]
        self._copies: dict[int, list[int]] = {}
        for k, first in self._same.items():
            self._copies.setdefault(first, []).append(k)
        order = [self._same[k] for k in self._deck_order]
        texts = {k: text for k, text in texts.items() if self._same[k] == k}
        pairs = zip(self._deck_order, self._deck_order[1:])
        breaks = {q: song.breaks[pair] for q, pair in enumerate(pairs) if pair in song.breaks}
        self._place = self._deck_order.index(shown) if shown in self._deck_order else 0
        self.screen = shown
        """The slide on screen, by its number in the deck, as far as is known here."""
        shown = self._same.get(shown)
        self.evidence = Evidence(texts)
        self.follower = Follower(texts, order, shown)
        first = self.follower.shown
        words = {k: len(text.split()) for k, text in texts.items()}
        self.timekeeper = Timekeeper(self.follower.chain, len(order), words, breaks, first)
        self.proof = Proof(order, {k: len(text.replace(" ", "")) for k, text in texts.items()}, first)
        self.in_song = InSong(order, first)
        self.tempo = Tempo()
        self._nothing_shown = shown is None
        self._blanks: list[Due] = []
        self._singing_shown = False
        self.talk = Talk()
        self._talked = False

    def _tell(self, slide: int) -> None:
        self.timekeeper.moved(slide)
        self.proof.moved(slide)
        self.in_song.moved(slide)

    def moved(self, slide: int) -> None:
        """A person changed the slide: that is where the song is, or is about to be."""
        self._blanks = []
        self.screen = slide
        same = self._same.get(slide)
        self._nothing_shown = False
        if same is None:
            # An empty slide, or none. In the middle of a slide it is a break: what is still heard of that slide does
            # not bring it back. Before a slide is sung, it is only a wait for it.
            self._nothing_shown = not self._singing_shown
            return
        order = self._deck_order
        later = [q for q, k in enumerate(order) if k == slide and q >= self._place]
        places = later or [q for q, k in enumerate(order) if k == slide]
        if places:
            self._place = places[0]
        if same == self.follower.shown == self.in_song.shown:
            return  # it was known already
        self.follower.moved(same, self._place if places else None)
        self._tell(same)

    def screen_is(self, slide: int) -> None:
        """What was asked for did not happen: `slide` is still up. The place in the song stays as it was."""
        self._blanks = []
        self.screen = slide
        same = self._same.get(slide)
        self._nothing_shown = same is None
        if same is not None:
            self.follower.shown = same
            self._tell(same)

    def near(self, slide: int) -> int:
        """The same, for telling people where the song seems to be."""
        if self._same.get(self.screen) == slide:
            return self.screen
        places = [q for q, k in enumerate(self._deck_order) if self._same[k] == slide]
        later = [q for q in places if q > self._place]
        return self._deck_order[(later or places[-1:])[0]] if places else self._copies[slide][0]

    def _in_deck(self, slide: int) -> int:
        """Which of the slides with these words: the next in the order, else the nearest before."""
        places = [q for q, k in enumerate(self._deck_order) if self._same[k] == slide]
        if not places:
            return self._copies[slide][0]
        self._place = next((q for q in places if q > self._place), places[-1])
        return self._deck_order[self._place]

    def hear(self, t: int, rows: np.ndarray, sound: np.ndarray | None = None) -> Step | None:
        """`rows`: the letter scores of the last few seconds, up to `t`. `sound`: what is new since the last step."""
        if sound is not None:
            self.tempo.hear(sound)
        run, heard = self.evidence.hear(t, rows)
        report = self.follower.hear(t, rows)
        if report is None:
            return None
        now = report.now
        self._singing_shown = report.sure > 0.7 and report.slide == self.in_song.shown
        measure = self.tempo.measure(now)
        self.talk.hear(t, self.evidence)
        self.in_song.closed = self.talk.doubt >= 2
        # Talk teaches nothing about the song, and moves nothing.
        wanted = [] if self.talk.on else self.timekeeper.decide(report, measure, heard)
        self._blanks += [due for due in wanted if due.slide is None]
        wanted = [due for due in wanted if due.slide is not None]
        proven: list[Due] = []
        for due in [d for d in wanted if d.at <= now]:
            proven += self.proof.want(due)
        proven += self.proof.hear(now, heard)
        for due in [d for d in wanted if d.at > now]:
            proven += self.proof.want(due)
        shows: list[Due] = []
        for due in [d for d in proven if d.at <= now]:
            shows += self.in_song.want(due)
        shows += self.in_song.hear(now, run)
        for due in [d for d in proven if d.at > now]:
            shows += self.in_song.want(due)
        if self.talk.on and not self._nothing_shown:
            self._nothing_shown = True
            self._talked = True
            self._blanks = [Due(now, None, "talk", after=self.in_song.shown)]
        # After talk, most of the words being the song's is proof enough: rough singing seldom has nine letters right.
        back = self.in_song.open or (self._talked and self.talk.singing)
        if self._nothing_shown and not shows and back and report.sure > 0.7:
            if report.slide == self.in_song.shown:
                shows = [Due(now, report.slide, "heard")]
                self._place -= 1  # not the next of its kind: this one
            elif self._talked:  # they sing on from wherever they like
                self._tell(report.slide)
                shows = [Due(now, report.slide, "heard")]
        if shows:
            self._nothing_shown = self._talked = False
        due = self._with_blanks(now, shows)
        for each in due:
            if each.slide is not None:
                each.slide = self.screen = self._in_deck(each.slide)
            else:
                each.after = self.screen
        return Step(report, due, self.in_song.open, self._over(now), measure)

    def _over(self, now: int) -> bool:
        """Once the last planned slide was sung to its end: when somebody talks, or when it is the last by the count too
        and a moment has passed. A chorus that is taken once more begins sooner than that."""
        ended = self.timekeeper.ended(self._same[self._deck_order[-1]])
        if ended is None:
            return False
        at_last = self._place == len(self._deck_order) - 1
        return self.talk.on or (at_last and now > ended + OVER_MS)

    def _with_blanks(self, now: int, shows: list[Due]) -> list[Due]:
        """Blanks wait for their time, and lapse when their slide has left the screen by then."""
        out = list(shows)
        keep = []
        up = self.in_song.shown
        for blank in self._blanks:
            if blank.at >= now + STEP_MS:
                keep.append(blank)
            elif not any(show.at <= blank.at for show in shows) and (up == blank.after or shows):
                out.append(blank)
        self._blanks = keep
        return sorted(out, key=lambda due: due.at)
