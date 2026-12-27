"""How long a beat is, followed as it drifts."""

from collections import deque

import numpy as np

RATE = 16_000
WINDOW, HOP = 1024, 160
PERIODS = np.arange(50, 106, 0.05)
"""Beats of 0.5 to 1.06 s, in hundredths of a second. A slower or faster song is followed at double or half time."""
BEATS = np.arange(1, 15)


def _beat(onsets: np.ndarray, seconds: int, near: float | None = None) -> float:
    """The spacing at which the last so many seconds look most like themselves."""
    part = onsets[-seconds * 100 : -10]
    part = part - part.mean()
    size = 2 ** int(np.ceil(np.log2(len(part) * 2)))
    same = np.fft.irfft(np.abs(np.fft.rfft(part, size)) ** 2)[: min(1500, len(part) * 3 // 4)]
    same = same / (same[0] + 1e-9)
    periods = PERIODS if near is None else near * np.arange(0.94, 1.06, 0.0005)
    lags = periods[:, None] * BEATS
    inside = lags < len(same) - 1
    score = np.where(inside, np.interp(lags, np.arange(len(same)), same), 0).sum(1) / np.maximum(inside.sum(1), 1)
    return float(periods[score.argmax()])


class Tempo:
    """The last 12 s say how long a beat is now, looked for near the present tempo; the last 40 s whether that is
    still the tempo at all."""

    def __init__(self):
        self.beats: list[tuple[int, float]] = []
        """(when, length of a beat in ms), every two seconds."""
        self._onsets: deque[float] = deque(maxlen=4200)
        self._rest = np.zeros(0, np.float32)
        self._spectrum: np.ndarray | None = None
        self._frames = 0
        self._next = 800
        self._now: float | None = None
        self._doubts = 0

    def hear(self, sound: np.ndarray) -> None:
        """The sound since the last call, 16 kHz."""
        sound = np.concatenate([self._rest, sound])
        count = (len(sound) - WINDOW) // HOP + 1
        if count <= 0:
            self._rest = sound
            return
        frames = np.lib.stride_tricks.sliding_window_view(sound, WINDOW)[::HOP] * np.hanning(WINDOW).astype(np.float32)
        spectra = np.log1p(100 * np.abs(np.fft.rfft(frames, axis=1)))
        self._rest = sound[count * HOP :]
        before = spectra[:1] if self._spectrum is None else self._spectrum[None]
        rise = np.maximum(np.diff(np.concatenate([before, spectra]), axis=0), 0).mean(1)
        self._spectrum = spectra[-1]
        self._onsets.extend(rise.tolist())
        self._frames += count
        # The last frames of a stretch of sound are only complete with the sound after it.
        while self._frames + WINDOW // HOP >= self._next:
            self._estimate()
            self._next += 200

    def _estimate(self) -> None:
        raw = np.array(self._onsets)
        around = np.convolve(raw, np.ones(100), "same") / np.convolve(np.ones(len(raw)), np.ones(100), "same")
        onsets = np.maximum(raw - around, 0)
        wide = _beat(onsets, 40)
        if self._now is None or abs(wide / self._now - 1) > 0.08:  # another tempo must hold before it is believed
            self._doubts = 9 if self._now is None else self._doubts + 1
            if self._doubts >= 4:
                self._now = wide
        else:
            self._doubts = 0
        self._now = _beat(onsets, 12, self._now) if self._next > 1000 else wide
        self.beats.append((self._next * 10, self._now * 10))

    def measure(self, now: int) -> float | None:
        """Four beats, ms."""
        past = [beat for at, beat in self.beats[-6:] if at <= now]
        return 4 * float(np.median(past[-3:])) if past else None
