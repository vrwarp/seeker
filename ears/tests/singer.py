"""Letter scores as the model would give them for a perfectly heard song. Public-domain words only."""

import numpy as np

from seeker_ears.letters import BLANK, FRAME_MS, INDEX, SPACE, clean

GRACE = {
    0: "Amazing grace how sweet the sound that saved a wretch like me",
    1: "I once was lost but now am found was blind but now I see",
    2: "'Twas grace that taught my heart to fear and grace my fears relieved",
    3: "How precious did that grace appear the hour I first believed",
}
WORD_MS = 400


def sing(parts: list[tuple[str, int]]) -> tuple[np.ndarray, list[int]]:
    """Each part is words and the silence before them, ms. Returns a row for every 20 ms, and when each part began."""
    rows: list[int] = []
    began = []
    for text, pause in parts:
        rows += [BLANK] * (pause // FRAME_MS)
        began.append(len(rows) * FRAME_MS)
        for word in clean(text).split():
            letters = []
            for letter in word + " ":
                letters += [INDEX[letter], BLANK]
            room = WORD_MS // FRAME_MS
            rows += (letters + [BLANK] * room)[: max(room, len(letters))]
    scores = np.full((len(rows), 32), -9.0)
    scores[np.arange(len(rows)), rows] = -0.05
    return scores, began


def rough(text: str, pause: int, every: int = 6) -> np.ndarray:
    """Sung, but every sixth letter is not made out: never nine letters in a row, but five."""
    scores = sing([(text, pause)])[0]
    letters = [i for i in np.flatnonzero(scores.argmax(1) != BLANK) if scores[i].argmax() != SPACE]
    for i in letters[every - 1 :: every]:
        scores[i] = -9.0
        scores[i, BLANK] = -0.05
    return scores


def windows(scores: np.ndarray, step_ms: int = 1000):
    """What the listener hands over: every second, the last four."""
    padded = np.concatenate([np.full((200, 32), -9.0), scores])
    padded[:200, BLANK] = -0.05
    for t in range(step_ms, len(scores) * FRAME_MS + 1, step_ms):
        yield t, padded[t // FRAME_MS : t // FRAME_MS + 200]


def click(seconds: float, beat_ms: float) -> np.ndarray:
    """A band that is only a metronome."""
    rate = 16_000
    sound = np.random.default_rng(1).normal(0, 1e-3, int(seconds * rate)).astype(np.float32)
    burst = np.random.default_rng(2).normal(0, 0.5, 400).astype(np.float32)
    for at in np.arange(0, seconds * 1000 - 50, beat_ms):
        start = int(at * rate / 1000)
        sound[start : start + 400] += burst
    return sound
