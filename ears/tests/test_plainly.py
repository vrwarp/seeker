"""A slide that is plainly being sung comes up, whatever the plan says. Bands leave the plan at a section's end."""

import numpy as np
import pytest
from singer import GRACE, rough, sing, windows

from seeker_ears.checks import InSong, Plain, Talk
from seeker_ears.follower import SLIDE_END, STEP_MS, Follower, Report
from seeker_ears.letters import FRAME_MS, clean
from seeker_ears.session import Session, Song

WORDS = {0: 12, 1: 12, 2: 12, 3: 12}


class Room:
    """Slide 0 is up and the song is being sung. Each call is one step."""

    def __init__(self):
        self.plain = Plain(WORDS, 0)
        self.in_song, self.talk = InSong([0, 1, 2, 3], 0), Talk()
        self.in_song.hear(0, 9)
        self.now = 0

    def hear(self, slide: int, word: int, sure: float = 0.8, run: int = 5, steps: int = 1) -> list[int | None]:
        out = []
        for _ in range(steps):
            self.now += STEP_MS
            report = Report(self.now, slide, word, sure, 0.0)
            out.append(self.plain.hear(report, {slide: run}, self.in_song, self.talk))
        return out


def test_a_slide_plainly_heard_for_two_steps_is_shown_and_not_after_one():
    assert Room().hear(3, 4, steps=2) == [None, 3]


def test_the_two_steps_are_in_a_row_and_of_one_slide():
    room = Room()
    assert room.hear(3, 2) + room.hear(3, 3, sure=0.5) + room.hear(3, 4) + room.hear(2, 4) == [None] * 4
    assert room.hear(2, 5) == [2]


@pytest.mark.parametrize("word, sure", [(4, 0.79), (0, 0.9), (10, 0.9), (SLIDE_END, 0.9)])
def test_not_when_unsure_nor_at_the_first_word_nor_at_the_last_two(word, sure):
    assert Room().hear(3, word, sure, steps=3) == [None] * 3
    assert Room().hear(3, 9, steps=2) == [None, 3]


def test_the_slide_on_screen_is_not_shown_again():
    assert Room().hear(0, 4, steps=3) == [None] * 3


def test_too_few_letters_in_a_row_hold_it_until_there_are_enough():
    room = Room()
    assert room.hear(3, 4, run=4, steps=3) == [None] * 3
    assert room.hear(3, 5, run=5) == [3]


def test_not_while_somebody_talks():
    room = Room()
    room.talk.on = True
    assert room.hear(3, 4, steps=3) == [None] * 3
    room.talk.on = False
    assert room.hear(3, 4, steps=2) == [None, 3]  # what was heard while they talked does not count


def test_not_when_it_may_be_talk():
    room = Room()
    room.talk.doubt = 1
    assert room.hear(3, 4, steps=3) == [None] * 3


def test_not_before_the_song_is_being_sung():
    room = Room()
    room.in_song = InSong([0, 1, 2, 3], 0)
    assert room.hear(3, 4, steps=3) == [None] * 3


def left_at(word: int) -> Room:
    """Slide 0 was sung up to `word`; then slide 1 came up."""
    room = Room()
    room.hear(0, word)
    room.in_song.moved(1)
    return room


def test_the_slide_just_left_does_not_come_back_for_its_last_words():
    room = left_at(7)
    assert room.hear(0, 8, steps=4) == [None] * 4


def test_the_slide_just_left_comes_back_when_it_is_begun_again():
    assert left_at(9).hear(0, 6, steps=2) == [None, 0]
    assert left_at(9).hear(0, 2, steps=2) == [None, 0]


def test_the_slide_just_left_comes_back_when_much_of_it_is_still_to_come():
    # The first two steps after the change are too soon: it was only just taken off.
    assert left_at(6).hear(0, 7, steps=4) == [None, None, None, 0]


# --- in the whole of it -------------------------------------------------------------------------------------------


def test_a_planned_break_does_not_keep_a_slide_that_is_sung_from_coming_up():
    # The plan has eight measures after slide 0. The band goes straight on, somewhere else, and is not heard well.
    session = Session(Song(GRACE, [0, 1, 2, 3], {(0, 1): 2}), 0)
    session.tempo.measure = lambda now: 2000
    first = sing([(GRACE[0], 800)])[0]
    out = []
    for t, rows in windows(np.concatenate([first, rough(GRACE[3], 800)])):
        if step := session.hear(t, rows):
            out += [(due.at, due.slide, due.why) for due in step.due]
    at, slide, why = out[-1]
    assert (slide, why) == (3, "plain") and at < FRAME_MS * len(first) + 5000
    assert session.screen == 3 and not session.timekeeper._break


def test_the_whole_listener_goes_on_from_there():
    session = Session(Song(GRACE, [0, 1, 2, 3]), 0)
    session._blanks = ["a blank that waits"]
    session.follower._plan, session.follower._ahead_of = (5000, 1, 0), 0
    due = session._show_plain(4000, 2)
    assert (due.at, due.slide, due.why) == (4000, 2, "plain")
    parts = (session.follower, session.timekeeper, session.proof, session.in_song)
    assert [part.shown for part in parts] == [2] * 4 and session.screen == 2
    assert session._blanks == [] and session.follower._plan is session.follower._ahead_of is None


def test_of_two_slides_with_the_same_words_the_next_one_in_the_plan_comes_up():
    texts = {0: GRACE[0], 1: GRACE[1], 2: GRACE[2], 3: GRACE[1]}
    session = Session(Song(texts, [0, 1, 2, 3]), 0)
    session.moved(2)
    assert session._show_plain(4000, 1).slide == 3


# --- where the sections end ---------------------------------------------------------------------------------------


def follower(sections=None) -> Follower:
    texts = {k: clean(text) for k, text in GRACE.items()}
    return Follower(texts, [0, 1, 2, 3], sections=sections)


def next_after(follower: Follower, place: int) -> np.ndarray:
    """How the belief is spread over the places to come, one instant after the last letter of `place`."""
    nothing, on = np.zeros(len(follower.symbols)), np.zeros(len(follower.symbols))
    on[follower.last[place]] = 1
    silence = np.full((1, 32), -9.0)
    silence[0, 0] = -0.05
    before = follower._advance(on, nothing, np.zeros(len(follower.chain)), 0.0, silence, 0)[2]
    return before / before.sum()


def test_the_plan_is_expected_to_hold_less_often_at_the_end_of_a_section():
    assert follower([0, 2])._holds.tolist() == [0.98, 0.85, 0.98, 0.85]
    inside, at_end = next_after(follower([0, 2]), 0)[1], next_after(follower([0, 2]), 1)[2]
    assert at_end < 0.9 < 0.98 < inside


def test_at_its_end_a_section_is_begun_again_rather_than_its_middle():
    texts = {k: clean(text) for k, text in {**GRACE, 4: "praise god praise god", 5: "amen"}.items()}
    share = Follower(texts, [0, 1, 2, 3, 4, 5], sections=[0, 3, 5])._spread(2)
    assert share.sum() == pytest.approx(1)
    assert share[0] > share[1] and share[2] > share[1]
    assert share[5] > share[4]  # the start of another section


def test_without_sections_the_plan_holds_equally_often_everywhere():
    for unknown in (None, []):
        plain = follower(unknown)
        assert plain._holds.tolist() == [0.97] * 4
        # Half to the next slide of the deck, the rest to all alike.
        assert plain._usual[1].tolist() == [0.125, 0.125, 0.625, 0.125]


def test_a_section_begins_at_its_first_slide_with_words():
    texts = {0: " ", 1: GRACE[0], 2: GRACE[1], 3: "", 4: GRACE[2]}
    session = Session(Song(texts, [0, 1, 2, 3, 4], sections=[0, 3]), 1)
    assert session.follower._starts == [0, 2]
