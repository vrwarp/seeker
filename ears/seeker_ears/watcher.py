"""A second look at the slide that is up, from many weak signals at once.

Follower, timekeeper and checks each go by a clear sign. In here some fifty small ones are put together by two learned
models: how well each slide fits the letters and the spoken words, whether the chords are those of an earlier day, what
usually follows, and what the follower itself believes. While people sing, the slide that is clearly likelier than the
one shown goes up instead. In a pause, a slide that is probably wrong comes off until somebody sings again: there the
way of the band through the song counts too (`path.py`).

Only the screen is corrected. What follows the song is not told, and goes on as if nothing had happened: so a mistake
made here ends at the latest with the next slide.
"""

import re
from collections import defaultdict, deque
from dataclasses import dataclass
from difflib import SequenceMatcher
from functools import lru_cache
from pathlib import Path

import numpy as np

from .chords import HOP_MS, NOTES, Chords, even
from .letters import BLANK, FRAME_MS, INDEX, SPACE
from .path import FIRST, Way
from .session import Belief, Song

MODEL = Path(__file__).with_name("watcher.npz")

SURE = 0.7
"""So likely another slide must be before it goes up."""
VERY_SURE = 0.9
"""Less than that, and it is on trial for three seconds of singing: a pause in them takes it down again."""
TRIAL = 3
UNLIKELY = 0.2
"""A slide put up here comes down when it is no likelier than that."""
WRONG = 0.52
WRONG_SOON = 0.62
SOON_S = (3, 8)
"""So likely wrong a slide must be to come off in a pause, and how likely when it has been up for so long: then the
band has often only not begun yet."""
PAUSE = 2
"""Seconds without a letter that make a pause."""
SUNG = 3
"""Letters in the last second that count as singing."""

FRAMES_S = 1000 // FRAME_MS
ROWS_S = 1000 // int(HOP_MS)
KEPT = 8 * FRAMES_S
HEARD = 6 * FRAMES_S
HELD = FRAMES_S // 5
"""The end of a window is heard badly."""
CHORDS_S = 6
CHORDS_KEPT_S = 600
LAST_SLIDE_MS = 20_000
"""How long the last slide of an earlier recording is taken to last: only the beginnings are known."""
JUST_S = 1.5
"""A slide that came up so shortly before the first look at its song belongs to it."""
WORDS_S = 10
RIGHT_AWAY_S = 1
"""Words younger than this are left out: some of them have not come yet."""
NONE = -1


def _plain(text: str) -> str:
    return " ".join(re.sub(r"[^a-z' ]", " ", text.lower().replace("\n", " ").replace("\u2019", "'")).split())


def _same(a: str, b: str) -> bool:
    """The same slide, give or take a letter in ten."""
    if a == b:
        return True
    long = max(len(a), len(b))
    if min(len(a), len(b)) <= 8 or abs(len(a) - len(b)) > 0.1 * long:
        return False
    return SequenceMatcher(None, a, b, autojunk=False).ratio() > 0.93


@lru_cache(20_000)
def _sounds_like(a: str, b: str) -> bool:
    return a == b or (len(a) > 3 and len(b) > 3 and SequenceMatcher(None, a, b).ratio() > 0.78)


class Trees:
    """Boosted trees: every row goes down each of them, and the leaves are added up."""

    def __init__(self, kept: dict[str, np.ndarray], name: str):
        part = {key[len(name) + 1 :]: kept[key] for key in kept if key.startswith(name + "_")}
        self.inputs = part["inputs"]
        self._roots, self._base = part["roots"].astype(np.int64), float(part["base"])
        self._feature, self._threshold = part["feature"].astype(np.int64), part["threshold"]
        self._left, self._right = part["left"].astype(np.int64), part["right"].astype(np.int64)
        self._missing_left, self._value = part["missing_left"].astype(bool), part["value"]

    def likely(self, rows: np.ndarray) -> np.ndarray:
        """A leaf leads to itself."""
        rows = rows[:, self.inputs].astype(np.float64)
        at = np.repeat(self._roots[None], len(rows), 0)
        each = np.arange(len(rows))[:, None]
        while True:
            value = rows[each, self._feature[at]]
            left = np.where(np.isnan(value), self._missing_left[at], value <= self._threshold[at])
            new = np.where(left, self._left[at], self._right[at])
            if (new == at).all():
                return 1 / (1 + np.exp(-(self._base + self._value[at].sum(1))))
            at = new


def fits(scores: np.ndarray, texts: list[str], from_start: bool = False) -> np.ndarray:
    """How well the sound fits each text, against any letters at all: a mean over the frames, 0 at best.

    It may begin and end anywhere in the text, or with `from_start` begins with its first letter."""
    symbols = np.array([INDEX[c] for text in texts for c in text + " " if c in INDEX])
    owner = np.array([i for i, text in enumerate(texts) for c in text + " " if c in INDEX])
    scores = np.maximum(scores, -8.0)
    first = np.concatenate([[True], owner[1:] != owner[:-1]])
    twice = symbols[1:] == symbols[:-1]
    on = np.zeros(len(symbols), np.float32)
    gap = on.copy()
    if from_start:
        on[:] = gap[:] = -1e6
        gap[first] = 0
    letters = scores[:, symbols]
    blank = scores[:, BLANK]
    letters = np.where(symbols == SPACE, np.maximum(letters, blank[:, None]), letters)
    for frame in range(len(scores)):
        came = np.full(len(symbols), -1e9, np.float32)
        came[1:] = np.maximum(gap[:-1], np.where(twice, -1e9, on[:-1]))
        came[first] = 0 if from_start and frame == 0 else -1e9
        new = np.maximum(on, came) + letters[frame]
        gap = np.maximum(gap, on) + blank[frame]
        on = new
    best = np.maximum(on, gap) / len(scores)
    out = np.array([best[owner == i].max() for i in range(len(texts))], np.float32)
    return out - scores.max(1).mean()


class _Before:
    """The song on an earlier day: which slide was sung to which chords."""

    def __init__(self, chords: np.ndarray, starts: list[tuple[int, float]]):
        labels = np.full(len(chords), NONE)
        for (slide, begins), (_, ends) in zip(starts, [*starts[1:], (NONE, starts[-1][1] + LAST_SLIDE_MS)]):
            labels[int(begins / HOP_MS) : int(ends / HOP_MS) + 1] = slide
        rows = CHORDS_S * ROWS_S
        windows = np.lib.stride_tricks.sliding_window_view(chords, (rows, NOTES))[:, 0][::3]
        self._windows = windows.reshape(-1, rows * NOTES).copy()
        self._labels = labels[rows - 1 :][::3][: len(self._windows)]
        self._keys = np.zeros(12)
        self._asked = 0

    def hear(self, lately: np.ndarray, best: np.ndarray) -> None:
        """Raises in `best`, for each slide, how alike its chords were to what is played now."""

        def played_in(key: int) -> np.ndarray:
            return np.concatenate([np.roll(lately[:, :12], key, 1), np.roll(lately[:, 12:], key, 1)], 1).ravel()

        if self._asked % 20 == 0:
            self._keys += [(self._windows @ played_in(key)).max() for key in range(12)]
        self._asked += 1
        alike = self._windows @ played_in(int(self._keys.argmax())) / len(lately)
        for slide in set(self._labels.tolist()) - {NONE}:
            best[slide] = np.fmax(best[slide], alike[self._labels == slide].max())


class _Singing:
    """One song while it is on. Slides are told apart by their words, and numbered from 0."""

    def __init__(self, song: Song, now: float):
        self.began = now
        plain = {k: _plain(text) for k, text in song.texts.items()}
        self.texts: list[str] = []
        for text in plain.values():
            if len(text) > 8 and not any(_same(text, known) for known in self.texts):
                self.texts.append(text)
        self.number = {k: self._find(text) for k, text in plain.items()}
        self.in_deck = {n: k for k, n in reversed(self.number.items())}
        self._words = [set(text.split()) for text in self.texts]
        self._next: dict[int, set[int]] = defaultdict(set)
        order = [self.number[k] for k in song.order if plain.get(k)]
        for a, b in zip(order, order[1:]):
            self._next[a].add(b)
        self._followed = np.zeros((len(self.texts), len(self.texts)))
        self._recordings = len(song.earlier)
        self._before: list[_Before] = []
        played: list[tuple[np.ndarray, list[tuple[float, int]]]] = []
        for recording in song.earlier:
            starts = [(self._find(text), at) for text, at in recording.starts]
            for (a, _), (b, _) in zip(starts, starts[1:]):
                if NONE not in (a, b):
                    self._followed[a, b] += 1
            if starts and len(recording.rows) >= 300:
                self._before.append(_Before(recording.rows, starts))
            known = sorted(((at / 1000, slide) for slide, at in starts if slide != NONE), key=lambda start: start[0])
            played.append((recording.rows, known))
        self.way = Way(played)
        self._up: int | None = None
        self._last = NONE
        self._seen: set[int] = set()
        self._likely: np.ndarray | None = None
        self.shown: int | None = None
        """What Seeker had up in the last step, and what was put up here instead."""
        self.instead: int | None = None
        self.trial = 0
        self.silent = 0
        self.without_letters = 0

    def second(self, now: float) -> int:
        """Of the music that was kept of this song."""
        return round(now - self.began) + FIRST

    def _find(self, text: str) -> int:
        return next((n for n, known in enumerate(self.texts) if _same(text, known)), NONE)

    def signs(
        self, now: float, scores: np.ndarray, chords: np.ndarray, words, belief: Belief, up: int, since: float
    ) -> np.ndarray:
        """A row for every slide but the one that is up. The models were made with these columns in this order."""
        texts, count = self.texts, len(self.texts)
        there = up != NONE

        def here(values: np.ndarray, without: float = -3) -> float:
            return values[up] if there else without

        fit3, fit6, fit1 = (fits(scores[-frames:], texts) for frames in (150, 300, 75))
        starts = [fits(scores[-frames:], texts, True) for frames in (50, 80, 120)]
        start = np.max(starts, 0)
        top = scores.argmax(1)
        letter = (top > SPACE) & np.concatenate([[True], top[1:] != top[:-1]])
        letters = [letter[-FRAMES_S:].sum(), letter[-3 * FRAMES_S :].sum()]

        alike = np.full(count, np.nan, np.float32)
        if len(chords) >= 7 * ROWS_S:
            lately = even(chords)[-CHORDS_S * ROWS_S :]
            for before in self._before:
                before.hear(lately, alike)
        most_alike = np.nan if np.isnan(alike).all() else np.nanmax(alike)

        if up != self._up:
            self._last, self._up = NONE if self._up is None else self._up, up
            self._seen.add(up)
        follows = self._followed[up] / max(1, self._followed[up].sum()) if there else np.zeros(count)

        said = [(at, word) for at, word in words if now - WORDS_S + 1 < at <= now - RIGHT_AWAY_S]
        hits = np.array([[any(_sounds_like(word, w) for w in of) for of in self._words] for _, word in said], float)
        hits = hits.reshape(len(said), count)
        weight = 1 / np.maximum(1, hits.sum(1))
        times = np.array([at for at, _ in said])
        spoken = []
        for seconds in (2, 4, 8):
            late = times > now - RIGHT_AWAY_S - seconds
            spoken.append(((hits[late] * weight[late][:, None]).sum(0), late.sum()))

        likely, waited = np.zeros(count), np.zeros(count)
        for slide, (sung, waits) in belief.slides.items():
            n = self.number.get(slide, NONE)
            if n != NONE:
                likely[n] += sung
                waited[n] += waits
        thought = self.number.get(belief.slide, NONE)
        before, self._likely = self._likely, likely

        ranked3, ranked6 = np.sort(fit3)[::-1], np.sort(fit6)[::-1]
        rows = []
        for n in range(count):
            if n == up:
                continue
            row = [fit3[n], fit6[n], fit3[n] - here(fit3), fit6[n] - here(fit6)]
            row += [f[n] - (r[0] if f[n] < r[0] else r[1]) for f, r in ((fit3, ranked3), (fit6, ranked6))]
            row += [alike[n] - most_alike, alike[n] - here(alike, np.nan), alike[n]]
            row += [n in self._next[up], follows[n], any({up, n} <= after for after in list(self._next.values()))]
            row += [n == self._last, min(now - since, 30), n in self._seen, not there, self._recordings]
            row += [fit1[n], fit1[n] - here(fit1), *(s[n] for s in starts)]
            row += [starts[0][n] - here(fit1), starts[1][n] - here(fit1), starts[2][n] - here(fit3)]
            row += [start[n] - np.delete(start, n).max(), *letters]
            for heard, number in spoken:
                row += [heard[n], heard[n] - here(heard, 0), number]
            row += [0, likely[n], waited[n], here(likely, 0), here(waited, 0), belief.off, belief.sure]
            row += [n == thought, up == thought, belief.word, belief.talk, belief.doubt, belief.in_song]
            row += [np.log(likely[n] + waited[n] + 1e-4) - np.log(here(likely, 0) + here(waited, 0) + 1e-4)]
            row += [np.nan, np.nan] if before is None else [before[n], here(before, 0)]
            rows.append(row)
        return np.array(rows, np.float32)


class _Sign:
    """Where some of the columns are."""

    FIT_AGAINST_UP = 2
    ALIKE_AGAINST_UP = 7
    NEXT = 9
    FOLLOWS = 10
    AGE = 13
    RECORDINGS = 16
    START_AGAINST_OTHERS = 25
    LETTERS = 26
    LIKELY = 38
    WAITED = 39
    ON_THE_WHOLE = (40, 41, 42, 43, 45, 47, 48, 49)
    """The same for every slide: what the belief is of the one that is up, and of the song."""


@dataclass
class Change:
    song: int
    slide: int | None
    why: str


class Watcher:
    """To be asked once a second with `step`, after Seeker has decided for itself."""

    def __init__(self, model: Path = MODEL):
        with np.load(model) as kept:
            arrays = dict(kept)
        self._which, self._wrong = Trees(arrays, "which"), Trees(arrays, "wrong")
        self._chords = Chords()
        self._heard_s = 0.0
        self._scores: np.ndarray | None = None
        self._scores_at = 0.0
        self._words: deque[tuple[float, str]] = deque()
        self._song: Song | None = None
        self._on: _Singing | None = None
        self._up: tuple[int, int] | None = None
        """What Seeker has up: the number of the song and its slide. And since when, and why."""
        self._since = -99.0
        self._why = ""
        self._shown: list[tuple[float, int, int]] = []
        """All that Seeker has put up of the song that is on: when, the number of the song, the slide."""
        self._instead: tuple[int, int] | None = None
        """What is up in truth, when that is another one."""
        self._taken_off = False
        self._person = False

    def word(self, at: float, word: str) -> None:
        """`at`, seconds: when it was said."""
        word = re.sub("[^a-z']", "", word.lower())
        if word:
            self._words.append((at, word))

    def person(self, song: int, slide: int, now: float) -> None:
        """A person put this up, or it stayed up. Nothing is changed here until Seeker itself goes on."""
        self.shown(song, slide, now, "")
        self._person = True

    def shown(self, song: int, slide: int | None, now: float, why: str) -> None:
        """Seeker changes the slide. Whatever was put up here is gone with that."""
        self._up = None if slide is None else (song, slide)
        if slide is not None:
            self._shown.append((now, song, slide))
        self._since, self._why = now, why
        self._instead, self._taken_off, self._person = None, False, False

    def nothing_of_a_song(self) -> None:
        """Something else has the screen, or nothing."""
        if self._up is not None:
            self.shown(0, None, self._since, "")

    def hear(self, now: float, rows: np.ndarray | None, sound: np.ndarray) -> None:
        """A second more. It has to be told of every one, whether or not anybody sings."""
        self._heard_s += len(sound) / 16_000
        self._chords.hear(1000 * self._heard_s, sound)
        self._chords.forget(CHORDS_KEPT_S * ROWS_S)
        while self._words and self._words[0][0] <= now - WORDS_S:
            self._words.popleft()
        if rows is None:
            return
        rows = np.asarray(rows, np.float32)
        gap = now - self._scores_at
        if self._scores is None or gap > 2:
            self._scores = rows.copy()
        else:
            length = len(self._scores) + round(gap * FRAMES_S)
            keep = max(0, length - len(rows))
            self._scores = np.concatenate([self._scores[:keep], rows[-min(len(rows), length) :]])[-KEPT:]
        self._scores_at = now

    def step(self, now: float, number: int, song: Song, belief: Belief, just_changed: bool) -> Change | None:
        """`just_changed`: Seeker has changed the slide in this second, or is about to."""
        if self._scores is None or self._scores_at != now or len(self._scores) < HEARD + HELD:
            return None
        if self._song is not song or self._on is None:
            self._song, self._on = song, _Singing(song, now)
            self._shown = [shown for shown in self._shown if shown[0] >= now - JUST_S]
        on = self._on
        if len(on.texts) < 2:
            return None
        up = on.number.get(self._up[1], NONE) if self._up and self._up[0] == number else NONE
        scores = self._scores[-HEARD - HELD : -HELD]
        chords = self._chords.rows[-int((now - on.began + FIRST) * ROWS_S) :]
        signs = on.signs(now, scores, chords, self._words, belief, up, self._since)
        on.way.hear(on.second(now), chords)
        letters = signs[0, _Sign.LETTERS]
        singing = letters >= SUNG
        on.silent = 0 if singing else on.silent + 1
        on.without_letters = 0 if letters >= 1 else on.without_letters + 1
        if up != on.shown:
            on.shown, on.instead, on.trial = up, None, 0
        change = None
        if self._taken_off and letters >= 1:
            self._taken_off = False
            change = self._put(self._instead or self._up, "sung")
        if up == NONE or just_changed or self._person:
            return change
        others = [n for n in range(len(on.texts)) if n != up]
        likely = self._which.likely(signs)
        if on.instead is not None:
            q = others.index(on.instead)
            if singing:
                back = likely[q] < UNLIKELY
                on.trial = max(0, on.trial - 1)
            else:
                back = on.trial > 0 and on.silent >= 2
            if back:
                on.instead, on.trial = None, 0
                self._instead, self._taken_off = None, False
                return self._put(self._up, "back")
        q = int(likely.argmax())
        if singing and likely[q] >= SURE and others[q] != on.instead and signs[q, _Sign.START_AGAINST_OTHERS] >= 0:
            on.instead, on.trial = others[q], TRIAL if likely[q] < VERY_SURE else 0
            self._instead, self._taken_off = (number, on.in_deck[others[q]]), False
            return self._put(self._instead, "watched")
        if change is None and self._probably_wrong(now, number, on, signs):
            self._taken_off = True
            return Change(number, None, "doubted")
        return change

    def _put(self, what: tuple[int, int] | None, why: str) -> Change | None:
        return Change(*what, why) if what else None

    def _probably_wrong(self, now: float, number: int, on: _Singing, signs: np.ndarray) -> bool:
        """In a pause. A first slide waits for its song, and what was put up here has been looked at already."""
        if on.without_letters < PAUSE or self._why == "opening" or self._taken_off or self._instead:
            return False
        alike = signs[:, _Sign.ALIKE_AGAINST_UP]
        row = [on.without_letters, signs[0, _Sign.AGE], signs[0, _Sign.RECORDINGS]]
        row += [signs[0, column] for column in _Sign.ON_THE_WHOLE]
        row += [np.nan if np.isnan(alike).all() else np.nanmax(alike)]
        row += [signs[:, c].max() for c in (_Sign.FOLLOWS, _Sign.LIKELY, _Sign.WAITED, _Sign.NEXT)]
        start = on.began - FIRST
        shown = [(at - start, on.number.get(slide, NONE)) for at, song, slide in self._shown if song == number]
        row += on.way.signs(on.second(now), on.shown, shown)
        soon = SOON_S[0] <= now - self._since < SOON_S[1]
        likely = self._wrong.likely(np.array([row], np.float32))[0]
        return likely >= (WRONG_SOON if soon else WRONG)
