"""The model that hears spoken words, to know where the service is. It runs on the processor, beside the one that hears
letters in singing, and no sound leaves the computer. Seeker Sync (`sync/`) listens with it too.

NVIDIA's `parakeet-tdt_ctc-110m` (CC BY 4.0), in the form sherpa-onnx published it (132 MB).
"""

import difflib
import hashlib
import io
import re
import tarfile
import threading
import urllib.request
from collections.abc import Callable
from pathlib import Path

import numpy as np

NAME = "sherpa-onnx-nemo-parakeet_tdt_ctc_110m-en-36000-int8"
URL = f"https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/{NAME}.tar.bz2"
FILES = {
    "model.int8.onnx": "9177a9146cf32ee0cc8152276ef95116f312018d316be37ccf57f7efea81fc1a",
    "tokens.txt": "450e56bd2f036fe5b6aa821865838cc5aa9d8b0106134ce9a9ba0664abe6cd10",
}
FOLDER = Path("~/.cache/seeker-ears").expanduser() / NAME
RATE = 16_000
WINDOW = 10 * RATE
LEAST = 4 * RATE
EVERY_S = 2.0
LATEST_S, EARLIEST_S = 1.0, 4.5
"""The end of a window is heard badly, so a word counts once so much was heard after it. Older ones were told before."""
AGAIN_S = 0.5
"""The next window hears the last word again, a little later or a little differently: that is not a second word."""


def find(folder: Path = FOLDER) -> Path:
    missing = [name for name in FILES if not (folder / name).exists()]
    if missing:
        raise FileNotFoundError(f"{folder} has no {missing[0]}")
    return folder


def download(folder: Path = FOLDER, url: str = URL, files: dict[str, str] = FILES) -> Path:
    """Only the files that are wanted, and only if they are the ones Seeker was tried with."""
    if all((folder / name).exists() for name in files):
        return folder
    with urllib.request.urlopen(url) as answer:
        packed = io.BytesIO(answer.read())
    folder.mkdir(parents=True, exist_ok=True)
    with tarfile.open(fileobj=packed) as archive:
        for member in archive:
            name = Path(member.name).name
            wanted = archive.extractfile(member) if name in files and member.isfile() else None
            if wanted is None:
                continue
            data = wanted.read()
            if hashlib.sha256(data).hexdigest() != files[name]:
                raise ValueError(f"{name} from {url} is not the file that was expected")
            part = folder / f"{name}.part"
            part.write_bytes(data)
            part.replace(folder / name)
    missing = [name for name in files if not (folder / name).exists()]
    if missing:
        raise FileNotFoundError(f"{url} has no {missing[0]}")
    return folder


class Recognizer:
    """The words in ten seconds of sound: when each began, in seconds, and what it was."""

    def __init__(self, folder: Path, threads: int = 1):
        import sherpa_onnx

        self._model = sherpa_onnx.OfflineRecognizer.from_nemo_ctc(
            model=str(folder / "model.int8.onnx"), tokens=str(folder / "tokens.txt"), num_threads=threads
        )

    def __call__(self, sound: np.ndarray) -> list[tuple[float, str]]:
        stream = self._model.create_stream()
        stream.accept_waveform(RATE, sound)
        self._model.decode_stream(stream)
        words: list[tuple[float, str]] = []
        for piece, at in zip(stream.result.tokens, stream.result.timestamps):
            if piece.startswith((" ", "\u2581")) or not words:
                words.append((at, piece.strip(" \u2581")))
            else:
                words[-1] = (words[-1][0], words[-1][1] + piece)
        return [word for word in words if word[1]]


def _same(one: str, other: str) -> bool:
    """Whether they may be one word, heard twice: "serermmon" and "sermon", or "m" and "mindset"."""
    if one.startswith(other) or other.startswith(one):
        return True
    return difflib.SequenceMatcher(None, one, other).ratio() >= 0.6


class Words:
    """Listens on a thread of its own, so that slides never wait for it. When it is late it leaves out a turn.
    `every_s`: how often it listens. `earliest_s`: how old a word may be that is told."""

    def __init__(
        self,
        recognize: Callable[[np.ndarray], list[tuple[float, str]]],
        threaded: bool = True,
        every_s: float = EVERY_S,
        earliest_s: float = EARLIEST_S,
    ):
        self._recognize = recognize
        self._every, self._earliest = round(every_s * RATE), earliest_s
        self._window = np.zeros(0, np.float32)
        self._fresh = 0
        self._last, self._last_word = -1.0, ""
        self._found: list[tuple[float, str]] = []
        self._lock = threading.Lock()
        self._threaded = threaded
        self._busy: threading.Thread | None = None
        self.failed: str | None = None

    def hear(self, end_ms: float, samples: np.ndarray) -> None:
        """New sound, which ends at `end_ms`."""
        self._window = np.concatenate([self._window, samples])[-WINDOW:]
        self._fresh += len(samples)
        if self._fresh < self._every or len(self._window) < LEAST or (self._busy and self._busy.is_alive()):
            return
        self._fresh = 0
        if self._threaded:
            self._busy = threading.Thread(target=self._listen, args=(end_ms / 1000, self._window), daemon=True)
            self._busy.start()
        else:
            self._listen(end_ms / 1000, self._window)

    def _listen(self, end: float, sound: np.ndarray) -> None:
        try:
            heard = self._recognize(sound)
        except Exception as error:  # the songs go on without it
            self.failed = f"{type(error).__name__}: {error}"
            return
        start = end - len(sound) / RATE
        with self._lock:
            for at, word in heard:
                at += start
                if not (at > self._last + 0.05 and end - self._earliest < at <= end - LATEST_S):
                    continue
                plain = re.sub(r"[^a-z']", "", word.lower())
                if at < self._last + AGAIN_S and _same(plain, self._last_word):
                    continue
                self._found.append((1000 * at, word))
                self._last, self._last_word = at, plain

    def take(self) -> list[tuple[float, str]]:
        """What was made out since the last time: when it was said, ms, and the word."""
        with self._lock:
            found, self._found = self._found, []
        return found
