"""The guide's own process, behind Seeker's engine: sound and orders come in, where the speaker is goes out.

The format is that of `seeker_ears.serve`. The orders here:
  {"type": "script", "path": "/a/script.pdf"}, or "name" and "data" (base64) when it is not on this disk
  {"type": "slides", "words": ["the words of slide 1", ...]}: the deck of the talk
  {"type": "shorthand", "guide": [{"short": "ppl", "means": ["people"]}, ...]}: what this script's shorthand stands for
  {"type": "place", "word": 12}: a person says that the speaker is at this word of the script, -1 for its beginning
  {"type": "pause", "on": true}
  {"type": "heard", "words": [[1.2, "the"], ...]}: made out before, for a rehearsal without any sound
And the answers, besides ready and error:
  {"type": "script", "title", "blocks", "marks"}: what the page shows; each mark has its `slides`, by their place
  {"type": "guide", ...}: once a second, and whenever words were heard, see `Server.state`
"""

import base64
import hashlib
import json
import sys
from collections import deque
from collections.abc import Callable
from pathlib import Path

import numpy as np
from seeker_ears.words import Words

from . import conventions, learn
from .follower import Follower
from .glossary import with_guide
from .script import Script, read
from .shorthand import Learned, pieces
from .slides import pair

STEP_MS = 1000.0
EVERY_S, EARLIEST_S = 1.0, 6.0
"""It listens twice as often as Seeker does for the whole service: whoever reads along notices a second."""
QUIET_MS = 6000.0
FIRM = 0.9
"""So sure of the place, and what was said up to there is shown at full strength for good."""
ENOUGH = 300
"""So many pieces of a script were said, and there is something to learn from it."""


class Server:
    def __init__(
        self,
        send: Callable[[dict], None],
        words: Words | None = None,
        speaker: conventions.Conventions | None = None,
        library: Path | None = None,
    ):
        """`library`: where what is learned about the speaker's shorthand is kept."""
        self._send, self._words, self._speaker, self._library = send, words, speaker, library
        self._learned = learn.load(library) if library else Learned()
        self._script: Script | None = None
        self._slides: list[str] = []
        self._clear()
        self._now, self._next = 0.0, 0.0
        self._paused = False
        self._fault: str | None = None

    def _clear(self) -> None:
        self._follower: Follower | None = Follower(self._script, learned=self._learned) if self._script else None
        self._known = self._learned
        self._of: list[list[int]] = []
        self._heard: list[str] = []
        self._times: deque[float] = deque(maxlen=5000)
        self._recent: deque[str] = deque(maxlen=24)
        self._heard_at = -QUIET_MS
        self._firm = -1
        self._by_hand = False

    def order(self, message: dict) -> None:
        kind = message.get("type")
        if kind == "script":
            data = base64.b64decode(message["data"]) if "data" in message else None
            script = read(Path(message["name"]).name if data is not None else message["path"], data, self._speaker)
            self.keep()
            self._script = script
            self._clear()
            self._match()
        elif kind == "slides":
            self._slides = [str(text) for text in message["words"]]
            self._match()
        elif kind == "shorthand" and self._follower:
            self._known = with_guide(self._learned, message["guide"])
            self._follower.knows(self._known)
            if self._slides and not self._heard:
                self._match()
        elif kind == "place" and self._follower:
            word = int(message["word"])
            if not -1 <= word < len(self._script.words):
                raise ValueError("there is no such word")
            self._follower.put(word)
            self._firm, self._by_hand = word, True
        elif kind == "pause":
            self._paused = bool(message["on"])
        elif kind == "heard":
            self._hear([word for _, word in message["words"]])
        self._send(self.state())

    def _match(self) -> None:
        """Which slides belong to which mark of the script."""
        if not self._script or not self._follower:
            return
        marks = self._script.marks
        self._of = pair(self._script, self._slides, self._known) if self._slides else [[] for _ in marks]
        self._follower.slides([[self._slides[k] for k in of] for of in self._of])
        shown = self._script.shown()
        for mark, of in zip(shown["marks"], self._of):
            mark["slides"] = of
        self._send({"type": "script", **shown})

    def sound(self, at: float, samples: np.ndarray) -> None:
        self._now = at + 1000 * len(samples) / 16_000
        if self._words:
            self._words.hear(self._now, samples)

    def step(self, waiting_ms: float = 0.0) -> None:
        found = self._words.take() if self._words else []
        self._hear([word for _, word in found])
        if self._words and self._words.failed != self._fault:
            self._fault = self._words.failed
            if self._fault:
                self._send({"type": "error", "message": f"spoken words are not heard: {self._fault}"})
        if found or self._now >= self._next:
            self._next = self._now + STEP_MS
            self._send({**self.state(), "spoken": " ".join(word for _, word in found), "behind": round(waiting_ms)})

    def _hear(self, words: list[str]) -> None:
        if not words:
            return
        self._heard_at = self._now
        self._recent.extend(words)
        if not self._follower or self._paused:
            return
        for word in pieces(" ".join(words)):
            self._follower.hear(word)
            self._heard.append(word)
            self._times.append(self._now)
        if self._follower.sure >= FIRM:
            self._firm = self._follower.word

    def _off_s(self, words: int) -> int:
        if not words:
            return 0
        return max(1, round((self._now - self._times[-min(words, len(self._times))]) / 1000))

    def state(self) -> dict:
        place = self._follower.place() if self._follower else None
        mark = sum(mark.first <= place.word for mark in self._script.marks) - 1 if place else -1
        reading = self._follower.reading if self._follower else None
        return {
            "type": "guide",
            "at": place.word if place else -1,
            "mark": mark,
            "said": place.said if place else [],
            "sure": round(place.sure, 2) if place else 0,
            "firm": self._firm,
            "guess": place.guess if place else None,
            "guessSure": round(place.guess_sure, 2) if place else 0,
            "without": self._follower.since if place else 0,
            "offS": self._off_s(place.off) if place and reading is None else 0,
            "reading": self._script.marks[reading].reading if reading is not None else None,
            "heard": " ".join(self._recent),
            "quiet": self._now - self._heard_at > QUIET_MS,
            "paused": self._paused,
        }

    def keep(self) -> None:
        """What this talk teaches about the speaker's shorthand. Where a person had to help, it teaches nothing."""
        if not (self._library and self._script and self._follower) or self._by_hand:
            return
        if len(self._follower.way()) < ENOUGH:
            return
        seen = learn.look(self._script, self._follower, self._heard)
        seen.save(self._library / f"{name_of(self._script)}.json")


def name_of(script: Script) -> str:
    """The same for the same script, so that a talk that is followed twice does not teach twice."""
    return hashlib.sha256(" ".join(word.text for word in script.words).encode()).hexdigest()[:16]


def main() -> None:
    import argparse
    import os

    parser = argparse.ArgumentParser(prog="python -m seeker_sync.serve", description=__doc__.split("\n")[0])
    parser.add_argument("--speaker", type=Path, help="how the speaker marks a script, see conventions.py")
    parser.add_argument("--library", type=Path, help="the folder to keep what is learned about the speaker in")
    parser.add_argument("--no-model", action="store_true", help="rehearse with words that are given, without any sound")
    given = parser.parse_args()
    # What the libraries print must not land between the answers.
    out = os.fdopen(os.dup(1), "w")
    os.dup2(2, 1)
    try:
        speaker = conventions.load(given.speaker) if given.speaker else None
    except (OSError, ValueError) as error:
        sys.exit(str(error))
    words = None
    if not given.no_model:
        from seeker_ears.words import Recognizer, download

        try:
            folder = download()
        except Exception as error:
            sys.exit(f"the word recognizer (132 MB) is not on this computer and could not be fetched: {error}")
        words = Words(Recognizer(folder, threads=2), every_s=EVERY_S, earliest_s=EARLIEST_S)
    from seeker_ears.serve import run

    out.write(json.dumps({"type": "ready", "device": "cpu", "loadMs": 0}) + "\n")
    out.flush()
    run(lambda send: Server(send, words, speaker, given.library), sys.stdin.buffer, out)


if __name__ == "__main__":
    main()
