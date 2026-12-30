"""An order that was sung otherwise every time is spoken of, one that was sung otherwise once is not.

Neither is changed.
"""

import numpy as np

from seeker_ears.chords import NOTES
from seeker_ears.earlier import Recording
from seeker_ears.session import Song
from seeker_ears.slips import slips

DECK = {
    1: "Amazing grace how sweet the sound",
    2: "That saved a wretch like me",
    3: "Praise God praise God",
    4: "The Lord has promised good to me",
    5: "His word my hope secures",
}


def sung(*slides: int) -> Recording:
    chords = np.zeros((400, NOTES), np.float32)
    return Recording(chords, [(DECK[k].lower(), 4000.0 * i) for i, k in enumerate(slides)])


def planned(*earlier: Recording) -> Song:
    return Song(dict(DECK), [1, 2, 3, 4, 5, 3], sections=[0, 2, 3, 5], earlier=list(earlier))


def test_two_slides_that_always_come_the_other_way_round_are_found():
    song = planned(sung(1, 2, 3, 5, 4, 3), sung(1, 2, 3, 5, 4, 3))
    assert slips(song) == ["slides 5 and 6 came the other way round"]
    assert (song.order, song.sections) == ([1, 2, 3, 4, 5, 3], [0, 2, 3, 5])  # nothing is changed


def test_a_slide_that_is_always_sung_and_not_planned_is_found():
    song = planned()
    song.order, song.sections = [1, 2, 3, 4, 5, 3, 5, 3], [0, 2, 3, 5, 6, 7]
    song.earlier = [sung(1, 2, 3, 4, 5, 3, 4, 5, 3), sung(1, 2, 3, 4, 5, 3, 4, 5, 3)]
    assert slips(song) == ["slide 5 was sung after slide 4 and is missing there"]


def test_a_slide_missing_at_a_sections_end_is_found():
    song = planned()
    song.order, song.sections = [1, 3, 4, 5, 3], [0, 1, 2, 4]
    song.earlier = [sung(1, 2, 3, 4, 5, 3), sung(1, 2, 3, 4, 5, 3)]
    assert slips(song) == ["slide 3 was sung after slide 2 and is missing there"]


def test_once_is_not_enough_and_neither_is_a_change_that_was_wrong_another_time():
    as_planned, turned = sung(1, 2, 3, 4, 5, 3), sung(1, 2, 3, 5, 4, 3)
    for earlier in ([], [turned], [turned, turned, as_planned], [as_planned, as_planned]):
        song = planned(*earlier)
        assert slips(song) == []
        assert (song.order, song.sections) == ([1, 2, 3, 4, 5, 3], [0, 2, 3, 5])


def test_a_small_part_of_the_song_does_not_count():
    assert slips(planned(sung(5, 4), sung(5, 4))) == []


def test_an_order_with_a_slide_without_words_is_left_alone():
    song = planned(sung(1, 2, 3, 5, 4, 3), sung(1, 2, 3, 5, 4, 3))
    song.texts[6] = ""
    song.order = [1, 2, 6, 3, 4, 5, 3]
    assert slips(song) == []
