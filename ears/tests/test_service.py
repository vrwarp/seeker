import numpy as np
from singer import GRACE, sing

from seeker_ears.parts import BACK, BLESSING, COMMUNION, END, SERMON
from seeker_ears.service import BEFORE_S, Service, likeness
from seeker_ears.session import Session, Song

HOLY = {
    0: "Holy holy holy Lord God almighty early in the morning our song shall rise to thee",
    1: "Holy holy holy merciful and mighty God in three persons blessed Trinity",
}
PRAISE = {
    0: "Praise God from whom all blessings flow praise him all creatures here below",
    1: "Praise him above ye heavenly host praise Father Son and Holy Ghost",
}
FOUNT = {
    0: "Come thou fount of every blessing tune my heart to sing thy grace",
    1: "Streams of mercy never ceasing call for songs of loudest praise",
}
SONGS = [GRACE, FOUNT, PRAISE]
TALK = "so when you think about it there is a story here that all of us have heard before and"
PRAYER = "let us pray heavenly father we thank you for your word and we ask you in jesus name we pray amen"


class Day:
    """A service made of letter scores, words and nothing else. What was shown: second, song, slide."""

    def __init__(self, songs=SONGS, before=2, **more):
        self.service = Service([(n, Song(dict(s), list(s))) for n, s in enumerate(songs)], before, **more)
        self.songs = songs
        self.now = 0
        self.rows = sing([("", 4000)])[0]
        self.shows: list[tuple[float, int, int | None]] = []
        self.parts: list[str] = []

    def _hear(self, scores: np.ndarray):
        for at in range(0, len(scores) // 50 * 50, 50):
            self.rows = np.concatenate([self.rows, scores[at : at + 50]])[-200:]
            self.now += 1
            step = self.service.hear(1000 * self.now, self.rows, np.zeros(16_000, np.float32))
            self.shows += [(show.at / 1000, show.song, show.slide) for show in step.shows]
            self.parts += [name for _, name in step.parts]

    def quiet(self, seconds: int):
        self._hear(sing([("", 1000 * seconds)])[0])

    def sung(self, song: int, slides=None):
        texts = self.songs[song]
        self._hear(sing([(texts[k], 800) for k in slides or texts])[0])

    def say(self, text: str, times: int = 1):
        """2.5 words a second, of which the model for singing makes out nothing."""
        words = text.split() * times
        for i, word in enumerate(words):
            self.service.word(1000 * self.now + 400 * i, word)
        self.quiet(max(1, len(words) * 2 // 5))

    @property
    def up(self):
        return self.shows[-1][1:] if self.shows else None


def to_the_sermon(**more) -> Day:
    day = Day(**more)
    day.quiet(6)
    day.sung(0)
    day.quiet(12)
    day.sung(1)
    day.quiet(8)
    day.say(PRAYER)
    day.quiet(4)
    return day


def test_the_first_slide_is_up_before_anybody_sings():
    day = Day()
    day.quiet(3)
    assert day.up == (0, 0)


def test_the_next_song_opens_once_it_is_quiet_and_its_slides_follow():
    day = Day()
    day.quiet(6)
    day.sung(0)
    ended = day.now
    day.quiet(12)
    assert day.up == (1, 0)
    assert day.shows[-1][0] > ended + 3
    day.sung(1)
    assert [show[1:] for show in day.shows if show[1] == 1] == [(1, 0), (1, 1)]


def test_an_opening_slide_waits_for_words_to_stop():
    day = Day()
    day.quiet(6)
    day.sung(0)
    day.say(TALK, 2)
    assert day.up != (1, 0)
    day.quiet(9)
    assert day.up == (1, 0)
    day.say(TALK, 2)
    assert day.up == (1, None)


def test_talk_over_the_last_chords_does_not_hide_the_next_song():
    day = Day()
    day.quiet(6)
    day.sung(0)
    day.say(TALK, 2)
    assert day.up == (0, None)
    day.quiet(12)
    assert day.up == (1, 0)


def test_the_screen_is_handed_over_and_nothing_is_shown_during_the_sermon():
    day = to_the_sermon()
    assert day.parts == [SERMON]
    assert day.service.held
    shown = len(day.shows)
    day.say(TALK, 60)
    day.quiet(20)
    assert len(day.shows) == shown


def test_the_screen_comes_back_after_the_prayer_and_the_response_opens():
    day = to_the_sermon()
    day.say(TALK, 210)
    shown = len(day.shows)
    day.say(PRAYER)
    day.quiet(2)  # until the amen was heard
    assert day.parts == [SERMON, BACK]
    assert len(day.shows) == shown  # the preacher's last slide stays until there is something to show
    day.quiet(8)
    assert day.up == (2, 0)
    day.sung(2)
    assert day.up == (2, 1)


def test_a_long_silence_after_the_sermon_ends_it_at_once():
    day = to_the_sermon()
    day.say(TALK, 210)
    day.say("let us pray lord father we thank you lord and we ask you lord to be with us")
    day.quiet(9)
    assert BACK not in day.parts
    day.quiet(6)
    assert BACK in day.parts


def test_the_response_song_itself_ends_the_sermon():
    day = to_the_sermon()
    day.say(TALK, 210)
    day.sung(2)
    day.sung(2)
    assert BACK in day.parts
    assert day.up[0] == 2 and day.up[1] is not None


def test_no_words_of_songs_during_the_blessing():
    day = to_the_sermon()
    day.say(TALK, 210)
    day.say(PRAYER)
    day.quiet(9)
    day.sung(2)
    day.quiet(8)
    day.say("please receive the benediction " + TALK)
    assert BLESSING in day.parts
    shown = len(day.shows)
    day.quiet(30)
    assert len(day.shows) == shown


def test_the_communion_song_is_not_put_up_over_the_explanation():
    day = to_the_sermon(communion=True)
    day.say(TALK, 210)
    day.say(PRAYER)
    day.quiet(1)
    day.say("as we come to the table to take communion")
    day.quiet(12)
    assert day.up[0] != 2
    day.sung(2)
    day.sung(2)
    assert day.up[0] == 2


def test_a_song_the_band_leaves_out():
    day = Day([GRACE, HOLY, FOUNT, PRAISE], before=3)
    day.quiet(6)
    day.sung(0)
    day.quiet(8)
    day.sung(2)
    day.sung(2)
    assert day.up[0] == 2
    assert [part.number for part in day.service.songs] == [0, 2, 1, 3]


def test_a_first_slide_nobody_sings_comes_down_until_somebody_has_talked():
    day = Day()
    day.quiet(6)
    day.sung(0)
    day.quiet(12)
    assert day.up == (1, 0)
    day.quiet(90)
    assert day.up == (1, None)
    day.quiet(60)
    assert day.up == (1, None)
    day.say(TALK, 2)
    day.quiet(8)
    assert day.up == (1, 0)


def test_a_person_decides_which_song_it_is():
    day = Day()
    day.quiet(6)
    day.service.moved(1, 1)
    day.quiet(3)
    assert day.service.following[0].texts == FOUNT
    assert day.up == (0, 0)  # nothing is asked for that the person did not just do


def test_a_person_who_opens_the_sermon_has_handed_over():
    day = Day()
    day.quiet(6)
    day.service.opened(SERMON)
    day.quiet(20)
    assert day.parts == []
    assert day.service.held
    assert day.shows == [(day.shows[0][0], 0, 0)]


def test_a_listener_that_begins_in_the_middle_of_the_sermon_knows_how_long_it_has_been():
    """After a restart: a prayer ends the sermon only when the sermon has been long enough."""

    def back(since: float | None) -> bool:
        day = Day()
        day.service.opened(SERMON, since)
        day.say(TALK, 3)
        day.say(PRAYER)
        day.quiet(12)
        return BACK in day.parts

    assert back(-25 * 60_000)
    assert not back(None)


def test_a_listener_that_begins_after_the_sermon_goes_on_with_the_songs_after_it():
    for part in (BACK, COMMUNION, BLESSING, END):
        day = Day(communion=True)
        day.service.opened(part, -60_000)
        told = day.service.parts.told
        assert SERMON in told and BACK in told, part
        assert day.service.after(None) and not day.service.held
        day.quiet(20)
        assert SERMON not in day.parts and BACK not in day.parts
        assert all(song == 2 for _, song, _ in day.shows), part  # never one from before the sermon


def test_a_listener_that_begins_in_the_offering_does_not_guess_which_song_is_next():
    day = Day()
    day.service.opened("offering", -30_000)
    day.quiet(30)
    assert day.shows == []
    day.sung(1)
    assert day.up[0] == 1


def test_an_unplanned_song_is_next():
    day = Day()
    day.quiet(6)
    day.service.add(9, Song(dict(HOLY), list(HOLY)))
    assert [part.number for part in day.service.songs] == [9, 0, 1, 2]
    assert day.service.before == 3


def test_what_did_not_come_up_is_tried_again_after_a_while():
    day = Day()
    day.quiet(3)
    day.service.screen_is(None, 0)
    day.quiet(3)
    assert len(day.shows) == 1
    day.quiet(4)
    assert [show[1:] for show in day.shows] == [(0, 0), (0, 0)]


def test_likeness_forgives_a_wrong_letter():
    text = np.frombuffer(b"amazinggrace", np.uint8)
    assert likeness("amazinggrace", text) == 12
    assert likeness("amazimggrace", text) == 10
    assert likeness("xqz", text) <= 1


def test_a_song_gets_the_sound_of_the_last_minute_before_it(monkeypatch):
    given = []

    def session(song, shown=None, before=None):
        given.append(before)
        return Session(song, shown, before)

    monkeypatch.setattr("seeker_ears.service.Session", session)
    service = Service([(n, Song(dict(s), list(s))) for n, s in enumerate(SONGS)], 2)
    rows = sing([("", 4000)])[0]
    for second in range(1, BEFORE_S + 11):
        service.hear(1000 * second, rows, np.full(16_000, second, np.float32))
    assert given == [None]  # the first song, before there was any sound
    service._go(1)
    service.hear(1000 * (BEFORE_S + 11), rows, np.zeros(16_000, np.float32))
    assert given[1][::16_000].tolist() == list(range(11, BEFORE_S + 11))


def test_announcements_of_ten_minutes_are_no_sermon_though_a_song_was_never_sung():
    day = Day(announcements=True)
    day.quiet(6)
    day.sung(0)
    day.quiet(12)
    day.service.opened("announcements")
    day.say(TALK, 105)  # twelve minutes and a half
    assert SERMON not in day.parts
    day.say(TALK, 30)
    assert day.parts == [SERMON]


def sing_wordy(day: Day, song: int, times: int):
    """A song at 2.5 words a second, all of which the model for speech hears too."""
    for _ in range(times):
        before = day.now
        day.sung(song)
        # The seconds are over by now, and so are its words.
        for i in range(5 * (day.now - before) // 2):
            day.service.parts.word(before + 0.4 * i, "sung")


def test_a_wordy_song_and_a_short_prayer_are_no_sermon():
    day = Day()
    day.quiet(6)
    sing_wordy(day, 0, 12)
    day.quiet(3)
    day.say(PRAYER, 2)
    day.quiet(3)
    day.sung(1)
    assert day.parts == []
    assert day.up == (1, 1)


def test_a_long_talk_is_the_sermon_though_the_next_song_was_opened_and_never_sung():
    day = Day()
    day.quiet(6)
    sing_wordy(day, 0, 12)
    day.quiet(12)
    assert day.up == (1, 0)
    ended = day.now
    day.say(TALK, 14)  # 1 min 46 s
    assert day.parts == []  # what was sung before it does not count
    day.say(TALK, 5)
    assert day.parts == [SERMON]
    assert day.now - ended < 150


def test_something_special_waits_for_the_greeting_though_a_song_was_never_sung():
    day = Day(announcements=True, special=True)
    day.quiet(6)
    day.sung(0)
    day.quiet(12)
    day.say(TALK, 30)
    assert day.parts == []
    day.say("good morning my name is anna and these are the news")
    assert day.parts == ["announcements"]


def test_with_something_before_the_blessing_talk_is_not_the_blessing():
    day = to_the_sermon(late=True)
    day.say(TALK, 210)
    day.say(PRAYER)
    day.quiet(8)
    day.sung(2)
    day.sung(2)
    day.quiet(10)
    day.say(TALK, 40)
    assert day.up is None or day.up[1] is None
    assert BLESSING not in day.parts
    day.say("let us stand to receive the benediction")
    day.quiet(3)
    assert BLESSING in day.parts


def test_the_screen_is_empty_during_something_special_and_the_announcements_open_after_it():
    day = to_the_sermon(announcements=True, special=True)  # a prayer and an amen after the last song
    day.say(TALK, 20)
    assert day.up[1] is None
    assert day.parts == []
    day.say("welcome to church my name is anna")
    day.quiet(3)
    assert day.parts == ["announcements"]
