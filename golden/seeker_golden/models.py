"""The models, fetched once from their published release files and checked against a known checksum."""

from __future__ import annotations

import hashlib
import os
import shutil
import tarfile
import tempfile
import urllib.request
from pathlib import Path

_BASE = "https://github.com/k2-fsa/sherpa-onnx/releases/download/"
_LETTERS = "sherpa-onnx-omnilingual-asr-1600-languages-300M-ctc-int8-2025-11-12"
_SOUNDS = "sherpa-onnx-ced-tiny-audio-tagging-2024-04-19"
_VOICE = "vits-piper-en_US-amy-low"

#: name: (path under the release page, sha256, the folder or file it leaves)
MODELS = {
    # Takes the voices out of the mix.
    "vocals": (
        "source-separation-models/UVR-MDX-NET-Voc_FT.onnx",
        "e411182ce2c53541fefdcc99a8f46f2fe03978eb22038b9497c1d9d95a00fad4",
        "UVR-MDX-NET-Voc_FT.onnx",
    ),
    # Hears letters, in 1600 languages, every 20 ms (Meta Omnilingual ASR, 300M, CTC).
    "letters": (
        f"asr-models/{_LETTERS}.tar.bz2",
        "cdcd0559c7c73efed54209a926e321afc914d046c5fdbf3665f00dc78180e5ed",
        _LETTERS,
    ),
    # Tells music and singing from speech.
    "sounds": (
        f"audio-tagging-models/{_SOUNDS}.tar.bz2",
        "84baf315b57d61aa69480c4fee878dab54cbc7be3e877db334e65d8b087e23c3",
        _SOUNDS,
    ),
    # Only for `seeker-golden selftest`: the voice of the stand-in singer.
    "voice": (
        f"tts-models/{_VOICE}.tar.bz2",
        "c70f5284a09a7fd4ed203b39b2ff51cac1432b422b852eb647b481dade3cf639",
        _VOICE,
    ),
}


def cache_dir() -> Path:
    return Path(os.environ.get("SEEKER_GOLDEN_MODELS") or Path.home() / ".cache" / "seeker-golden")


def model(name: str) -> Path:
    """The model's file or folder, downloaded if it is not here yet."""
    path, checksum, leaves = MODELS[name]
    home = cache_dir()
    target = home / leaves
    if target.exists():
        return target
    home.mkdir(parents=True, exist_ok=True)
    print(f"Fetching the {name} model ({path.rsplit('/', 1)[-1]})", flush=True)
    with tempfile.TemporaryDirectory(dir=home) as scratch:
        archive = Path(scratch) / "download"
        digest = hashlib.sha256()
        with urllib.request.urlopen(_BASE + path, timeout=60) as response, archive.open("wb") as out:
            while chunk := response.read(1 << 20):
                digest.update(chunk)
                out.write(chunk)
        if digest.hexdigest() != checksum:
            raise RuntimeError(f"The {name} model is not the file expected: checksum {digest.hexdigest()}")
        if path.endswith(".onnx"):
            archive.rename(target)
        else:
            unpacked = Path(scratch) / "unpacked"
            with tarfile.open(archive) as tar:
                tar.extractall(unpacked, filter="data")
            shutil.move(str(unpacked / leaves), target)
    return target
