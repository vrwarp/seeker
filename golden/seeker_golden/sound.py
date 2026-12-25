"""What the sound is: the voices without the band, and whether people are singing or talking."""

from __future__ import annotations

import csv
from pathlib import Path

import numpy as np

SPEECH_RATE = 16_000
MUSIC_RATE = 44_100


class Vocals:
    """Takes the voices out of the mix, with an MDX-Net model.

    The model works on spectra of six seconds. They are given to it one at a time: all at once is no quicker and
    takes several gigabytes.
    """

    _FFT, _HOP, _FRAMES = 6144, 1024, 256

    def __init__(self, model: str, threads: int):
        import onnxruntime

        options = onnxruntime.SessionOptions()
        options.intra_op_num_threads = threads
        options.enable_cpu_mem_arena = False
        self._session = onnxruntime.InferenceSession(model, options, providers=["CPUExecutionProvider"])
        self._window = np.hanning(self._FFT + 1)[:-1].astype(np.float32)

    def __call__(self, mix: np.ndarray) -> np.ndarray:
        """Stereo at 44.1 kHz in, shape (n, 2); mono at 16 kHz out."""
        whole = self._HOP * (self._FRAMES - 1)
        # The outer half window of each piece is heard with nothing beside it, so only the middle is kept.
        edge = self._FFT // 2
        keep = whole - 2 * edge
        padded = np.pad(mix.astype(np.float32), ((edge, edge + keep), (0, 0)))
        voices = np.zeros(len(mix) + keep, np.float32)
        for start in range(0, len(mix), keep):
            voices[start : start + keep] = self._piece(padded[start : start + whole])[edge : edge + keep]
        return to_speech_rate(voices[: len(mix)])

    def _piece(self, sound: np.ndarray) -> np.ndarray:
        fft, hop = self._FFT, self._HOP
        around = np.pad(sound, ((fft // 2, fft // 2), (0, 0)), mode="reflect")
        frames = np.lib.stride_tricks.sliding_window_view(around, fft, axis=0)[::hop]  # frames, channels, fft
        spectrum = np.fft.rfft(frames * self._window, axis=2)[:, :, : fft // 2]
        parts = np.stack([spectrum.real, spectrum.imag], axis=2).reshape(self._FRAMES, 4, fft // 2)
        given = parts.transpose(1, 2, 0)[None].astype(np.float32)
        given[:, :, :3] = 0  # as in training: nothing below 20 Hz
        out = self._session.run(None, {"input": given})[0][0].transpose(2, 0, 1)
        both = (out[:, 0::2] + 1j * out[:, 1::2]).mean(axis=1)  # to mono
        waves = np.fft.irfft(np.pad(both, ((0, 0), (0, 1))), n=fft, axis=1) * self._window
        total, weight = np.zeros(len(around)), np.zeros(len(around))
        for i, wave in enumerate(waves):
            total[i * hop : i * hop + fft] += wave
            weight[i * hop : i * hop + fft] += self._window**2
        return (total / np.maximum(weight, 1e-8))[fft // 2 : fft // 2 + len(sound)]


def to_speech_rate(mono: np.ndarray) -> np.ndarray:
    from scipy.signal import resample_poly

    return resample_poly(mono, 160, 441).astype(np.float32)


class Sounds:
    """Music and singing against speech, from a tagger trained on AudioSet."""

    _MUSICAL = {"Music", "Singing", "Choir", "Song", "Vocal music", "Christian music", "Gospel music", "A capella"}
    _SPOKEN = {"Speech", "Male speech, man speaking", "Female speech, woman speaking", "Narration, monologue", "Conversation"}

    def __init__(self, folder: Path, threads: int):
        import sherpa_onnx as so

        labels = folder / "class_labels_indices.csv"
        with labels.open(encoding="utf8") as rows:
            count = sum(1 for _ in csv.reader(rows)) - 1
        self._tagger = so.AudioTagging(
            so.AudioTaggingConfig(
                model=so.AudioTaggingModelConfig(ced=str(folder / "model.int8.onnx"), num_threads=threads),
                labels=str(labels),
                top_k=count,
            )
        )

    def musical(self, mono: np.ndarray) -> float:
        """0 speech, 1 music, for up to ten seconds of 16 kHz sound. Quiet gives 0.5: neither."""
        if len(mono) < SPEECH_RATE or np.sqrt(np.mean(mono**2)) < 1e-4:
            return 0.5
        stream = self._tagger.create_stream()
        stream.accept_waveform(SPEECH_RATE, mono[: 10 * SPEECH_RATE])
        tags = {event.name: event.prob for event in self._tagger.compute(stream)}
        music = max(tags.get(name, 0.0) for name in self._MUSICAL)
        speech = max(tags.get(name, 0.0) for name in self._SPOKEN)
        return float(music / (music + speech + 1e-6))
