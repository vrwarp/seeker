import hashlib
import io
import tarfile

import numpy as np
import pytest

from seeker_ears.words import RATE, Words, download


def test_a_word_is_told_once_and_not_before_it_is_heard_well():
    said = [(at, f"w{at}") for at in range(1, 30)]
    now = [0.0]

    def recognize(sound):
        start = now[0] - len(sound) / RATE
        return [(at - start, word) for at, word in said if start <= at < now[0]]

    words = Words(recognize, threaded=False)
    told = []
    for second in range(1, 31):
        now[0] = second
        words.hear(1000 * second, np.zeros(RATE, np.float32))
        for at, word in words.take():
            told.append((round(at), word))
            assert at <= 1000 * second - 800
    assert told == [(1000 * at, word) for at, word in said if 1 <= at <= 29]


def test_it_can_listen_every_second_and_tell_older_words():
    ends = []

    def recognize(sound):
        ends.append(len(sound) / RATE)
        return [(len(sound) / RATE - 5.5, f"w{len(ends)}")] if len(ends) == 4 else []

    usual, often = Words(recognize, threaded=False), Words(recognize, threaded=False, every_s=1, earliest_s=6)
    for words, turns, told in ((usual, 3, []), (often, 6, ["w4"])):
        ends.clear()
        for second in range(1, 10):
            words.hear(1000 * second, np.zeros(RATE, np.float32))
        assert len(ends) == turns
        assert [word for _, word in words.take()] == told


def test_what_goes_wrong_is_kept_for_whoever_asks():
    def recognize(sound):
        raise RuntimeError("no")

    words = Words(recognize, threaded=False)
    words.hear(5000, np.zeros(5 * RATE, np.float32))
    assert words.take() == []
    assert words.failed == "RuntimeError: no"


def packed(tmp_path, data: bytes) -> str:
    path = tmp_path / "model.tar.bz2"
    with tarfile.open(path, "w:bz2") as archive:
        for name in ("some/model.onnx", "some/readme.txt"):
            member = tarfile.TarInfo(name)
            member.size = len(data)
            archive.addfile(member, io.BytesIO(data))
    return path.as_uri()


def test_the_download_keeps_only_the_files_it_knows(tmp_path):
    files = {"model.onnx": hashlib.sha256(b"right").hexdigest()}
    folder = download(tmp_path / "here", packed(tmp_path, b"right"), files)
    assert [path.name for path in folder.iterdir()] == ["model.onnx"]
    assert download(folder, "file:///nowhere", files) == folder


def test_another_file_under_that_name_is_refused(tmp_path):
    files = {"model.onnx": hashlib.sha256(b"right").hexdigest()}
    with pytest.raises(ValueError, match="not the file"):
        download(tmp_path / "here", packed(tmp_path, b"wrong"), files)
    assert not list((tmp_path / "here").iterdir())


def test_a_word_that_two_windows_heard_is_one_word():
    windows = iter(
        [
            [(1.0, "on"), (2.9, "The"), (3.0, "sermon")],
            [(3.12, "serermmon"), (3.6, "on"), (3.7, "the"), (4.6, "Mount,")],
            [(4.72, "mount"), (5.4, "Holy"), (6.0, "holy")],
        ]
    )
    words = Words(lambda sound: next(windows), threaded=False)
    for end in (4, 6, 8):
        words._window = np.zeros(end * 16000 - 32000, np.float32)
        words.hear(1000 * end, np.zeros(32000, np.float32))
    assert [word for _, word in words.take()] == ["on", "The", "sermon", "on", "the", "Mount,", "Holy", "holy"]
