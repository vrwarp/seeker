"""The same song on an earlier Sunday tells when the next slide begins, even for one not sung yet today.

The sound of the last seconds is looked for in the earlier recording, in any key and a little faster or slower, only
where that slide was sung there. From the place found, the recording says how long it is until the next one began.
"""

import json
from pathlib import Path

import numpy as np

from .afterwards import alike
from .chords import HOP_MS, NOTES, even
from .letters import clean

SPEEDS = (0.94, 0.96, 0.98, 1.0, 1.02, 1.04, 1.06)
LENGTHS_MS = (6000, 12_000)
"""How much of the sound is looked for."""
KEY_EVERY_MS = 6000
LATELY_MS = 4500
CLOSE_MS = 350
"""Estimates of the last seconds that differ by less agree."""
AGREE = 0.6
LIKE = 0.4
KEY_AHEAD = 1.25
"""How much must agree, how alike the sound must be, and how far the best key must be ahead of the second, before a
recording is believed. Other music with the same words is believed in one moment of a hundred."""
RIGHT_MS = 700
JUDGED = 4
"""What a recording said of the last slides is held against it: more misses than hits, and it is not believed."""
SAME_LENGTH_MS = 500
"""Recordings whose slide took as long, give or take this, agree."""
SHARED = 0.45
MOST = 3
AS_LONG_MS = 1200
"""Without the words, a slide's end is believed only when the slide was about as long in the recording."""


class _Asked:
    """One question put to a recording again and again, and the estimates of the last seconds."""

    def __init__(self) -> None:
        self.about: object = None
        self.found: list[tuple[float, float, float]] = []


class Recording:
    """One earlier time through the song."""

    def __init__(self, chords: np.ndarray, starts: list[tuple[str, float]]):
        self.starts = starts
        self._length = len(chords)
        longest = int(max(LENGTHS_MS) / HOP_MS * max(SPEEDS)) + 1
        self._size = 1 << int(np.ceil(np.log2(len(chords) + longest)))
        self.rows = even(chords.astype(np.float32))
        """What the band played, ready to be compared."""
        self._spectrum = np.fft.rfft(self.rows, self._size, axis=0)
        self._keys = np.zeros(12)
        self._key_at = -KEY_EVERY_MS
        self._pairs: dict[tuple[str, str], list[int]] = {}
        self._asked = _Asked()
        self._unheard = _Asked()
        self._played = _Asked()
        self._said: float | None = None
        self._right: list[bool] = []

    def _alike(self, now: np.ndarray, keys: list[int], speeds: tuple[float, ...]) -> np.ndarray:
        """For each key: how alike the end of `now` is to what ends at each row of the recording."""
        best = np.full((len(keys), self._length), -1.0)
        for speed in speeds:
            length = int(len(now) * speed)
            rows = np.clip(np.round(np.linspace(0, len(now) - 1, length)).astype(int), 0, len(now) - 1)
            spectrum = np.fft.rfft(now[rows][::-1], self._size, axis=0)
            for i, key in enumerate(keys):
                notes = np.concatenate([(np.arange(12) - key) % 12, 12 + (np.arange(12) - key) % 12])
                fits = np.fft.irfft((self._spectrum * spectrum[:, notes]).sum(1), self._size)[: self._length] / length
                fits[:length] = -1
                np.maximum(best[i], fits, out=best[i])
        return best

    def _places(self, shown: str, to: str) -> list[int]:
        if (shown, to) not in self._pairs:
            s = self.starts
            self._pairs[shown, to] = [i for i in range(1, len(s)) if alike(s[i - 1][0], shown) and alike(s[i][0], to)]
        return self._pairs[shown, to]

    def length(self, shown: str, to: str) -> float | None:
        """How long `shown` took here when `to` came next."""
        took = [self.starts[i][1] - self.starts[i - 1][1] for i in self._places(shown, to)]
        return float(np.median(took)) if took else None

    def judge(self, began: float) -> None:
        """A slide began: was that what this recording had said?"""
        if self._said is not None:
            self._right = [*self._right, abs(self._said - began) < RIGHT_MS][-JUDGED:]
        self._said = None

    def forget(self) -> None:
        """Another slide came than the one it was asked about."""
        self._said = None

    @property
    def _believed(self) -> bool:
        second, best = np.sort(self._keys)[-2:]
        return best >= KEY_AHEAD * second and 2 * sum(self._right) + 1 >= len(self._right)

    def when(self, now: float, chords: np.ndarray, about: object, shown: str, to: str) -> tuple[float, float] | None:
        """When `to` begins, and how alike the sound is. `about`: whose estimates belong together."""
        told = self._tell(self._asked, now, chords, about, shown, to)
        if told:
            self._said = told[0]
        return told if told and self._believed else None

    def when_unheard(
        self, now: float, chords: np.ndarray, began: float, shown: str, to: str
    ) -> tuple[float, float] | None:
        """The same when no word of `shown` was heard: it went up for words expected at `began`."""
        told = self._tell(self._unheard, now, chords, (began, shown, to), shown, to)
        if not told or not self._believed:
            return None
        lengths = [self.starts[i][1] - self.starts[i - 1][1] for i in self._places(shown, to)]
        return told if any(abs(began + length - told[0]) < AS_LONG_MS for length in lengths) else None

    def played(self, now: float, chords: np.ndarray, about: object, shown: str, to: str) -> bool:
        """The band is somewhere between `shown` and `to`, as it was then."""
        return self._tell(self._played, now, chords, about, shown, to) is not None and self._believed

    def _tell(
        self, asked: _Asked, now: float, chords: np.ndarray, about: object, shown: str, to: str
    ) -> tuple[float, float] | None:
        end = len(chords) * HOP_MS
        lately = even(chords[-int(90_000 / HOP_MS) :])
        if end - self._key_at >= KEY_EVERY_MS and end > 7000:
            self._key_at = end
            some = lately[-int(max(LENGTHS_MS) / HOP_MS) :]
            self._keys += self._alike(some, list(range(12)), (0.97, 1.0, 1.03)).max(1)
        if about != asked.about:
            asked.about, asked.found = about, []
        places = self._places(shown, to)
        if not places or end <= 7000:
            return None
        for length in LENGTHS_MS:
            rows = int(length / HOP_MS)
            if len(lately) < rows:
                continue
            fits = self._alike(lately[-rows:], [int(self._keys.argmax())], SPEEDS)[0]
            best: tuple[float, float] | None = None
            for i in places:
                begin, until = self.starts[i - 1][1], self.starts[i][1]
                part = fits[int(begin / HOP_MS) : int((until + 400) / HOP_MS)]
                if len(part) and (best is None or part.max() > best[0]):
                    there = (int(begin / HOP_MS) + int(part.argmax()) + 1) * HOP_MS
                    best = float(part.max()), end + until - there
            if best and best[0] >= 0.1:
                asked.found.append((now, best[1], best[0]))
        found = [(at, like) for told, at, like in asked.found if told > now - LATELY_MS]
        if len(found) < 2:
            return None
        at, like = np.array(found).T
        close = np.abs(at - np.median(at)) < CLOSE_MS
        if close.mean() < AGREE or like.mean() < LIKE:
            return None
        return float(at[close].mean()), float(like.mean())


class Earlier:
    """All the earlier recordings of the song being sung."""

    def __init__(self, recordings: list[Recording], texts: dict[int, str]):
        self._recordings, self._texts = recordings, texts
        self._chords = np.zeros((0, NOTES), np.float32)
        self._asked: tuple | None = None
        self._answer: float | None = None
        self._visit: tuple[int, int] | None = None
        """The last time through a slide that was asked about, and the slide that was to follow."""
        self._before = self._chords

    def after(self, chords: np.ndarray) -> None:
        """What was played just before the song's clock began. Without it the first seconds are like no recording."""
        self._before = chords

    def hear(self, chords: np.ndarray) -> None:
        """The song so far."""
        self._chords = np.concatenate([self._before, chords]) if len(self._before) else chords

    def when(self, now: float, visit: int, began: float | None, shown: int, to: int) -> float | None:
        """When the first word of `to` will be sung, or None when no recording is sure. `began`: when `shown` did."""
        # The recordings count from where the chords begin, which may be before the song's own clock.
        ahead = len(self._before) * HOP_MS
        if self._visit and self._visit[0] != visit and began is not None:
            for recording in self._recordings:
                if self._visit[1] == shown:
                    recording.judge(began + ahead)
                else:
                    recording.forget()
            self._visit = None
        self._visit = self._visit or (visit, to)
        asked = (now, visit, shown, to)
        if asked != self._asked:
            told = [
                r.when(now, self._chords, (visit, to), self._texts[shown], self._texts[to]) for r in self._recordings
            ]
            self._asked = asked
            at = max((t for t in told if t), key=lambda t: t[1], default=(None, 0))[0]
            self._answer = None if at is None else at - ahead
        return self._answer

    def when_unheard(self, now: float, began: float, shown: int, to: int) -> float | None:
        """When `to` begins, going by the band alone: the words of `shown` were expected at `began`, and none came."""
        ahead = len(self._before) * HOP_MS
        texts = self._texts[shown], self._texts[to]
        told = [r.when_unheard(now, self._chords, began + ahead, *texts) for r in self._recordings]
        at = max((t for t in told if t), key=lambda t: t[1], default=(None, 0))[0]
        return None if at is None else at - ahead

    def played(self, now: float, about: object, shown: int, to: int) -> bool:
        """The band plays between these slides as it did on one of the earlier days."""
        texts = self._texts[shown], self._texts[to]
        return any([r.played(now, self._chords, about, *texts) for r in self._recordings])

    def length(self, shown: int, to: int) -> float | None:
        """How long `shown` takes before `to`, when at least two recordings say the same."""
        told = [r.length(self._texts[shown], self._texts[to]) for r in self._recordings]
        took = [length for length in told if length is not None]
        if len(took) < 2 or max(took) - min(took) >= SAME_LENGTH_MS:
            return None
        return float(np.median(took))


def find(folder: Path, texts: list[str]) -> list[Recording]:
    """The newest recordings with these words. Songs are told apart by their slides, not by a name."""
    slides = list(dict.fromkeys(text for text in map(clean, texts) if len(text) > 8))
    words = {word for text in slides for word in text.split()}
    out: list[Recording] = []
    for path in sorted(folder.glob("*.npz"), reverse=True):
        if path.name.endswith(".heard.npz"):
            continue
        try:
            with np.load(path) as kept:
                theirs = json.loads(str(kept["slides"]))
                if len(words & {word for text in theirs for word in text.split()}) < 0.4 * len(words):
                    continue  # comparing slide by slide takes far longer
                shared = sum(any(alike(a, b) for b in theirs) for a in slides)
                if not slides or shared < SHARED * len(slides):
                    continue
                out.append(Recording(kept["chords"], [(text, at) for text, at in json.loads(str(kept["starts"]))]))
        except (OSError, ValueError, KeyError):  # half a file helps nobody, and must not stop the song
            continue
        if len(out) == MOST:
            break
    return out
