from seeker_ears.parts import ANNOUNCEMENTS, BACK, BLESSING, COMMUNION, END, OFFERING, SERMON, Parts

TALK = "so when you think about it there is a story here that all of us have heard before and"
PRAYER = "let us pray heavenly father we thank you for your word and we ask that you would be with us lord"
AMEN = "in jesus name we pray amen"
WORD_NEXT = "before we dive into the word would you bow your heads and pray with me"


class Day:
    """Words at the pace of talk, 2.5 a second, and silence. The parts that were found, with the second."""

    def __init__(self, before=2, total=3, **more):
        self.parts, self.now = Parts(before, total, **more), 0.0
        self.found: list[str] = []

    def _until(self, end: float):
        while self.now < end:
            self.now = min(end, int(self.now) + 1)
            if self.now == int(self.now):
                self.parts.tick(self.now)
        self.found += [name for _, name in self.parts.news]
        self.parts.news = []

    def say(self, text: str):
        for word in text.split():
            self.parts.word(self.now, word)
            self._until(self.now + 0.4)

    def talk(self, seconds: float):
        end = self.now + seconds
        while self.now < end:
            self.say(TALK)

    def quiet(self, seconds: float):
        self._until(self.now + seconds)

    def song(self, number: int):
        self.parts.song(self.now, number, True)
        for _ in range(120):
            self.parts.word(self.now, "la")
            self._until(self.now + 1)
        self.parts.song(self.now, number, False)


def sermon(**more) -> Day:
    day = Day(**more)
    day.song(0)
    day.song(1)
    day.say(PRAYER)
    day.say(AMEN)
    return day


def test_the_offering_is_heard_between_songs_and_said_once():
    day = Day()
    day.song(0)
    day.say("we now move into a time of offering the ushers will pass the bags")
    day.say("this is our offering to god")
    assert day.found == [OFFERING]


def test_a_clear_word_of_the_offering_counts_though_the_song_never_ended():
    day = Day()
    day.parts.song(0, 0, True)
    day.say("and now a time of offering")
    assert day.found == [OFFERING]


def test_no_offering_after_the_first_songs():
    day = sermon()
    day.say("a time of offering")
    assert OFFERING not in day.found


def test_the_prayer_after_the_last_song_hands_the_screen_over():
    assert sermon().found == [SERMON]


def test_a_minute_of_talk_hands_over_without_a_prayer_but_not_between_songs():
    day = Day()
    day.song(0)
    day.talk(80)
    assert day.found == []
    day.song(1)
    day.talk(80)
    assert day.found == [SERMON]


def test_planned_announcements_come_first():
    day = Day(announcements=True)
    day.song(0)
    day.song(1)
    day.say("good morning my name is somebody and i have a few announcements")
    assert day.found == [ANNOUNCEMENTS]
    day.talk(120)
    assert day.found == [ANNOUNCEMENTS]
    day.say(WORD_NEXT)
    day.say(PRAYER)
    day.say(AMEN)
    day.quiet(2)
    assert day.found == [ANNOUNCEMENTS]
    day.say("have you ever lost your keys")
    assert day.found == [ANNOUNCEMENTS, SERMON]


def test_one_prayer_starts_one_part():
    """However it is heard to end: what begins the announcements does not begin the sermon as well."""
    for amen, silence in ((AMEN, 0), ("in jesus name", 12), ("in the name of jesus christ we pray", 0), ("amen", 5)):
        day = Day(announcements=True)
        day.song(0)
        day.song(1)
        day.say(PRAYER)
        day.say(amen)
        day.quiet(silence)
        day.say("so amen thank you")
        day.talk(12)
        assert day.found == [ANNOUNCEMENTS], amen
        day.talk(60)
        assert day.found == [ANNOUNCEMENTS], amen


def announced(**more) -> Day:
    day = Day(announcements=True, **more)
    day.song(0)
    day.song(1)
    day.say("good morning my name is somebody and i have a few announcements")
    return day


def test_no_prayer_alone_begins_the_sermon_in_announcements():
    day = announced()
    for end in (AMEN, "amen", "in the name of jesus"):
        day.talk(120)
        day.say(PRAYER)
        day.say(end)
        day.quiet(12)
    day.talk(20)
    assert day.found == [ANNOUNCEMENTS]
    day.talk(300)
    assert day.found == [ANNOUNCEMENTS]
    day.talk(240)  # more than a quarter of an hour by now
    assert day.found == [ANNOUNCEMENTS, SERMON]


def test_a_quarter_of_an_hour_of_talk_is_not_the_sermon_while_somebody_else_listens_for_it():
    day = announced()
    day.parts.leave_sermon(True, day.now)
    day.talk(1000)
    assert day.found == [ANNOUNCEMENTS]
    day.talk(220)
    assert day.found == [ANNOUNCEMENTS, SERMON]  # too long for announcements, whoever listens


def test_a_moment_without_the_other_listener_does_not_end_long_announcements():
    day = announced()
    day.parts.leave_sermon(True, day.now)
    day.talk(1000)
    day.parts.leave_sermon(False, day.now)
    day.talk(40)
    day.parts.leave_sermon(True, day.now)
    day.talk(60)
    assert day.found == [ANNOUNCEMENTS]
    day.parts.leave_sermon(False, day.now)
    day.talk(70)
    assert day.found == [ANNOUNCEMENTS, SERMON]


def test_the_sermon_ends_as_ever_when_somebody_else_said_that_it_began():
    day = announced()
    day.talk(60)
    day.parts.hand_over(day.now)
    day.talk(1500)
    day.say(PRAYER)
    day.say(AMEN)
    assert day.found == [ANNOUNCEMENTS, SERMON, BACK]


def test_a_prayer_ends_the_sermon_but_not_an_early_one():
    day = sermon()
    for minutes in (5, 5):  # five minutes in, then ten
        day.talk(60 * minutes)
        day.say(PRAYER)
        day.say(AMEN)
        assert BACK not in day.found
    day.talk(600)
    day.say(PRAYER)
    day.say(AMEN)
    assert day.found == [SERMON, BACK]


def half_heard() -> Day:
    """A prayer whose end was not clearly made out."""
    day = sermon()
    day.talk(1500)
    day.say(PRAYER)
    day.say("be with us lord and with your people for your name sake lord")
    day.say("jesus name")
    return day


def test_teaching_that_goes_on_after_what_seemed_to_be_the_last_prayer_is_still_the_sermon():
    day = half_heard()
    day.talk(120)
    assert day.found == [SERMON]
    day.say(PRAYER)
    day.say(AMEN)
    assert day.found == [SERMON, BACK]


def test_silence_or_an_invitation_confirms_that_the_prayer_was_the_last():
    day = half_heard()
    day.quiet(3)
    assert day.found == [SERMON]
    day.quiet(3)
    assert day.found == [SERMON, BACK]
    day = half_heard()
    day.say("let us stand and sing")
    assert day.found == [SERMON, BACK]


def test_communion_is_told_with_the_way_back_when_the_sermon_ends_in_it():
    day = sermon(communion=True)
    day.talk(1500)
    day.say("as we come to the communion today")
    assert COMMUNION not in day.found
    day.say(PRAYER)
    day.say(AMEN)
    assert day.found == [SERMON, BACK, COMMUNION]


def test_the_blessing_after_the_last_song_and_the_end():
    day = sermon()
    day.talk(1500)
    day.song(2)
    assert day.found == [SERMON, BACK]
    day.say("please receive the benediction")
    day.talk(30)
    day.say("go in peace amen")
    assert day.found == [SERMON, BACK, BLESSING, END]


def test_a_blessing_at_the_pace_of_singing_is_none():
    day = sermon()
    day.talk(1500)
    day.song(2)
    day.say("dear lord")
    day.talk(5)
    assert BLESSING in day.found
    for _ in range(40):
        day.say("la")
        day.quiet(0.6)
    assert day.parts.withdrawn
    assert END not in day.found


def test_a_sermon_without_a_prayer_ends_when_the_preacher_moves_to_communion():
    day = sermon(communion=True)
    day.talk(1500)
    day.say("we are going to move into a time of communion")
    assert day.found == [SERMON, BACK, COMMUNION]


def test_in_a_prayer_the_same_words_end_nothing():
    day = sermon(communion=True)
    day.talk(1500)
    day.say(PRAYER)
    day.say("as we move into this time of communion")
    assert day.found == [SERMON]
    day.say(AMEN)
    assert day.found == [SERMON, BACK, COMMUNION]


def test_bread_and_cup_are_communion_once_the_sermon_is_over():
    day = sermon(communion=True)
    day.talk(1500)
    day.say(PRAYER)
    day.say(AMEN)
    day.say("come and take one of the bread in the cup back to your seat")
    assert day.found == [SERMON, BACK, COMMUNION]


def test_without_communion_in_the_plan_nobody_waits_for_it():
    day = sermon()
    day.talk(1500)
    day.say("we are going to move into a time of communion")
    assert day.found == [SERMON]


READING = "and the people came to the river and they prayed for rain in those days amen and it was said to them"
GREETING = "good morning my name is anna and these are the news"


def special() -> Day:
    day = Day(announcements=True, special=True)
    day.song(0)
    day.song(1)
    return day


def test_only_the_greeting_opens_the_announcements_after_something_special():
    day = special()
    day.say(PRAYER)
    day.say(AMEN)
    day.quiet(15)
    for _ in range(20):
        day.say(READING)
    assert day.found == []
    day.say(GREETING)
    assert day.found == [ANNOUNCEMENTS]
    day.talk(120)
    day.say(WORD_NEXT)
    day.say(PRAYER)
    day.say(AMEN)
    day.quiet(3)
    day.say(TALK)
    assert day.found == [ANNOUNCEMENTS, SERMON]


def test_a_song_after_all_ends_the_wait_for_the_greeting():
    day = special()
    day.say(READING)
    day.song(1)
    day.say(PRAYER)
    day.say(AMEN)
    assert day.found == []
    day.say(GREETING)
    assert day.found == [ANNOUNCEMENTS]


def test_the_sermon_is_not_lost_when_no_greeting_was_heard():
    day = special()
    day.talk(1400)
    assert day.found == []
    day.talk(200)
    assert day.found == [SERMON]


def test_without_something_special_planned_nothing_changes():
    day = Day(announcements=True)
    day.song(0)
    day.song(1)
    day.say(PRAYER)
    day.say(AMEN)
    assert day.found == [ANNOUNCEMENTS]


def last_song(**more) -> Day:
    day = sermon(**more)
    day.talk(1500)
    day.say(PRAYER)
    day.say(AMEN)
    day.song(2)
    return day


def test_only_its_words_open_the_blessing_after_something_else():
    day = last_song(late=True)
    day.talk(200)
    day.say(PRAYER)
    day.say(AMEN)
    assert BLESSING not in day.found
    day.say("please stand and receive the blessing")
    assert BLESSING in day.found
    day = last_song()
    day.talk(20)
    assert BLESSING in day.found
