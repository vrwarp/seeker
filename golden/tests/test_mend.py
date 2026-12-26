from seeker_golden.deck import Show, Song, merge_alike
from seeker_golden.mend import mend

HEARD = "Amazing grace, how sweet the sound that saved a wretch like me. I once was lost, but now I'm found. The hour I first believed."


def fixed(*slides, heard=HEARD):
    return mend(list(slides), heard)


def test_lost_and_misplaced_spaces_are_put_back():
    assert fixed("AMAZINGGRACE HOWSWEET\nTHE SOUND THATSAVED") == ["AMAZING GRACE HOW SWEET\nTHE SOUND THAT SAVED"]
    assert fixed("THE HOU RIFIRST BELIEVED") == ["THE HOUR I FIRST BELIEVED"]


def test_a_word_of_wrong_letters_is_read_from_the_singing():
    assert fixed("THATSAVED A WRETGHI LIKE ME") == ["THAT SAVED A WRETCH LIKE ME"]
    assert fixed("That saved a wrech like me") == ["That saved a wretch like me"]


def test_real_words_are_left_as_shown_whatever_was_sung():
    # The operator's slide says one thing and the singer another: both are true, and must stay so.
    heard = "If he painted the fence. If you painted the gate. If he painted the door."
    assert fixed("IF YOU PAINTED THE FENCE", heard=heard) == ["IF YOU PAINTED THE FENCE"]
    assert fixed("IFYOU PAINTED THE FENCE", heard=heard) == ["IF YOU PAINTED THE FENCE"]


def test_a_real_word_is_not_replaced_by_one_misheard():
    heard = "Amazing grays, how sweet the sound that saved a wrench like me. The hours I first believed. And every fear"
    slides = ["AMAZING GRACE HOW SWEET THE SOUND", "THATSAVED A WRETCH LIKE ME", "THE HOURI FIRST BELIEVED", "AND EV'RY FEAR"]
    assert fixed(*slides, heard=heard) == [slides[0], "THAT SAVED A WRETCH LIKE ME", "THE HOUR I FIRST BELIEVED", slides[3]]


def test_a_rare_word_is_still_a_word():
    assert fixed("COME THOU FOUNT OF EVERY BLESSING", heard="Come, thou fountain of every blessing") == [
        "COME THOU FOUNT OF EVERY BLESSING"
    ]


def test_a_slide_nobody_sang_is_left_alone():
    assert fixed("WAS BLIND BUT NOW ISEE\nPraise Hiim forevermore") == ["WAS BLIND BUT NOW ISEE\nPraise Hiim forevermore"]
    assert fixed("AMAZINGGRACE", heard="") == ["AMAZINGGRACE"]


def song(slides, *shown):
    return Song(0, 9, slides, [Show(i, s) for i, s in enumerate(shown)])


def test_slides_with_the_same_words_are_one():
    got = merge_alike(song(["holy, holy\nis he", "worthy", "Holy is He"], 0, 2, 1, 2, None))
    assert got.slides == ["holy, holy\nis he", "worthy"]
    assert [(s.t, s.slide) for s in got.operator] == [(0, 0), (2, 1), (3, 0), (4, None)]


def test_slides_with_other_words_stay_apart():
    slides = ["if he painted the fence", "if you painted the fence", "amazing grace", "grace amazing"]
    assert merge_alike(song(slides, 0, 1, 2, 3, None)).slides == slides
