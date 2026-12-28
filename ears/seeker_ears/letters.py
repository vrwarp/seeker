"""The letters every part speaks in, and how much of the lyrics is plainly heard."""

import re
from collections import deque

import numpy as np

FRAME_MS = 20
"""One row of letter scores stands for this much sound."""

BLANK, SPACE = 0, 4
SYMBOLS = ["", None, None, None, " ", *"etaonihsrdlumwcfgypbvk'xjqz"]
"""What each column of the scores means: nothing, three columns never used, then the letters."""
INDEX = {symbol: at for at, symbol in enumerate(SYMBOLS) if symbol}

HOLD_MS = 200
"""The end of a window is heard badly. It is left for the next one."""


def clean(text: str) -> str:
    text = re.sub(r"\s+", " ", text.lower().replace("\u2019", "'"))
    return re.sub(r" +", " ", re.sub(r"[^a-z' ]", "", text)).strip()


def longest_run(heard: str, text: np.ndarray) -> int:
    """The longest stretch of letters in `heard` that is also in `text`."""
    return max(runs(heard, text), default=0)


def runs(heard: str, text: np.ndarray) -> list[int]:
    """For every letter of `heard`, how many letters up to and with it stand in `text` in a row."""
    row = np.zeros(len(text) + 1, np.int16)
    out = []
    for letter in heard:
        new = np.zeros_like(row)
        new[1:] = np.where(text == ord(letter), row[:-1] + 1, 0)
        row = new
        out.append(int(row.max()))
    return out


def packed(text: str) -> np.ndarray:
    return np.frombuffer(text.replace(" ", "").encode(), np.uint8)


class Evidence:
    """How long a run of the song's letters was heard lately: of the whole song, and of each slide."""

    def __init__(self, texts: dict[int, str]):
        self.song = packed("|".join(texts.values()))
        self.slides = {slide: packed(text) for slide, text in texts.items()}
        self._openings = {slide: text.split()[0] for slide, text in texts.items()}
        self._heard: deque[tuple[int, str, float]] = deque(maxlen=900)
        self._previous = 0
        self._done = 0

    def hear(self, t: int, rows: np.ndarray) -> tuple[int, dict[int, int]]:
        """Rows end at `t`. Returns the run in the last 12 s for the song, and in the last 8 s for each slide."""
        hold = HOLD_MS // FRAME_MS
        upto = t // FRAME_MS - hold
        new = upto - self._done
        if new > 0:
            end = len(rows) - hold
            rows = rows[max(0, end - new) : end]
            for i, symbol in enumerate(rows.argmax(-1)):
                if symbol != self._previous and SYMBOLS[symbol]:
                    at = (upto - len(rows) + i) * FRAME_MS
                    self._heard.append((at, SYMBOLS[symbol], float(np.exp(rows[i, symbol]))))
                self._previous = symbol
            self._done = upto
        recent = list(self._heard)
        song = "".join(c for at, c, _ in recent if at > t - 12_000 and c != " ")
        slide = "".join(c for at, c, _ in recent[-300:] if at > t - 8000 and c != " ")
        return longest_run(song, self.song), {k: longest_run(slide, text) for k, text in self.slides.items()}

    def letters(self, since: int) -> list[tuple[int, str, float]]:
        """The letters heard from `since` on: when, which, and how sure that is. Without the spaces."""
        return [heard for heard in self._heard if heard[0] > since and heard[1] != " "]

    def opening(self, slide: int, since: int, until: float) -> int | None:
        """When a letter of the slide's first word was first heard, from `since` and before `until`."""
        word = self._openings[slide]
        return next((at for at, letter, _ in self.letters(since) if at < until and letter in word), None)

    def quiet_since(self) -> int:
        return self._heard[-1][0] if self._heard else 0

    def text(self, since: int) -> str:
        """What was heard from `since` on, as it was heard."""
        return "".join(c for at, c, _ in self._heard if at >= since)
