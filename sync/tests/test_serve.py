import base64
import json
from pathlib import Path

import numpy as np
import pytest

from seeker_sync import conventions
from seeker_sync.serve import Server

EXAMPLES = Path(__file__).parent.parent / "examples"
SLIDES = (EXAMPLES / "lost-sheep.slides.txt").read_text().strip().split("\n\n")
WORDS = json.loads((EXAMPLES / "lost-sheep.words.json").read_text())


@pytest.fixture
def server(tmp_path):
    told = []
    made = Server(told.append, speaker=conventions.load(EXAMPLES / "speaker.yaml"), library=tmp_path)
    made.told = told
    made.order({"type": "script", "path": str(EXAMPLES / "lost-sheep.txt")})
    return made


def play(server, words):
    """What was said, a second at a time. Returns what was told of it."""
    before = len(server.told)
    for second in range(int(words[0][0]), int(words[-1][0]) + 2):
        now = [each for each in words if second <= each[0] < second + 1]
        server.sound(1000.0 * second, np.zeros(16_000, np.float32))
        if now:
            server.order({"type": "heard", "words": now})
        server.step()
    return server.told[before:]


def test_the_slides_are_found_for_the_marks_and_a_reading_is_noticed(server):
    server.order({"type": "slides", "words": SLIDES})
    shown = [answer for answer in server.told if answer["type"] == "script"][-1]
    assert [mark["slides"] for mark in shown["marks"]] == [[1], [2], [3, 4], [5], [6], [7]]
    states = play(server, WORDS)
    read = [state for state in states if state["reading"]]
    assert {state["reading"] for state in read} == {"15:3-4"} and all(state["mark"] <= 2 for state in read)
    assert states[-1]["mark"] == 5


def test_a_script_can_come_without_a_file(server):
    data = base64.b64encode(b"[[One]] two three").decode()
    server.order({"type": "script", "name": "/etc/other.txt", "data": data})
    assert server.told[-2]["title"] == "other" and server.told[-1]["at"] == -1
    with pytest.raises(ValueError, match="only PDF"):
        server.order({"type": "script", "name": "x.docx", "data": data})
    assert server._script.title == "other"


def test_a_person_says_where_it_is_and_pauses(server):
    server.order({"type": "place", "word": 60})
    assert 55 < server.told[-1]["at"] <= 60
    with pytest.raises(ValueError):
        server.order({"type": "place", "word": 9999})
    server.order({"type": "pause", "on": True})
    at = server.told[-1]["at"]
    assert play(server, WORDS[:60])[-1]["at"] == at


def test_off_script_counts_the_seconds_of_the_sound(server):
    until = next(i for i, (_, word) in enumerate(WORDS) if word == "uncle")
    states = play(server, WORDS[:until] + WORDS[until : until + 55])
    assert states[-1]["offS"] > 10


def test_it_learns_only_from_a_talk_that_nobody_corrected(server, tmp_path, monkeypatch):
    monkeypatch.setattr("seeker_sync.serve.ENOUGH", 50)
    play(server, WORDS)
    server.keep()
    assert len(list(tmp_path.glob("*.json"))) == 1
    server.order({"type": "script", "path": str(EXAMPLES / "lost-sheep.txt")})
    next(tmp_path.glob("*.json")).unlink()
    play(server, WORDS)
    server.order({"type": "place", "word": 60})
    server.keep()
    assert not list(tmp_path.glob("*.json"))


def test_a_guide_to_the_shorthand_comes_late_and_goes_with_its_script(server):
    data = base64.b64encode(b"We QX together\n\nand then QX again").decode()
    server.order({"type": "script", "name": "a.txt", "data": data})
    server.order({"type": "shorthand", "guide": [{"short": "QX", "means": ["sing"]}]})
    assert server._follower._lexicon.hear("sing")
    server.order({"type": "script", "name": "a.txt", "data": data})
    assert not server._follower._lexicon.hear("sing")
