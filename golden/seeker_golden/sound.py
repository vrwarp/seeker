"""What the sound is: the voices without the band, and whether people are singing or talking."""

from __future__ import annotations

import csv
import platform
import sys
from pathlib import Path

import numpy as np

SPEECH_RATE = 16_000
MUSIC_RATE = 44_100


class RoformerVocals:
    """Takes the voices out of the mix, with a Mel-Band RoFormer, on an Apple graphics chip.

    In full precision: half is a third quicker, but answers silence with "not a number".
    """

    _WHOLE = 8 * MUSIC_RATE
    #: Heard twice, at the end of one piece and the start of the next, which fade into one another.
    _SHARED = MUSIC_RATE // 2
    _SHAPE = {
        "dim": 384, "depth": 6, "stereo": True, "num_stems": 1, "time_transformer_depth": 1, "freq_transformer_depth": 1,
        "num_bands": 60, "dim_head": 64, "heads": 8, "attn_dropout": 0, "ff_dropout": 0, "flash_attn": True,
        "dim_freqs_in": 1025, "sample_rate": MUSIC_RATE, "stft_n_fft": 2048, "stft_hop_length": 441,
        "stft_win_length": 2048, "stft_normalized": False, "mask_estimator_depth": 2,
    }  # fmt: skip

    def __init__(self, checkpoint: Path):
        import mlx.core as mx
        from mlx_audio_separator.separator.models.roformer.loader import load_roformer_model

        net, _ = load_roformer_model(str(checkpoint), {"model": dict(self._SHAPE)})
        self._run = lambda piece: np.array(net(mx.array(piece[None])))[0]

    @staticmethod
    def here() -> bool:
        """Whether this computer can run it."""
        return sys.platform == "darwin" and platform.machine() == "arm64"

    def __call__(self, mix: np.ndarray) -> np.ndarray:
        """Stereo at 44.1 kHz in, shape (n, 2); mono at 16 kHz out."""
        step = self._WHOLE - self._SHARED
        voices = np.zeros(len(mix) + self._WHOLE, np.float32)
        rise = np.linspace(0, 1, self._SHARED, dtype=np.float32)
        for start in range(0, len(mix), step):
            piece = mix[start : start + self._WHOLE].astype(np.float32)
            piece = np.pad(piece, ((0, self._WHOLE - len(piece)), (0, 0)))
            out = self._run(piece.T).mean(axis=0)
            if not np.isfinite(out).all():
                raise RuntimeError("The voices could not be taken out of the mix: the model gave no sound back.")
            if start:
                out = np.concatenate([out[: self._SHARED] * rise, out[self._SHARED :]])
            if start + step < len(mix):
                out = np.concatenate([out[: -self._SHARED], out[-self._SHARED :] * rise[::-1]])
            voices[start : start + self._WHOLE] += out
        return to_speech_rate(voices[: len(mix)])


class MdxVocals:
    """Takes the voices out of the mix, with an MDX-Net model, on any processor.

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


def cuts(sound: np.ndarray, longest_ms: int = 28_000) -> list[tuple[int, int]]:
    """Where to cut 16 kHz sound into pieces, in ms: at the quietest moment in the second half of each."""
    step_ms = 50
    size = SPEECH_RATE * step_ms // 1000
    total = len(sound) * 1000 // SPEECH_RATE
    if not total:
        return []
    count = len(sound) // size
    loud = np.sqrt((sound[: count * size].reshape(count, size) ** 2).mean(axis=1))
    loud = np.convolve(loud, np.ones(5) / 5, "same")  # a quarter of a second, so not between two letters
    edges = [0]
    while total - edges[-1] > longest_ms:
        first = (edges[-1] + longest_ms // 2) // step_ms
        last = (edges[-1] + longest_ms) // step_ms
        edges.append((first + int(loud[first:last].argmin())) * step_ms)
    return list(zip(edges, [*edges[1:], total]))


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
