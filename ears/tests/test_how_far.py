"""How far the song got: a section repeated against the plan does not send it back to the start."""

import numpy as np
import pytest
from singer import GRACE, sing, windows

from seeker_ears.follower import Follower
from seeker_ears.letters import clean
from seeker_ears.session import Session, Song

DANGERS = "Through many dangers toils and snares I have already come"
TEXTS = {**GRACE, 4: DANGERS, 5: "When we have been there ten thousand years bright shining as the sun"}
PLAN = [0, 1, 2, 3, 1, 4]
"""Slide 1 comes twice: slide 2 follows it the first time, slide 4 the second."""


def follow(parts, plan=PLAN, shown=0, person=None):
    """What came up. `person`: before which part somebody puts which slide up."""
    scores, began = sing(parts)
    session = Session(Song(TEXTS, plan), shown)
    moves = {began[part] - began[part] % 1000: slide for part, slide in (person or {}).items()}
    out = []
    for t, rows in windows(np.concatenate([scores, sing([("", 3000)])[0]])):
        if t in moves:
            session.moved(moves[t])
        if step := session.hear(t, rows):
            out += [due.slide for due in step.due if due.slide is not None]
    return out


def slides(*numbers: int) -> list[tuple[str, int]]:
    return [(TEXTS[k], 800) for k in numbers]


def places(plan: list[int], parts, person=None) -> list[int]:
    """The places the follower was on, once a word was sung there, in order. `person`: as above."""
    scores, began = sing(parts)
    follower = Follower({k: clean(text) for k, text in TEXTS.items()}, plan)
    moves = {began[part] - began[part] % 1000: slide for part, slide in (person or {}).items()}
    out = []
    for t, rows in windows(scores):
        if t in moves:
            follower.moved(moves[t])
        report = follower.hear(t, rows)
        if report and report.sure > 0.9 and report.word >= 1:
            place = report.trail[-1][1]
            if not out or out[-1] != place:
                out.append(place)
    return out


def test_after_a_repeat_nobody_planned_the_song_goes_on_from_the_furthest_place():
    # The first verse is sung again after the third. What follows is the second chorus, not the first.
    assert follow(slides(0, 1, 2, 3, 0, 1, 4)) == [1, 2, 3, 1, 0, 1, 4]


def test_the_belief_is_on_the_later_place_from_then_on():
    assert places(PLAN, slides(0, 1, 2, 3, 0, 1, 4)) == [0, 1, 2, 3, 0, 4, 5]


def test_a_glance_at_a_later_slide_is_no_progress():
    # A few words are like slide 3. The song is still at its start: the first slide 1 follows, with slide 2 behind it.
    glance = " ".join(TEXTS[3].split()[:3])
    assert places(PLAN, [*slides(0), (glance, 800), *slides(0, 1, 2)]) == [0, 3, 0, 1, 2]


def test_a_repeat_the_plan_has_is_not_moved():
    assert places([0, 1, 2, 1, 3], slides(0, 1, 2, 1, 3)) == [0, 1, 2, 3, 4]


def test_a_repeat_that_is_not_what_comes_next_is_not_moved():
    assert places([0, 1, 2, 3, 4], slides(0, 1, 2, 3, 0, 1, 2)) == [0, 1, 2, 3, 0, 1, 2]


@pytest.mark.parametrize("plan, front, after", [([0, 1, 2, 1, 3], 2, 1), (PLAN, 3, 4)])
def test_the_slide_just_before_may_simply_be_sung_again(plan, front, after):
    """On the first slide 1, at its fourth word, when the song had got to `front`: which place is it then?"""
    follower = Follower({k: clean(text) for k, text in TEXTS.items()}, plan)
    nothing, on = np.zeros(len(follower.symbols)), np.zeros(len(follower.symbols))
    on[np.flatnonzero((follower.place_of == 1) & (follower.word_at == 3))[0]] = 1
    follower._on, follower._gap, follower._before, follower._off = on, nothing, np.zeros(len(follower.chain)), 0.0
    follower._settled = (on, nothing, np.zeros(len(follower.chain)), 0.0)
    follower._front = front
    follower._keep_to_front()
    assert follower.place_of[follower._on.argmax()] == after
    assert follower.place_of[follower._settled[0].argmax()] == after


def test_a_person_who_starts_the_song_over_is_believed():
    assert places(PLAN, slides(0, 1, 2, 3, 0, 1, 2), person={4: 0}) == [0, 1, 2, 3, 0, 1, 2]


@pytest.mark.parametrize("shown", [0, 5])
def test_a_slide_outside_the_plan_does_not_count_as_far(shown):
    # Slide 5 is up at the start, and the plan does not have it.
    assert follow(slides(0, 1, 2, 3, 0, 1, 4), shown=shown)[-2:] == [1, 4]
