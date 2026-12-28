"""When the next slide begins, weighed from everything that hints at it by a small learned model.

Each hint (the last words, the pace, whole measures, how long slides take in this song, and where the music sounds as it
did earlier in the song) says something about every moment of the next seconds. Trees learned from other services turn
that into a chance for each moment. The slide then goes up when being late and being early are the least to fear.
"""

from bisect import bisect_right
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from statistics import median

import numpy as np

from .chords import HOP_MS, even

MOMENTS = np.arange(-500, 9500, 100.0)
SOUND_S = (4, 8, 16)
"""How much of the latest sound is looked for earlier in the song."""
SPEEDS = (0.97, 0.985, 1.0, 1.015, 1.03)
LATE_MS, EARLY_MS = 400, 1400
"""A slide up between these two before its first word is in time: half a second either side of `AHEAD_MS`."""
EARLY_COSTS = 0.45
"""What a slide too early costs, against one too late."""
SURE_ALONE = 0.5
"""How likely in time a slide must be, when no rule has an estimate."""
MODEL = Path(__file__).parent / "timing.npz"


class Trees:
    """A forest as plain arrays, one row per node; a negative child is a leaf."""

    def __init__(self, path: Path = MODEL):
        z = np.load(path)
        self.signals = [str(s) for s in z["signals"]]
        self._first, self._signal, self._limit = z["first"], z["signal"], z["limit"]
        self._left, self._right, self._missing, self._leaf = z["left"], z["right"], z["missing"], z["leaf"]

    def chances(self, x: np.ndarray) -> np.ndarray:
        node = np.repeat(self._first[None], len(x), 0)
        rows = np.arange(len(x))[:, None]
        while (node >= 0).any():
            at = np.maximum(node, 0)
            value, missing = x[rows, self._signal[at]], self._missing[at]
            none = np.isnan(value)
            left = np.where(none & (missing > 0), missing == 1, np.where(none, 0.0, value) <= self._limit[at])
            node = np.where(node >= 0, np.where(left, self._left[at], self._right[at]), node)
        return 1 / (1 + np.exp(-self._leaf[-1 - node].sum(1)))


def sounded_like_now(
    rows: np.ndarray, seconds: int, most: int = 6, apart_ms: float = 4000
) -> list[tuple[float, float]]:
    """Where earlier in the song the last `seconds` sounded like now: how much, and when that ended, ms."""
    wide = int(1000 * seconds / HOP_MS)
    end = len(rows)
    if end < wide + int((apart_ms + 2000) / HOP_MS):
        return []
    song = even(rows)
    now, like = song[-wide:], np.full(end, -1.0, np.float32)
    size = 2 ** int(np.ceil(np.log2(end + 1.03 * wide)))
    spectrum = np.fft.rfft(song, size, axis=0)
    for speed in SPEEDS:
        m = int(wide * speed)
        part = now[np.clip(np.round(np.linspace(0, wide - 1, m)).astype(int), 0, wide - 1)]
        match = np.fft.irfft((spectrum * np.fft.rfft(part[::-1], size, axis=0)).sum(1), size)[:end] / m
        match[:m] = -1
        like = np.maximum(like, match)
    like[end - int(apart_ms / HOP_MS) :] = -1
    found = []
    for _ in range(most):
        best = int(like.argmax())
        if like[best] <= 0:
            break
        found.append((float(like[best]), (best + 1) * HOP_MS))
        near = int(1200 / HOP_MS)
        like[max(0, best - near) : best + near] = -1
    return found


@dataclass(frozen=True)
class Heard:
    """What the timekeeper knows of the slide that is up."""

    now: int
    began: float
    count: int
    """Its words."""
    furthest: int
    """The last word heard."""
    last: float
    """When anything of it was heard last."""
    ended: float | None
    """When its end was heard."""
    at_furthest: float | None
    gap: float
    pace: float
    measure: float | None
    lengths: Sequence[float]
    """How long the slides before it took."""
    again: Sequence[float]
    """When the next slide begins if all goes as it went before."""
    rule: float | None
    starts: Sequence[float]
    """When each slide of the song began, in order."""


def _bell(x: np.ndarray, wide: float) -> np.ndarray:
    return np.exp(-0.5 * (x / wide) ** 2)


class Learned:
    def __init__(self, rows: Callable[[], np.ndarray], trees: Trees | None = None):
        """`rows`: the chord colours of the song so far."""
        self._rows = rows
        self._trees = trees or Trees()
        self._before: list[tuple[int, list[tuple[float, float]]]] = []
        """The places found at each of the last steps, and how long before now they are."""

    def when(self, heard: Heard) -> tuple[float, float] | None:
        """When the next slide should be up, and how likely that is in time."""
        signals = self._signals(heard)
        p = self._trees.chances(np.stack([signals[name] for name in self._trees.signals], 1))
        p = p / max(1.0, p.sum())
        moments = heard.now + MOMENTS
        edges = np.concatenate([moments - 50, [moments[-1] + 50]])
        begun = np.concatenate([[0], np.cumsum(p)])
        up = heard.now + np.arange(0, 8000, 50.0)
        late = np.interp(up + LATE_MS, edges, begun)
        early = 1 - np.interp(up + EARLY_MS, edges, begun)
        best = int((late + EARLY_COSTS * early).argmin())
        sure = float(1 - late[best] - early[best])
        return (float(up[best]), sure) if heard.rule is not None or sure >= SURE_ALONE else None

    def _signals(self, h: Heard) -> dict[str, np.ndarray]:
        t = h.now + MOMENTS

        def flat(value: float) -> np.ndarray:
            return np.full(len(t), float(value))

        unknown = flat(np.nan)
        if h.ended is not None:
            words_say, stage = h.ended + h.gap, 2
        elif h.at_furthest is not None:
            words_say, stage = h.at_furthest + (h.count - h.furthest) * h.pace + h.gap, 1
        else:
            words_say, stage = np.nan, 0
        out = {
            "raw": t - words_say,
            "stage": flat(stage),
            "left": flat(h.count - 1 - h.furthest),
            "part": flat(h.furthest / max(1, h.count)),
            "since": t - h.began,
            "silent": flat(h.now - h.last),
            "tolast": t - h.last,
            "oldd": t - h.rule if h.rule is not None else unknown,
            "again": t - median(h.again) if len(h.again) >= 2 else unknown,
        }
        if h.measure:
            x = (t - h.began) / h.measure
            whole = np.round(x)
            seen = [round(n / h.measure) for n in h.lengths if abs(n / h.measure - round(n / h.measure)) < 0.3]
            out |= {
                "mres": (x - whole) * h.measure,
                "mnum": whole,
                "mhalf": (2 * x - np.round(2 * x)) * h.measure / 2,
                "meas": flat(h.measure),
                "mseen": np.array([seen.count(int(n)) / len(seen) if seen else np.nan for n in whole]),
                "meven": whole % 2 + 2 * ((whole % 4) > 0),
            }
        else:
            out |= dict.fromkeys(("mres", "mnum", "mhalf", "meas", "mseen", "meven"), unknown)
        lately = np.array(h.lengths[-30:])
        out["lens"] = _bell((t - h.began)[:, None] - lately, 250).sum(1) / len(lately) if len(lately) else unknown
        return out | self._music(h, t)

    def _music(self, h: Heard, t: np.ndarray) -> dict[str, np.ndarray]:
        """What followed the last time it sounded like now."""
        rows = self._rows()[: int(h.now / HOP_MS)]
        places = {s: sounded_like_now(rows, s) for s in SOUND_S}
        out: dict[str, np.ndarray] = {}

        def following(then: float) -> tuple[int, float | None]:
            i = bisect_right(h.starts, then - 600)
            return i, h.now + h.starts[i] - then if i < len(h.starts) else None

        same, best = np.zeros(len(t)), 0.0
        for s, found in places.items():
            hit, relative, top = np.zeros(len(t)), np.zeros(len(t)), found[0][0] if found else 0.0
            nearest = np.full(len(t), np.nan)
            for rank, (like, then) in enumerate(found):
                i, at = following(then)
                if at is None:
                    continue
                bell = _bell(t - at, 200)
                hit = np.maximum(hit, like * bell)
                relative = np.maximum(relative, np.exp((like - top) * 12) * bell)
                if rank == 0:
                    nearest = t - at
                if i > 0:
                    # As far into its slide then as now?
                    fits = like * float(_bell(np.array(then - h.starts[i - 1] - (h.now - h.began)), 500))
                    best = max(best, fits)
                    same = np.maximum(same, fits * bell)
            out |= {f"mu{s}": hit, f"mr{s}": relative, f"mt{s}": np.full(len(t), top), f"md{s}": nearest}
        if not self._before or self._before[-1][0] != h.now:
            lags = [(like, h.now - then) for found in places.values() for like, then in found[:4]]
            self._before = [*self._before, (h.now, lags)][-6:]
        path = np.zeros(len(t))
        for lag in {150 * round(back / 150) for _, back in self._before[-1][1]}:
            steps = [found for at, found in self._before if at > h.now - 6500]
            holds = sum(
                max([like * float(np.exp(-0.5 * ((back - lag) / 200) ** 2)) for like, back in found], default=0)
                for found in steps
            )
            _, at = following(h.now - lag)
            if at is not None:
                path = np.maximum(path, holds / 6 * _bell(t - at, 200))
        return out | {"same": same, "samec": np.full(len(t), best), "path": path}
