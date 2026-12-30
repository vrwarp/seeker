"""When is the next slide due? Shortly before its first word: a slide that comes with its words is late.

In order of trust: an earlier recording of the song says so, which is believed even before the slide's end is near; two
earlier recordings agree on how long the slide takes, which counts once half of its words were heard; the
same slide led to the same next one before, so it will take as long again; the slide's last letter was heard, and the
next begins after the usual gap; its last words are near, at the pace of the singing. The last two are then put on a
whole number of measures from where the slide began, because songs are built that way.

When no earlier recording is sure, all of these are weighed together by a small learned model (`learned.py`), with where
the music sounds as it did earlier in the song. When it is sure enough, it moves the slide by itself.

A break marked in the plan (a turnaround, an instrumental) takes the words off the screen, and the next slide comes
after so many measures.
"""

from collections.abc import Callable
from dataclasses import dataclass, field
from statistics import median

from .follower import SLIDE_END, STEP_MS, Report
from .learned import Heard, Learned

AHEAD_MS = 900
"""How long before its first word a slide should be up. 0.6 to 1.2 s is right, more is early, less than 0.1 is late."""
BREAK_MEASURES = 4
FIRST_WORD_MS = 4000
"""How long a slide's first word is waited for, when no other was heard after it."""
LONG_MEASURE_MS = 3700
"""A measure longer than this is two, for counting breaks."""


@dataclass(frozen=True)
class Settings:
    gap: int = 500
    """Between two slides, until three have been measured, ms."""
    max_wait: int = 5000
    hold: int = 3000
    """How long a planned move waits for its words or an estimate."""
    fit: int = 4000
    """How far from the estimate a whole number of measures may be."""
    odd: int = 1500
    """What an odd number of measures costs, ms, and what a length seen every time is worth."""
    seen: int = 1500
    proof: int = 9
    other: int = 15
    """Letters in a row that end a long break: for the slide after it, and for any other."""
    sure: float = 0.4
    """How likely in time a slide must be for the learned timing to show it by itself."""
    blank_after: int = 1700
    """How long the last words stay when a break begins."""


@dataclass
class Visit:
    """One time through a slide: when each of its words began."""

    number: int
    place: int
    words: dict[int, int] = field(default_factory=dict)

    @property
    def furthest(self) -> int:
        return max((w for w in self.words if w != SLIDE_END), default=0)


@dataclass
class Due:
    """What the timekeeper wants on screen. `slide` None: no words."""

    at: float
    slide: int | None
    why: str
    after: int | None = None
    """For a blank: the slide it takes off. It lapses when another is up by then."""


@dataclass
class _LongBreak:
    before: int
    after: int
    began: float
    until: float
    want: int


class Timekeeper:
    def __init__(
        self,
        chain: list[int],
        planned: int,
        words: dict[int, int],
        breaks: dict[int, float] | None = None,
        shown: int | None = None,
        settings: Settings | None = None,
        earlier: Callable[[float, int, float | None, int, int], float | None] | None = None,
        learned: Learned | None = None,
        opening: Callable[[int, int, float], int | None] | None = None,
        length: Callable[[int, int], float | None] | None = None,
    ):
        """`breaks`: after which places of the plan nobody sings, and for how many times four measures (a half: two).
        `earlier`: asks an earlier recording of the song when a slide begins; see `earlier.py`.
        `opening`: when the first word of a slide was really heard, between two moments; see `Evidence.opening`.
        `length`: how long a slide took before the next one on earlier Sundays."""
        self.s = settings or Settings()
        self.chain, self.planned, self.words, self.breaks = chain, planned, words, breaks or {}
        self._earlier = earlier
        self._learned_timing = learned
        self._opening = opening
        self._length = length
        self._openings: dict[tuple[int, int, float], int] = {}
        self._sure = 0.0
        self.shown = chain[0] if shown is None else shown
        self._visits: list[Visit] = []
        self._count = 0
        self._learned: set[tuple[int, int]] = set()
        self._paces: list[float] = []
        self._gaps: list[float] = []
        self._lengths: list[float] = []
        self._pairs: dict[tuple[int, int], list[tuple[dict[int, int], float]]] = {}
        self._waiting: tuple[int, float] | None = None
        self._led: Visit | None = None
        self._break: _LongBreak | None = None
        self._blanks: list[float] = []
        self._due: list[Due] = []

    def moved(self, slide: int) -> None:
        """A person changed the slide."""
        self.shown = slide
        self._waiting = self._break = None

    def plainly_on(self, slide: int) -> None:
        """`slide` is being sung, whatever was planned. A visit that already led to its next slide may do so again."""
        self.moved(slide)
        self._led = None

    # --- what was sung when ---------------------------------------------------------------------------------------

    @property
    def _pace(self) -> float:
        return median(self._paces[-40:]) if self._paces else 400

    def _began(self, visit: Visit) -> float | None:
        words = [w for w in visit.words if w != SLIDE_END]
        if not words:
            return None
        if 0 in words and self._opening:
            return self._first_heard(visit)
        return visit.words[min(words)] - min(words) * self._pace

    def _first_heard(self, visit: Visit) -> int:
        """In a rest the follower is on the next slide's first word already, long before it is sung. The word begins
        with the first of its letters that is heard. Without this, every rest would look short."""
        thought = visit.words[0]
        until = min((at for word, at in visit.words.items() if word), default=thought + FIRST_WORD_MS)
        key = (visit.number, thought, until)
        if key not in self._openings:  # letters are not kept for the whole song
            heard = self._opening(self.chain[visit.place], thought - 100, until)
            self._openings[key] = thought if heard is None else max(thought, heard)
        return self._openings[key]

    def _note(self, report: Report) -> list[Visit]:
        """Write down when words began. What was noted for the same moments before is replaced: this is heard better."""
        for visit in self._visits[-4:]:
            visit.words = {w: at for w, at in visit.words.items() if at < report.since}
        trail = report.trail
        for i, (at, place, word) in enumerate(trail):
            until = trail[i + 1][0] if i + 1 < len(trail) else 1e12
            if place < 0 or (until - at < 60 and word != SLIDE_END):
                continue
            visit = self._visits[-1] if self._visits else None
            if visit is None or visit.place != place or self._starts_again(visit, word, at):
                visit = self._recent(place, word, at)
                if visit is None:
                    self._count += 1
                    visit = Visit(self._count, place)
                    self._visits.append(visit)
            if i == 0 and at == report.since and word in visit.words:
                continue
            visit.words.setdefault(word, at)
        self._visits = [v for v in self._visits if v.words or v is self._visits[-1]]
        return [v for v in self._visits if self._real(v)]

    def _real(self, visit: Visit) -> bool:
        """More than a stray letter in the silence."""
        words = [w for w in visit.words if w != SLIDE_END]
        return len(words) >= min(3, self.words.get(self.chain[visit.place], 3))

    @staticmethod
    def _starts_again(visit: Visit, word: int, at: int) -> bool:
        return word != SLIDE_END and bool(visit.words) and word + 3 < visit.furthest and at > max(visit.words.values())

    def _recent(self, place: int, word: int, at: int) -> Visit | None:
        """A visit just left, when the belief only wavered."""
        found = [
            v
            for v in self._visits[-4:]
            if v.place == place
            and v.words
            and at - max(v.words.values()) < 4000
            and not (word < 3 and v.furthest > word + 3)
        ]
        return found[-1] if found else None

    def _doubtful(self, visits: list[Visit]) -> bool:
        """The last slide is not the one planned after the slide before it, and few of its words were heard. A slide of
        one or two words is easily heard inside another; nothing is timed from it."""
        if len(visits) < 2:
            return False
        before, visit = visits[-2:]
        return visit.place not in (before.place, before.place + 1) and len(visit.words.keys() - {SLIDE_END}) < 3

    def _learn(self, now: int, visits: list[Visit]) -> None:
        """Slides that are over teach how long they take."""
        for a, b in zip(visits, visits[1:]):
            key = (a.number, b.number)
            if key in self._learned or min(b.words.values()) > now - 2500:
                continue
            self._learned.add(key)
            began, ended = self._began(a), self._began(b)
            if began is None or ended is None:
                continue
            self._pairs.setdefault((self.chain[a.place], self.chain[b.place]), []).append((dict(a.words), ended))
            self._lengths.append(ended - began)
            if SLIDE_END in a.words and -500 < ended - a.words[SLIDE_END] < 3000:
                self._gaps.append(ended - a.words[SLIDE_END])
            sung = sorted((w, at) for w, at in a.words.items() if w != SLIDE_END)
            self._paces += [
                min(1200, (t2 - t1) / (w2 - w1)) for (w1, t1), (w2, t2) in zip(sung, sung[1:]) if w2 - w1 <= 2
            ]

    def _times(self, visit: Visit | None, to: int | None) -> float:
        """The break between the slide shown and `to`: at this place, or, when the place is not known, at any."""
        places = [q for q in range(self.planned - 1) if self.chain[q] == self.shown and self.chain[q + 1] == to]
        if visit and visit.place in places:
            places = [visit.place]
        return max((self.breaks.get(q, 0) for q in places), default=0)

    @property
    def place(self) -> int | None:
        """Where in the chain the singing was heard last."""
        return next((v.place for v in reversed(self._visits) if self._real(v)), None)

    def resting_before(self, slide: int) -> bool:
        """A break is counted already, and `slide` comes after it."""
        if self._break:
            return slide in (self._break.after, self._break.want)
        return self._waiting is not None and self._waiting[0] == slide

    def ended(self, slide: int) -> float | None:
        """When the last word of `slide` was sung, if it is the last thing sung."""
        visit = next((v for v in reversed(self._visits) if self._real(v)), None)
        if visit is None or self.chain[visit.place] != slide:
            return None
        count = self.words.get(slide, 1)
        whole = SLIDE_END in visit.words or visit.furthest >= count - 2
        return max(visit.words.values()) if whole else None

    # --- the estimate ---------------------------------------------------------------------------------------------

    def _estimate(self, now: int, visit: Visit, to: int, measure: float | None) -> tuple[float | None, str]:
        """When the first word of `to`, the next planned slide, will be sung."""
        words, count = visit.words, self.words.get(self.shown, 1)
        furthest = max((w for w in words if w != SLIDE_END), default=-1)
        times = self._times(visit, to)
        if times:
            if measure and furthest >= count - 3:
                return self._last_word(visit, count) + self.break_length(times, measure), "break"
            return None, ""
        if self._earlier and to != self.shown:
            at = self._earlier(now, visit.number, self._began(visit), self.shown, to)
            if at is not None:
                return at, "earlier"
            at = self._as_long_as_last_time(now, visit, to)
            if at is not None:
                return at, "earlier"
        again = self._as_before(visit, to)
        if len(again) >= 2:
            return median(again), "again"
        gap = self._gap
        if SLIDE_END in words:
            due, why = words[SLIDE_END] + gap, "end"
        elif furthest >= count - 3:
            due, why = max(words[furthest] + (count - furthest) * self._pace, now - 500) + gap, "pace"
        else:
            return None, ""
        began = self._began(visit)
        if measure and began is not None:
            whole = self._whole_measures(now, began, due, measure)
            if whole is not None:
                return whole, "measures"
        return due, why

    def _as_long_as_last_time(self, now: int, visit: Visit, to: int) -> float | None:
        """From where the slide began. In a rest that is sometimes heard seconds too soon: words must follow it."""
        length = self._length(self.shown, to) if self._length else None
        began = self._began(visit)
        if length is None or began is None or began + length < now - 500:
            return None
        return began + length if visit.furthest + 1 >= self.words.get(self.shown, 1) / 2 else None

    def _weighed(
        self, now: int, visit: Visit, to: int, measure: float | None, rule: float | None, why: str
    ) -> tuple[float | None, str]:
        """The rules' estimate and all other hints, weighed by the learned model."""
        began = self._began(visit)
        if began is None:
            return rule, why
        words = visit.words
        furthest = max(w for w in words if w != SLIDE_END)
        starts = [self._began(v) for v in self._visits if self._real(v)]
        found = self._learned_timing.when(
            Heard(
                now=now,
                began=began,
                count=self.words.get(self.shown, 1),
                furthest=furthest,
                last=max(words.values()),
                ended=words.get(SLIDE_END),
                at_furthest=words[furthest],
                gap=self._gap,
                pace=self._pace,
                measure=measure,
                lengths=self._lengths,
                again=self._as_before(visit, to),
                rule=rule,
                starts=sorted(at for at in starts if at is not None),
            )
        )
        if found is None:
            return None, ""
        up, self._sure = found
        return up + AHEAD_MS, "learned"

    @property
    def _gap(self) -> float:
        return median(self._gaps[-8:]) if len(self._gaps) >= 3 else self.s.gap

    def _as_before(self, visit: Visit, to: int) -> list[float]:
        """When `to` begins if this time goes as the last two times went."""
        return [
            at + ended - before[w]
            for before, ended in self._pairs.get((self.shown, to), [])[-2:]
            for w, at in visit.words.items()
            if w in before and w != SLIDE_END
        ]

    def _whole_measures(self, now: int, began: float, due: float, measure: float) -> float | None:
        lengths = [m * measure for m in range(1, 13) if began + m * measure > now - 500]
        if not lengths:
            return None
        seen = [round(x / measure) for x in self._lengths if abs(x / measure - round(x / measure)) < 0.3]

        def cost(length: float) -> float:
            m = round(length / measure)
            usual = seen.count(m) / len(seen) if len(seen) >= 3 else 0
            return abs(length - (due - began)) + self.s.odd * (m % 2) - self.s.seen * usual

        best = began + min(lengths, key=cost)
        return best if abs(best - due) < self.s.fit else None

    def _last_word(self, visit: Visit, count: int) -> float:
        furthest = max(w for w in visit.words if w != SLIDE_END)
        return visit.words[furthest] + (count - 1 - furthest) * self._pace

    @staticmethod
    def break_length(times: float, measure: float | None) -> float:
        measure = measure or 3000
        return BREAK_MEASURES * times * (measure / 2 if measure > LONG_MEASURE_MS else measure)

    # --- one step -------------------------------------------------------------------------------------------------

    def _show(self, at: float, slide: int, why: str) -> None:
        if slide != self.shown:
            self.shown = slide
            self._due.append(Due(float(at), slide, why))

    def _blank(self, at: float) -> None:
        self._blanks.append(at)
        self._due.append(Due(float(at), None, "break", after=self.shown))

    def decide(self, report: Report, measure: float | None, heard: dict[int, int]) -> list[Due]:
        """`measure`: its length now, ms. `heard`: the longest run of each slide's letters in the last 8 s."""
        self._due = []
        now, end = report.now, report.now + STEP_MS
        visits = self._note(report)
        self._learn(now, visits)
        visit = visits[-1] if visits else None
        due, why, to = None, "", None
        on_it = visit and self.chain[visit.place] == self.shown and visit.place + 1 < self.planned
        if on_it and not self._doubtful(visits):
            to = self.chain[visit.place + 1]
            due, why = self._estimate(now, visit, to, measure)
            if self._learned_timing and why != "earlier" and not self._times(visit, to):
                due, why = self._weighed(now, visit, to, measure, due, why)
            if to == self.shown:
                due = None
        after_break = why == "break"
        may_follow = {self.chain[q + 1] for q in range(self.planned - 1) if self.chain[q] == self.shown}
        here = report.slide if report.sure > 0.7 else None

        for at, slide in report.events:
            if self._break:
                self._break.want = slide
                continue
            times = self._times(visit, slide)
            if times >= 2:
                length = self.break_length(times, measure)
                began = due - length if due is not None and after_break and to == slide else at - 1000
                until = max(at, began + length - AHEAD_MS)
                self._break = _LongBreak(self.shown, slide, at, until, slide)
                self._waiting = None
                self._blank(max(at, began + self.s.blank_after))
                continue
            if slide == self.shown:
                self._waiting = None
                continue
            if due is not None and slide == to:
                self._waiting = (slide, at)
                if after_break:
                    self._blank(max(at, due - self.break_length(times, measure) + self.s.blank_after))
                continue
            if slide in may_follow and here != slide:
                self._waiting = (slide, at)
                continue
            self._waiting = None
            self._show(at, slide, "heard")

        if self._break:
            self._in_break(now, end, heard)
        elif due is not None and why == "earlier":
            if self._led is not visit and due - AHEAD_MS < end:
                self._show(max(now, due - AHEAD_MS), to, why)
                self._waiting = None
                self._led = visit
        elif due is not None and why == "learned" and self._sure >= self.s.sure:
            if self._led is not visit and due - AHEAD_MS < end:
                self._show(max(now, due - AHEAD_MS), to, why)
                self._waiting = None
                self._led = visit
        elif self._waiting and self._waiting[0] == to and due is not None:
            slide, asked = self._waiting
            if after_break and not any(abs(at - asked) < 8000 for at in self._blanks):
                length = self.break_length(self._times(visit, to), measure)
                self._blank(max(now, due - length + self.s.blank_after))
            at = max(asked, due - AHEAD_MS)
            if not after_break:
                at = min(at, asked + self.s.max_wait)
            if at < end:
                self._show(max(at, now), slide, why)
                self._waiting = None
                self._led = visit
        elif self._waiting:
            slide, asked = self._waiting
            if here == slide or now >= asked + self.s.hold:
                self._show(max(now, asked), slide, "waited")
                self._waiting = None
        elif due is not None and why == "again" and self._led is not visit and now - 3000 < due - AHEAD_MS < end:
            self._show(max(now, due - AHEAD_MS), to, why)
            self._led = visit
        return self._due

    def _in_break(self, now: int, end: int, heard: dict[int, int]) -> None:
        """A long break ends by the count, or when words are plainly heard."""
        b = self._break
        settled = now > b.began + 1000
        if heard.get(b.after, 0) >= self.s.proof and settled:
            self._show(now, b.after, "heard")
            self._break = None
        elif b.want not in (b.after, b.before) and heard.get(b.want, 0) >= self.s.other and settled:
            self._show(now, b.want, "heard")
            self._break = None
        elif b.want == b.before and self.shown == b.after and heard.get(b.want, 0) >= self.s.proof:
            self._show(now, b.want, "heard")
            self._break = None
        elif b.until < end:
            self._show(max(now, b.until), b.after, "break")
        self._waiting = None
