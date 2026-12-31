import numpy as np
import pytest

from seeker_ears.parts import ANNOUNCEMENTS, SERMON, Parts
from seeker_ears.second_ear import RATE, SecondEar, cut

NEWS = "there is a picnic on saturday and you can bring a friend and a blanket and something to eat for all"


def sound(seconds: float, quiet_at: float | None = None) -> np.ndarray:
    made = np.full(round(seconds * RATE), 0.1, np.float32)
    if quiet_at is not None:
        made[round(quiet_at * RATE) : round((quiet_at + 0.4) * RATE)] = 0
    return made


def test_a_piece_ends_where_it_is_quietest():
    assert cut(sound(10, 7)) / RATE == pytest.approx(7.2, abs=0.1)
    assert cut(sound(10, 2)) / RATE < 5.3  # too short to end there


def test_words_come_with_their_times_and_no_sound_is_lost():
    pieces = []

    def transcribe(piece):
        pieces.append(piece)
        return "one two"

    ear, whole, told = SecondEar(transcribe), sound(40, 7), []
    for second in range(40):
        told += ear.hear(61_000 + 1000 * second, whole[second * RATE : (second + 1) * RATE])
    assert np.array_equal(np.concatenate(pieces), whole[: sum(map(len, pieces))])
    assert len(told) == 2 * len(pieces)
    assert told[1][0] == pytest.approx(67_200, abs=100)  # the end of the first piece, which began at 60 s
    assert told[0][0] == pytest.approx(63_600, abs=100)


def test_silence_is_not_listened_to():
    ear = SecondEar(lambda piece: pytest.fail("asked"))
    for second in range(30):
        assert ear.hear(1000 * second, np.zeros(RATE, np.float32)) == []


def test_after_a_hole_or_a_rest_it_begins_anew():
    pieces = []
    ear = SecondEar(lambda piece: pieces.append(piece) or "")
    for end in [*range(1000, 10_000, 1000), *range(20_000, 29_000, 1000)]:
        ear.hear(end, sound(1))
    ear.rest()
    for end in range(29_000, 38_000, 1000):
        ear.hear(end, sound(1))
    assert pieces == []


class Talk:
    def __init__(self):
        self.parts, self.now = Parts(2, 3, announcements=True), 100.0
        self.parts.phase = "between"
        self.parts.hand_over(self.now)
        assert ANNOUNCEMENTS in self.parts.told

    def say(self, text: str, better=False):
        for word in text.split():
            self.now += 0.4
            self.parts.better(self.now, [(self.now, word)]) if better else self.parts.word(self.now, word)
            self.parts.tick(self.now)
        return self


def test_whichever_ear_hears_the_sermon_begin_counts():
    asks = "father we ask that you speak to us through your word today"
    for better in (True, False):
        talk = Talk().say(NEWS + " " + NEWS).say(NEWS, True)
        assert not talk.parts.wants_better(talk.now)
        talk.say(" ".join([NEWS] * 6))
        assert talk.parts.wants_better(talk.now)
        talk.say(asks, better).say("and give us open hearts in the name of jesus amen", better)
        assert SERMON not in talk.parts.told
        talk.now += 2
        talk.say("good morning everybody", better)
        assert SERMON in talk.parts.told
        assert not talk.parts.wants_better(talk.now)


def test_one_ear_alone_says_nothing_with_half_of_the_sentence():
    talk = Talk().say(" ".join([NEWS] * 6))
    talk.say("father we ask that you").say("speak to us through your word", True)
    talk.say("in the name of jesus amen").say("good morning everybody")
    assert SERMON not in talk.parts.told
