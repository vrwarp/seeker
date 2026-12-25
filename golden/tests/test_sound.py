from types import SimpleNamespace

import numpy as np
import pytest

from seeker_golden.sound import MUSIC_RATE, SPEECH_RATE, Sounds, Vocals, to_speech_rate


def vocals(answer):
    """The separator with its model replaced by a function from spectra to spectra."""
    made = Vocals.__new__(Vocals)
    made._window = np.hanning(Vocals._FFT + 1)[:-1].astype(np.float32)
    made._session = SimpleNamespace(run=lambda _, given: [answer(given["input"])])
    return made


@pytest.mark.parametrize("seconds", [0.5, 5.8, 13])
def test_a_model_that_changes_nothing_gives_the_sound_back(seconds):
    # Pieces are cut and joined on the way: a seam would show as a difference.
    t = np.arange(int(seconds * MUSIC_RATE)) / MUSIC_RATE
    left, right = np.sin(2 * np.pi * 440 * t), 0.5 * np.sin(2 * np.pi * 1000 * t)
    got = vocals(lambda x: x)(np.stack([left, right], axis=1))
    want = to_speech_rate(((left + right) / 2).astype(np.float32))
    assert len(got) == len(want) == pytest.approx(seconds * SPEECH_RATE, abs=1)
    assert np.abs(got - want)[200:-200].max() < 0.01


def test_the_model_is_given_one_piece_at_a_time_in_its_own_shape():
    shapes = []
    silent = vocals(lambda x: shapes.append((x.shape, x.dtype)) or np.zeros_like(x))
    assert not silent(np.ones((MUSIC_RATE * 12, 2))).any()
    assert shapes == [((1, 4, 3072, 256), np.float32)] * 3


def sounds(**tags):
    made = Sounds.__new__(Sounds)
    events = [SimpleNamespace(name=name.replace("_", " "), prob=prob) for name, prob in tags.items()]
    stream = SimpleNamespace(accept_waveform=lambda rate, sound: None)
    made._tagger = SimpleNamespace(create_stream=lambda: stream, compute=lambda stream: events)
    return made


def test_music_against_speech():
    loud = np.full(SPEECH_RATE * 2, 0.1, np.float32)
    assert sounds(Music=0.9, Speech=0.1).musical(loud) == pytest.approx(0.9, abs=0.01)
    assert sounds(Speech=0.8, Vocal_music=0.2).musical(loud) == pytest.approx(0.2, abs=0.01)
    assert sounds(Music=0.9).musical(loud * 1e-4) == 0.5  # too quiet to say
    assert sounds(Music=0.9).musical(loud[:100]) == 0.5  # too short to say
