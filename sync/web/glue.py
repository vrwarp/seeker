"""What `seeker_sync.serve.main` does, for a browser. Another worker recognizes the words; the page gives the orders."""

import base64
import json
import tempfile
from pathlib import Path

import numpy as np
import yaml
from page import ask, send
from seeker_ears.words import LEAST, WINDOW, Words

from seeker_sync import conventions, script
from seeker_sync.serve import EARLIEST_S, EVERY_S, Server

LIBRARY = Path("/library")
SPEAKER = Path("/speaker.yaml")


class WebWords(Words):
    """`Words`, with a recognizer that answers later: the window goes out, and the page brings the answer back."""

    def __init__(self):
        super().__init__(lambda sound: self._answer, threaded=False, every_s=EVERY_S, earliest_s=EARLIEST_S)
        self._answer: list[tuple[float, str]] = []
        self._asked: int | None = None

    def hear(self, end_ms: float, samples: np.ndarray) -> None:
        self._window = np.concatenate([self._window, samples])[-WINDOW:]
        self._fresh += len(samples)
        if self._fresh < self._every or len(self._window) < LEAST or self._asked is not None:
            return
        self._fresh, self._asked = 0, len(self._window)
        ask(end_ms, self._window)

    def answer(self, end_ms: float, words: list | None, failed: str | None = None) -> None:
        """None for the words when there are none because the recognizer failed."""
        asked, self._asked = self._asked, None
        self.failed = failed
        if asked is None or words is None:
            return
        self._answer = [(float(at), str(word)) for at, word in words]
        self._listen(end_ms / 1000, np.zeros(asked, np.float32))


def _conventions(text: str) -> conventions.Conventions:
    with tempfile.TemporaryDirectory() as folder:
        file = Path(folder) / SPEAKER.name
        file.write_text(text, "utf-8")
        return conventions.load(file)


class Web:
    def __init__(self):
        self.words = WebWords()
        self.server = Server(lambda told: send(json.dumps(told)), self.words, library=LIBRARY)

    def speaker(self, text: str) -> None:
        """How the speaker marks a script. It counts for the next script that is opened."""
        SPEAKER.write_text(text, "utf-8")
        self.server._speaker = conventions.load(SPEAKER) if text.strip() else None

    def notation(self, text: str) -> str:
        """What a file of conventions says, for the editor, once it is known to be a good one."""
        _conventions(text)
        found = yaml.safe_load(text) or {}
        return json.dumps({"marks": {}, "readings": [], "said": {}} | {k: v for k, v in found.items() if v})

    def highlights(self, name: str, data: str) -> str:
        return json.dumps(script.highlights(base64.b64decode(data)) if name.lower().endswith(".pdf") else [])

    def preview(self, text: str, name: str, data: str) -> str:
        """What a script would be with other conventions. The one that is followed stays as it is."""
        read = script.read(name, base64.b64decode(data), _conventions(text))
        marks = [{"text": mark.text, "reading": mark.reading} for mark in read.marks]
        return json.dumps({"marks": marks, "times": sum(word.clock for word in read.words)})

    def order(self, text: str) -> None:
        self.server.order(json.loads(text))

    def sound(self, at: float, pcm) -> None:
        self.server.sound(at, np.asarray(pcm.to_py(), np.float32))
        self.server.step()

    def answer(self, end_ms: float, words, failed) -> None:
        self.words.answer(end_ms, words.to_py() if words else None, failed)
        self.server.step()

    def keep(self) -> None:
        self.server.keep()


web = Web()
