import numpy as np

from seeker_golden.align import FRAME_MS, follow, off_slide, singable

IDS = {"<s>": 0, "<pad>": 1, "</s>": 2, "<unk>": 3, " ": 4, **{c: i + 5 for i, c in enumerate("abcdefghijklmnopqrstuvwxyz'")}}
SYMBOLS = {i: c for c, i in IDS.items()}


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


def read(rows):
    best = rows.argmax(axis=1)
    return " ".join("".join(SYMBOLS[int(b)] for b in best if b > 3).split())


SLIDES = ["amazing grace how sweet", "i once was lost", "my chains are gone\nset free"]


def test_follows_the_singing_wherever_it_goes():
    rows, starts = sound(2, SLIDES[0], SLIDES[1], 1, "my chains are gone set free", SLIDES[0], 3, SLIDES[1], 1)
    got = follow(rows, SLIDES, IDS)
    assert [p.slide for p in got] == [0, 1, 2, 0, 1]
    assert [w.start_ms for p in got for w in p.words] == starts
    assert all(p.confidence > 0.9 for p in got)


def test_the_same_slide_twice_is_two_passages():
    rows, _ = sound(1, SLIDES[1], SLIDES[1], 1)
    assert [p.slide for p in follow(rows, SLIDES, IDS)] == [1, 1]


def test_words_on_no_slide_are_not_forced_onto_one():
    rows, starts = sound(1, SLIDES[0], "through many dangers toils and snares have we come", SLIDES[1], 1)
    got = follow(rows, SLIDES, IDS)
    assert [p.slide for p in got] == [0, 1]
    [extra] = off_slide(rows, got, read, min_ms=1000)
    assert extra.slide is None
    assert extra.start_ms == starts[4]
    assert extra.heard == "through many dangers toils and snares have we come"


def test_an_ad_lib_is_not_a_passage():
    rows, _ = sound(1, SLIDES[0], "oh yes", SLIDES[1], 1)
    assert off_slide(rows, follow(rows, SLIDES, IDS), read, min_ms=1000) == []


def test_a_slide_can_be_joined_at_its_second_line_and_left_early():
    rows, _ = sound(1, "set free", SLIDES[1], "amazing grace how", 2, SLIDES[1], 1)
    got = follow(rows, SLIDES, IDS)
    assert [p.slide for p in got] == [2, 1, 0, 1]
    assert [w.text for w in got[0].words] == ["set", "free"]


def test_silence_has_no_passages():
    rows, _ = sound(5)
    assert follow(rows, SLIDES, IDS) == []
    assert off_slide(rows, [], read) == []


def test_what_is_sung_of_a_slide():
    assert singable("(Oh) Come, Thou Fount\u2014of 3 bless\u00edng's") == [
        [("Oh", "oh"), ("Come,", "come"), ("Thou", "thou"), ("Fount", "fount"), ("of", "of"), ("bless\u00edng's", "bless\u00edng's")]
    ]
    assert [w for _, w in singable("\u5947\u5f02\u6069\u5178")[0]] == ["\u5947", "\u5f02", "\u6069", "\u5178"]
