from collections import Counter

from seeker_golden.deck import Show, Song, clean, in_sung_order, respace, sections, songs_in
from seeker_golden.lowerthird import Line, Reading


def up(start, end, *lines, reads=()):
    made = [Line(text, 0.9, (100, 40 * i, 900, 40 * i + 30)) for i, text in enumerate(lines)]
    return Reading(start * 1000, end * 1000, made, [made, *reads])


def service(*parts):
    """(seconds, text) in turn; no text is nothing on screen."""
    at, out = 0, []
    for seconds, text in parts:
        out.append(up(at, at + seconds, *(text.split("\n") if text else ())))
        at += seconds
    return out


VERSE, CHORUS, BRIDGE = "I once was lost\nbut now am found", "My chains are gone\nI've been set free", "Unending love\namazing grace"


def test_a_slide_shown_again_is_the_same_slide():
    [song] = songs_in(service((10, VERSE), (10, CHORUS), (10, BRIDGE), (10, CHORUS.replace("chains", "chalns"))))
    assert song.slides == [VERSE, CHORUS, BRIDGE]
    assert [s.slide for s in song.operator] == [0, 1, 2, 1, None]


def test_slides_that_differ_by_a_real_word_stay_two():
    a, b = "You are good to me\nforever", "You are God to me\nforever"
    [song] = songs_in(service((9, a), (9, b), (9, "Good is the Lord\nour God"), (9, a), (9, b)))
    assert [s.slide for s in song.operator] == [0, 1, 2, 0, 1, None]


def test_a_long_gap_ends_a_song_unless_its_slides_come_back():
    parts = [(9, VERSE), (9, CHORUS), (9, BRIDGE), (60, "")]
    other = [(9, "Holy holy holy"), (9, "Lord God almighty"), (9, "Early in the morning")]
    assert len(songs_in(service(*parts, *other))) == 2
    assert len(songs_in(service(*parts, (9, CHORUS), (9, "One more verse here")))) == 1


def test_a_short_gap_is_enough_between_two_songs():
    one = [(9, VERSE), (9, CHORUS), (9, BRIDGE)]
    two = [(9, "Holy holy holy"), (9, "Lord God almighty"), (9, "Early in the morning")]
    assert [s.title for s in songs_in(service(*one, (14, ""), *two))] == ["I once was lost", "Holy holy holy"]
    assert len(songs_in(service(*one, (8, ""), *two))) == 1


def test_a_bridge_between_two_instrumentals_stays_in_its_song():
    # The bridge has nothing in common with what came before it; the chorus after it does.
    parts = [(9, VERSE), (9, CHORUS), (20, ""), (9, BRIDGE), (20, ""), (9, CHORUS)]
    [song] = songs_in(service(*parts))
    assert [s.slide for s in song.operator] == [0, 1, None, 2, None, 1, None]


def test_the_reading_made_most_often_speaks_for_a_slide():
    slip = [Line("I once was lst", 0.99, (100, 0, 900, 30)), Line("but now am found", 0.99, (100, 40, 900, 70))]
    good = up(0, 9, *VERSE.split("\n"))
    good.lines, good.reads = slip, [slip, good.lines, good.lines]
    [song] = songs_in(clean([good, up(9, 18, *CHORUS.split("\n")), up(18, 27, *BRIDGE.split("\n"))]))
    assert song.slides[0] == VERSE


def test_credits_and_what_is_always_there_are_dropped():
    slides = [f"{a} {b} words" for a in ("some", "other", "more") for b in ("sung", "said", "good")]
    got = clean([up(i * 9, i * 9 + 9, text, "GRACE CHURCH", "CCLI License 12345") for i, text in enumerate(slides)])
    assert [r.text for r in got] == slides


def test_lost_spaces_are_put_back_only_where_the_words_are_known():
    seen = Counter("and grace my fears relieved forever for ever ever for".split())
    assert respace("And gracemyfearsrelieved", seen) == "And grace my fears relieved"
    assert respace("hallelujah", seen) == "hallelujah"
    assert respace("but now Isee", Counter(see=3)) == "but now I see"
    assert respace("Into", Counter(nto=3)) == "Into"
    seen["forever"] = 5
    assert respace("forever", seen) == "forever"


def test_slides_are_numbered_as_sung_not_as_shown():
    # The operator showed the third slide by mistake before the second, and one that was never sung.
    song = Song(0, 9, ["one", "three", "two", "never"], [Show(0, 0), Show(1, 1), Show(2, 2), Show(3, 3), Show(4, None)])
    moved, number = in_sung_order(song, [0, 2, 1])
    assert moved.slides == ["one", "two", "never", "three"]
    assert [s.slide for s in moved.operator] == [0, 3, 1, 2, None]
    assert number == [0, 3, 1, 2]


def test_slides_that_always_go_together_are_a_section():
    # Verse (0, 1), chorus (2, 3), verse (4), chorus, bridge (5), chorus.
    assert sections(6, [0, 1, 2, 3, 4, 2, 3, 5, 2, 3]) == ["Part 1", "Part 1", "Part 2", "Part 2", "Part 3", "Part 4"]


def test_a_reading_from_the_middle_of_a_fade_is_dropped():
    readings = service((9, VERSE), (9, CHORUS))
    readings[1].start_ms += 100
    readings.insert(1, Reading(9000, 9100, [Line("I omy chiains", 0.7, (100, 0, 900, 30))]))
    assert [(r.start_ms, r.text) for r in clean(readings)] == [(0, VERSE), (9000, CHORUS)]


def test_a_slide_first_read_while_fading_in_is_still_the_same_slide():
    shown = service((9, VERSE), (9, CHORUS), (9, BRIDGE), (9, CHORUS))
    faded = [Line("Mychainss are gonne", 0.7, (100, 0, 900, 30)), Line("I've beenset freeg", 0.7, (100, 40, 900, 70))]
    good = shown[1].lines
    shown[1].lines, shown[1].reads = faded, [faded, good, good]
    [song] = songs_in(clean(shown))
    assert [s.slide for s in song.operator] == [0, 1, 2, 1, None]


def test_a_shape_in_the_picture_read_as_one_letter_is_not_a_slide():
    # A box behind the words of the selftest was read as "口" on GitHub's machines, and became the first slide.
    parts = service((3, "口"), (12, ""), (9, VERSE), (9, CHORUS), (9, f"{BRIDGE}\nD"))
    [song] = songs_in(clean(parts))
    assert song.slides == [VERSE, CHORUS, BRIDGE]
    assert (song.start_ms, song.operator[0]) == (15_000, Show(15_000, 0))
    [chinese] = songs_in(clean(service((9, "奇异恩典"), (9, "何等甘甜"), (9, "我罪已得赦免"))))
    assert len(chinese.slides) == 3
