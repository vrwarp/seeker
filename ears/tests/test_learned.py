import numpy as np

from seeker_ears.chords import HOP_MS
from seeker_ears.learned import EARLY_MS, LATE_MS, MOMENTS, Heard, Learned, Trees, sounded_like_now
from seeker_ears.timekeeper import AHEAD_MS

RNG = np.random.default_rng(1)


def music(seconds: int) -> np.ndarray:
    """Chord colours that change every second."""
    return np.repeat(RNG.random((seconds, 24)), int(1000 / HOP_MS), axis=0).astype(np.float32)


def heard(**known) -> Heard:
    """In a slide of eight words that began at 40 s; the slides before it began every 8 s."""
    facts = dict(now=46_000, began=40_000.0, count=8, furthest=6, last=45_500.0, ended=None, at_furthest=45_500.0)
    facts |= dict(gap=500.0, pace=600.0, measure=2000.0, lengths=[8000.0] * 5, again=[], rule=48_000.0)
    return Heard(**facts | dict(starts=[0.0, 8000, 16_000, 24_000, 32_000, 40_000]) | known)


def test_the_place_that_sounded_like_now_is_found():
    verse, other = music(20), music(15)
    found = sounded_like_now(np.concatenate([verse, other, verse[: int(12_000 / HOP_MS)]]), 8)
    assert abs(found[0][1] - 12_000) <= 100 and found[0][0] > 0.9


def test_a_song_that_has_just_begun_has_no_earlier_place():
    assert sounded_like_now(music(9), 8) == []


def test_every_signal_the_trees_ask_for_is_given_with_and_without_a_measure():
    learned = Learned(lambda: music(46))
    for measure in (2000.0, None):
        signals = learned._signals(heard(measure=measure))
        assert set(learned._trees.signals) <= set(signals)
        assert all(np.shape(signals[name]) == MOMENTS.shape for name in learned._trees.signals)


def test_chances_are_chances_even_when_nothing_is_known():
    trees = Trees()
    chances = trees.chances(np.full((3, len(trees.signals)), np.nan))
    assert ((chances > 0) & (chances < 1)).all()


def test_the_slide_is_up_shortly_before_the_next_one_is_due():
    """Last words, whole measures and the usual length all say 48 s."""
    up, sure = Learned(lambda: music(46)).when(heard())
    assert 46_600 <= up <= 47_600 and sure > 0.5


class Unsure(Trees):
    """Any moment is as likely as any other."""

    def chances(self, x: np.ndarray) -> np.ndarray:
        return np.full(len(x), 1 / len(x))


def test_without_a_rule_it_speaks_only_when_it_is_sure():
    learned = Learned(lambda: music(46), Unsure())
    assert learned.when(heard(rule=None)) is None
    assert learned.when(heard())[1] < 0.5


class About(Trees):
    """The next slide begins at 48 s, give or take half a second."""

    def chances(self, x: np.ndarray) -> np.ndarray:
        bell = np.exp(-0.5 * ((46_000 + MOMENTS - 48_000) / 500) ** 2)
        return bell / bell.sum()


def test_it_leaves_room_on_both_sides_of_the_moment_a_slide_should_be_up():
    assert (LATE_MS + EARLY_MS) / 2 == AHEAD_MS == 900
    up, _ = Learned(lambda: music(46), About()).when(heard())
    # A little earlier than the middle: late is worse than early.
    assert 48_000 - 1200 <= up <= 48_000 - AHEAD_MS
