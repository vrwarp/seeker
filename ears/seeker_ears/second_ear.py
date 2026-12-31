"""A better model for spoken words, for the few minutes in which one sentence decides: from the announcements to the
sermon. The quick one of `words.py` always listens and garbles much; this one is slower and hears more. It runs on this
computer, and no sound leaves it.

`Qwen/Qwen3-ASR-0.6B-hf` (Apache 2.0, 1.6 GB).
"""

from collections.abc import Callable
from pathlib import Path

import numpy as np

MODEL = "Qwen/Qwen3-ASR-0.6B-hf"
REVISION = "7f1569a48a89f3e3f4dc3a5c9d28bddd903bc76c"
FILES = [
    "chat_template.jinja",
    "config.json",
    "generation_config.json",
    "model.safetensors",
    "processor_config.json",
    "tokenizer.json",
    "tokenizer_config.json",
]
FOLDER = Path("~/.cache/seeker-ears").expanduser() / MODEL.split("/")[1]
RATE = 16_000
SHORTEST, LONGEST = 5 * RATE, 10 * RATE
"""A piece ends at the quietest spot between these, so that no word is cut in two."""
QUIET = 3 * RATE // 10
"""How long that spot is."""
SILENT = 1e-3
"""Nobody speaks when it is quieter on average: the model makes words up when it is given nothing."""


def find(folder: Path = FOLDER) -> Path:
    missing = [name for name in FILES if not (folder / name).exists()]
    if missing:
        raise FileNotFoundError(f"{folder} has no {missing[0]}")
    return folder


def download(folder: Path = FOLDER) -> Path:
    from huggingface_hub import snapshot_download

    snapshot_download(MODEL, revision=REVISION, allow_patterns=FILES, local_dir=folder)
    return find(folder)


class Transcriber:
    """The words in up to ten seconds of sound."""

    def __init__(self, folder: Path):
        import torch
        from transformers import AutoModelForMultimodalLM, AutoProcessor

        self._torch = torch
        device = "mps" if torch.backends.mps.is_available() else "cuda" if torch.cuda.is_available() else "cpu"
        kind = torch.float32 if device == "cpu" else torch.bfloat16
        self._processor = AutoProcessor.from_pretrained(folder, local_files_only=True)
        model = AutoModelForMultimodalLM.from_pretrained(folder, local_files_only=True, dtype=kind)
        self._model = model.to(device).eval()
        self(np.zeros(LONGEST, np.float32))  # the first time is slow

    def __call__(self, sound: np.ndarray) -> str:
        given = self._processor.apply_transcription_request(audio=[sound], language=["English"])
        given = given.to(self._model.device, self._model.dtype)
        with self._torch.inference_mode():
            made = self._model.generate(**given, max_new_tokens=96, do_sample=False)
        said = self._processor.decode(made[:, given["input_ids"].shape[1] :], return_format="transcription_only")
        return said[0].strip()


class SecondEar:
    """Give it every second of sound while it is wanted. It listens in the caller's thread, a third of a second or
    so for each piece: it shares the graphics chip with the letters, and two threads must not use that at once."""

    def __init__(self, transcribe: Callable[[np.ndarray], str]):
        self._transcribe = transcribe
        self._sound = np.zeros(0, np.float32)
        self._end: float | None = None

    def rest(self) -> None:
        self._sound, self._end = self._sound[:0], None

    def hear(self, end_ms: float, samples: np.ndarray) -> list[tuple[float, str]]:
        """New sound, which ends at `end_ms`. The words of a piece that is complete with it, and when each was said, ms.
        The model does not say when: they are spread evenly over the piece."""
        if self._end is not None and abs(end_ms - 1000 * len(samples) / RATE - self._end) > 50:
            self.rest()  # there is a hole: what was before it is no part of the same sentence
        self._sound, self._end = np.concatenate([self._sound, samples]), end_ms
        if len(self._sound) < LONGEST:
            return []
        length = cut(self._sound[:LONGEST])
        began = end_ms - 1000 * len(self._sound) / RATE
        piece, self._sound = self._sound[:length], self._sound[length:]
        if np.sqrt(np.mean(piece**2)) < SILENT:
            return []
        words = self._transcribe(piece).split()
        return [(began + 1000 * length / RATE * (n + 1) / len(words), word) for n, word in enumerate(words)]


def cut(sound: np.ndarray) -> int:
    """Where the piece at the beginning of `sound` ends."""
    power = np.convolve(sound[SHORTEST:LONGEST] ** 2, np.ones(QUIET), "valid")[:: RATE // 20]
    return SHORTEST + int(power.argmin()) * (RATE // 20) + QUIET // 2
