import numpy as np
import pytest

from seeker_golden.align import FRAME_MS, Heard, follow, place, singable

IDS = {"<pad>": 0, "<s>": 1, "</s>": 2, "<unk>": 3, " ": 4, **{c: i + 5 for i, c in enumerate("abcdefghijklmnopqrstuvwxyz'")}}


def sound(*parts):
    """What the acoustic model would give for (words or seconds of silence), and when each word starts, in ms."""
    rows, starts = [], []

    def frame(symbol):
        row = np.full(len(IDS), np.log(0.02 / len(IDS)))
        row[symbol] = np.log(0.98)
        rows.append(row)

    for part in parts:
        if not isinstance(part, str):
            for _ in range(round(part * 1000 / FRAME_MS)):
                frame(0)
            continue
        for word in part.split():
            starts.append(len(rows) * FRAME_MS)
            for letter in word:
                frame(IDS[letter])
                frame(0)
                frame(0)
            frame(4)
    return np.array(rows), starts


def whole(rows, *parts):
    """All of it written down in one go."""
    return [Heard(0, len(rows) * FRAME_MS, " ".join(p for p in parts if isinstance(p, str)))]


def sing(*parts, slides=None, heard=None, **options):
    rows, starts = sound(*parts)
    got = follow(rows, whole(rows, *(heard or parts)), slides or SLIDES, IDS, **options)
    return got, starts


SLIDES = ["amazing grace how sweet", "i once was lost", "my chains are gone\nset free"]
MANY = "through many dangers toils and snares have we come"


def test_follows_the_singing_wherever_it_goes():
    got, starts = sing(2, SLIDES[0], SLIDES[1], 1, "my chains are gone set free", SLIDES[0], 3, SLIDES[1], 1)
    assert [p.slide for p in got] == [0, 1, 2, 0, 1]
    assert [w.start_ms for p in got for w in p.words] == starts
    assert all(p.confidence > 0.9 for p in got)


def test_the_same_slide_twice_is_two_passages():
    assert [p.slide for p in sing(1, SLIDES[1], SLIDES[1], 1)[0]] == [1, 1]


def test_words_on_no_slide_are_not_forced_onto_one():
    got, starts = sing(1, SLIDES[0], MANY, SLIDES[1], 1, min_ms=1000)
    assert [p.slide for p in got] == [0, None, 1]
    assert got[1].start_ms == starts[4]
    assert got[1].heard == MANY


def test_an_ad_lib_is_not_a_passage():
    assert [p.slide for p in sing(1, SLIDES[0], "oh yes", SLIDES[1], 1, min_ms=0)[0]] == [0, 1]


def test_a_slide_can_be_joined_at_its_second_line_and_left_early():
    got, _ = sing(1, "set free", SLIDES[1], "amazing grace how", 2, SLIDES[1], 1)
    assert [p.slide for p in got] == [2, 1, 0, 1]
    assert [w.text for w in got[0].words] == ["set", "free"]


def test_silence_has_no_passages():
    assert sing(5) == ([], [])


def test_a_word_misheard_is_still_that_word_of_the_slide():
    got, starts = sing(1, SLIDES[0], SLIDES[1], 1, heard=["amazing grays how sweet i once was lost"])
    assert [p.slide for p in got] == [0, 1]
    assert [w.text for p in got for w in p.words] == "amazing grace how sweet i once was lost".split()
    assert [w.start_ms for p in got for w in p.words] == pytest.approx(starts, abs=100)


@pytest.mark.parametrize(
    "heard",
    [
        "grace how sweet i was lost",
        "raising grace how sweet eye once was lost",
        "amazing grace how i once was",
        "a may sing grace how sweet once was lost",
    ],
)
def test_words_not_heard_are_looked_for_in_the_letters(heard):
    # The first word decides whether the slide came in time, so it must not be the first one that was made out.
    got, starts = sing(1, SLIDES[0], 1, SLIDES[1], 1, heard=[heard])
    assert [p.slide for p in got] == [0, 1]
    assert [" ".join(w.text for w in p.words) for p in got] == SLIDES[:2]
    assert [w.start_ms for p in got for w in p.words] == pytest.approx(starts, abs=100)


def test_a_clear_first_word_counts_though_the_next_is_slurred():
    slides = [*SLIDES, "come thou fount of every blessing"]
    got, starts = sing(1, "come dow fount of every blessing", 1, slides=slides, heard=["fount of every blessing"])
    assert [p.slide for p in got] == [3]
    assert (got[0].words[0].text, got[0].start_ms) == ("come", starts[0])


def test_another_word_sung_for_the_first_of_a_slide_is_where_it_starts():
    slides = ["you walk beside the river", SLIDES[1]]
    got, starts = sing(1, SLIDES[1], 1, "we walk beside the river", 1, slides=slides)
    assert [p.slide for p in got] == [1, 0]
    assert got[1].start_ms == starts[4]
    assert [w.text for w in got[1].words] == "you walk beside the river".split()
    # A word before the slide's own first one is not part of it.
    got, starts = sing(1, "oh you walk beside the river", 1, slides=slides)
    assert got[0].start_ms == starts[1]


def test_a_first_letter_hardly_heard_is_not_looked_for_far_away():
    """The end of a long "all" sounded a little like the start of the "and" that came a second and a half later."""
    rows, starts = sound(1, SLIDES[1], 2, "and lanterns glow softly", 1)
    a, n = starts[4] // FRAME_MS, starts[4] // FRAME_MS + 3
    rows[a] = rows[a + 1]
    rows[a - 75, IDS["a"]] = np.log(0.04)
    got = follow(rows, whole(rows, SLIDES[1], "and lanterns glow softly"), [*SLIDES, "and lanterns glow softly"], IDS)
    assert [p.slide for p in got] == [1, 3]
    assert got[1].start_ms == pytest.approx(n * FRAME_MS, abs=300)
    assert got[1].words[0].text == "and"
    # A letter that is heard may be held as long as they like.
    rows, starts = sound(1, SLIDES[1], 1)
    held = np.insert(rows, starts[0] // FRAME_MS + 1, np.repeat(rows[:1], 75, axis=0), axis=0)
    assert follow(held, whole(held, SLIDES[1]), SLIDES, IDS)[0].start_ms == starts[0]


def test_words_not_sung_are_not_made_up():
    got, starts = sing(1, "grace how sweet", 1, SLIDES[1], 1)
    assert [" ".join(w.text for w in p.words) for p in got] == ["grace how sweet", SLIDES[1]]
    assert [w.start_ms for p in got for w in p.words] == starts
    # Something else was sung there.
    got, _ = sing(1, "oh lord grace how sweet", 1, SLIDES[1], 1)
    assert got[0].words[0].text == "grace"


def test_slides_that_differ_by_one_word_are_told_apart_by_it():
    he, you = "if he painted the fence to be green", "if you painted the fence to be green"
    assert [p.slide for p in sing(1, he, you, you, he, 1, slides=[he, you])[0]] == [0, 1, 1, 0]


def test_a_few_words_from_the_end_of_a_slide_are_not_that_slide():
    long = "when we've been there ten thousand years\nbright shining as the sun\nwe'll sing his praise"
    got, _ = sing(1, SLIDES[0], "sing his praise", SLIDES[1], 1, slides=[*SLIDES, long])
    assert [p.slide for p in got] == [0, 1]
    # A slide of few words is another matter: this is most of it.
    got, _ = sing(1, SLIDES[0], "sing his praise", SLIDES[1], 1, slides=[*SLIDES, "we'll sing his praise"])
    assert [p.slide for p in got] == [0, 3, 1]


def test_words_of_a_slide_in_the_middle_of_talk_are_talk():
    slides = [*SLIDES, "set free\nset free"]
    said = "and he will tell us we are set free set free and so stand up and sing with me"
    got, _ = sing(1, SLIDES[0], 2, said, 2, SLIDES[1], 1, slides=slides, min_ms=1000)
    assert [p.slide for p in got] == [0, None, 1]
    assert got[1].heard == said
    got, _ = sing(1, SLIDES[0], 2, "set free set free", 2, SLIDES[1], 1, slides=slides)
    assert [p.slide for p in got] == [0, 3, 1]


def test_a_slide_that_goes_on_in_the_next_piece_is_one_passage():
    rows, starts = sound(1, "my chains are gone", 1, "set free", SLIDES[1], 1)
    cut = starts[4] - 400
    heard = [Heard(0, cut, "My chains are gone."), Heard(cut, len(rows) * FRAME_MS, "Set free! I once was lost,")]
    got = follow(rows, heard, SLIDES, IDS)
    assert [p.slide for p in got] == [2, 1]
    assert [w.start_ms for p in got for w in p.words] == starts


def test_words_that_do_not_fit_the_sound_have_no_time():
    rows, _ = sound(1)
    assert place(rows, ["amazing"] * 20, IDS) == [None] * 20
    assert follow(rows, [Heard(0, 1000, " ".join([SLIDES[0]] * 20))], SLIDES, IDS) == []


def test_what_is_sung_of_a_slide():
    assert singable("(Oh) Come, Thou Fount\u2014of 3 bless\u00edng's") == [
        [("Oh", "oh"), ("Come,", "come"), ("Thou", "thou"), ("Fount", "fount"), ("of", "of"), ("bless\u00edng's", "bless\u00edng's")]
    ]
    assert [w for _, w in singable("\u5947\u5f02\u6069\u5178")[0]] == ["\u5947", "\u5f02", "\u6069", "\u5178"]
