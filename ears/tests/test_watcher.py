import numpy as np
import pytest
from singer import GRACE, sing
from test_service import FOUNT, Day

from seeker_ears.chords import HOP_MS
from seeker_ears.earlier import Recording
from seeker_ears.letters import clean
from seeker_ears.service import Service
from seeker_ears.session import Belief, Song
from seeker_ears.watcher import Trees, Watcher, _Before, fits

SECOND = np.zeros(16_000, np.float32)


class Fixed:
    """In place of a learned model: the slides it is to find likely, by their fit to the letters, or one answer."""

    def __init__(self, answer):
        self.answer = answer

    def likely(self, signs):
        return np.array([self.answer(row) for row in signs])


def best_fit(row) -> float:
    return 0.95 if row[2] > 0.3 else 0.05  # fits the last three seconds much better than what is up


def watcher(which=lambda row: 0.0, wrong=lambda row: 0.0) -> Watcher:
    made = Watcher()
    made._which, made._wrong = Fixed(which), Fixed(wrong)
    return made


def belief(slide: int = 0) -> Belief:
    return Belief({slide: (0.9, 0.0)}, 0.05, slide, 3, 0.9, False, 0, True)


class Room:
    """Seconds of singing, given to a watcher alone."""

    def __init__(self, made: Watcher, song: Song | None = None):
        self.watcher, self.song = made, song or Song(dict(GRACE), list(GRACE))
        self.now, self.rows = 0, sing([("", 4000)])[0]
        self.changes: list[tuple[int, int | None, str]] = []

    def hear(self, *parts: tuple[str, int]):
        scores = sing(list(parts))[0]
        for at in range(0, len(scores) // 50 * 50, 50):
            self.rows = np.concatenate([self.rows, scores[at : at + 50]])[-200:]
            self.now += 1
            self.watcher.hear(self.now, self.rows, SECOND)
            change = self.watcher.step(self.now, 5, self.song, belief(), False)
            if change:
                assert change.song == 5
                self.changes.append((self.now, change.slide, change.why))


def test_a_text_that_is_sung_fits_better_than_another():
    scores = sing([(GRACE[1], 0)])[0][-150:]
    of = fits(scores, [clean(text) for text in GRACE.values()])
    assert of.argmax() == 1 and of[1] > np.delete(of, 1).max() + 0.5


def test_from_the_start_only_a_beginning_fits():
    texts = [clean(text) for text in GRACE.values()]
    begins, middle = sing([(GRACE[2], 0)])[0][:80], sing([(GRACE[2], 0)])[0][80:160]
    assert fits(begins, texts, True)[2] > fits(middle, texts, True)[2] + 0.5


def test_the_slide_that_is_sung_replaces_a_wrong_one_and_goes_when_it_is_over():
    room = Room(watcher(best_fit))
    room.watcher.shown(5, 0, 0, "heard")
    room.hear(("", 8000), (GRACE[2], 0))
    assert [change[1:] for change in room.changes] == [(2, "watched")]
    room.hear((GRACE[0], 0))
    assert room.changes[1][1:] == (0, "back")


def test_seekers_own_next_slide_ends_whatever_was_put_up():
    room = Room(watcher(best_fit))
    room.watcher.shown(5, 0, 0, "heard")
    room.hear(("", 8000), (GRACE[2], 0))
    room.watcher.shown(5, 2, room.now, "heard")
    room.hear((GRACE[2], 0))
    assert len(room.changes) == 1


def test_a_wrong_slide_comes_off_in_a_pause_until_somebody_sings():
    room = Room(watcher(wrong=lambda row: 0.55))
    room.hear((GRACE[0], 8000))
    room.watcher.shown(5, 0, room.now - 10, "heard")
    room.hear(("", 6000))
    room.hear((GRACE[0], 0))
    assert [change[1:] for change in room.changes] == [(None, "doubted"), (0, "sung")]


def test_a_slide_that_has_just_come_up_needs_more_doubt():
    def off(likely: float) -> list:
        room = Room(watcher(wrong=lambda row: likely))
        room.hear((GRACE[0], 8000), ("", 1000))
        room.watcher.shown(5, 1, room.now - 1, "pace")
        room.hear(("", 5000))
        return room.changes

    assert off(0.55) == [] and off(0.65)[0][1:] == (None, "doubted")


def test_a_first_slide_waits_for_its_song():
    room = Room(watcher(wrong=lambda row: 1.0))
    room.watcher.shown(5, 0, 0, "opening")
    room.hear(("", 30_000))
    assert room.changes == []


def test_a_person_is_not_contradicted_until_seeker_goes_on():
    room = Room(watcher(best_fit, lambda row: 1.0))
    room.watcher.person(5, 0, 0)
    room.hear(("", 10_000), (GRACE[2], 0), ("", 5000))
    assert room.changes == []
    room.watcher.shown(5, 0, room.now, "heard")
    room.hear((GRACE[2], 0))
    assert room.changes[0][1:] == (2, "watched")


def test_no_lyrics_over_what_is_no_song():
    room = Room(watcher(best_fit, lambda row: 1.0))
    room.watcher.shown(5, 0, 0, "heard")
    room.watcher.nothing_of_a_song()
    room.hear(("", 10_000), (GRACE[2], 0), ("", 5000))
    assert room.changes == []


def test_the_chords_of_an_earlier_day_tell_the_slides_apart():
    random = np.random.default_rng(3)
    chords = np.repeat(random.random((60, 24)), int(1000 / HOP_MS), axis=0).astype(np.float32)
    recording = Recording(chords, [(clean(GRACE[0]), 0), (clean(GRACE[1]), 20_000), (clean(GRACE[2]), 40_000)])
    before = _Before(recording.rows, [(0, 0), (1, 20_000), (2, 40_000)])
    for _ in range(20):
        best = np.full(4, np.nan, np.float32)
        before.hear(recording.rows[30 * 20 : 36 * 20], best)
    assert np.nanargmax(best) == 1 and np.isnan(best[3])


def test_the_kept_models_answer_with_and_without_what_is_not_known():
    made = Watcher()
    for trees, columns in ((made._which, 53), (made._wrong, 26)):
        assert isinstance(trees, Trees)
        for row in (np.zeros((3, columns)), np.full((3, columns), np.nan)):
            assert ((trees.likely(row) > 0) & (trees.likely(row) < 1)).all()


def test_in_a_pause_the_way_of_the_band_counts_too():
    asked = []
    room = Room(watcher(wrong=lambda row: asked.append(row) or 0.0))
    room.hear((GRACE[1], 4000))
    room.watcher.shown(5, 1, room.now, "heard")
    room.hear((GRACE[1], 8000))
    room.watcher.shown(5, 0, room.now, "heard")
    room.hear((GRACE[0], 0), ("", 20_000))
    recordings, today = asked[-1][16:21], asked[-1][21:]
    assert np.isnan(recordings).all() and np.isfinite(today).all()
    # What is up now was up in some of the seconds before, and followed slide 1 in others.
    assert 0 < today[1] < 1 and 0 < today[2] < 1


def test_what_was_up_in_another_song_is_forgotten():
    made = watcher()
    room = Room(made)
    made.shown(5, 0, 0, "heard")
    room.hear((GRACE[0], 8000))
    room.song = Song(dict(FOUNT), list(FOUNT))
    made.shown(5, 1, room.now, "opening")
    room.hear((FOUNT[1], 0))
    assert [slide for _, _, slide in made._shown] == [1]


def service_with(made) -> Day:
    day = Day()
    songs = [(n, Song(dict(s), list(s))) for n, s in enumerate((GRACE, FOUNT))]
    day.service = Service(songs, 2, watcher=made)
    return day


def test_a_service_shows_what_the_watcher_puts_up_and_follows_on_as_before():
    plain, watched = service_with(None), service_with(watcher(best_fit))
    for day in (plain, watched):
        day.quiet(6)
        day.sung(0)
        day.quiet(12)
        day.sung(1)
    own = [show for show in watched.shows if show in plain.shows]
    assert own == plain.shows


@pytest.mark.parametrize("part", ["offering", "sermon"])
def test_nothing_is_changed_once_something_else_has_the_screen(part):
    day = service_with(watcher(best_fit, lambda row: 1.0))
    day.quiet(6)
    day.sung(0, [0, 1])
    day.service.opened(part)
    before = len(day.shows)
    day.service._look_again(day.rows, SECOND, [])
    assert day.service._watcher._up is None
    assert len(day.shows) == before


def test_a_watcher_that_breaks_does_not_end_the_service():
    class Broken(Watcher):
        def step(self, *_):
            raise ValueError("no")

    day = service_with(Broken())
    day.quiet(6)
    day.sung(0)
    assert day.service.watcher_failed == "ValueError: no"
    assert day.up == (0, 3)
