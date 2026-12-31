import io
import json
import struct

import numpy as np
import pytest
from singer import GRACE, sing, windows

from seeker_ears.serve import Server, serve


def packet(kind: bytes, body: bytes) -> bytes:
    return kind + struct.pack("<I", len(body)) + body


def start(**more) -> dict:
    slides = {str(k): text for k, text in GRACE.items()}
    return {"type": "start", "song": 1, "slides": slides, "order": [0, 1, 2, 3], "shown": 0, **more}


def test_steps_once_a_second_on_the_sounds_own_clock():
    scores = dict(windows(np.concatenate([sing([(GRACE[0], 800), (GRACE[1], 800)])[0], sing([("", 3000)])[0]])))
    heard = iter(scores.values())
    sent = []
    server = Server(lambda sound: next(heard), sent.append)
    server.order(start())
    for i in range(10 * len(scores)):
        server.sound(50_000 + 100 * i, np.zeros(1600, np.float32))  # the song begins 50 s into the service
        server.step()
    steps = [m for m in sent if m["type"] == "step"]
    assert [m["at"] for m in steps] == [51_000 + 1000 * i for i in range(len(scores))]
    due = [d for m in steps for d in m["due"]]
    assert [d["slide"] for d in due] == [1, 2]  # the third is up before its first word, sung or not
    assert 55_000 < due[0]["at"] < 57_000
    assert "amazing grace" in "".join(m["heard"] + " " for m in steps)


def test_the_sections_reach_the_follower_and_may_be_left_out():
    server = Server(lambda sound: None, lambda message: None)
    server.order(start(sections=[0, 2]))
    assert server._session.follower._starts == [0, 2]
    server.order(start())
    assert server._session.follower._starts == []


def test_a_hole_in_the_sound_is_silence_and_missed_seconds_are_not_made_up():
    blank = sing([("", 4000)])[0]
    sent = []
    server = Server(lambda sound: blank, sent.append)
    server.order(start())
    server.sound(0, np.zeros(16_000, np.float32))
    server.step()
    server.sound(7000, np.zeros(1600, np.float32))
    server.step()
    server.step()
    assert [m["at"] for m in sent if m["type"] == "step"] == [1000, 7100]


def test_speaks_lines_survives_a_bad_order_and_ends_with_its_input():
    blank = sing([("", 4000)])[0]
    second = struct.pack("<d", 0) + bytes(32_000)
    source = io.BytesIO(
        packet(b"J", b"{nonsense")
        + packet(b"J", json.dumps(start(slides={"0": ""})).encode())
        + packet(b"J", json.dumps(start()).encode())
        + packet(b"A", second)
    )
    out = io.StringIO()
    serve(lambda sound: blank, source, out)
    kinds = [json.loads(line)["type"] for line in out.getvalue().splitlines()]
    assert kinds[:3] == ["error", "error", "started"]
    assert "step" in kinds


class Heard:
    """Stands in for the word recognizer."""

    failed = None

    def __init__(self):
        self.words: list[tuple[float, str]] = []
        self.sound = 0

    def hear(self, end_ms, samples):
        self.sound += len(samples)

    def take(self):
        words, self.words = self.words, []
        return words


def whole(**more) -> dict:
    slides = {str(k): text for k, text in GRACE.items()}
    song = {"slides": slides, "order": [0, 1, 2, 3]}
    songs = [{"song": 0, "title": "One", **song}, {"song": 1, "title": "Two", **song}]
    order = {"type": "service", "songs": songs, "before": 1, "communion": False, "announcements": False}
    return {**order, **more}


def second(server, at: int) -> None:
    for i in range(10):
        server.sound(1000 * at + 100 * i, np.zeros(1600, np.float32))
    server.step()


def test_a_whole_service_shows_the_first_slide_and_hands_over_and_takes_back():
    sent, words = [], Heard()
    server = Server(lambda sound: None, sent.append, words=words)
    server.order(whole())
    for at in range(3):
        second(server, at)
    steps = [m for m in sent if m["type"] == "service"]
    assert [m["at"] for m in steps] == [1000, 2000, 3000]
    assert [(d["song"], d["slide"], d["why"]) for m in steps for d in m["due"]] == [(0, 0, "opening")]
    assert words.sound == 3 * 16000
    server.order({"type": "part", "part": "sermon"})
    second(server, 3)
    assert sent[-1]["song"] is None
    server.order({"type": "moved", "song": 1, "slide": 2})  # a person went on to the last song
    second(server, 4)
    assert (sent[-1]["song"], sent[-1]["due"]) == (1, [])


def test_a_service_goes_on_after_a_restart_and_takes_a_song_nobody_planned():
    sent, words = [], Heard()
    server = Server(lambda sound: None, sent.append, words=words)
    server.order(whole(now=1_500_000))
    server.order({"type": "part", "part": "sermon", "at": 1_200_000})
    slides = {str(k): text for k, text in GRACE.items()}
    server.order({"type": "add", "song": {"song": 2, "title": "New", "slides": slides, "order": [0, 1]}})
    server.order({"type": "moved", "song": 2, "slide": 1})
    second(server, 1500)
    assert (sent[-1]["type"], sent[-1]["song"]) == ("service", 2)


def test_the_sermon_is_left_to_somebody_else_and_taken_up_again():
    server = Server(lambda sound: None, lambda message: None, words=Heard())
    server.order(whole(announcements=True))
    for on in (True, False):
        server.order({"type": "leave", "on": on})
        assert server._service.parts.sermon_left is on


def test_the_second_ear_listens_only_in_the_announcements_and_the_service_goes_on_without_it():
    asked, sent = [], []

    class Ear:
        def hear(self, end, sound):
            asked.append(end)
            if len(asked) == 2:
                raise RuntimeError("no memory")
            return []

        def rest(self):
            pass

    server = Server(lambda sound: None, sent.append, words=Heard(), second=Ear())
    server.order(whole(announcements=True))
    second(server, 0)
    server.order({"type": "part", "part": "announcements"})
    for at in range(1, 80):
        second(server, at)
    assert asked == [61_000, 62_000]  # a minute after they have begun
    assert [m["message"] for m in sent if m["type"] == "error"] == ["the second ear is off: RuntimeError: no memory"]
    assert len([m for m in sent if m["type"] == "service"]) == 80


def test_a_whole_service_needs_the_word_recognizer():
    server = Server(lambda sound: None, lambda message: None)
    with pytest.raises(ValueError, match="--service"):
        server.order(whole())
