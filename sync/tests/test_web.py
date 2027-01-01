"""The browser's stand-in for `serve.py`: the recognizer answers later, and meanwhile the sound goes on."""

import base64
import json
import runpy
import sys
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

GLUE = Path(__file__).parents[1] / "web" / "glue.py"
SCRIPT = "# Sheep\n1. [[Lost]] A shepherd has a hundred sheep and loses one of them in the open country."
SECOND = 16_000


class Proxy:
    """What Pyodide hands over for something of the page's."""

    def __init__(self, value):
        self._value = value

    def to_py(self):
        return self._value


@pytest.fixture
def web(monkeypatch, tmp_path):
    told, asked = [], []
    page = SimpleNamespace(
        send=lambda text: told.append(json.loads(text)), ask=lambda at, sound: asked.append((at, sound))
    )
    monkeypatch.setitem(sys.modules, "page", page)
    made = runpy.run_path(str(GLUE))["web"]
    made.server._library = tmp_path
    made.told, made.asked = told, asked
    path = tmp_path / "sheep.txt"
    path.write_text(SCRIPT, "utf-8")
    made.order(json.dumps({"type": "script", "path": str(path)}))
    return made


def sound(web, first: int, seconds: int) -> None:
    for tenth in range(10 * first, 10 * (first + seconds)):
        web.sound(100.0 * tenth, Proxy(np.zeros(SECOND // 10, np.float32)))


def test_asks_for_one_window_at_a_time(web):
    sound(web, 0, 7)
    assert [at for at, _ in web.asked] == [4000], "four seconds are the least, and no answer came yet"
    web.answer(4000, Proxy([]), None)
    sound(web, 7, 1)
    assert [at for at, _ in web.asked] == [4000, 7100]
    assert len(web.asked[1][1]) == 71 * SECOND // 10


def test_words_come_to_the_right_time_though_the_answer_is_late(web):
    sound(web, 0, 6)
    words = "a shepherd has a hundred sheep".split()
    web.answer(4000, Proxy([[0.3 + 0.4 * n, word] for n, word in enumerate(words)]), None)
    told = [each for each in web.told if each["type"] == "guide" and each.get("spoken")][-1]
    assert told["spoken"] == " ".join(words)
    assert told["at"] > 0


def test_a_failure_is_told_and_the_next_window_is_asked_for(web):
    sound(web, 0, 4)
    web.answer(4000, None, "the chip is gone")
    assert any("the chip is gone" in each.get("message", "") for each in web.told)
    sound(web, 4, 1)
    assert len(web.asked) == 2


def test_conventions_that_are_wrong_are_refused(web, tmp_path):
    web.speaker.__func__.__globals__["SPEAKER"] = tmp_path / "speaker.yaml"
    with pytest.raises(ValueError, match="no colour"):
        web.speaker("marks:\n  plaid: slide\n")
    web.speaker("marks:\n  green: slide\n")
    assert web.server._speaker.slide == {"green"}


def test_shows_what_other_conventions_would_make_of_a_script(web):
    text = 'marks:\n  green: slide\nreadings:\n  - "[number]"\n'
    assert json.loads(web.notation(text)) == {"marks": {"green": "slide"}, "readings": ["[number]"], "said": {}}
    script = base64.b64encode(b"1. [[(Luke 15) Lost]] A sheep. [@10:05]\n2. [[[4]]] So.").decode()
    found = json.loads(web.preview(text, "other.txt", script))
    assert found["times"] == 1 and [mark["reading"] for mark in found["marks"]] == [None, "Luke 15:4"]
    assert web.server._script.title == "sheep", "the one that is followed stays"
    with pytest.raises(ValueError, match="no colour mauve"):
        web.notation("marks:\n  mauve: slide\n")
