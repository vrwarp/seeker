"""The two models that listen to the singing: one writes down the words, the other says when each letter was.

Both run on an Apple graphics chip where there is one, and on the processor otherwise. They only know the languages
they were trained on: the words model some thirty, the letters model English alone.
"""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np

from .align import FRAME_MS, Heard
from .sound import SPEECH_RATE, cuts

#: Quieter than this, on average, nobody is singing. The words model makes words up when it is given nothing.
_SILENT = 1e-3


def _device(threads: int) -> str:
    import torch

    torch.set_num_threads(threads)
    return "mps" if torch.backends.mps.is_available() else "cpu"


class Words:
    """Qwen3-ASR: 16 kHz sound to the words sung, a piece of up to half a minute at a time.

    It is not given the lyrics as a hint: it then writes them down where nobody sang them.
    """

    _AT_ONCE = 4

    def __init__(self, folder: Path, threads: int):
        import torch
        from transformers import AutoModelForMultimodalLM, AutoProcessor

        device = _device(threads)
        self._torch = torch
        self._processor = AutoProcessor.from_pretrained(folder, local_files_only=True)
        kind = torch.bfloat16 if device == "mps" else torch.float32
        self._net = AutoModelForMultimodalLM.from_pretrained(folder, local_files_only=True, dtype=kind).to(device).eval()

    def __call__(self, sound: np.ndarray) -> list[Heard]:
        pieces = []
        for start, end in cuts(sound):
            piece = sound[start * SPEECH_RATE // 1000 : end * SPEECH_RATE // 1000]
            if len(piece) >= SPEECH_RATE // 2 and np.sqrt(np.mean(piece**2)) > _SILENT:
                pieces.append((start, end, piece))
        heard = []
        for i in range(0, len(pieces), self._AT_ONCE):
            some = pieces[i : i + self._AT_ONCE]
            given = self._processor.apply_transcription_request(audio=[p for _, _, p in some], language=["English"] * len(some))
            given = given.to(self._net.device, self._net.dtype)
            with self._torch.inference_mode():
                made = self._net.generate(**given, max_new_tokens=256, do_sample=False)
            texts = self._processor.decode(made[:, given["input_ids"].shape[1] :], return_format="transcription_only")
            heard += [Heard(start, end, text.strip()) for (start, end, _), text in zip(some, texts)]
        return heard


class Letters:
    """wav2vec2: 16 kHz sound to log probabilities of the letters, one row every 20 ms."""

    _CONTEXT_S = 2
    _WINDOW_S = 24

    def __init__(self, folder: Path, threads: int):
        import torch
        from transformers import Wav2Vec2ForCTC

        self._torch = torch
        self._net = Wav2Vec2ForCTC.from_pretrained(folder, local_files_only=True).to(_device(threads)).eval()
        symbols = json.loads((folder / "vocab.json").read_text(encoding="utf8"))
        self.ids = {" " if symbol == "|" else symbol.lower(): number for symbol, number in symbols.items()}

    def _run(self, piece: np.ndarray) -> np.ndarray:
        with self._torch.inference_mode():
            given = self._torch.from_numpy(piece[None]).to(self._net.device)
            return self._net(given).logits[0].float().cpu().numpy()

    def __call__(self, sound: np.ndarray) -> np.ndarray:
        hop = SPEECH_RATE * FRAME_MS // 1000
        frames = len(sound) // hop
        rows: list[np.ndarray] = []
        done = 0
        while done < frames:
            take = min(self._WINDOW_S * 1000 // FRAME_MS, frames - done)
            first = max(0, done - self._CONTEXT_S * 1000 // FRAME_MS)
            last = min(frames, done + take + self._CONTEXT_S * 1000 // FRAME_MS)
            piece = sound[first * hop : last * hop].astype(np.float32)
            piece = (piece - piece.mean()) / (piece.std() + 1e-5)
            if len(piece) < SPEECH_RATE // 2:
                piece = np.pad(piece, (0, SPEECH_RATE // 2 - len(piece)))
            logits = self._run(piece)
            logits = logits - np.logaddexp.reduce(logits, axis=1, keepdims=True)
            part = logits[done - first : done - first + take]
            if len(part) < take:  # the model gives a frame or so less than the sound holds
                part = np.concatenate([part, np.repeat(logits[-1:], take - len(part), axis=0)])
            rows.append(part)
            done += take
        return np.concatenate(rows) if rows else np.zeros((0, len(self.ids)), np.float32)
