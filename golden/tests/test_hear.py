"""How the sound is handed to the models that listen, with stand-ins for the models. The selftest has the real ones."""

from types import SimpleNamespace

import numpy as np
import pytest

from seeker_golden import hear
from seeker_golden.sound import SPEECH_RATE

HOP = SPEECH_RATE // 50


@pytest.mark.parametrize("seconds", [0.3, 10, 61.7])
def test_letters_of_long_sound_are_joined_where_they_belong(seconds):
    # Symbol 1 is likely where the sound is high, symbol 0 where it is low; and a real model gives a frame too few.
    def run(piece):
        assert len(piece) <= 28 * SPEECH_RATE
        high = piece[: len(piece) // HOP * HOP].reshape(-1, HOP).mean(axis=1) > 0
        return np.stack([np.where(high, 0.0, 5.0), np.where(high, 5.0, 0.0)], axis=1)[:-1]

    letters = hear.Letters.__new__(hear.Letters)
    letters.ids, letters._run = {"a": 1}, run
    frames = int(seconds * 50)
    high = np.arange(frames) // 7 % 2
    rows = letters(np.repeat(high * 2.0 - 1, HOP).astype(np.float32))
    assert rows.shape == (frames, 2)
    assert (rows.argmax(axis=1) == high)[:-1].all()
    assert np.exp(rows).sum(axis=1) == pytest.approx(1)


def test_words_are_asked_for_piece_by_piece_and_never_of_silence():
    asked = []

    class Given(dict):
        def to(self, *_):
            return self

    def request(audio, language):
        asked.append(len(audio))
        return Given(input_ids=np.zeros((len(audio), 3)), sizes=[len(a) for a in audio])

    words = hear.Words.__new__(hear.Words)
    words._torch = SimpleNamespace(inference_mode=lambda: pytest.MonkeyPatch.context())
    words._net = SimpleNamespace(device="cpu", dtype=None, generate=lambda input_ids, sizes, **_: np.array([[0, 0, 0, s] for s in sizes]))
    words._processor = SimpleNamespace(
        apply_transcription_request=request, decode=lambda made, return_format: [f" {row[0]} " for row in made]
    )
    sound = np.random.default_rng(1).normal(0, 0.1, 150 * SPEECH_RATE).astype(np.float32)
    sound[60 * SPEECH_RATE :] = 0
    got = words(sound)
    assert got[0].start_ms == 0 and 60_000 <= got[-1].end_ms <= 88_000
    assert [h.text for h in got] == [str((h.end_ms - h.start_ms) * 16) for h in got]
    assert max(asked) <= 4 and sum(asked) == len(got)
    assert words(np.zeros(SPEECH_RATE * 40, np.float32)) == []
