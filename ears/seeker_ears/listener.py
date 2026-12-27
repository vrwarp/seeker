"""The model that hears letters in singing, over a full band. It runs on this computer; no sound leaves it.

`mrfakename/w2v-bert-2.0-music-lyrics-ctc` (MIT licence, 2.3 GB).
"""

import json
from pathlib import Path

import numpy as np

from .letters import SYMBOLS

MODEL = "mrfakename/w2v-bert-2.0-music-lyrics-ctc"
REVISION = "1be91455793f86de803ac0707303a0998e423ce1"
FILES = ["config.json", "model.safetensors", "preprocessor_config.json", "vocab.json"]
FOLDER = Path("~/.cache/seeker-ears").expanduser() / MODEL.split("/")[1]
RATE = 16_000
WINDOW_MS = 10_000
"""How much sound the model is given each time."""
KEEP_ROWS = 200


def find(folder: str | None = None) -> Path:
    where = Path(folder).expanduser() if folder else FOLDER
    missing = [name for name in FILES if not (where / name).exists()]
    if missing:
        raise FileNotFoundError(f"{where} has no {missing[0]}")
    return where


def download(folder: str | None = None) -> Path:
    from huggingface_hub import snapshot_download

    where = Path(folder).expanduser() if folder else FOLDER
    snapshot_download(MODEL, revision=REVISION, allow_patterns=FILES, local_dir=where)
    return find(folder)


class Listener:
    def __init__(self, folder: Path):
        import torch
        from transformers import AutoFeatureExtractor, Wav2Vec2BertForCTC

        self._torch = torch
        self.device = "mps" if torch.backends.mps.is_available() else "cuda" if torch.cuda.is_available() else "cpu"
        self._type = torch.float32 if self.device == "cpu" else torch.float16
        self._model = Wav2Vec2BertForCTC.from_pretrained(folder, dtype=self._type).eval().to(self.device)
        self._features = AutoFeatureExtractor.from_pretrained(folder)
        vocabulary = json.loads((folder / "vocab.json").read_text())
        names = {"": "<blank>", " ": "|"}
        self._columns = np.array([-1 if s is None else vocabulary.get(names.get(s, s), -1) for s in SYMBOLS])
        self.hear(np.zeros(WINDOW_MS * RATE // 1000, np.float32))  # the first time is slow

    def hear(self, sound: np.ndarray) -> np.ndarray:
        """Letter scores of the last four seconds of `sound`, one row for every 20 ms."""
        torch = self._torch
        given = self._features(sound, sampling_rate=RATE, return_tensors="pt")
        given = {
            k: v.to(self.device, self._type) if v.is_floating_point() else v.to(self.device) for k, v in given.items()
        }
        with torch.inference_mode():
            scores = torch.log_softmax(self._model(**given).logits.float(), -1)[0].cpu().numpy()
        return np.where(self._columns >= 0, scores[:, self._columns], -20.0)[-KEEP_ROWS:]
