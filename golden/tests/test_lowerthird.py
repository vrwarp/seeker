import numpy as np

from seeker_golden.lowerthird import Line, _join, same_words, watch

SIZE = (60, 400)


def picture(*words: tuple[int, int], noise: int = 0) -> np.ndarray:
    """Stripes that stand for letters: (left, count) for each line of them."""
    image = np.full(SIZE, 40, np.uint8)
    if noise:
        image += np.random.default_rng(noise).integers(0, 20, SIZE, dtype=np.uint8)
    for left, count in words:
        for i in range(count):
            image[10:40, left + 8 * i : left + 8 * i + 3] = 250
    return image


A, B, LOGO = (20, 20), (24, 22), (350, 5)
NAMES = {A: "first slide", B: "another one entirely", LOGO: "LOGO"}


class Reader:
    """Reads the stripes back, and counts how often it is asked."""

    def __init__(self):
        self.count = 0

    def __call__(self, image):
        self.count += 1
        lines = []
        for (left, count), name in NAMES.items():
            stripes = [image[20, left + 8 * i + 1] > 200 and image[20, left + 8 * i + 5] < 200 for i in range(count)]
            if all(stripes) and not (left + 8 * count < 350 and image[20, left + 8 * count + 1] > 200):
                lines.append(Line(name, 0.9, (left, 8, left + 8 * count, 42)))
        return lines


def service(*parts):
    """(until ms, words) in turn, ten pictures a second."""
    at = 0
    for until, words in parts:
        while at < until:
            yield at, picture(*words, noise=at // 100 + 1)
            at += 100


def test_finds_each_change_to_the_picture_and_reads_little():
    read = Reader()
    got = watch(service((3000, ()), (30_000, (A,)), (52_300, (B,)), (60_000, ())), read)
    assert [(r.start_ms, r.text) for r in got] == [(0, ""), (3000, "first slide"), (30_000, "another one entirely"), (52_300, "")]
    assert got[-1].end_ms == 59_900
    assert read.count < 20


def test_a_logo_does_not_hide_when_the_words_left():
    got = watch(service((5000, (LOGO,)), (21_000, (A, LOGO)), (30_000, (LOGO,))), Reader())
    assert [(r.start_ms, len(r.lines)) for r in got] == [(0, 1), (5000, 2), (21_000, 1)]


def test_a_slow_fade_is_dated_near_its_middle():
    def fading():
        for at in range(0, 12_000, 100):
            share = min(1.0, max(0.0, (at - 5000) / 1000))
            yield at, (picture(A) * (1 - share) + picture(B) * share).astype(np.uint8)

    got = watch(fading(), Reader())
    assert [r.text for r in got] == ["first slide", "another one entirely"]
    assert abs(got[1].start_ms - 5500) <= 300


def test_same_words_forgives_a_letter_and_not_a_word():
    assert same_words("Was blind but now I see", "Was blind but now see")
    assert not same_words("You are good", "You are my God")


def test_pieces_of_a_line_are_joined():
    pieces = [Line("s grace that", 0.9, (48, 10, 200, 40)), Line("Twas", 0.95, (0, 11, 50, 41)), Line("below", 0.9, (0, 60, 90, 90))]
    assert [line.text for line in _join(pieces)] == ["Twas grace that", "below"]
