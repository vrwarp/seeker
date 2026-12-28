"""After a long instrumental a slide comes up as soon as the follower is very sure of it."""

import numpy as np
import pytest
from singer import GRACE, rough, sing, windows

from seeker_ears.checks import InSong, Proof
from seeker_ears.follower import SLIDE_END, Report
from seeker_ears.session import Session, Song
from seeker_ears.timekeeper import Due


def at(slide: int, word: int = 1, sure: float = 0.9) -> Report:
    return Report(1000, slide, word, sure, 0.0)


def waiting(report: Report, closed: bool = False) -> tuple[InSong, list[Due]]:
    """Slide 1 is wanted, and none of the song's words were heard for a long time."""
    check = InSong([0, 1, 2], 0)
    check.closed = closed
    assert check.want(Due(500, 1, "heard")) == []
    check.follows(report)
    return check, check.hear(1000, 0)


def test_a_slide_the_follower_is_very_sure_of_needs_no_nine_letters():
    check, shows = waiting(at(1))
    assert [(due.at, due.slide, due.why) for due in shows] == [(1000, 1, "heard")]
    assert check.shown == 1 and not check.open


@pytest.mark.parametrize("report", [at(1, sure=0.89), at(1, word=0), at(1, word=SLIDE_END), at(2)])
def test_less_than_that_waits_for_the_letters(report):
    check, shows = waiting(report)
    assert shows == []
    assert [due.slide for due in check.hear(2000, 9)] == [1]


def test_it_counts_only_in_the_step_it_was_so():
    check, _ = waiting(at(2))
    check.follows(at(1, sure=0.5))
    assert check.want(Due(1500, 1, "heard")) == []


def test_talk_still_holds_everything():
    check, shows = waiting(at(1), closed=True)
    assert shows == []
    check.closed = False
    assert [due.slide for due in check.hear(2000, 0)] == [1]


# --- in the whole of it -------------------------------------------------------------------------------------------


def follow(scores: np.ndarray, order: list[int]) -> tuple[Session, list[tuple[float, int]], list[Report]]:
    session, shown, reports = Session(Song(GRACE, order), 0), [], []
    for t, rows in windows(scores):
        if step := session.hear(t, rows):
            shown += [(due.at, due.slide) for due in step.due if due.slide is not None]
            reports.append(step.report)
    return session, shown, reports


def test_the_next_slide_comes_up_though_nine_letters_in_a_row_are_never_heard():
    session, shown, _ = follow(np.concatenate([rough(GRACE[0], 35_000), rough(GRACE[1], 800)]), [0, 1, 2])
    assert not session.in_song._lately
    assert [slide for _, slide in shown][:1] == [1]


def test_a_move_nobody_planned_still_needs_its_nine_letters():
    proof = Proof([0, 1, 2, 3], {k: 40 for k in GRACE}, 0)
    assert proof.want(Due(500, 3, "heard")) == []
    assert proof.hear(1000, {3: 8}) == []
    assert [due.slide for due in proof.hear(2000, {3: 9})] == [3]


def test_or_it_is_plainly_heard_for_two_steps():
    # Never nine letters in a row, but five. Being very sure once is not enough.
    scores = np.concatenate([sing([(GRACE[0], 800)])[0], rough(GRACE[3], 800)])
    _, shown, reports = follow(scores, [0, 1, 2, 3])
    plain = [r.now for r in reports if r.slide == 3 and r.sure >= 0.8 and r.word >= 1]
    assert [at for at, slide in shown if slide == 3] == [plain[1]]


def test_with_fewer_letters_in_a_row_than_five_it_does_not_come_up():
    # The pause is there because both slides have the word "grace", which is five letters.
    scores = np.concatenate([sing([(GRACE[0], 800)])[0], rough(GRACE[3], 9000, every=4)])
    _, shown, reports = follow(scores, [0, 1, 2, 3])
    assert sum(r.slide == 3 and r.sure >= 0.9 and r.word >= 1 for r in reports) >= 2
    assert 3 not in [slide for _, slide in shown]
