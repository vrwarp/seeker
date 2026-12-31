"""Where in the song the band probably is, by its music alone.

One moment of music is like many others. But a band that was at the end of the second verse a second ago is now most
likely just after it. So every second of the song's earlier recordings, and of what was played of it today, is a place
to be in, and a belief over all of them moves on with the music. It may also be nowhere: then this is new.
"""

import numpy as np

from .chords import HOP_MS, NOTES, even

ROWS_S = 1000 // int(HOP_MS)
ROWS = 6 * ROWS_S
"""How much of the music is compared."""
FIRST = 7
"""The first second with so much behind it."""
STEP = 3
"""Rows between two moments of a recording that can be told apart."""
MOVES = (0.05, 0.9, 0.05)
"""How likely the band is a second later at the same place, at the next, and at the one after."""
JUMP = 0.02
FOUND_AGAIN = 0.1
SHARP = 5.0
NEW = 0.45
"""As alike as this counts what is nowhere."""
LATELY_S = 9
"""What was played so shortly ago is no other place."""
KEPT_S = 600
KEY_EVERY_S = 10
NOWHERE = -1
UNKNOWN = [np.nan] * 5


class Places:
    """A belief over places, a second apart, in one or more runs. The last value is that it is none of them."""

    def __init__(self) -> None:
        self.likely: np.ndarray | None = None

    def step(self, alike: np.ndarray, runs: list[tuple[int, int]]) -> None:
        """`alike`: the music now against that of each place. New places may be added at the end."""
        count = len(alike)
        if self.likely is None:
            self.likely = np.append(np.full(count, 0.5 / max(count, 1)), 0.5)
        added = np.zeros(count + 1 - len(self.likely))
        before, new = np.concatenate([self.likely[:-1], added]), self.likely[-1]
        moved = np.zeros(count)
        for first, end in runs:
            run = before[first:end]
            for places, share in enumerate(MOVES):
                moved[first + places : end] += share * run[: max(0, len(run) - places)]
        ended = max(0.0, before.sum() - moved.sum())
        anywhere = JUMP * before.sum() + ended + FOUND_AGAIN * new
        moved = moved * (1 - JUMP) + anywhere / max(count, 1)
        new = (1 - FOUND_AGAIN) * new + JUMP * before.sum()
        likely = np.append(moved * np.exp(SHARP * alike), new * np.exp(SHARP * NEW))
        self.likely = likely / likely.sum()

    def signs(self, here: np.ndarray, after: np.ndarray, up: int) -> list[float]:
        """Of the slide that is up: how likely it is the one here or the next, the next, the one here. And how new
        this is, and how surely it is one place."""
        places = self.likely[:-1]
        total = places.sum() + 1e-9
        best = int(places.argmax()) if len(places) else 0
        shares = [places[of].sum() / total for of in ((here == up) | (after == up), after == up, here == up)]
        return [*map(float, shares), float(self.likely[-1]), float(places[max(0, best - 2) : best + 3].sum())]


def slides_at(seconds: np.ndarray, starts: list[tuple[float, int]]) -> tuple[np.ndarray, np.ndarray]:
    """The slide at each of these seconds and the one after it, as far as they are known."""
    slides = np.array([slide for _, slide in starts] + [NOWHERE])
    at = np.searchsorted([start for start, _ in starts], seconds, "right") - 1
    begun = at >= 0
    here = np.where(begun, slides[at], NOWHERE)
    after = np.where(begun, slides[np.minimum(at + 1, len(starts))], NOWHERE)
    return here, after


class _Recording:
    """The music of an earlier day, second by second."""

    def __init__(self, rows: np.ndarray, starts: list[tuple[float, int]]):
        windows = np.lib.stride_tricks.sliding_window_view(rows, (ROWS, NOTES))[:, 0][::STEP]
        ends = (ROWS + STEP * np.arange(len(windows))) / ROWS_S
        at = np.minimum(np.searchsorted(ends, np.arange(FIRST - 1, ends[-1])), len(ends) - 1)
        self._windows = windows[at].reshape(len(at), -1)
        self.here, self.after = slides_at(ends[at], starts)
        self._keys = np.zeros(12)

    def __len__(self) -> int:
        return len(self._windows)

    def alike(self, lately: np.ndarray, second: int) -> np.ndarray:
        def played_in(key: int) -> np.ndarray:
            return np.concatenate([np.roll(lately[:, :12], key, 1), np.roll(lately[:, 12:], key, 1)], 1).ravel()

        if second % KEY_EVERY_S == 0 or not self._keys.any():
            self._keys += [(self._windows @ played_in(key)).max() for key in range(12)]
        return self._windows @ played_in(int(self._keys.argmax())) / ROWS


class Way:
    """The band's way through one song, while it is on. Seconds are counted from where its music begins."""

    def __init__(self, earlier: list[tuple[np.ndarray, list[tuple[float, int]]]]):
        """`earlier`: for each recording its chords, and when each slide began in it, in seconds."""
        self._earlier = [_Recording(rows, starts) for rows, starts in earlier if starts and len(rows) >= 300]
        self._runs = []
        end = 0
        for recording in self._earlier:
            self._runs.append((end, end + len(recording)))
            end += len(recording)
        if self._earlier:
            self._here = np.concatenate([recording.here for recording in self._earlier])
            self._after = np.concatenate([recording.after for recording in self._earlier])
        self._then, self._today = Places(), Places()
        self._second: int | None = None

    def hear(self, second: int, chords: np.ndarray) -> None:
        """`chords`: of the song so far. To be told of every second."""
        if second < FIRST or len(chords) < ROWS:
            return
        chords = even(chords[-KEPT_S * ROWS_S :])
        lately = chords[-ROWS:]
        self._today.step(self._played_today(second, chords, lately), [(0, max(0, second - LATELY_S - FIRST))])
        if self._earlier:
            alike = [recording.alike(lately, second) for recording in self._earlier]
            self._then.step(np.concatenate(alike), self._runs)
        self._second = second

    def _played_today(self, second: int, chords: np.ndarray, lately: np.ndarray) -> np.ndarray:
        """How alike the music was at each second from `FIRST` on. What is forgotten is like nothing."""
        out = np.full(max(0, second - LATELY_S - FIRST), -1.0)
        forgotten = max(0, second - KEPT_S)
        seconds = np.arange(FIRST + forgotten, second - LATELY_S)
        if len(seconds):
            ends = np.clip((seconds - forgotten) * ROWS_S, ROWS, len(chords))
            each = np.arange(ROWS)
            out[seconds - FIRST] = (chords @ lately.T)[ends[:, None] - ROWS + each, each].sum(1) / ROWS
        return out

    def signs(self, second: int, up: int, shown: list[tuple[float, int]]) -> list[float]:
        """Ten signs of whether the slide that is up belongs here: five by the recordings, five by today, for which
        `shown` says what was up when."""
        if self._second != second:
            return UNKNOWN + UNKNOWN
        today = slides_at(np.arange(FIRST, max(FIRST, second - LATELY_S)), shown)
        then = self._then.signs(self._here, self._after, up) if self._earlier else UNKNOWN
        return then + self._today.signs(*today, up)
