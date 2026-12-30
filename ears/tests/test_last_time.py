"""Without an arrangement, a song goes by the order of the last time it was sung."""

import numpy as np

from seeker_ears.chords import NOTES
from seeker_ears.earlier import Recording
from seeker_ears.last_time import go_by_last_time, order_of_last_time
from seeker_ears.session import Song

DECK = {
    1: "Amazing grace how sweet the sound",
    2: "That saved a wretch like me",
    3: "Praise God praise God",
    4: "The Lord has promised good to me",
    5: "His word my hope secures",
}
WORDS = {k: text.lower() for k, text in DECK.items()}


def sung(*slides: int) -> Recording:
    return Recording(np.zeros((400, NOTES), np.float32), [(WORDS[k], 4000.0 * i) for i, k in enumerate(slides)])


def test_the_slides_come_as_they_did_the_last_time():
    song = Song(dict(DECK), [1, 2, 3, 4, 5], earlier=[sung(1, 2, 3, 4, 5, 3), sung(1, 2, 4, 5, 3)])
    assert order_of_last_time(song) == [1, 2, 3, 4, 5, 3]  # the newest one is first


def test_a_recording_of_a_small_part_is_passed_over():
    song = Song(dict(DECK), [1, 2, 3, 4, 5], earlier=[sung(4, 5), sung(1, 2, 3, 4, 5, 3)])
    assert order_of_last_time(song) == [1, 2, 3, 4, 5, 3]
    song.earlier = song.earlier[:1]
    assert order_of_last_time(song) is None
    song.earlier = []
    assert order_of_last_time(song) is None


def test_the_same_words_twice_in_the_deck_are_told_apart_by_where_the_song_is():
    texts = {**DECK, 6: DECK[3]}
    song = Song(texts, [1, 2, 3, 4, 5, 6], earlier=[sung(1, 2, 3, 4, 5, 3)])
    assert order_of_last_time(song) == [1, 2, 3, 4, 5, 6]


def test_the_sections_and_their_names_go_along():
    song = Song(dict(DECK), [1, 2, 3, 4, 5], sections=[0, 2, 3], earlier=[sung(1, 2, 3, 4, 5, 3)])
    message = {"order": [1, 2, 3, 4, 5], "sections": [0, 2, 3], "names": ["Verse 1", "Chorus", "Verse 2"]}
    go_by_last_time(song, message)
    assert (song.order, song.sections) == ([1, 2, 3, 4, 5, 3], [0, 2, 3, 5])
    assert message["order"] == song.order
    assert message["names"] == ["Verse 1", "Chorus", "Verse 2", "Chorus"]


def test_a_deck_that_does_not_say_where_its_sections_are_stays_without():
    song = Song(dict(DECK), [1, 2, 3, 4, 5], earlier=[sung(1, 2, 3, 4, 5, 3)])
    go_by_last_time(song, message := {"order": [1, 2, 3, 4, 5]})
    assert (song.sections, message["names"]) == ([], [])
