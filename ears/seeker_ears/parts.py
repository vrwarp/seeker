"""Where a service is, from the words that are spoken and from which songs are sung.

Songs, an offering before the last of them, a hand-over to whoever speaks next, the sermon, the way back, perhaps
communion, a response song or two, the blessing. Only what was heard up to now counts. The words come from a small
recognizer that mishears a lot in a full room: that is why some of the patterns have spellings nobody would write.
"""

import re

from .edge import FROM_S, FromSermon, ToAnnouncements, ToBlessing, ToSermon, opens_blessing

OFFERING, ANNOUNCEMENTS, SERMON, BACK = "offering", "announcements", "sermon", "after-sermon"
COMMUNION, BLESSING, END = "communion", "blessing", "end"

SHORTEST_SERMON = 24 * 60
"""Seconds. A prayer or a song before that is still part of the sermon. The shortest of 52 sermons took 26.7 minutes."""

ANNOUNCEMENTS_S, WITH_ANOTHER_S = 15 * 60, 20 * 60
"""Talk for this long is the sermon, whoever has not noticed; the second while somebody else listens for its beginning.
Not sooner: on 45 Sundays the latest came 890 s after the announcements began, and nine came after more than 600."""

WITH_SPECIAL_S = 25 * 60
"""So long after the last song, talk is the sermon, though nobody was heard to greet for the announcements. Without that
the rest of the service would be lost. A guess, not measured."""

_OFFERING = re.compile(
    r"\b(time of (free ?\w* )?offering|(in|of|our|your|the|through) (tithes and )?offerings?|offering (this|if|bag)"
    r"|give (our|your|his|my)? ?tithes|obligated to give)\b"
)
_OFFERING_FOR_SURE = re.compile(r"\btime of (\w+ ){0,3}offering$")
_GIVING = {
    **{"offering": 2, "offerings": 2, "tithes": 2, "tithe": 2, "ushers": 1.5, "usher": 1.5, "obligated": 1.5},
    **{"visiting": 1, "give": 0.7, "bags": 1, "bag": 1, "pass": 0.5, "passing": 0.7, "free": 0.3, "will": 0.1},
    **{"portion": 0.7, "church": 0.3, "guest": 0.7, "generosity": 1},
}
_WELCOME = re.compile(
    r"\b(welcome to (the|our)|my name is|(some|few|couple)( \w+)? announcements?|upcoming events?|qr code)\b"
)
_PRAYER_OPENS = re.compile(
    r"\b(let'?s pray|let us pray|let me pray|join me in prayer|pray with me|(bow|close) (your|our) (heads?|eyes)"
    r"|(heavenly|dear|gracious|holy|healy|heavely|hevenly|healin) (father|god|lord|jesus)|father god|lord god"
    r"|father we|lord we|lord jesus|god we (just )?(thank|pray|ask|come))\b"
)
_AMEN = {"amen", "amenen", "aen", "aman", "ayen", "aamen"}
_PRAYER_CLOSES = re.compile(
    r"\b(a?amen|aen|aman|in (your|jesus'?|his|the|christ'?s?)( \w+){0,3} name( we)?( \w+)? (pray|amen|aen)"
    r"|name of jesus|jesus'? name)\b"
)
_IN_THE_NAME = re.compile(
    r"\b(in|this|by|the)( \w+'?s?){0,3} name( of)?( jesus| christ)?$|\bname (we|i) pray$|\bpray this$"
)
_COMMUNION = re.compile(
    r"\b(communion|bread and( \w+){0,2} cup|lord'?s (table|supper)|(taking|take|receive) the bread)\b"
)
_TO_COMMUNION = re.compile(
    r"\b((mov(e|ing)|com(e|ing)|go(ing)?|enter(ing)?|transition(ing)?|turn) (in|into|to)( \w+){0,2}"
    r" (time|moment|celebration) of communion|mov(e|ing) (in|into|to)( \w+)? communion)\b"
)
"""Said by somebody who is done preaching. In a prayer it says nothing: the prayer's end does."""
_BREAD_AND_CUP = re.compile(r"\b(bread( \w+){1,4} cup|cup( \w+){1,4} bread)\b")
_TABLE = {"bread", "cup", "communion", "elements", "table"}
_BLESSING = re.compile(
    r"\b(benediction|receive (a|this|the|god'?s|his|our)( \w+){0,2} (blessing|word|benediction)|word of scripture"
    r"|(a|the|final|closing) blessing|close our time|may the lord bless|the lord bless you|go in peace)\b"
)
_BLESSING_FOR_SURE = re.compile(r"\b(benediction|receive (a|the) (blessing|benediction))$")
_RECEIVE = re.compile(r"\breceive (a|the|this|our|your|god's) (blessing|benediction)$")
_PRAYING = {
    **{"lord": 1, "father": 1, "heavenly": 1, "god": 0.5, "jesus": 0.5, "you": 0.3, "your": 0.4, "thank": 0.7},
    **{"pray": 1, "we": 0.1, "us": 0.1},
}
_YOU = {"you", "your", "lord", "father", "thank"}


def spoken(word: str) -> str:
    return re.sub(r"[^a-z' ]", "", word.lower())


class Parts:
    """Give it words in order with `word`, songs with `song`, and the time once a second with `tick`. Seconds."""

    def __init__(
        self,
        before: int,
        total: int,
        communion: bool = False,
        announcements: bool = False,
        two_people: bool = False,
        special: bool = False,
        late: bool = False,
    ):
        """`before`: how many songs come before the sermon, of `total`. `two_people`: it is known that somebody else
        preaches than makes the announcements. `special`: something else is planned between the last song and the
        announcements. `late`: something is planned between the last song of all and the blessing."""
        self.special, self.late = special and announcements, late
        self._greeting: ToAnnouncements | None = None
        """There from the last song until the announcements, if something special comes first."""
        self._opening: ToBlessing | None = None
        """There from the last song until the blessing, if something comes first."""
        self._two_people = two_people
        self._edge: ToSermon | None = None
        """There during the announcements only."""
        self._better: ToSermon | None = None
        """The same for the words of the second ear, which come later."""
        self._end: FromSermon | None = None
        """There during the sermon only."""
        self.before, self.total = before, total
        self.communion, self.announcements = communion, announcements
        self.phase = "worship"
        """worship, between (its last song is over), sermon, communion, response, closing."""
        self.since = 0.0
        """When this phase began."""
        self.singing = False
        self.told: dict[str, float] = {}
        """The parts there have been, and when."""
        self.news: list[tuple[float, str]] = []
        """What was found since the caller last emptied it."""
        self.sermon_left = False
        """Somebody else listens for the sermon after the announcements too: long talk is not the sermon so soon."""
        self.withdrawn = False
        """It sounded like the blessing, and then they sang on."""
        self.words: list[tuple[float, str]] = []
        self.song_ended = 0.0
        self.blessed = 0.0
        self._song = -1
        self._times: list[float] = []
        self._you: list[float] = []
        self._bread: list[tuple[float, str]] = []
        self._prayer: float | None = None
        self._name = -99.0
        self._again = -999.0
        """When it began to listen for the sermon again."""
        self._sure = False
        self._low = 0
        self._table = self._soft = -999.0

    # What the words say ------------------------------------------------------------------------------------

    def rate(self, now: float, seconds: float, since: float = 0.0) -> float:
        """Words a second: singing has about 0.9, talk 2.5, whatever is sung or said. None from before `since` count."""
        return sum(at > max(now - seconds, since) for at in self._times) / seconds

    def last(self) -> float | None:
        return self._times[-1] if self._times else None

    def tail(self, count: int) -> str:
        return " ".join(word for _, word in self.words[-count:])

    def at_the_table(self, now: float) -> bool:
        heard = {word for at, word in self._bread if at > now - 150}
        return len(heard) >= 2 or "communion" in heard

    def blessing_words(self) -> bool:
        if self.late:
            now = self.words[-1][0] if self.words else 0.0
            return opens_blessing(" ".join(word for at, word in self.words if at > now - 12))
        return bool(_BLESSING.search(self.tail(7)) or _RECEIVE.search(self.tail(6)))

    def _praying(self, since: float) -> float:
        return sum(_PRAYING.get(word, 0) for at, word in self.words if at > since)

    # News --------------------------------------------------------------------------------------------------

    def say(self, now: float, part: str) -> None:
        if part in self.told:
            return
        self.told[part] = now
        self.news.append((now, part))
        # What was said of communion inside the sermon counts once the screen is taken back.
        if part == BACK and self.communion and now - self._table < 300 and COMMUNION not in self.told:
            self.told[COMMUNION] = now
            self.news.append((now, COMMUNION))

    def hand_over(self, now: float) -> None:
        """Somebody else has the screen now: first whoever makes the announcements, if they are planned here."""
        self.singing, self._prayer, self.since = False, None, now
        if self.announcements and ANNOUNCEMENTS not in self.told:
            self.phase, self._greeting = "between", None
            self.say(now, ANNOUNCEMENTS)
            self._edge, self._better = ToSermon(now, self._two_people), ToSermon(now, self._two_people)
        else:
            self.phase, self._greeting, self._edge, self._end = "sermon", None, None, FromSermon(now)
            self._better = None
            self.say(now, SERMON)

    def songs_over(self, now: float) -> None:
        """Those before the sermon, sung or not."""
        self.phase, self.since = "between", now
        if self.special and ANNOUNCEMENTS not in self.told:
            self._greeting = ToAnnouncements()

    def _seems_over(self, now: float) -> None:
        """The sermon may be over: at once if that is sure, otherwise when what follows says so."""
        if self._end is None or self._end.seems_over(now):
            self.take_back(now)

    def take_back(self, now: float) -> None:
        self._prayer = self._end = None
        self.say(now, BACK)
        if self.communion:
            self.phase = "communion"
        elif self.total > self.before:
            self.phase = "response"
        else:
            self._close(now)

    def _close(self, now: float) -> None:
        """Nothing is sung any more."""
        self.phase, self.since = "closing", now
        if self.late and BLESSING not in self.told:
            self._opening = ToBlessing([each for each in self.words if each[0] > now - 6])

    def bless(self, now: float) -> None:
        self._opening = None
        self.say(now, BLESSING)
        self.blessed = now

    def take_back_blessing(self) -> None:
        for part in (BLESSING, END):
            self.told.pop(part, None)
        self.withdrawn, self._low, self.phase = False, 0, "response"

    def leave_sermon(self, on: bool, now: float) -> None:
        if self.sermon_left and not on:
            self._again = now
        self.sermon_left = on

    @property
    def announcing(self) -> bool:
        return ANNOUNCEMENTS in self.told and SERMON not in self.told

    @property
    def in_special(self) -> bool:
        """The last song is over, and nobody has greeted for the announcements yet."""
        return self._greeting is not None and self.phase == "between"

    @property
    def longest(self) -> int:
        """How long people may talk in the announcements before it is the sermon."""
        return WITH_ANOTHER_S if self.sermon_left else ANNOUNCEMENTS_S

    # What comes in -----------------------------------------------------------------------------------------

    def song(self, now: float, number: int, begins: bool) -> None:
        self.singing = begins
        if begins:
            self._song, self._prayer = number, None
            if self.in_special:
                self.phase = "worship"
            self._greeting = self._opening = None
            if self.phase in ("sermon", "communion") and number >= self.before:
                self.phase = "response"
                self.say(now, BACK)
            return
        self.song_ended = now
        if number == self.before - 1 and self.phase == "worship":
            self.songs_over(now)
        if number == self.total - 1 and number >= self.before:
            self._close(now)

    def tick(self, now: float) -> None:
        """What silence says."""
        self._tick(now)
        if self.phase == "sermon" and self._end:
            waiting = self._end.waiting
            self._decided(now, waiting, self._end.tick(now))

    def _decided(self, now: float, waiting: bool, over: bool) -> None:
        if over:
            self.take_back(now)
        elif waiting and self._end and not self._end.waiting:
            self._prayer = None  # it was none, or not the last

    def _tick(self, now: float) -> None:
        if BLESSING in self.told and END not in self.told and not self._sure:
            self._doubt_blessing(now)
        if self.announcing and self._edge and self._edge.tick(now):
            self.hand_over(now)
        if not self.words or self.singing:
            return
        last = self.words[-1][0]
        quiet = now - last
        if self._prayer is not None:
            settled = quiet >= 10 and last - self._prayer >= 6 and self._praying(last - 25) >= 3.5
            if settled or (quiet >= 3 and last - self._name <= 1.5):
                if self.phase == "between" and last > self.song_ended + 4:
                    if not self.announcing and not self.in_special:
                        self.hand_over(now)
                elif self.phase == "sermon" and now - self.since > SHORTEST_SERMON:
                    self._seems_over(now)
        over = self.phase == "closing" and BLESSING in self.told and not self.withdrawn
        if over and quiet >= 10 and last - self.since > 40 and self.rate(last, 20) >= 1.5:
            self.say(now, END)

    def _doubt_blessing(self, now: float) -> None:
        """A blessing is spoken. When it goes at the pace of singing, they are singing."""
        if self.withdrawn:
            if self.rate(now, 20) >= 1.9:
                self._bless_again(now, now - 15)
            return
        gone = now - self.blessed
        window = min(30.0, gone)
        count = sum(at > now - window for at in self._times)
        self._low = self._low + 1 if gone >= 15 and count / window < 1.4 and count >= 6 else 0
        self.withdrawn = self._low >= 5

    def _bless_again(self, now: float, since: float) -> None:
        self.withdrawn, self._low, self.blessed = False, 0, since
        self.news.append((now, BLESSING))

    def wants_better(self, now: float) -> bool:
        """Whether a second ear is of use now."""
        return self.announcing and self._better is not None and now - self._better.since >= FROM_S

    def better(self, now: float, words: list[tuple[float, str]]) -> None:
        """What the second ear made out by `now`, and when each word was said. Whichever ear hears it first counts."""
        for at, word in words:
            if self._better and self._better.word(at, spoken(word)):
                self.hand_over(now)

    def word(self, now: float, word: str) -> None:
        word = spoken(word)
        if self._end:
            self._end.hear(now, word)
        self._word(now, word)
        if self.phase == "sermon" and self._end:
            waiting = self._end.waiting
            self._decided(now, waiting, self._end.word(now, self._praying(now - 25) >= 3))

    def _word(self, now: float, word: str) -> None:
        self._times = [at for at in self._times if at > now - 200] + [now]
        self.words = [each for each in self.words if each[0] > now - 40] + [(now, word)]
        self._you = [at for at in self._you if at > now - 240] + [now] * (word.strip("'") in _YOU)
        self._bread = [each for each in self._bread if each[0] > now - 150] + [(now, word)] * (word in _TABLE)
        if BLESSING in self.told and _BLESSING_FOR_SURE.search(self.tail(6)):
            self._sure = True
            if self.withdrawn:
                self._bless_again(now, now)
        self._hear_offering(now)
        ended = self._hear_prayer(now)
        if self.phase == "between":
            self._hear_hand_over(now, word, ended)
            return
        if self.phase == "sermon" and now - self.since > SHORTEST_SERMON and ended:
            if self._prayer is not None and sum(at > self._prayer - 1 for at in self._you) >= 5:
                self._seems_over(now)
                return
            self._soft = now  # a prayer closed, but too few words of it were made out to be sure
        if self._hear_communion(now):
            return
        if self.phase == "closing" and now - self.since > 1:
            self._hear_blessing(now, word)
        if ended:
            self._prayer = None

    def _hear_offering(self, now: float) -> None:
        if OFFERING in self.told or self.phase not in ("worship", "between"):
            return
        # A phrase this clear does not wait for the song to be over: no song has these words.
        if _OFFERING_FOR_SURE.search(self.tail(6)):
            self.say(now, OFFERING)
        elif self.phase == "worship" and not self.singing and self._song < self.before:
            lately = {word for at, word in self.words if at > max(now - 22, self.song_ended - 2)}
            if _OFFERING.search(self.tail(6)) or sum(_GIVING.get(word, 0) for word in lately) >= 3:
                self.say(now, OFFERING)

    def _hear_prayer(self, now: float) -> bool:
        """Whether a prayer ends with this word."""
        if self._prayer is not None and now - self._prayer >= 6 and _IN_THE_NAME.search(self.tail(6)):
            self._name = now
        if self._prayer is None and _PRAYER_OPENS.search(self.tail(5)):
            self._prayer = now
        if self._prayer is None and self._praying(now - 20) >= (9 if self.phase == "sermon" else 8):
            self._prayer = now - 15
        closes = bool(_PRAYER_CLOSES.search(self.tail(7)))
        ended = self._prayer is not None and now - self._prayer >= 6 and closes
        if self._prayer is None and closes:
            # Its opening was not made out: what was said in the last 40 s tells.
            thick = sum(_PRAYING.get(word, 0) for _, word in self.words if word not in ("we", "us"))
            if thick >= 7 and sum(word in _YOU for _, word in self.words) >= 4:
                self._prayer, ended = now - 30, True
        if self._prayer is not None and now - self._prayer > 240:
            self._prayer = None
        return ended

    def _hear_hand_over(self, now: float, word: str, ended: bool) -> None:
        """Early costs little after the songs: whoever speaks next has the button. In announcements it costs more, and
        people pray there too, so that no prayer alone begins the sermon."""
        if self.announcing:
            # Somebody else who stops listening for a moment does not end announcements that have been long.
            talk = now - self.since > self.longest and now - self._again > 60 and self.rate(now, 20) >= 1.8
            if (self._edge and self._edge.word(now, word)) or talk:
                self.hand_over(now)
            return
        if self._greeting:
            if self._greeting.word(now, word):
                self.hand_over(now)
            elif now - self.since > WITH_SPECIAL_S and self.rate(now, 20) >= 1.8:
                self.told[ANNOUNCEMENTS] = now  # over by now, unheard
                self.hand_over(now)
            return
        if self.announcements and _WELCOME.search(self.tail(8)):
            self.hand_over(now)
            return
        ended = ended or (self._name > self.song_ended + 4 and now - self._name > 3)
        amen = word in _AMEN and now - self.song_ended > 4
        talk = now - self.since > 60 and self.rate(now, 20) >= 1.8
        if (self.rate(now, 15) >= 1.3 and (ended or amen)) or talk:
            self.hand_over(now)

    def _hear_communion(self, now: float) -> bool:
        if not self.communion or COMMUNION in self.told:
            return False
        if self.phase == "sermon" and BACK not in self.told and now - self.since > SHORTEST_SERMON:
            if self._prayer is None and _TO_COMMUNION.search(self.tail(10)):
                self._table = now
                self.take_back(now)
                return True
        after_sermon = self.phase in ("communion", "response") and not self.singing
        if after_sermon and _BREAD_AND_CUP.search(self.tail(7)):
            self.say(now, COMMUNION)
            return True
        if not _COMMUNION.search(self.tail(6)):
            return False
        if self.phase == "sermon" and BACK not in self.told:
            self._table = now
            if now - self._soft < 60:
                self._seems_over(now)
                return True
        elif after_sermon:
            self.say(now, COMMUNION)
            return True
        return False

    def _hear_blessing(self, now: float, word: str) -> None:
        if self._opening:
            if self._opening.word(now, word):
                self.bless(now)
        elif BLESSING not in self.told and not self.late:
            talk = sum(at > max(self.since + 1, now - 8) for at, _ in self.words) >= 12
            if (
                _BLESSING.search(self.tail(7))
                or (_PRAYER_OPENS.search(self.tail(5)) and self.rate(now, 8) >= 1.5)
                or (talk and (self.rate(now, 15) >= 1.8 or now - self.since < 15))
            ):
                self.bless(now)
        blessed = BLESSING in self.told and not self.withdrawn and now - self.blessed > 8
        if blessed and END not in self.told and word in _AMEN and self.rate(now, 20) >= 1.3:
            self.say(now, END)
