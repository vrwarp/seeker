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
_HUB = "https://huggingface.co/"
_SOUNDS = "sherpa-onnx-ced-tiny-audio-tagging-2024-04-19"
_VOICE = "vits-piper-en_US-amy-low"

#: name: (path under the release page, sha256, the folder or file it leaves)
MODELS = {
    # Takes the voices out of the mix, where there is no Apple graphics chip. Less well than "voices" below.
    "vocals": (
        "source-separation-models/UVR-MDX-NET-Voc_FT.onnx",
        "e411182ce2c53541fefdcc99a8f46f2fe03978eb22038b9497c1d9d95a00fad4",
        "UVR-MDX-NET-Voc_FT.onnx",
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

#: name: (the folder it leaves, the page its files are under, at one fixed revision, [(file, sha256)])
FOLDERS = {
    # Takes the voices out of the mix (Mel-Band RoFormer by Kimberley Jensen, MIT).
    "voices": (
        "melbandroformer",
        _HUB + "KimberleyJSN/melbandroformer/resolve/ac9b0614ab3cd7f77219e18ba494dfd93956c348/",
        [("MelBandRoformer.ckpt", "87201f4d31afb5bc79993230fc49446918425574db48c01c405e44f365c7559e")],
    ),
    # Writes down the words sung (Qwen3-ASR 1.7B, Apache 2.0).
    "words": (
        "qwen3-asr-1.7b",
        _HUB + "Qwen/Qwen3-ASR-1.7B-hf/resolve/bcd2b5b7f32b480ab5790554cfa8347f246a14f3/",
        [
            ("chat_template.jinja", "f50e6b694fbf4a683206e37869990d68333fe95d285730f084c838a34b0d98c2"),
            ("config.json", "117ac8e63e2af7cae3665e5a632d6eb03f5f384915519ceb6403c15ec6533f63"),
            ("generation_config.json", "9939fc9388b79bd70757f938b87381e817173d6a6158f5af6506c0b73e775c3c"),
            ("model.safetensors", "2db53c7d81bd9b8cbc6a074e89be2c968a0d373fb4ee68bb1b1e14f7042dfee1"),
            ("processor_config.json", "bc0b230081b44e629dd5b9045b78495615c1831b4b9f4cffe97bd37e82a6156a"),
            ("tokenizer.json", "fe1fad59be22a41ee293363fcf95fdedbc7c93f3b49270b1d2e18bd1399a7a05"),
            ("tokenizer_config.json", "945e980986de2ca7768f3326bfdbb4fbea3406f972b8ae0be233089f2b253c11"),
        ],
    ),
    # Hears English letters every 20 ms (wav2vec 2.0 large, LV-60 and self-training, Apache 2.0).
    "letters": (
        "wav2vec2-large-960h-lv60-self",
        _HUB + "facebook/wav2vec2-large-960h-lv60-self/resolve/54074b1c16f4de6a5ad59affb4caa8f2ea03a119/",
        [
            ("config.json", "bcb82b508db66c6772b34a978bcc6a411f9ea99c33cd9dee337119b5f6ddb797"),
            ("pytorch_model.bin", "00b604cf4d28e86559e8adaeb3a186daa89dc37f5ab216771a0a15a26db0de9f"),
            ("vocab.json", "19727f8944fe6459fc3f240ae2c198395b740f6a029bd23e06656266b83bcf64"),
        ],
    ),
}


def cache_dir() -> Path:
    return Path(os.environ.get("SEEKER_GOLDEN_MODELS") or Path.home() / ".cache" / "seeker-golden")


def model(name: str) -> Path:
    """The model's file or folder, downloaded if it is not here yet."""
    home = cache_dir()
    if name in FOLDERS:
        leaves, page, files = FOLDERS[name]
        target = home / leaves
        if target.exists():
            return target
        home.mkdir(parents=True, exist_ok=True)
        print(f"Fetching the {name} model ({leaves})", flush=True)
        with tempfile.TemporaryDirectory(dir=home) as scratch:
            whole = Path(scratch) / leaves
            whole.mkdir()
            for file, checksum in files:
                _fetch(name, page + file, checksum, whole / file)
            whole.rename(target)
        return target

    path, checksum, leaves = MODELS[name]
    target = home / leaves
    if target.exists():
        return target
    home.mkdir(parents=True, exist_ok=True)
    print(f"Fetching the {name} model ({path.rsplit('/', 1)[-1]})", flush=True)
    with tempfile.TemporaryDirectory(dir=home) as scratch:
        archive = Path(scratch) / "download"
        _fetch(name, _BASE + path, checksum, archive)
        if path.endswith(".onnx"):
            archive.rename(target)
        else:
            unpacked = Path(scratch) / "unpacked"
            with tarfile.open(archive) as tar:
                tar.extractall(unpacked, filter="data")
            shutil.move(str(unpacked / leaves), target)
    return target


def _fetch(name: str, url: str, checksum: str, to: Path) -> None:
    digest = hashlib.sha256()
    with urllib.request.urlopen(url, timeout=60) as response, to.open("wb") as out:
        while chunk := response.read(1 << 20):
            digest.update(chunk)
            out.write(chunk)
    if digest.hexdigest() != checksum:
        raise RuntimeError(f"The {name} model is not the file expected: checksum {digest.hexdigest()}")
