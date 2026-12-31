"""The moment one part of a service ends and the next begins, from the words around it and the pauses between them.

A detector is made when its moment may come and dropped when it has: what it listens for is said at other times too.
Give it words in order with `word` and the time once a second with `tick`; both say whether this is the moment. Later
ones for other moments can have the same shape.

The words come from a small recognizer that garbles many of them: some patterns have spellings nobody would write.
"""

import re

_WORD = r"(w(o+r)*d|worord|wd|scriptures?|message|sermon)"
_INTO = re.compile(
    r"\b(dive|jump|get|go|step|turn|look|come|begin|listen)\w*\b.{0,14}\b(into|to|in)\b.{0,22}\b" + _WORD + r"\b"
)
_BEFORE = re.compile(
    r"\bbefore (we|i|you)\b.{0,60}\b(bow|pray\w*)\b|\bbefore (we|i)\b.{0,6}(dive|jump|get|go) (in|into)\b"
)
_INTRODUCES = re.compile(
    r"\b(shar\w*|speak\w*|preach\w*|bring\w*|deliver\w*)\b.{0,25}\b(from|out of|the|god'?s)\b.{0,14}\b" + _WORD + r"\b"
    r"|\bwelcom\w*\b.{0,30}\b(pastor|friend|speaker)\b|\bwarm welcome\b|\bintroduc\w*\b.{0,20}\b(speaker|preacher)\b"
    r"|\bpastor\b.{0,40}\b(come|share|welcome)\b"
)
_GREETS = re.compile(r"^(\w+ ){0,2}(good )?(morning|hello|hi|hey|afternoon)\b")
_TO_PEOPLE = re.compile(r"\b(so i|i want|i wonder|excuse me|good morning|have you|do you|if you|how many)\b")
_STARTS = re.compile(
    r"\bi want (you )?to (start|begin|share|tell|ask|give)\b|\bi want you to\b.{0,12}\bstart\b"
    r"|\bstart off (this|by|thinking)\b"
)
_PRAY = re.compile(r"\b(bow|pray|prayer|praying)\b")
_TO_GOD = re.compile(
    r"\b(he[a-z]+ly|heav\w*|dear|gracious|almighty)\b.{0,12}\b(fath\w*|lord|god)\b|\b(lord|father|god) (we|i)\b"
)
_ASKS_FOR_THE_WORD = re.compile(
    r"\b(would you|we ask|we pray|may you|help us|god|lord)\b.{0,60}\b(speak\w*|minister\w*|teach\w*|open\w*)\b.{0,60}"
    r"\b(through|from|in|to|by) (the|your|thy) " + _WORD + r"\b"
)
_IN_THE_NAME = re.compile(r"\bname\b.{0,40}$|\bjesus'?( name)?\b.{0,30}$")
_AMEN = re.compile(r"\b(a+men|aen|ahmen)\b")

_CLEAR_END = re.compile(r"\b(in\b.{0,32}\bname\b|in jesus'?|in christ'?s?)(?! is).{0,24}\b(a+men|aen)$")
_INVITES = re.compile(
    r"\b(as we (continue|transition|respond|close)|commun\w+|let'?s stand|stand (up|with|and)"
    r"|we'?re (going to|gonna) (invite|sing|continue)|time of worship|closing song|thank you pastor|next song)\b"
)

FROM_S = 60
"""Not before announcements have lasted so long."""
AWAKE_S, PRAYER_S = 75, 240
"""How long what was said of the Word or the preacher counts, and how long a prayer after it."""

_ANNOUNCER = re.compile(
    r"\bwel?come\w* (you )?((this morning )?to )(the |our )?(cros\w*|church)\b|\bmy name is\b"
    r"|\b(thank\w*|thanks) (you )?for joining\b|\bjoining us (in|for) wor\w*|\bchurch cros\w+ (generation|gen)\w*"
    r"|\b(news|new) and (upcoming|\w*coming) events\b|\bupcoming (news|events)\b"
)
_VERSE = r"(w\w{0,4}d|sc?\w{0,3}r\w*pture|prayer|christ)"
_OPENS_BLESSING = re.compile(
    r"\breceiv\w*( \w+){0,3} (blessing|benediction)\b|\b(stand|standing|stain|rise)( \w+){0,5} receiv\w*\b"
    r"|\bbenediction\b|\bblessing from the w\w{0,4}d\b|\b(remain|continue|keep) (standing|stain)\b"
    r"|\b(clos\w*|end)( \w+){0,4} (time|service|worship|us)( \w+){0,4} " + _VERSE + r"\b"
    r"|\bwor*d of (the )?s\w{0,4}r\w*pture\b"
)


def opens_blessing(said: str) -> bool:
    return bool(_OPENS_BLESSING.search(said))


class ToAnnouncements:
    """From something special after the last song to the announcements: only the announcer's greeting is the moment.
    People pray, talk and read in what comes before it."""

    def __init__(self):
        self._words: list[tuple[float, str]] = []

    def word(self, now: float, word: str) -> bool:
        self._words = [each for each in self._words if each[0] > now - 8] + [(now, word)]
        return bool(_ANNOUNCER.search(" ".join(word for _, word in self._words)))


class ToBlessing:
    """From something else after the last song to the blessing: only the words that open a blessing are the moment."""

    def __init__(self, before: list[tuple[float, str]] | None = None):
        """`before`: what was said in the last seconds of the song."""
        self._words = list(before or [])

    def word(self, now: float, word: str) -> bool:
        self._words = [each for each in self._words if each[0] > now - 12] + [(now, word)]
        return opens_blessing(" ".join(word for _, word in self._words))


class ToSermon:
    """From the announcements to the sermon. Somebody says that the Word comes next, or introduces the preacher: that
    wakes it. The moment is then the first words after the prayer, or after the preacher's way to the front."""

    def __init__(self, since: float, two_people: bool = False):
        """`two_people`: somebody else preaches than makes the announcements, so that a shorter pause before a greeting
        is enough."""
        self.since = since
        self._pause = 4.5 if two_people else 7.0
        self._awake: float | None = None
        self._introduced = False
        self._prayer: float | None = None
        self._closed: float | None = None
        self._last: float | None = None
        self._words: list[tuple[float, str]] = []
        self._coming: list[tuple[re.Pattern, float, list[str]]] = []
        """What the next words have to say, until when, and those there were."""

    def tick(self, now: float) -> bool:
        """What was waited for."""
        due = [each for each in self._coming if each[1] < now]
        self._coming = [each for each in self._coming if each[1] >= now]
        return any(pattern.search(" ".join(words)) for pattern, _, words in due)

    def word(self, now: float, word: str) -> bool:
        """`word`: in small letters, without punctuation."""
        found = self.tick(now)
        gap = now - self._last if self._last is not None else 0.0
        self._last = now
        for _, _, words in self._coming:
            if len(words) < 14:
                words.append(word)
        self._doze(now)
        if self._is_it(now, word, gap):
            self._sleep()
            found = True
        self._listen(now, word, gap)
        return found

    def _sleep(self) -> None:
        self._awake = self._prayer = self._closed = None

    def _doze(self, now: float) -> None:
        if self._awake is None:
            return
        since, most = (self._awake, AWAKE_S) if self._prayer is None else (self._prayer, PRAYER_S)
        if now - since > most:
            self._sleep()

    def _said(self, words: int) -> str:
        return " ".join(word for _, word in self._words[-words:])

    def _is_it(self, now: float, word: str, gap: float) -> bool:
        """Whether the sermon begins with this word. A pause is judged by the word that ends it."""
        if self._awake is None:
            if gap >= self._pause and now - self.since > 120:
                self._coming.append((_GREETS, now + 2, [word]))
            return False
        if now - self.since < FROM_S:
            return False
        if self._prayer is None:
            return self._introduced and gap >= 3.5
        if self._closed is not None and now - self._closed >= 1 and (gap >= 1.2 or now - self._closed >= 2.5):
            return True
        if now - self._prayer < 25:
            return False
        # The amen was not made out.
        if gap >= 2.4:
            self._coming.append((_TO_PEOPLE, now + 3, [word]))
        return bool(_STARTS.search(f"{self._said(7)} {word}"))

    def _listen(self, now: float, word: str, gap: float) -> None:
        if self._awake is not None and self._prayer is None and gap >= 1.8 and _PRAY.search(self._said(9)):
            self._prayer = now
        self._words = [each for each in self._words if each[0] > now - 14] + [(now, word)]
        if _INTO.search(self._said(14)) or _BEFORE.search(self._said(22)):
            self._introduced = self._introduced and self._awake is not None
            self._awake = now
        if _INTRODUCES.search(self._said(14)):
            self._awake, self._introduced = now, True
        if self._prayer is None and _ASKS_FOR_THE_WORD.search(" ".join(each for _, each in self._words)):
            # Only the prayer right before the sermon asks for that, and by then it has gone on for a while.
            self._awake, self._introduced, self._prayer = now, False, now - 25
        if self._awake is None:
            return
        if self._prayer is None:
            if _TO_GOD.search(self._said(9)) and _PRAY.search(self._said(30)):
                self._prayer = now
        elif now - self._prayer >= 8:
            if _AMEN.search(word):
                self._closed = now
            elif self._closed is None and gap >= 2:
                if _IN_THE_NAME.search(" ".join(each for _, each in self._words[-8:-1])):
                    self._closed = now - gap


CLEAR_FROM_S = 12 * 60
"""A prayer that is clearly heard to end does not end the sermon before it has lasted so long."""
WAIT_S, QUIET_S, TEACHING = 15, 5, 1.7
"""How long a prayer that only seems to be over is waited on, how much silence says that it is, and the words a second
of somebody who goes on teaching."""


class FromSermon:
    """From the sermon to what comes after it. A prayer whose end is clearly heard is the moment. Where a prayer only
    seems to have ended, silence, an invitation or singing has to follow; teaching that goes on says it was none."""

    def __init__(self, since: float):
        self.since = since
        self._words: list[tuple[float, str]] = []
        self._seemed: float | None = None

    def _said(self, words: int, since: float = -1e9) -> str:
        return " ".join([word for at, word in self._words if at > since][-words:])

    @property
    def waiting(self) -> bool:
        return self._seemed is not None

    def hear(self, now: float, word: str) -> None:
        self._words = [each for each in self._words if each[0] > now - 40] + [(now, word)]

    def word(self, now: float, praying: bool) -> bool:
        """After `hear`. `praying`: what was said lately has the words of a prayer."""
        clear = now - self.since > CLEAR_FROM_S and praying and _CLEAR_END.search(self._said(10))
        return bool(clear) or self.tick(now)

    def seems_over(self, now: float) -> bool:
        """A prayer may have ended here. True when that is sure."""
        if _CLEAR_END.search(self._said(10)):
            return True
        if self._seemed is None:
            self._seemed = now
        return False

    def tick(self, now: float) -> bool:
        if self._seemed is None:
            return False
        waited = now - self._seemed
        quiet = now - (self._words[-1][0] if self._words else 0)
        if _INVITES.search(self._said(10, self._seemed)) or (quiet >= QUIET_S and waited >= QUIET_S):
            return True
        if waited < WAIT_S:
            return False
        said = sum(at > self._seemed for at, _ in self._words)
        self._seemed = None
        return said / waited < TEACHING
