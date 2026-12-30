"""What the band plays, as chord colours: how strong each of the twelve notes is, in the bass and above it."""

import numpy as np

RATE = 16_000
HOP = RATE // 20
HOP_MS = 1000 * HOP / RATE
WINDOW = 6000
NOTES = 24
_SMOOTH = 9


def _notes() -> np.ndarray:
    """How much each frequency counts for each of the 24 values."""
    out = np.zeros((WINDOW // 2 + 1, NOTES), np.float32)
    for i, hz in enumerate(np.fft.rfftfreq(WINDOW, 1 / RATE)):
        if 60 < hz < 2100:
            pitch = 12 * np.log2(hz / 440) + 69
            note = round(pitch)
            out[i, note % 12 + (12 if hz < 250 else 0)] = np.exp(-0.5 * ((pitch - note) / 0.25) ** 2)
    return out


class Chords:
    """A row for every 50 ms of the song so far. Row `i` ends at `(i + 1) * HOP_MS`."""

    def __init__(self):
        self._window = np.hanning(WINDOW).astype(np.float32)
        self._weights = _notes()
        self._rest = np.zeros(WINDOW - HOP, np.float32)
        self._raw = [np.zeros((_SMOOTH - 1, NOTES), np.float32)]
        self._rows: list[np.ndarray] = []
        self._count = 0

    def hear(self, t: float, sound: np.ndarray) -> None:
        """`sound` ends at `t`, ms. What is missing before it is silence, so that every row stays in its place."""
        missing = round(t * RATE / 1000) - len(sound) - self._count * HOP - (len(self._rest) - WINDOW + HOP)
        if missing > HOP:
            sound = np.concatenate([np.zeros(missing, np.float32), sound])
        sound = np.concatenate([self._rest, sound])
        new = (len(sound) - WINDOW) // HOP + 1
        if new <= 0:
            self._rest = sound
            return
        frames = np.lib.stride_tricks.sliding_window_view(sound, WINDOW)[::HOP][:new]
        loud = np.log1p(14 * np.abs(np.fft.rfft(frames * self._window, axis=1))).astype(np.float32) @ self._weights
        for half in (loud[:, :12], loud[:, 12:]):
            half /= np.linalg.norm(half, axis=1, keepdims=True) + 1e-3
        lately = np.concatenate([self._raw[-1][-(_SMOOTH - 1) :], loud])
        self._raw = [lately[-(_SMOOTH - 1) :]]
        total = np.cumsum(np.concatenate([np.zeros((1, NOTES), np.float32), lately]), axis=0)
        self._rows.append((total[_SMOOTH:] - total[:-_SMOOTH]) / _SMOOTH)
        self._rest = sound[new * HOP :]
        self._count += new

    def forget(self, keep: int) -> None:
        """Only the last `keep` rows are still wanted. Asked for often, it does the work now and then."""
        if len(self.rows) > keep * 4 // 3:
            self._rows = [self.rows[-keep:].copy()]

    @property
    def rows(self) -> np.ndarray:
        if len(self._rows) > 1:
            self._rows = [np.concatenate(self._rows)]
        return self._rows[0] if self._rows else np.zeros((0, NOTES), np.float32)


def even(rows: np.ndarray) -> np.ndarray:
    """Without what is always there, and equally loud throughout: ready to be compared."""
    rows = rows - rows.mean(0)
    return rows / (np.linalg.norm(rows, axis=1, keepdims=True) + 1e-6)
