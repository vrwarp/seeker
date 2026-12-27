import numpy as np
import pytest
from singer import GRACE, WORD_MS, click, sing, windows

from seeker_ears.letters import Evidence, clean
from seeker_ears.session import Session, Song
from seeker_ears.tempo import Tempo


def follow(song: Song, parts, shown=0, measure=None, during=None):
    """Sing the parts and return what came up and when, and when each part began."""
    scores, began = sing(parts)
    session = Session(song, shown)
    if measure:
        session.tempo.measure = lambda now: measure
    out = []
    for t, rows in windows(np.concatenate([scores, sing([("", 6000)])[0]])):
        if during:
            during(session, t)
        step = session.hear(t, rows)
        if step:
            assert all(due.at >= step.report.now for due in step.due), "nothing may be due in the past"
            out += [(due.at, due.slide) for due in step.due]
    return out, began


# A slide that is over is followed by the next one planned, sung or not: it has to be up before its first word.


def test_shows_each_slide_before_its_first_word():
    parts = [(GRACE[k], 800) for k in (0, 1, 2, 3)]
    shown, began = follow(Song(GRACE, [0, 1, 2, 3]), parts)
    assert [slide for _, slide in shown] == [1, 2, 3]
    for (at, _), start in zip(shown, began[1:]):
        assert -2000 < at - start < 300


def test_goes_where_the_singing_goes_when_the_plan_is_wrong():
    parts = [(GRACE[k], 800) for k in (0, 1, 3)]
    shown, began = follow(Song(GRACE, [0, 1, 2, 3]), parts)
    assert shown[-1][1] == 3
    assert shown[-1][0] - began[2] < 6000


def test_other_words_bring_up_no_slide():
    talk = (
        "let us pray together for the people of this city and give thanks for all that we have been given today friends"
    )
    shown, _ = follow(Song(GRACE, [0, 1, 2, 3]), [(talk, 500), (talk, 500)])
    assert [slide for _, slide in shown] == [None]  # nobody reads along with a prayer


def test_a_marked_break_takes_the_words_off_and_the_next_slide_waits_for_its_measures():
    measure = 2000
    parts = [(GRACE[0], 800), (GRACE[1], 800), (GRACE[2], 4 * measure), (GRACE[3], 800)]
    song = Song(GRACE, [0, 1, 2, 3], {(1, 2): 1})
    shown, began = follow(song, parts, measure=measure)
    assert [slide for _, slide in shown] == [1, None, 2, 3]
    words = len(clean(GRACE[1]).split())
    over = began[1] + words * WORD_MS
    assert over < shown[1][0] < over + 3000
    assert -2000 < shown[2][0] - began[2] < 100


def test_a_break_twice_as_long_waits_twice_as_long():
    measure = 2000
    parts = [(GRACE[0], 800), (GRACE[1], 800), (GRACE[2], 8 * measure)]
    shown, began = follow(Song(GRACE, [0, 1, 2], {(1, 2): 2}), parts, measure=measure)
    assert [slide for _, slide in shown] == [1, None, 2]
    assert -2500 < shown[2][0] - began[2] < 100


def test_a_repeat_spelled_out_in_the_deck_goes_to_the_copy_that_is_next():
    # Slides 1 and 3 have the same words, as a presenter lists a chorus that comes twice.
    texts = {0: GRACE[0], 1: GRACE[1], 2: GRACE[2], 3: GRACE[1]}
    shown, _ = follow(Song(texts, [0, 1, 2, 3]), [(texts[k], 800) for k in range(4)])
    assert [slide for _, slide in shown] == [1, 2, 3]


def test_a_person_is_followed():
    # The song is begun at its third slide: somebody puts it up.
    def during(session, t):
        if t == 2000:
            session.moved(2)

    shown, _ = follow(Song(GRACE, [0, 1, 2, 3]), [(GRACE[2], 3000), (GRACE[3], 800)], during=during)
    assert [slide for _, slide in shown] == [3]


def test_a_slide_that_did_not_come_up_is_asked_for_again():
    asked = []

    def during(session, t):
        if session.screen == 1 and not asked:
            asked.append(t)
            session.screen_is(0)

    shown, _ = follow(Song(GRACE, [0, 1, 2, 3]), [(GRACE[k], 800) for k in (0, 1, 2)], during=during)
    assert [slide for _, slide in shown] == [1, 1, 2, 3]


def test_with_nothing_on_screen_the_first_slide_comes_up_when_it_is_sung():
    shown, _ = follow(Song(GRACE, [0, 1, 2, 3]), [(GRACE[0], 800), (GRACE[1], 800)], shown=None)
    assert [slide for _, slide in shown] == [0, 1, 2]


def test_a_blank_slide_on_screen_is_no_place_in_the_song():
    song = Song({**GRACE, 7: " \n"}, [0, 1, 2, 3])
    shown, _ = follow(song, [(GRACE[0], 800), (GRACE[1], 800)], during=lambda s, t: s.moved(7) if t == 1000 else None)
    assert [slide for _, slide in shown] == [0, 1, 2]


def test_a_song_without_words_is_refused():
    with pytest.raises(ValueError, match="no slide"):
        Session(Song({0: "  ", 1: "123"}, [0, 1]))


def test_evidence_counts_letters_in_a_row():
    evidence = Evidence({k: clean(text) for k, text in GRACE.items()})
    scores, _ = sing([("how sweet the sound", 200)])
    for t, rows in windows(np.concatenate([scores, sing([("", 1000)])[0]])):
        song, slides = evidence.hear(t, rows)
    assert song == slides[0] == len("howsweetthesound")
    assert slides[3] < 9


@pytest.mark.parametrize("beat", [600, 750, 930])
def test_tempo_finds_the_beat(beat):
    tempo = Tempo()
    sound = click(30, beat)
    for at in range(0, len(sound), 16_000):
        tempo.hear(sound[at : at + 16_000])
    assert tempo.measure(30_000) == pytest.approx(4 * beat, rel=0.02)
    assert tempo.measure(5000) is None


def test_a_break_belongs_to_its_place_and_not_to_every_time_the_two_slides_meet():
    # Verse and chorus twice; the band plays alone only the second time between them.
    texts = {0: GRACE[0], 1: GRACE[1], 2: GRACE[0], 4: GRACE[1]}
    parts = [(GRACE[0], 800), (GRACE[1], 800), (GRACE[0], 800), (GRACE[1], 8000)]
    shown, _ = follow(Song(texts, [0, 1, 2, 4], {(2, 4): 1}), parts, measure=2000)
    assert [slide for _, slide in shown] == [1, 2, None, 4]


def test_an_empty_slide_put_up_by_a_person_during_a_slide_does_not_bring_its_words_back():
    def during(session, t):
        if t == 8000:
            session.moved(9)

    shown, _ = follow(Song(GRACE, [0, 1, 2, 3]), [(GRACE[0], 800), (GRACE[1], 800)], during=during)
    assert [slide for _, slide in shown].count(1) == 1
    assert [slide for _, slide in shown] == [1, 2]


PRAYER = (
    "lord we come before you today and we ask that you would be near to every family here and give them rest and joy "
    "how sweet the sound of your people we pray for those who could not be with us and for the work of their hands"
)


def test_a_prayer_takes_the_words_off_and_brings_no_slide_back_even_when_it_quotes_the_song():
    parts = [(GRACE[0], 800), (GRACE[1], 800), (PRAYER, 3000)]
    shown, began = follow(Song(GRACE, [0, 1]), parts)
    assert [slide for _, slide in shown] == [1, None]
    assert began[2] < shown[-1][0] < began[2] + 12_000


def test_the_words_come_back_when_the_singing_does():
    texts = {0: GRACE[0], 1: GRACE[1] + " " + GRACE[3], 2: GRACE[2]}
    parts = [(texts[0], 800), (PRAYER, 3000), (texts[1], 800), (texts[2], 800)]
    shown, began = follow(Song(texts, [0, 1, 2]), parts)
    after = [(at, slide) for at, slide in shown if at > began[2]]
    assert None in [slide for _, slide in shown]
    assert after[0][1] == 1 and after[0][0] < began[2] + 6000
    assert after[-1][1] == 2


def over(parts, order=(0, 1, 2)):
    scores, began = sing([*parts, ("", 8000)])
    session = Session(Song(GRACE, list(order)), 0)
    said = [t for t, rows in windows(scores) if (step := session.hear(t, rows)) and step.over]
    return said, began


def test_the_song_is_over_a_moment_after_its_last_slide_and_not_before():
    parts = [(GRACE[k], 800) for k in (0, 1, 2)]
    said, began = over(parts)
    end = began[2] + len(clean(GRACE[2]).split()) * WORD_MS
    assert said and end + 2000 < said[0] < end + 6000


def test_the_song_is_not_over_when_its_end_is_sung_again():
    said, began = over([(GRACE[k], 800) for k in (0, 1, 2, 2)])
    assert said and said[0] > began[3]


def test_a_last_slide_that_is_also_the_first_chorus_does_not_end_the_song_early():
    # The chorus is sung and then the band plays for ten seconds: the rest was never up, so this is not the end.
    said, _ = over([(GRACE[0], 800), (GRACE[1], 10_000)], order=(0, 1, 2, 1))
    assert said == []


def test_hearing_the_next_song_ends_this_one_whatever_slide_is_up():
    following = "what a friend we have in jesus all our sins and griefs to bear"
    song = Song(GRACE, [0, 1, 2], next=[following])
    scores, _ = sing([(GRACE[0], 800), (following, 800)])
    session = Session(song, 0)
    assert any(step.over for t, rows in windows(scores) if (step := session.hear(t, rows)))
