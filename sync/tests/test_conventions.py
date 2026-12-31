from pathlib import Path

import pytest

from seeker_sync.conventions import Conventions, colour_name, load
from seeker_sync.script import from_text

EXAMPLES = Path(__file__).parent.parent / "examples"
SPEAKER = load(EXAMPLES / "speaker.yaml")


def readings(text):
    return [mark.reading for mark in from_text(text, "x", SPEAKER).marks]


def test_a_reading_is_of_the_chapter_that_was_named_last():
    assert readings("[[[Luke 15] The lost]] one\n[[[4-7]]] two\n[[[8]]] three") == [None, "Luke 15:4-7", "Luke 15:8"]


def test_verses_that_begin_again_are_of_a_chapter_that_nobody_named():
    assert readings("[[[Luke 15] The lost]] one\n[[[20-32]]] two\n[[[1-4]]] three") == [None, "Luke 15:20-32", "1-4"]


def test_a_place_with_verses_is_read_and_other_marks_are_not():
    found = readings("[[[1 John 4:7-8]]] one\n[[[Pray]]] two\n[[Look at 4-7 of these]] three")
    assert found == ["1 John 4:7-8", None, None]


def test_without_conventions_nothing_is_read():
    assert from_text("[[[4-7]]] one", "x").marks[0].reading is None


def test_colours():
    assert [colour_name(fill) for fill in ((0, 1, 0), (0, 1, 1), (1, 1, 0), (1, 1, 1), (0.2, 0.2, 0.2))] == [
        "green", "cyan", "yellow", None, None,
    ]  # fmt: skip
    assert SPEAKER.meaning("green") == "slide" and SPEAKER.meaning("yellow") is None
    assert Conventions().meaning("green") is None


@pytest.mark.parametrize(
    ("text", "wrong"),
    [("marks: {green: slides}", "can mean"), ("marks: {lime: slide}", "no colour"), ("mark: {}", "nothing else"),
     ('readings: ["(x)"]', "number or reference"), ("said: {Main: }", "a line for each word"),
     ("marks: [", "valid YAML")],
)  # fmt: skip
def test_a_slip_in_the_file_is_told(tmp_path, text, wrong):
    file = tmp_path / "speaker.yaml"
    file.write_text(text)
    with pytest.raises(ValueError, match=wrong):
        load(file)
