"""When the singing stops, a break that the plan has tells where the song is, if the place was in doubt."""

import pytest
from singer import GRACE, sing, windows

from seeker_ears.checks import Rest
from seeker_ears.follower import SLIDE_END, STEP_MS, Report
from seeker_ears.serve import Server
from seeker_ears.session import Session
from seeker_ears.session import Song as Song_

MEASURE = 2000
TWICE = [0, 1, 1, 2, 3]
"""Slide 1 is taken twice, and a break of four measures follows the second time."""


class Clock:
    """As much of the timekeeper as the rest looks at."""

    def __init__(self, place: int | None, shown: int):
        self.place, self.shown, self.counting = place, shown, None

    @staticmethod
    def break_length(times: float, measure: float | None) -> float:
        return 4 * times * (measure or 3000)

    def resting_before(self, slide: int) -> bool:
        return slide == self.counting


class Song:
    """The last letter is heard at 10 s, and slide `sung` was plainly heard until then."""

    def __init__(
        self, order=TWICE, breaks=None, heard_at: int | None = 1, place: int = 1, shown: int = 1, sung: int = 1
    ):
        self.rest = Rest(order, breaks or {2: 1.0})
        self.clock = Clock(heard_at, shown)
        self.place, self.quiet, self.now = place, 10_000, 10_000
        self.step(sung, 5, 0.9)

    def step(self, slide: int = 0, word: int = 0, sure: float = 0.1, held: bool = False):
        self.now += STEP_MS
        report = Report(self.now, slide, word, sure, 0.0)
        return self.rest.hear(report, self.quiet, self.place, MEASURE, self.clock, held)

    def until(self, end: int) -> list[tuple[int, object]]:
        """What came of the steps up to `end`: ("off" or the slide's time and place)."""
        out = []
        while self.now < end:
            off, show = self.step()
            if off:
                out.append((self.now, "off"))
            if show:
                out.append(show)
        return out


def test_the_words_come_off_after_two_measures_and_the_next_slide_comes_when_the_break_is_over():
    assert Song().until(30_000) == [(14_000, "off"), (17_100.0, 3)]


def test_half_a_break_is_two_measures_and_nothing_is_blanked_for_it():
    assert Song(breaks={2: 0.5}).until(30_000) == [(14_000.0, 3)]


def test_a_rest_where_the_place_is_known_and_the_plan_has_no_break_proves_nothing():
    order, breaks = [0, 1, 2, 3, 1, 2], {4: 1.0}
    assert Song(order, breaks, heard_at=1, place=1).until(40_000) == []
    assert Song(order, breaks, heard_at=1, place=2, shown=2).until(40_000) == []


def test_when_the_two_places_disagree_the_song_may_be_at_the_later_one():
    assert Song([0, 1, 2, 3, 1, 0], {4: 1.0}, heard_at=1, place=3, shown=3).until(30_000)[-1] == (17_100.0, 5)


def test_the_slide_on_screen_tells_the_place_when_what_was_heard_last_is_another_slide():
    assert Song(heard_at=4).until(30_000) == [(14_000, "off"), (17_100.0, 3)]
    assert Song(heard_at=None).until(30_000) == [(14_000, "off"), (17_100.0, 3)]


def test_a_break_nobody_began_to_count_is_counted_and_one_that_is_counted_is_left_alone():
    assert Song(heard_at=2, place=2).until(30_000) == [(14_000, "off"), (17_100.0, 3)]
    song = Song(heard_at=2, place=2)
    song.clock.counting = 2
    assert song.until(30_000) == []


@pytest.mark.parametrize("change", ["shown", "sung"])
def test_not_when_the_slide_after_it_is_up_or_another_was_sung(change):
    song = Song(shown=2) if change == "shown" else Song(sung=0)
    assert song.until(30_000) == []


def test_not_while_somebody_talks():
    song = Song()
    assert [song.step(held=True) for _ in range(20)] == [(False, None)] * 20


def test_singing_that_goes_on_ends_it_and_so_does_a_person():
    song = Song()
    assert song.until(15_000) == [(14_000, "off")]
    song.quiet = 15_500
    assert song.until(17_000) == []
    song = Song()
    song.until(15_000)
    song.rest.forget()
    assert song.until(30_000) == []


def test_a_break_is_found_once():
    song = Song()
    song.until(18_000)
    assert song.until(60_000) == []


def test_the_end_of_a_slide_counts_as_plainly_heard():
    song = Song(sung=0)
    song.step(1, SLIDE_END, 0.9)
    assert song.until(30_000) == [(14_000, "off"), (17_100.0, 3)]


def test_the_whole_listener_takes_the_words_off_and_goes_on_after_the_break():
    """The first round of a line that is planned twice is heard; of the second only noise, and then nothing."""
    texts = {**GRACE}
    session = Session(Song_(texts, [0, 1, 1, 2, 3], {(1, 2): 1.0}), 0)
    session.tempo.measure = lambda now: MEASURE
    due = []
    for t, rows in windows(sing([(GRACE[0], 600), (GRACE[1], 0), ("", 16_000)])[0]):
        step = session.hear(t, rows)
        due += [(d.slide, d.why) for d in step.due] if step else []
    assert due[-2:] == [(None, "break"), (2, "break")]
    assert session.follower.shown == session.in_song.shown == session.timekeeper.shown == session.screen == 2


def test_a_break_may_be_part_of_four_measures():
    server = Server(lambda sound: None, lambda message: None)
    order = {
        "type": "start",
        "song": 1,
        "slides": {k: v for k, v in GRACE.items()},
        "order": [0, 1],
        "breaks": [[0, 1, 0.5]],
    }
    server.order(order)
    assert server._session.timekeeper.breaks == {0: 0.5}
