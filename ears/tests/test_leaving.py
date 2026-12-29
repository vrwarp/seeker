"""The band leaves the sheet, and Seeker goes with it. Public-domain words only."""

import numpy as np
from singer import GRACE, rough, sing, windows
from test_service import FOUNT, PRAISE, Day

from seeker_ears.earlier import Recording
from seeker_ears.leaving import Leaving, Ways
from seeker_ears.letters import clean
from seeker_ears.service import likeness
from seeker_ears.session import Song

ORDER = [0, 1, 2, 3]


def sung(leaving: Leaving, song: Song, text: str, since: int, seconds: int = 6) -> int | None:
    """When `text` made it put up another slide."""
    for t, rows in windows(sing([(text, 0)])[0]):
        now = since + t // 1000
        leaving.rows(now, rows)
        if leaving.hear(now, 0, song):
            return now
        if t >= 1000 * seconds:
            return None
    return None


def test_a_slide_that_followed_before_comes_up_when_it_is_heard():
    song = Song(dict(GRACE), [0, 1, 0, 2, 3])
    leaving = Leaving(likeness)
    leaving.follow(0, 0, 0)
    leaving.follow(10, 0, 1)
    assert sung(leaving, song, GRACE[2], 10) is not None
    assert leaving.instead == 2


def test_the_slide_that_is_sung_stays():
    song = Song(dict(GRACE), [0, 1, 0, 2, 3])
    leaving = Leaving(likeness)
    leaving.follow(0, 0, 0)
    leaving.follow(10, 0, 1)
    assert sung(leaving, song, GRACE[1], 10) is None
    assert leaving.instead is None


def test_the_sheet_takes_over_again():
    song = Song(dict(GRACE), [0, 1, 0, 2, 3])
    leaving = Leaving(likeness)
    leaving.follow(0, 0, 0)
    leaving.follow(10, 0, 1)
    assert sung(leaving, song, GRACE[2], 10)
    leaving.follow(20, 0, 3)
    assert leaving.instead is None


def test_nothing_is_put_up_right_after_a_person_moved():
    song = Song(dict(GRACE), [0, 1, 0, 2, 3])
    leaving = Leaving(likeness)
    leaving.follow(0, 0, 0)
    leaving.follow(10, 0, 1)
    leaving.forget()
    assert sung(leaving, song, GRACE[2], 10) is None


def test_an_earlier_sunday_says_what_may_follow():
    starts = [(clean(GRACE[k]), 1000.0 * at) for at, k in enumerate([0, 1, 3, 1])]
    song = Song(dict(GRACE), ORDER)
    assert Ways(song).after(1) == {2}
    song.earlier = [Recording(np.zeros((2000, 24), np.float32), starts)]
    assert Ways(song).after(1) == {2, 3}
    assert Ways(song).after(3) == {1}


def test_another_song_kept_by_mistake_says_nothing():
    starts = [(clean(FOUNT[k]), 1000.0 * at) for at, k in enumerate([0, 1, 0])]
    song = Song(dict(GRACE), ORDER)
    song.earlier = [Recording(np.zeros((2000, 24), np.float32), starts)]
    assert Ways(song).after(0) == {1}


def last_verse_out_of_order() -> float | None:
    """When the last verse came up, sung roughly where the third was planned. An earlier Sunday had it there."""
    day = Day([GRACE, FOUNT, PRAISE])
    starts = [(clean(GRACE[k]), 1000.0 * at) for at, k in enumerate([0, 1, 3])]
    day.service.songs[0].song.earlier = [Recording(np.zeros((2000, 24), np.float32), starts)]
    day.quiet(4)
    day.sung(0, [0, 1])
    day._hear(rough(GRACE[3], 800))
    return next((at for at, _, slide in day.shows if slide == 3), None)


def test_in_a_service_rough_singing_off_the_sheet_is_followed(monkeypatch):
    together = last_verse_out_of_order()
    monkeypatch.setattr(Leaving, "hear", lambda *_: False)
    alone = last_verse_out_of_order()
    assert together is not None
    assert alone is None or together < alone
