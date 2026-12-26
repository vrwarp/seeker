import numpy as np
import pytest

from seeker_golden import cli
from seeker_golden.align import Passage, Word
from seeker_golden.deck import Show, Song
from seeker_golden.extract import _clock_time, _ms, doubts, read_wav, slug, write_wav


@pytest.mark.parametrize(
    "text, name",
    [
        ("Amazing Grace (My Chains Are Gone)", "amazing-grace-my-chains-are-gone"),
        ("Don\u2019t Stop / caf\u00e9", "dont-stop-cafe"),
        ("\u5947\u5f02\u6069\u5178", "\u5947\u5f02\u6069\u5178"),
        ("../..", "untitled"),
        ("a" * 47 + " b", "a" * 47),
    ],
)
def test_slug(text, name):
    assert slug(text) == name


def test_times_read_back_as_written():
    for ms in (0, 59_900, 751_300, 5_025_000):
        assert _ms(_clock_time(ms)) == ms
    assert _ms("12:31") == _ms(12 * 60 + 31) == 751_000  # YAML makes a number of 12:31


def test_wav(tmp_path):
    sound = np.sin(np.arange(1600) / 10).astype(np.float32)
    write_wav(tmp_path / "a.wav", sound * 1.5)
    assert np.abs(read_wav(tmp_path / "a.wav") - np.clip(sound * 1.5, -1, 1)).max() < 1e-3


def song(slides):
    names = [str(i) for i in range(slides)]
    return Song(0, 60_000, names, [Show(1000 * i, i) for i in range(slides)], names)


def passage(slide, start_ms, end_ms, confidence=0.9):
    return Passage(slide, [Word("a", start_ms, end_ms, float(np.log(confidence)))])


def test_doubts():
    good = [passage(i, 1000 * i, 1000 * i + 900) for i in range(4)]
    assert doubts(song(4), good) == []
    assert "never heard" in doubts(song(4), good[:2])[0]
    assert "uncertain" in doubts(song(4), [*good[:3], passage(3, 3000, 3900, 0.05)])[0]
    assert "on no slide" in doubts(song(4), [*good, passage(None, 5000, 9000)])[0]
    assert "none of the words" in doubts(song(4), [passage(None, 0, 9000)])[0]


@pytest.mark.parametrize(
    "argv", [["ingest", "a.mp4"], ["ingest", "a.mp4", "--set", "test"], ["ingest", "a.mp4", "--set", "golden", "--region", "1"], []]
)
def test_the_command_says_what_is_missing(argv, capsys):
    with pytest.raises(SystemExit) as stopped:
        cli.main(argv)
    assert stopped.value.code == 2 and "usage" in capsys.readouterr().err
