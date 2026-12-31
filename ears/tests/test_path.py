import numpy as np
import pytest

from seeker_ears.chords import NOTES, even
from seeker_ears.path import FIRST, ROWS_S, UNKNOWN, Places, Way, slides_at

A, B, C = 0, 1, 2


def music(seed: int, seconds: int) -> np.ndarray:
    """Rows of chords that change every second."""
    rows = np.random.default_rng(seed).random((seconds, NOTES)).astype(np.float32)
    return np.repeat(rows, ROWS_S, 0)


VERSE, CHORUS, BRIDGE = music(1, 20), music(2, 20), music(3, 20)
SONG = np.concatenate([VERSE, CHORUS, BRIDGE])
STARTS = [(0.0, A), (20.0, B), (40.0, C)]


def played(way: Way, chords: np.ndarray, to: int | None = None) -> int:
    seconds = len(chords) // ROWS_S if to is None else to
    for second in range(1, seconds + 1):
        way.hear(second, chords[: second * ROWS_S])
    return seconds


def test_it_knows_the_slide_and_the_next_from_an_earlier_day():
    way = Way([(even(SONG), STARTS)])
    now = played(way, SONG, 30)
    here_or_next, following, here, new, _ = way.signs(now, B, [])[:5]
    assert here > 0.9 and here_or_next > 0.9 and following < 0.1 and new < 0.1
    assert way.signs(now, C, [])[1] > 0.9
    assert way.signs(now, A, [])[0] < 0.1


def test_another_key_makes_no_difference():
    higher = np.concatenate([np.roll(SONG[:, :12], 3, 1), np.roll(SONG[:, 12:], 3, 1)], 1)
    way = Way([(even(SONG), STARTS)])
    assert way.signs(played(way, higher, 30), B, [])[2] > 0.9


def test_what_sounds_the_same_is_told_apart_by_what_came_before():
    song = np.concatenate([VERSE, CHORUS, BRIDGE, CHORUS])
    way = Way([(even(song), [*STARTS, (60.0, A)])])
    now = played(way, song, 72)
    assert way.signs(now, A, [])[2] > 0.8 > 0.2 > way.signs(now, B, [])[2]


def test_other_music_is_new():
    way = Way([(even(SONG), STARTS)])
    assert way.signs(played(way, music(9, 40)), B, [])[3] > 0.5


def test_without_an_earlier_day_it_goes_by_today():
    song = np.concatenate([VERSE, CHORUS, BRIDGE, VERSE])
    way = Way([])
    now = played(way, song, 75)
    then, today = way.signs(now, A, STARTS)[:5], way.signs(now, A, STARTS)[5:]
    assert np.isnan(then).all()
    assert today[2] > 0.9 and way.signs(now, C, STARTS)[5] < 0.1


def test_it_says_nothing_of_a_second_it_has_not_heard():
    way = Way([(even(SONG), STARTS)])
    played(way, SONG, 30)
    assert np.isnan(way.signs(31, B, [])).all() and len(UNKNOWN) == 5
    assert np.isnan(Way([]).signs(FIRST, B, [])).all()


def test_a_recording_that_is_too_short_or_has_no_slides_is_left_out():
    way = Way([(even(SONG[:100]), STARTS), (even(SONG), [])])
    assert np.isnan(way.signs(played(way, SONG, 30), B, [])[:5]).all()


def test_a_song_of_more_than_ten_minutes_goes_on():
    long = np.concatenate([music(seed, 60) for seed in range(12)])
    way = Way([(even(SONG), STARTS)])
    for second in range(560, 721):
        way.hear(second, long[: second * ROWS_S][-800 * ROWS_S :])
    signs = way.signs(720, B, STARTS)
    assert np.isfinite(signs).all()


def test_a_belief_is_shared_out_whole_and_grows_with_the_places():
    places = Places()
    for count in (0, 1, 2, 5):
        places.step(np.zeros(count), [(0, count)])
        assert len(places.likely) == count + 1 and places.likely.sum() == pytest.approx(1)


def test_before_the_first_slide_there_is_none():
    here, after = slides_at(np.array([1.0, 6.0, 12.0]), [(5.0, A), (10.0, B)])
    assert here.tolist() == [-1, A, B] and after.tolist() == [-1, B, -1]
    assert slides_at(np.array([1.0]), [])[0].tolist() == [-1]
