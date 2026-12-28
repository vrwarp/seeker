"""When a slide began is when its first word was heard, not when the follower expected it."""

import numpy as np
from singer import GRACE, sing, windows

from seeker_ears.follower import SLIDE_END, Report
from seeker_ears.letters import Evidence, clean
from seeker_ears.timekeeper import Timekeeper

WORDS = {0: 4, 1: 4, 2: 4, 3: 4}


def evidence(parts) -> tuple[Evidence, list[int]]:
    scores, began = sing(parts)
    heard = Evidence({k: clean(text) for k, text in GRACE.items()})
    for t, rows in windows(np.concatenate([scores, sing([("", 2000)])[0]])):
        heard.hear(t, rows)
    return heard, began


def test_the_first_word_is_found_after_the_rest_before_it():
    heard, began = evidence([(GRACE[0], 800), (GRACE[1], 4000)])
    assert heard.opening(1, began[1] - 3000, began[1] + 2000) == began[1]


def test_nothing_is_found_where_nobody_sings():
    heard, began = evidence([(GRACE[0], 800), (GRACE[1], 4000)])
    assert heard.opening(1, began[1] - 3000, began[1] - 100) is None


def sung(place: int, at: int, words: int = 4) -> list[tuple[int, int, int]]:
    """A slide of short words, 400 ms each, and its end."""
    return [(at + 400 * w, place, w) for w in range(words)] + [(at + 400 * words, place, SLIDE_END)]


def gaps(opening) -> list[float]:
    """Slides end, the follower goes on to the next one at once, and that is sung only 2.4 s later."""
    keeper = Timekeeper([0, 1, 2, 3], 4, WORDS, opening=opening)
    trail = []
    for place in range(4):
        at = 1000 + 4000 * place
        first, *rest = sung(place, at)
        trail += [(first[0] - (2300 if place else 0), *first[1:]), *rest]
    keeper.decide(Report(20_000, 3, 3, 0.9, 0.0, [], 0, trail), None, {})
    return keeper._gaps


def test_a_rest_is_as_long_as_nobody_sang():
    assert gaps(None) == [100, 100, 100]
    assert gaps(lambda slide, since, until: 1000 + 4000 * slide) == [2400, 2400, 2400]


def test_what_was_found_once_stays_when_the_letters_are_forgotten():
    known = [3400]
    keeper = Timekeeper([0, 1], 2, WORDS, opening=lambda *_: known.pop() if known else None)
    keeper.decide(Report(6000, 0, 3, 0.9, 0.0, [], 0, sung(0, 3000)), None, {})
    assert [keeper._began(keeper._visits[0]) for _ in range(2)] == [3400, 3400]
    assert not known


# --- a slide of two words that is also inside another ---------------------------------------------------------------


def up_after_the_tag(chain: list[int], tag_place: int, before: int) -> list[int | None]:
    """The tag (slide 1, two words) is up and heard at `tag_place`, after the slide at place `before`."""
    keeper = Timekeeper(chain, len(chain), {0: 4, 1: 2, 2: 4, 3: 4}, shown=1)
    trail = sung(before, 1000) + sung(tag_place, 3000, 2)
    shown = []
    for now in range(4000, 9000, 1000):
        event = [(now, chain[tag_place + 1])] if now == 4000 else []
        shown += keeper.decide(Report(now, 1, 1, 0.9, 0.0, event, 0, trail), None, {})
    return [due.why for due in shown if due.slide is not None]


def test_a_tag_in_its_planned_place_is_followed_in_time():
    assert up_after_the_tag([0, 1, 2, 3, 1], tag_place=1, before=0) == ["end"]


def test_nothing_is_timed_from_a_tag_heard_out_of_its_place():
    assert up_after_the_tag([0, 1, 2, 3, 1], tag_place=1, before=3) == ["waited"]


# --- how long before the first word --------------------------------------------------------------------------------


def test_a_slide_is_up_nine_tenths_of_a_second_before_its_first_word():
    keeper = Timekeeper([0, 1], 2, WORDS, earlier=lambda *_: 7500.0)
    shown = []
    for now in range(4000, 8000, 1000):
        shown += keeper.decide(Report(now, 0, 3, 0.9, 0.0, [], 0, sung(0, 3000)), None, {})
    assert [(due.at, due.slide) for due in shown] == [(6600, 1)]
