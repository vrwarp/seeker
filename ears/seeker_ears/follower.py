"""Where are we in the song? A belief over every letter of the lyrics, moved along by how well each instant of sound
fits it. No words are guessed.

The lyrics are laid out as a chain of places: the slides in the order planned, then those the plan leaves out. Beside
each letter's own probability there is one for the gap after it, one for being in front of each place, and one for not
being in the song at all.

The numbers in `Settings` were found on practice services. Change one and measure again.
"""

from dataclasses import dataclass, field

import numpy as np

from .letters import BLANK, FRAME_MS, HOLD_MS, INDEX, SPACE

STEP_MS = 1000
"""How often the follower is asked."""
SLIDE_END = 99
"""Stands for a word's number once a slide's last letter is over."""


@dataclass(frozen=True)
class Settings:
    compute: int = 300
    """How long after the sound its scores are ready, ms."""
    second_look: int = 1500
    """This much of the end is gone over again each time, ms: it is heard better with what comes after it."""
    sharpness: float = 1.4
    floor: float = -8
    quiet: float = 0.9
    other_letter: float = 0.002
    off_letter: float = 0.02
    stay: float = 0.97
    skip_letter: float = 0.1
    skip_word: float = 0.02
    late_entry: float = 0.05
    to_off: float = 0.002
    back: float = 0.01
    leak: float = 2e-6
    plan: float = 0.97
    """How likely the plan is to hold at the end of a slide, when nobody said where the sections are."""
    plan_inside: float = 0.98
    plan_section_end: float = 0.85
    """The same where the sections are known: inside one, and at its end, where bands leave the plan far more often."""
    usual: float = 0.5
    """When it does not: how much goes to the slide that came next last time, or else the next in the deck."""
    exit_any: float = 0.15
    """The same where the sections are known, in parts: this much is shared by all places."""
    exit_usual: float = 0.25
    exit_usual_at_end: float = 0.15
    """For the slide that came next last time: inside a section, and at its end."""
    exit_again: float = 0.1
    exit_again_at_end: float = 0.2
    """For the same slide once more."""
    exit_section_again: float = 0.2
    exit_other_section: float = 0.3
    """At a section's end: for its start, and for the starts of all others, the nearer the likelier."""
    tail: int = 14
    """This many letters from its end, a slide counts as nearly over."""
    next: float = 0.75
    jump: float = 0.98
    near: int = 3
    slack: int = 300
    lead: int = 950
    clear: float = 0.7
    """How sure a place must be to say that the song came to it from the front."""
    reached: float = 0.9
    reached_word: int = 2
    reached_steps: int = 3
    """A place is reached when the follower was this sure of it for so many steps in a row, at this word or later."""
    far_back: int = 1
    """This many places before the front, a slide may simply be sung again. Only from further back is it moved."""


@dataclass
class Report:
    now: int
    """When this is known, on the sound's clock, ms."""
    slide: int
    word: int
    sure: float
    off: float
    """How likely it is that this is not the song."""
    events: list[tuple[float, int]] = field(default_factory=list)
    """Slides the follower would show, and when."""
    since: int = 0
    trail: list[tuple[int, int, int]] = field(default_factory=list)
    """From `since` on: (time, place, word) wherever the likeliest place or word changed. Place -1: off the song."""


class Follower:
    def __init__(
        self,
        texts: dict[int, str],
        order: list[int],
        shown: int | None = None,
        settings: Settings | None = None,
        sections: list[int] | None = None,
    ):
        """`sections`: where in `order` each section begins, if that is known. The slides of `order` all have words
        then."""
        self.s = settings or Settings()
        chain = order + [k for k in texts if k not in order]
        self.chain = [k for k in chain if texts[k]]
        self.planned = len([k for k in order if texts[k]])
        symbols, first, last, word_at, place_of = [], [], [], [], []
        for c, k in enumerate(self.chain):
            first.append(len(symbols))
            word = 0
            for letter in texts[k] + " ":
                symbols.append(INDEX[letter])
                word_at.append(word)
                place_of.append(c)
                word += letter == " "
            last.append(len(symbols) - 1)
        self.symbols, self.word_at, self.place_of = np.array(symbols), np.array(word_at), np.array(place_of)
        self.first, self.last = np.array(first), np.array(last)
        n, places = len(symbols), len(self.chain)
        self.words = [int(self.word_at[at]) + 1 for at in last]
        self.words_of = {k: self.words[c] for c, k in enumerate(self.chain)}
        self.next_place = np.array([c + 1 if c + 1 < self.planned else -1 for c in range(places)])

        self._same = np.zeros(n, bool)
        self._same[1:] = self.symbols[1:] == self.symbols[:-1]
        self._first = np.zeros(n, bool)
        self._first[self.first] = True
        ends = set(last)
        spaces = [i for i in range(n) if self.symbols[i] == SPACE and i not in ends]
        pairs = [(i, j + 1) for i, j in zip(spaces, spaces[1:]) if place_of[i] == place_of[j]]
        self._skip_from = np.array([i for i, _ in pairs], int)
        self._skip_to = np.array([j for _, j in pairs], int)
        self._second_word = np.array([i for i in range(1, n) if word_at[i] == 1 and word_at[i - 1] == 0], int)
        self._tail_from = [max(a, b - self.s.tail) for a, b in zip(first, last)]
        self._deck = [k for k in sorted(texts) if texts[k]]
        self._places: dict[int, list[int]] = {}
        for c, k in enumerate(self.chain):
            self._places.setdefault(k, []).append(c)

        # The belief: on a letter, in the gap after it, in front of a place, off the song.
        self._on, self._gap, self._before = np.zeros(n), np.zeros(n), np.zeros(places)
        self._before[0] = 0.5
        self._off = 0.5
        self._settled = None  # the same, as it stood `second_look` ago
        self._done = self._settled_done = 0
        self._trail: dict[int, tuple[int, int]] = {}

        self.shown = self.chain[0] if shown is None else shown
        self._followed_by: dict[int, int] = {}
        self._starts = sorted({0, *(q for q in sections if 0 <= q < self.planned)}) if sections else []
        self._holds = np.full(places, self.s.plan)
        """How likely the plan is to hold at the end of each place."""
        if self._starts:
            self._holds[:] = self.s.plan_inside
            self._holds[[q - 1 for q in [*self._starts[1:], self.planned]]] = self.s.plan_section_end
        self._last_slide = None
        self._usual = self._spread_all()
        self._heard = False
        self._at = None
        self._since = 0
        self._pace = 600.0
        self._plan = None
        self._place = 0
        self._front = 0
        """The furthest planned place the song has reached."""
        self._stayed = (0, 0)
        """The place the follower is sure of, and for how many steps in a row."""
        self._lengths: dict[tuple[int, int], dict[int, int]] = {}
        self._visit: dict[int, int] = {}
        self._previous = None
        self._ahead_of = None
        self._left_at = 0
        if shown is not None and shown != self.chain[0]:
            self.moved(shown)

    # --- what a person does ---------------------------------------------------------------------------------------

    def moved(self, slide: int, place: int | None = None) -> None:
        """A person put a slide up: that is where the song is, or is about to be. What Seeker thought the song had
        reached no longer counts, or it would undo the correction."""
        if slide not in self._places:
            return
        later = [c for c in self._places[slide] if c >= self._place]
        self._place = place if place is not None else (later or self._places[slide])[0]
        if self._place < self.planned:  # a slide outside the plan says nothing about how far the song is
            self._front = self._place
        self._stayed = (self._place, 0)
        self.shown = slide
        self._plan = self._ahead_of = None
        self._heard = False
        self._visit = {}
        self._on, self._gap, self._before, self._off = self._pulled(self._on, self._gap, self._before, self._off)
        if self._settled:
            self._settled = self._pulled(*self._settled)

    def plainly_on(self, slide: int) -> None:
        """`slide` is being sung and was put up for that: what was planned no longer counts. The belief is there
        already."""
        self.shown = slide
        self._plan = self._ahead_of = None
        self._heard = True

    def _pulled(self, on, gap, before, off):
        before = before * 0.5
        before[self._place] += 0.5
        return on * 0.5, gap * 0.5, before, off * 0.5

    # --- the belief -----------------------------------------------------------------------------------------------

    def _spread_all(self) -> np.ndarray:
        return np.array([self._spread(c) for c in range(len(self.chain))])

    def _spread(self, c: int) -> np.ndarray:
        """Where the song goes from place `c` when it leaves the plan."""
        if self._starts:
            return self._spread_by_section(c)
        share = np.full(len(self.chain), 1.0 / len(self.chain))
        to = self._followed_by.get(self.chain[c])
        if to is None:
            to = next((k for k in self._deck if k > self.chain[c]), None)
        if to in self._places:
            places = self._places[to]
            share *= 1 - self.s.usual
            share[next((q for q in places if q > c), places[0])] += self.s.usual
        return share

    def _spread_by_section(self, c: int) -> np.ndarray:
        """The same where the sections are known: a section is taken once more, or another one comes."""
        s = self.s
        share = np.full(len(self.chain), s.exit_any / len(self.chain))
        section = next((i for i, q in reversed(list(enumerate(self._starts))) if q <= c), 0)
        at_end = c < self.planned and c + 1 in (*self._starts, self.planned)
        to = self._followed_by.get(self.chain[c])
        if to is None:
            to = next((k for k in self._deck if k > self.chain[c]), None)
        if to in self._places:
            places = self._places[to]
            share[next((q for q in places if q > c), places[-1])] += s.exit_usual_at_end if at_end else s.exit_usual
        if at_end:
            share[c] += s.exit_again_at_end
            share[self._starts[section]] += s.exit_section_again
            others = [i for i, q in enumerate(self._starts) if i != section and q != c + 1]
            near = np.array([1 / (1 + abs(i - section)) for i in others])
            if others:
                share[[self._starts[i] for i in others]] += s.exit_other_section * near / near.sum()
        elif c < self.planned:
            share[c] += s.exit_again
        return share / share.sum()

    def _advance(self, on, gap, before, off, rows, frame):
        s, place_of = self.s, self.place_of
        other = s.other_letter**s.sharpness
        off_letter = s.off_letter**s.sharpness
        following = self.next_place
        has_next = following >= 0
        for at, row in enumerate(rows, frame):
            row = np.exp(s.sharpness * np.maximum(row, s.floor))
            letter, blank, best = row[self.symbols], row[BLANK], row.max()
            fits_off = max(blank * s.quiet, off_letter * best)  # off the lyrics any letter will do, at a price
            fits_gap = max(blank, other * best)
            into = np.zeros(len(on))
            into[1:] = gap[:-1] + np.where(self._same[1:], 0, on[:-1])
            into[self._first] = 0
            # A letter not heard, or a whole word: never past the slide's own start.
            into[2:] += s.skip_letter * (on[:-2] + gap[:-2]) * (place_of[2:] == place_of[:-2])
            late = s.late_entry * before[place_of[1:]]
            into[1:] += late * self._first[:-1]
            into[2:] += 0.5 * late[:-1] * self._first[:-2]
            into[self._second_word] += s.skip_word * 4 * before[place_of[self._second_word]]
            into[self._skip_to] += s.skip_word * (on[self._skip_from] + gap[self._skip_from])
            new_on = on * 0.6 + into * 0.5 + before[place_of] * self._first * 0.5
            new_gap = gap * s.stay + on * 0.4
            new_before = before * s.stay
            leaving = (on[self.last] + gap[self.last]) * 0.5
            leaving[leaving < 1e-15] = 0
            new_before[following[has_next]] += leaving[has_next] * self._holds[has_next]
            new_before += np.where(has_next, leaving * (1 - self._holds), leaving) @ self._usual
            inside = on.sum() + gap.sum() + before.sum()
            new_before += off * s.back * (0.5 / len(before))
            new_before[self._place] += off * s.back * 0.25
            if following[self._place] >= 0:
                new_before[following[self._place]] += off * s.back * 0.25
            new_before += s.leak * inside / len(before)
            new_off = off * (1 - s.back) + s.to_off * inside
            # The space between words is often not heard: a gap serves as well.
            fits = np.where(self.symbols == SPACE, np.maximum(letter, blank), np.maximum(letter, 1e-12))
            on, gap, before, off = new_on * fits, new_gap * fits_gap, new_before * fits_gap, new_off * fits_off
            total = on.sum() + gap.sum() + before.sum() + off
            on, gap, before, off = on / total, gap / total, before / total, off / total
            top = int((on + gap).argmax())
            c = int(place_of[top])
            self._trail[at] = (c if off < 0.5 else -1, int(self.word_at[top]) if top < self.last[c] else SLIDE_END)
        return on, gap, before, off

    def _listen(self, t: int, rows: np.ndarray, upto: int) -> None:
        if self._settled is None:
            self._settled = (self._on.copy(), self._gap.copy(), self._before.copy(), self._off)
        settled = max(self._settled_done, upto - self.s.second_look // FRAME_MS)
        if settled > self._settled_done:
            end = len(rows) - (t // FRAME_MS - settled)
            start = max(0, end - (settled - self._settled_done))
            self._settled = self._advance(*self._settled, rows[start:end], settled - (end - start))
            self._settled_done = settled
        end = len(rows) - HOLD_MS // FRAME_MS
        part = rows[max(0, end - (upto - settled)) : end]
        self._on, self._gap, self._before, self._off = self._advance(*self._settled, part, upto - len(part))
        self._done = upto

    # --- how far the song got -------------------------------------------------------------------------------------

    def _likeliest(self) -> tuple[np.ndarray, np.ndarray, int, int]:
        """How likely each letter is, how likely each place, and the likeliest place and word."""
        mass = self._on + self._gap
        by_place = np.bincount(self.place_of, mass, len(self.chain))
        c = int(by_place.argmax())
        a, b = self.first[c], self.last[c] + 1
        return mass, by_place, c, int(np.bincount(self.word_at[a:b], mass[a:b]).argmax())

    @property
    def off(self) -> float:
        """How likely it is that nobody sings this song."""
        return float(self._off)

    def beliefs(self) -> dict[int, tuple[float, float]]:
        """For each slide, over all its places in the order: how likely it is being sung, and how likely it is still
        waited for. What is next to nothing is left out."""
        by_place = np.bincount(self.place_of, self._on + self._gap, len(self.chain))
        out: dict[int, tuple[float, float]] = {}
        for slide, sung, waits in zip(self.chain, by_place, self._before):
            before = out.get(slide, (0.0, 0.0))
            out[slide] = before[0] + float(sung), before[1] + float(waits)
        return {k: (round(a, 4), round(b, 4)) for k, (a, b) in out.items() if a + b > 0.0005}

    def _keep_to_front(self) -> None:
        """A band may repeat a section that the plan has only once, early on. What it sings next is then heard as what
        followed that section the first time, and the song would seem to go on from there. When it is also what the plan
        has after the furthest place reached, it is that one.

        A glance at a later slide that sounds alike is no progress: a place counts once the follower stayed on it."""
        s = self.s
        _, by_place, c, w = self._likeliest()
        sure = by_place[c]
        steps = self._stayed[1] if self._stayed[0] == c else 0
        self._stayed = (c, steps + 1 if sure >= s.reached else 0)
        if sure < s.clear or c >= self.planned:
            return
        after = self.next_place[self._front]
        if w >= 1 and c < self._front - s.far_back and after >= 0 and self.chain[after] == self.chain[c]:
            self._take_for(c, int(after))
        elif w >= s.reached_word and c > self._front and self._stayed[1] >= s.reached_steps:
            self._front = c

    def _take_for(self, copy: int, place: int) -> None:
        """All that was believed of `copy` is meant for `place`, which has the same words."""
        self._on, self._gap, self._before, self._off = self._carried(
            copy, place, self._on, self._gap, self._before, self._off
        )
        # The last seconds are gone over again from here: without this, the next step would be back at the copy.
        self._settled = self._carried(copy, place, *self._settled)
        self._trail = {at: (place if c == copy else c, w) for at, (c, w) in self._trail.items()}
        if self._place != copy:
            self._visit = {}  # those words are of yet another place
        self._place = self._front = place

    def _carried(self, copy: int, place: int, on, gap, before, off):
        on, gap, before = on.copy(), gap.copy(), before.copy()
        old = slice(self.first[copy], self.last[copy] + 1)
        new = slice(self.first[place], self.last[place] + 1)
        for belief in (on, gap):
            belief[new] += belief[old]
            belief[old] = 0
        pairs = [(copy, place)]
        if self.next_place[place] >= 0:
            pairs.append((copy + 1, place + 1))  # the slide after it is waited for already
        for a, b in pairs:
            before[b] += before[a]
            before[a] = 0
        return on, gap, before, off

    # --- one step -------------------------------------------------------------------------------------------------

    def hear(self, t: int, rows: np.ndarray) -> Report | None:
        """Take in the letter scores of the last few seconds, which end at `t` on the sound's clock."""
        s = self.s
        now = t + s.compute
        events: list[tuple[float, int]] = []

        def show(at: float, k: int) -> None:
            if k != self.shown:
                self.shown = k
                events.append((float(at), k))

        if self._plan and self._plan[0] <= now:
            show(max(self._plan[0], now - STEP_MS), self._plan[1])
            self._ahead_of = self._plan[2]
            self._plan = None
        upto = (t - HOLD_MS) // FRAME_MS
        if upto <= self._done:
            return None
        self._listen(t, rows.astype(np.float64), upto)
        self._keep_to_front()
        since = max(0, upto - 4000 // FRAME_MS)
        blank = (-1, -1)
        trail = [
            (FRAME_MS * i, *self._trail.get(i, blank))
            for i in range(since, upto)
            if i == since or self._trail.get(i, blank) != self._trail.get(i - 1, blank)
        ]
        for old in [i for i in self._trail if i < since - 100]:
            del self._trail[old]

        mass, by_place, c, w = self._likeliest()
        k = self.chain[c]
        sure = float(sum(by_place[q] for q in self._places[k]))
        report = Report(now, k, w, round(sure, 2), round(float(self._off), 2), events, FRAME_MS * since, trail)
        self._decide(now, c, k, w, sure, mass, by_place, show)
        # What is planned for before the next step has to be said now.
        if self._plan and self._plan[0] < now + STEP_MS:
            show(self._plan[0], self._plan[1])
            self._ahead_of = self._plan[2]
            self._plan = None
        return report

    def _decide(self, now, c, k, w, sure, mass, by_place, show) -> None:
        s = self.s
        # The slide shown is over, or nearly: how sure, for each slide that would come next.
        ready: dict[int, float] = {}
        for q in self._places.get(self.shown, []):
            after = self.next_place[q]
            if after < 0:
                continue
            over = self._before[after] + mass[self._tail_from[q] : self.last[q] + 1].sum() + by_place[after]
            ready[self.chain[after]] = ready.get(self.chain[after], 0) + over * s.plan
        if ready and self._heard:
            to = max(ready, key=ready.__getitem__)
            if ready[to] > s.next and to != self.shown:
                self._show_next(now, to, show)
        if sure > 0.7 and k == self.shown and w >= 1:
            self._heard = True
        # The last words are often held, or too blurred to hear: allow them their time, then count them as sung.
        if (c, w) != self._at:
            if self._at and self._at[0] == c and 0 < w - self._at[1] < 4:
                self._pace += 0.2 * (min(2500, (now - self._since) / (w - self._at[1])) - self._pace)
            self._at, self._since = (c, w), now
        if k == self.shown and sure > 0.7:
            self._left_at = w
        n, after = self.words[c], self.next_place[c]
        if (
            self._heard
            and k == self.shown
            and after >= 0
            and sure * s.plan > s.next
            and n > 4
            and w >= n - 1 - s.near
            and now > self._since + (n - 1 - w) * self._pace + s.slack
            and self.chain[after] != self.shown
        ):
            self._show_next(now, self.chain[after], show)
        if self._off > 0.5:
            self._plan = None
            return
        if sure > 0.7 and w >= 1 and k != self._last_slide:
            if self._last_slide is not None:
                self._followed_by[self._last_slide] = k
                self._usual = self._spread_all()
            self._last_slide = k
        if sure > 0.7:
            self._note_visit(now, c, k, w)
        if k != self.shown and sure > s.jump and w >= 1 and self._ahead_of != k:
            # Words of a slide that is not on screen. The one before it, just left early, does not count.
            show(now, k)
            self._plan = None
        if k == self.shown:
            self._ahead_of = None
        if k == self.shown and after >= 0 and sure > 0.5:
            self._plan_next(now, c, k, w, sure, mass, show)
        elif (
            self._ahead_of is not None
            and k == self._ahead_of
            and sure > 0.9
            and w < n - 4
            and k != self.shown
            and (w >= self._left_at - 1 or w >= 3)
        ):
            show(now, k)  # left too early: it is being sung on
            self._ahead_of = None
            self._heard = True

    def _show_next(self, now, to, show) -> None:
        self._ahead_of = self.shown
        show(now, to)
        self._plan = None
        self._heard = False

    def _note_visit(self, now, c, k, w) -> None:
        if c != self._place or (self._visit and w + 3 < max(self._visit)):
            self._place, self._visit = c, {}
        self._visit.setdefault(w, now)
        if w <= 1 and len(self._visit) == 1 and self._previous:
            before, words = self._previous
            self._lengths[before, k] = {i: now - at for i, at in words.items()}
        self._previous = (k, dict(self._visit))

    def _plan_next(self, now, c, k, w, sure, mass, show) -> None:
        s = self.s
        to = self.chain[self.next_place[c]]
        sure *= s.plan
        if to == k or sure < s.next:
            return
        n = self.words[c]
        a, b = self.first[c], self.last[c] + 1
        tail = mass[a:b][self.word_at[a:b] >= n - 1].sum() / max(mass[a:b].sum(), 1e-9)
        lengths = self._lengths.get((k, to), {})
        if w in lengths and w >= 1 and w >= n - 4:
            self._plan = (max(now, now + lengths[w] - s.lead), to, k)
        elif tail * sure > s.next - 0.1 and w == n - 1:
            self._plan = (now, to, k)
        if self._plan and self._plan[0] <= now:
            show(now, to)
            self._ahead_of = k
            self._plan = None
