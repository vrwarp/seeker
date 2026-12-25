"""A stand-in singer and band, for checking the pipeline where the truth is known.

A text-to-speech voice says each word; WORLD then moves it onto a melody and stretches it to the length of its
note, and a generated band plays over it. It is not a person singing: it is good for finding mistakes in the
pipeline and useless for saying how well real singing is timed. For that, mark a few real songs by hand
(`seeker golden mark`).
"""

from __future__ import annotations

import json
import subprocess
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

RATE = 44_100
_SCALE = (0, 2, 4, 5, 7, 9, 11)
_CHORDS = ((0, 4, 7), (5, 9, 12), (7, 11, 14), (9, 12, 16))


@dataclass
class Sung:
    """One word as it was sung: seconds from the start of the audio."""

    word: str
    start: float
    end: float


@dataclass
class Performance:
    audio: np.ndarray
    #: One list of words per passage given.
    passages: list[list[Sung]] = field(default_factory=list)


class Singer:
    def __init__(self, voice_dir: str, threads: int = 2):
        import onnxruntime

        model = next(Path(voice_dir).glob("*.onnx"))
        settings = json.loads(model.with_name(model.name + ".json").read_text(encoding="utf8"))
        self._ids: dict[str, list[int]] = settings["phoneme_id_map"]
        self._rate: int = settings["audio"]["sample_rate"]
        options = onnxruntime.SessionOptions()
        options.intra_op_num_threads = threads
        self._voice = onnxruntime.InferenceSession(str(model), options, providers=["CPUExecutionProvider"])
        self._said: dict[str, tuple[np.ndarray, int]] = {}

    def say(self, text: str) -> tuple[np.ndarray, int]:
        """The words spoken, with the silence at both ends cut off. Needs `espeak-ng` for the pronunciation."""
        if text not in self._said:
            ipa = subprocess.run(["espeak-ng", "--ipa", "-q", "-v", "en-us", "--", text], check=True, capture_output=True, text=True).stdout
            ids = list(self._ids["^"]) + list(self._ids["_"])
            for symbol in " ".join(ipa.split()):
                if symbol in self._ids:
                    ids += self._ids[symbol] + self._ids["_"]
            ids += self._ids["$"]
            samples = (
                self._voice.run(
                    None,
                    {
                        "input": np.array([ids], dtype=np.int64),
                        "input_lengths": np.array([len(ids)], dtype=np.int64),
                        # No randomness: the same words always sound the same.
                        "scales": np.array([0.0, 1.0, 0.0], dtype=np.float32),
                    },
                )[0]
                .reshape(-1)
                .astype(np.float64)
            )
            loud = np.flatnonzero(np.abs(samples) > 0.02 * np.max(np.abs(samples)))
            self._said[text] = (samples[loud[0] : loud[-1] + 1], self._rate)
        return self._said[text]

    def _note(self, word: str, seconds: float, hertz: float, rng: np.random.Generator) -> np.ndarray:
        import pyworld
        from scipy.signal import resample_poly

        said, rate = self.say(word)
        f0, times = pyworld.harvest(said, rate)
        envelope = pyworld.cheaptrick(said, f0, times, rate)
        noise = pyworld.d4c(said, f0, times, rate)
        frames = max(8, round(seconds / 0.005))
        at = np.linspace(0, len(f0) - 1, frames).round().astype(int)
        voiced = f0[at] > 0
        t = np.arange(frames) * 0.005
        melody = hertz * 2 ** (0.35 * np.sin(2 * np.pi * 5.5 * t + rng.uniform(0, 6)) / 12)
        out = pyworld.synthesize(np.where(voiced, melody, 0.0), envelope[at], noise[at], rate)
        out = out / (np.max(np.abs(out)) + 1e-9)
        return resample_poly(out, RATE, rate)

    def perform(
        self,
        passages: list[tuple[str, float]],
        *,
        seed: int = 0,
        bpm: float = 76.0,
        band: float = 0.5,
        tail: float = 3.0,
    ) -> Performance:
        """Sing each (words, seconds of instrumental before them). `band` is the band's level beside the voice."""
        rng = np.random.default_rng(seed)
        beat = 60.0 / bpm
        root = 57 + int(rng.integers(0, 5)) - 12
        voice: list[tuple[float, np.ndarray]] = []
        result = Performance(audio=np.zeros(0))
        now = 0.0
        for text, before in passages:
            now += before
            words: list[Sung] = []
            for line in text.split("\n"):
                line_words = line.split()
                for i, word in enumerate(line_words):
                    syllables = max(1, sum(1 for a, b in zip(" " + word.lower(), word.lower()) if b in "aeiouy" and a not in "aeiouy"))
                    beats = 0.5 * syllables + (1.0 if i == len(line_words) - 1 else float(rng.choice([0, 0, 0.5])))
                    midi = root + 12 + _SCALE[int(rng.integers(0, 7))]
                    length = beats * beat
                    note = self._note(word, length * 0.94, 440 * 2 ** ((midi - 69) / 12), rng)
                    voice.append((now, note))
                    words.append(Sung(word, now, now + length * 0.94))
                    now += length
                now += 0.5 * beat
            result.passages.append(words)
        total = int((now + tail) * RATE)
        mix = np.zeros(total)
        for start, note in voice:
            a = int(start * RATE)
            b = min(total, a + len(note))
            mix[a:b] += note[: b - a]
        result.audio = (0.35 * mix + 0.35 * band * _band(total, beat, root, rng)).astype(np.float32)
        return result


def _band(total: int, beat: float, root: int, rng: np.random.Generator) -> np.ndarray:
    """A pad, a bass and drums. Peaks at about 1."""
    t = np.arange(total) / RATE
    out = np.zeros(total)
    bar = int(4 * beat * RATE)
    for n, start in enumerate(range(0, total, bar)):
        part = t[start : start + bar]
        fade = np.minimum(1, np.minimum(part - part[0], part[-1] - part + 1e-3) / 0.05)
        for tone in _CHORDS[n % 4]:
            f = 440 * 2 ** ((root + tone - 69) / 12)
            for harmonic, level in ((1, 0.5), (2, 0.3), (3, 0.2), (4, 0.12), (6, 0.06)):
                out[start : start + bar] += 0.3 * level * fade * np.sin(2 * np.pi * f * harmonic * part)
        low = 440 * 2 ** ((root - 12 + _CHORDS[n % 4][0] - 69) / 12)
        out[start : start + bar] += 0.4 * fade * np.sin(2 * np.pi * low * part)
    kick = np.sin(2 * np.pi * 55 * np.arange(int(0.18 * RATE)) / RATE) * np.exp(-np.arange(int(0.18 * RATE)) / 2500)
    snare = rng.normal(0, 0.5, int(0.15 * RATE)) * np.exp(-np.arange(int(0.15 * RATE)) / 1800)
    hat = rng.normal(0, 0.2, int(0.05 * RATE)) * np.exp(-np.arange(int(0.05 * RATE)) / 500)
    for n in range(int(total / RATE / (beat / 2))):
        at = int(n * beat / 2 * RATE)
        for drum, when in ((kick, n % 4 == 0), (snare, n % 4 == 2), (hat, True)):
            if when and at + len(drum) < total:
                out[at : at + len(drum)] += drum
    return out / (np.max(np.abs(out)) + 1e-9)
