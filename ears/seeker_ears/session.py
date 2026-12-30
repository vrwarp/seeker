"""One song, from letter scores to slides: evidence, follower, timekeeper, and the checks.

A deck that repeats its chorus has the same words on several slides. In here they are one slide, known by the first of
them; which of them to show is settled last, by the place in the order.
"""

from dataclasses import dataclass, field

import numpy as np

from .checks import InSong, Plain, Proof, Rest, Talk
from .chords import RATE, Chords
from .earlier import Earlier, Recording
from .follower import STEP_MS, Follower, Report
from .learned import Learned
from .letters import Evidence, clean, longest_run, packed
from .tempo import Tempo
from .timekeeper import AHEAD_MS, Due, Timekeeper

QUIET_MS = 4000
"""How long after its last letter a song is over."""
NEXT_MS = 8000
NEXT_RUN = 14
"""Letters in a row of the next song that count as hearing it. While a song is sung it never led by more than 8."""
UNHEARD_MS = 4000
"""So long without a letter, or with none that fit the song, and Seeker may go on by the band alone."""
SUNG_AFTER_MS = 1000
"""A word heard by the other model so long after the last letter: they do sing, and the letters are missing."""
WENT_ON_MS = 3000
"""So long it counts that the band went on in the song."""
FITS_RUN = 5
"""Letters in a row that the song has too. With fewer, what was heard is not to be used."""


@dataclass
class Song:
    texts: dict[int, str]
    """The words of each slide, by its number in the deck."""
    order: list[int]
    """The slides in the order planned, repeats included."""
    breaks: dict[tuple[int, int], float] = field(default_factory=dict)
    """Between a slide and the next planned one: how many times four measures nobody sings."""
    next: list[str] = field(default_factory=list)
    """The words of the song after this one, where it is known."""
    earlier: list[Recording] = field(default_factory=list)
    """The same song on other days."""
    sections: list[int] = field(default_factory=list)
    """Where in `order` each section begins. Empty: nobody knows."""


@dataclass
class Belief:
    slides: dict[int, tuple[float, float]]
    """Of each slide with words: how likely it is being sung, and how likely it is waited for."""
    off: float
    """How likely it is that nobody sings this song."""
    slide: int
    word: int
    sure: float
    talk: bool
    doubt: int
    in_song: bool


@dataclass
class Step:
    report: Report
    due: list[Due]
    """What to show from now on until the next step, in order. A `slide` of None takes the words off."""
    in_song: bool
    over: bool
    """The last slide of the plan was sung to its end, and nothing of the song came after it."""
    measure: float | None


def _starts(song: Song, sung: set[int]) -> list[int]:
    """Where each section begins once the slides without words are left out of the order."""
    starts, place, new = [], 0, False
    for at, slide in enumerate(song.order):
        new = new or at in song.sections
        if slide in sung:
            if new:
                starts.append(place)
            place, new = place + 1, False
    return starts


class Session:
    def __init__(self, song: Song, shown: int | None = None, before: np.ndarray | None = None):
        """`before`: the sound just before the song's clock begins, if there is any."""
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
        sections = _starts(song, set(texts))
        texts = {k: text for k, text in texts.items() if self._same[k] == k}
        pairs = zip(self._deck_order, self._deck_order[1:])
        breaks = {q: song.breaks[pair] for q, pair in enumerate(pairs) if pair in song.breaks}
        self._place = self._deck_order.index(shown) if shown in self._deck_order else 0
        self.screen = shown
        """The slide on screen, by its number in the deck, as far as is known here."""
        shown = self._same.get(shown)
        self.evidence = Evidence(texts)
        self.follower = Follower(texts, order, shown, sections=sections)
        first = self.follower.shown
        words = {k: len(text.split()) for k, text in texts.items()}
        self.chords = Chords()
        self._earlier = Earlier(song.earlier, texts) if song.earlier else None
        if self._earlier and before is not None and len(before):
            chords = Chords()
            chords.hear(1000 * len(before) / RATE, before)
            self._earlier.after(chords.rows)
        when, length = (self._earlier.when, self._earlier.length) if self._earlier else (None, None)
        learned = Learned(lambda: self.chords.rows)
        self.timekeeper = Timekeeper(
            self.follower.chain, len(order), words, breaks, first, None, when, learned, self.evidence.opening, length
        )
        self.proof = Proof(order, {k: len(text.replace(" ", "")) for k, text in texts.items()}, first)
        self.in_song = InSong(order, first)
        self.plain = Plain(words, first)
        self.rest = Rest(order, breaks)
        self.tempo = Tempo()
        self._nothing_shown = shown is None
        self._blanks: list[Due] = []
        self._singing_shown = False
        self._next = packed("|".join(clean(text) for text in song.next)) if song.next else None
        self.talk = Talk()
        self._seen: set[int | None] = set()
        """The slides that have been up."""
        self._talked = False
        self.last_word: float | None = None
        """When the model for spoken words last heard one, on the song's clock. Whoever runs that model says so."""
        self._went_on: int | None = None
        """When the band last was heard to play the song as on an earlier day."""
        self._came: tuple[float, int] | None = None
        """When the words of the slide on screen were expected, and its place in the order."""

    def _tell(self, slide: int) -> None:
        self.timekeeper.moved(slide)
        self.proof.moved(slide)
        self.in_song.moved(slide)

    def moved(self, slide: int) -> None:
        """A person changed the slide: that is where the song is, or is about to be."""
        self.rest.forget()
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
            self.chords.hear(t, sound)
            if self._earlier:
                self._earlier.hear(self.chords.rows)
        run, heard = self.evidence.hear(t, rows)
        report = self.follower.hear(t, rows)
        if report is None:
            return None
        now = report.now
        self._singing_shown = report.sure > 0.7 and report.slide == self.in_song.shown
        measure = self.tempo.measure(now)
        self.talk.hear(t, self.evidence)
        if self.talk.doubt and not self._nothing_shown and self._band_goes_on(now) and self.talk.on:
            self.talk.anew()
        self.in_song.closed = self.talk.doubt >= 2
        self.in_song.follows(report)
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
        # With nothing up, most words being the song's is proof enough: rough singing seldom has nine letters right.
        # In a break the follower may grow sure of a slide by its place alone: that brings nothing back.
        back = (self.in_song.open or self.talk.singing) and not self.rest.counting(self.evidence.quiet_since())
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
        plain = self.plain.hear(report, heard, self.in_song, self.talk)
        if plain is not None and not any(each.slide is not None for each in due):
            due = [self._show_plain(now, plain)]
        self._find_break(report, measure, due)
        over = self._over(now)
        for each in due:
            self._came = (each.at + AHEAD_MS, self._place) if each.slide is not None else None
        if not any(each.slide is not None for each in due):
            due += self._go_on_unheard(now)
        return Step(report, due, self.in_song.open, over, measure)

    def belief(self, step: Step) -> Belief:
        """What is thought at the end of this step, for whoever takes a second look."""
        slides, report = self.follower.beliefs(), step.report
        talk = self.talk
        return Belief(
            slides,
            round(self.follower.off, 3),
            report.slide,
            report.word,
            report.sure,
            bool(talk.on),
            talk.doubt,
            bool(self.in_song.open),
        )

    def _band_goes_on(self, now: int) -> bool:
        """The band plays on in the song as on an earlier day: what sounds like talk is singing badly heard.

        To be asked every second while there is doubt: a single second tells nothing, and nor do the first ones of a
        new slide."""
        order, place = self._deck_order, self._place
        if self._earlier and 0 <= place < len(order) - 1:
            if self._earlier.played(now, place, self._same[order[place]], self._same[order[place + 1]]):
                self._went_on = now
        return self._went_on is not None and now - self._went_on <= WENT_ON_MS

    def _go_on_unheard(self, now: int) -> list[Due]:
        """They sing, but the letters are of no use: go on along the plan as the band did on an earlier day."""
        if not self._sung_unheard(now) or not self._earlier or not self._came:
            return []
        began, place = self._came
        order = self._deck_order
        if self._nothing_shown or self.talk.on or place != self._place or place + 1 >= len(order):
            return []
        shown, to = self._same[order[place]], self._same[order[place + 1]]
        if shown == to or self.timekeeper.breaks.get(place, 0):
            return []
        at = self._earlier.when_unheard(now, began, shown, to)
        if at is None or not -1500 < at - AHEAD_MS - now < STEP_MS:
            return []
        self.moved(order[place + 1])
        self._place = place + 1
        self._came = (at, self._place)
        return [Due(float(max(now, at - AHEAD_MS)), self.screen, "unheard")]

    def _sung_unheard(self, now: int) -> bool:
        """No letters come, or none that fit the song, and yet they sing.

        That they sing must be known from the other model. Without letters alone it is a rest as a rule, and then this
        would run ahead of the band."""
        if self.last_word is None:
            return False
        since, quiet = now - UNHEARD_MS, self.evidence.quiet_since()
        if quiet < since:
            return self.last_word > quiet + SUNG_AFTER_MS
        return self.last_word > since and longest_run(self.evidence.text(since), self.evidence.song) < FITS_RUN

    def _find_break(self, report: Report, measure: float | None, due: list[Due]) -> None:
        """Adds to `due` what comes of a break that the plan has and nobody had found the place of."""
        if any(each.slide is not None for each in due):
            self.rest.forget()
        held = self.talk.on or self.in_song.closed
        quiet = self.evidence.quiet_since()
        begins, after = self.rest.hear(report, quiet, self._place, measure, self.timekeeper, held)
        if begins and not self._nothing_shown:
            self._nothing_shown = True
            due.append(Due(report.now, None, "break", after=self.screen))
        if after is not None:
            at, self._place = after
            self.screen = self._deck_order[self._place]
            slide = self._same[self.screen]
            self.follower.moved(slide, self._place)
            self._tell(slide)
            self._blanks = []
            self._nothing_shown = self._talked = False
            due.append(Due(at, self.screen, "break"))

    def _show_plain(self, now: int, slide: int) -> Due:
        """The song is on `slide`, planned or not: everything goes on from there, and no blank is due any more."""
        self.timekeeper.plainly_on(slide)
        self.follower.plainly_on(slide)
        self.proof.moved(slide)
        self.in_song.moved(slide)
        self._blanks = []
        self._nothing_shown = self._talked = False
        self.screen = self._in_deck(slide)
        return Due(now, self.screen, "plain")

    def _over(self, now: int) -> bool:
        """The song is over when the next one is heard, or when its last slide was sung to its end and then it is quiet
        or somebody talks. A chorus that is taken once more begins sooner than that.

        The place alone does not prove the end: a last chorus sounds like the first. Nearly every slide must have been
        up too. Opening the next song in the middle of this one is far worse than opening it late."""
        self._seen.add(self.in_song.shown)
        last = self._same[self._deck_order[-1]]
        if self._next is not None:
            heard = "".join(letter for _, letter, _ in self.evidence.letters(now - NEXT_MS))
            run = longest_run(heard, self.evidence.song)
            other = longest_run(heard, self._next)
            if other >= max(NEXT_RUN, run + 3):
                return True
        if self.in_song.shown != last or self.timekeeper.ended(last) is None:
            return False
        planned = {self._same[k] for k in self._deck_order}
        if 8 * len(planned - self._seen) > len(planned):
            return False
        ahead = self._deck_order[self._place + 1 :]
        if any(self._same[k] != last for k in self._deck_order[self._place :]):
            return False
        # A last slide planned twice in a row may be sung once, but it gets the time to come again.
        return self.talk.on or self.evidence.quiet_since() < now - QUIET_MS * (2 if ahead else 1)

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
