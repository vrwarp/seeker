"""What `seeker_sync.serve.main` does, for a browser: the recognizer is another worker, and orders come from the page."""

import json
from pathlib import Path
import numpy as np
from seeker_ears.words import LEAST, WINDOW, Words
from seeker_sync import conventions
from seeker_sync.serve import EARLIEST_S, EVERY_S, Server


class WebWords(Words):
    """`Words` where the recognizer is another worker: the window goes out, the answer comes back later."""

    def __init__(self):
        super().__init__(self._given, threaded=False, every_s=EVERY_S, earliest_s=EARLIEST_S)
        self.waiting = None

    def _given(self, sound):
        return self._answer

    def hear(self, end_ms, samples):
        self._window = np.concatenate([self._window, samples])[-WINDOW:]
        self._fresh += len(samples)
        if self._fresh < self._every or len(self._window) < LEAST or self.waiting is not None:
            return
        self._fresh, self.waiting = 0, len(self._window)
        ask_js(end_ms, self._window)

    def answer(self, words, end_ms):
        self._answer = [(float(a), str(w)) for a, w in words]
        self._listen(end_ms / 1000, np.zeros(self.waiting, np.float32))
        self.waiting = None


class Web:
    def start(self, speaker):
        self.words = WebWords()
        self.server = Server(lambda told: send_js(json.dumps(told)), self.words, conventions.load(Path(speaker)))

    def order(self, text):
        self.server.order(json.loads(text))

    def sound(self, at, pcm):
        self.server.sound(at, np.asarray(pcm.to_py(), np.float32))
        self.server.step()

    def answer(self, words, end_ms):
        self.words.answer(words, end_ms)
        self.server.step()


web = Web()
