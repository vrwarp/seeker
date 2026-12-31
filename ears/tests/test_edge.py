import pytest

from seeker_ears.edge import ToSermon

NEWS = "there is a picnic on saturday and you can bring a friend and a blanket and something to eat for all"
CALL = "before we dive into the word would you bow your heads with me"
PRAYER = "heavenly father we thank you for this day and for everybody here and we ask that you be with us today"
MORE = "help us to listen and to understand what you want to tell us and give us open hearts and open ears"
END = "in the name of jesus we pray amen"


class Talk:
    """Two and a half words a second. `at`: when the sermon was found to begin."""

    def __init__(self, two_people=False):
        self.edge, self.now, self.at = ToSermon(0, two_people), 0.0, None

    def _pass(self, seconds: float):
        for _ in range(round(seconds * 10)):
            self.now = round(self.now + 0.1, 1)
            if self.now == int(self.now) and self.edge.tick(self.now):
                self.at = self.at or self.now

    def say(self, text: str, times=1):
        for word in text.split() * times:
            if self.edge.word(self.now, word):
                self.at = self.at or self.now
            self._pass(0.4)
        return self

    def quiet(self, seconds: float):
        self._pass(seconds)
        return self


def test_the_first_words_after_the_prayer_for_the_sermon():
    talk = Talk().say(NEWS, 10).say(CALL).say(PRAYER).say(MORE).say(END)
    assert talk.at is None
    talk.quiet(2)
    begins = talk.now
    assert talk.say("have you ever lost your keys").at == begins


def test_a_prayer_that_nobody_said_the_word_comes_after_is_none():
    talk = Talk().say(NEWS, 10).say("let us bow our heads and pray for them").say(PRAYER).say(MORE).say(END).quiet(2)
    assert talk.say(NEWS, 3).at is None


def test_the_first_words_after_the_preacher_was_introduced_and_came_up():
    talk = Talk().say(NEWS, 10).say("and now our guest will share with us from the word of god").quiet(5)
    begins = talk.now
    assert talk.say("it is good to be here").at == begins


@pytest.mark.parametrize(("two_people", "found"), [(True, True), (False, False)])
def test_a_greeting_after_a_pause_and_a_longer_one_when_it_may_be_the_same_person(two_people, found):
    talk = Talk(two_people).say(NEWS, 20).quiet(5.5)
    assert (talk.say("good morning everybody it is me").quiet(2).at is not None) == found
    assert Talk().say(NEWS, 20).quiet(8).say("good morning everybody it is me").quiet(2).at is not None


def test_an_amen_that_was_not_made_out():
    talk = Talk().say(NEWS, 10).say(CALL).say(PRAYER, 2).say(MORE)
    assert talk.at is None
    assert talk.say("i want to start off with a story").at is not None
    talk = Talk().say(NEWS, 10).say(CALL).say(PRAYER, 2).say(MORE).quiet(3)
    assert talk.say("how many of you have a dog at home").at is not None


def test_what_was_said_of_the_word_is_forgotten_after_a_while_and_too_early_is_never():
    talk = Talk().say(NEWS, 10).say("and later we will look into the word").say(NEWS, 10)
    talk.say("let us pray for that").say(PRAYER).say(MORE).say(END).quiet(2)
    assert talk.say(NEWS).at is None
    assert Talk().say(CALL).say(PRAYER).say(END).quiet(2).say("have you ever").at is None
