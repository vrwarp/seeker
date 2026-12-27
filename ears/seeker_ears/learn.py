"""Songs of past services, for the library: what `seeker-golden ingest` took from their videos."""

import json
import wave
from collections.abc import Callable
from pathlib import Path

import numpy as np

from .afterwards import Keeper, settle
from .chords import RATE, Chords

WINDOW = 10 * RATE


def learn(folder: Path, library: Path, hear: Callable[[np.ndarray], np.ndarray]) -> Path | None:
    """`folder` holds `song.json` and `audio.wav`. None when it is there already, or was not sung."""
    name = f"00000000-{folder.resolve().parent.name[:40]}-{folder.name[:40]}"  # before anything heard since
    if not (folder / "song.json").exists() or (library / f"{name}.npz").exists():
        return None
    song = json.loads((folder / "song.json").read_text())
    with wave.open(str(folder / "audio.wav")) as file:
        if (file.getframerate(), file.getnchannels(), file.getsampwidth()) != (RATE, 1, 2):
            raise ValueError(f"{folder}/audio.wav is not 16 kHz mono with 16 bits")
        sound = np.frombuffer(file.readframes(file.getnframes()), "<i2").astype(np.float32) / 32768
    chords = Chords()
    order = [passage["slide"] for passage in song["sung"] if passage["slide"] is not None]
    keeper = Keeper(library, {slide["index"]: slide["text"] for slide in song["slides"]}, order, chords)
    for end in range(RATE, len(sound) + 1, RATE):
        window = np.zeros(WINDOW, np.float32)
        lately = sound[max(0, end - WINDOW) : end]
        window[WINDOW - len(lately) :] = lately
        t = 1000 * end // RATE
        chords.hear(t, sound[end - RATE : end])
        keeper.hear(t, hear(window))
    return settle(keeper.save(name)) if len(sound) else None
