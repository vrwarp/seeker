"""A half-minute service for the tests: a real video, made with ffmpeg, and stand-ins for the models that hear.

Its sound is a code the stand-ins can read: every slide is sung as a tone of its own, and talk is noise. So what
they answer depends on the sound they were really given, from the right place in the video, and the reading of the
words on screen is not a stand-in at all: its models come with the package.
"""

import os

import numpy as np

from seeker_golden import selftest
from seeker_golden.align import FRAME_MS, Heard
from seeker_golden.lowerthird import TextReader
from seeker_golden.selftest import Sung, TrueSong
from seeker_golden.sound import SPEECH_RATE, cuts, to_speech_rate

SLIDES = selftest.GRACE[:3]
#: Hertz: what is sung.
TONES = {400: SLIDES[0], 600: SLIDES[1], 800: SLIDES[2], 1000: selftest.NOT_ON_A_SLIDE}
#: (slide, seconds from, seconds to) and (seconds, slide), both from the start of the video.
SUNG = [(0, 15.0, 18.0), (1, 18.5, 21.5), (None, 22.5, 26.5), (2, 27.0, 30.0)]
OPERATOR = [(14.5, 0), (20.0, 1), (26.5, 2), (31.0, None)]
LENGTH_S = 33

IDS = {"<pad>": 0, "<s>": 1, "</s>": 2, "<unk>": 3, " ": 4, **{c: i + 5 for i, c in enumerate("abcdefghijklmnopqrstuvwxyz'")}}


def film(path):
    rate = selftest.RATE
    audio = np.zeros(LENGTH_S * rate, np.float32)
    talk = slice(rate // 2, int(7.5 * rate))
    audio[talk] = np.random.default_rng(1).normal(0, 0.1, talk.stop - talk.start)
    for slide, start, end in SUNG:
        words = selftest.NOT_ON_A_SLIDE if slide is None else SLIDES[slide]
        hertz = next(h for h, text in TONES.items() if text == words)
        at = np.arange(int(start * rate), int(end * rate))
        audio[at] = 0.5 * np.sin(2 * np.pi * hertz * at / rate)
    shown = [(1.0 + 2 * i, text, 0.0) for i, text in enumerate(selftest.TALK)] + [(7.0, "", 0.0)]
    shown += [(t, "" if s is None else SLIDES[s], 0.0) for t, s in OPERATOR]
    selftest._film(path, audio, shown)
    return path


def truth():
    """In the form `selftest.compare` takes. Only first words have a known time."""
    sung = [Sung(s, [((selftest.NOT_ON_A_SLIDE if s is None else SLIDES[s]).split()[0], a, a + 0.1)]) for s, a, _ in SUNG]
    return [TrueSong(SLIDES, sung, [(t, s, 0.0) for t, s in OPERATOR])]


def tones(mono):
    """The tone in every 20 ms of 16 kHz sound; 0 where there is none, or noise."""
    hop = SPEECH_RATE * FRAME_MS // 1000
    pieces = mono[: len(mono) // hop * hop].reshape(-1, hop)
    power = np.abs(np.fft.rfft(pieces * np.hanning(hop), axis=1)) ** 2
    hertz = np.round(power.argmax(axis=1) * SPEECH_RATE / hop / 200).astype(int) * 200
    pure = power.max(axis=1) > 0.3 * power.sum(axis=1)
    loud = np.sqrt((pieces**2).mean(axis=1)) > 0.05
    return np.where(pure & loud, hertz, 0)


class Letters:
    ids = IDS

    def __call__(self, mono):
        heard = tones(mono)
        symbols = np.zeros(len(heard), int)
        edges = [0, *(np.flatnonzero(np.diff(heard)) + 1), len(heard)]
        for a, b in zip(edges[:-1], edges[1:]):
            # The odd frame on the edge of a tone may sound like another.
            if b - a < 25 or heard[a] not in TONES:
                continue
            text = " ".join(TONES[heard[a]].lower().split())
            for i, letter in enumerate(text):
                symbols[a + i * (b - a) // len(text)] = IDS[letter]
        rows = np.full((len(heard), len(IDS)), np.log(0.02 / len(IDS)))
        rows[np.arange(len(heard)), symbols] = np.log(0.98)
        return rows


class Words:
    def __call__(self, mono):
        out = []
        for start, end in cuts(mono):
            heard = tones(mono[start * SPEECH_RATE // 1000 : end * SPEECH_RATE // 1000])
            runs = np.split(heard, np.flatnonzero(np.diff(heard)) + 1)
            out.append(Heard(start, end, " ".join(TONES[r[0]] for r in runs if len(r) >= 25 and r[0] in TONES)))
        return out


class Sounds:
    def musical(self, mono):
        heard = tones(mono)
        return float((heard > 0).mean() > 0.2) if np.abs(mono).max(initial=0) > 1e-3 else 0.5


class Tools:
    """In place of `extract.Tools`."""

    separator = "stand-in"

    def __init__(self):
        self.text = TextReader(os.cpu_count() or 4)
        self.letters = Letters()
        self.words = Words()
        self.sounds = Sounds()
        self.separated = 0

    def vocals(self, mix):
        assert mix.shape[1] == 2
        self.separated += 1
        return to_speech_rate(mix.mean(axis=1))
