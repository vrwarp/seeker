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
_IN_THE_NAME = re.compile(r"\bname\b.{0,40}$|\bjesus'?( name)?\b.{0,30}$")
_AMEN = re.compile(r"\b(a+men|aen|ahmen)\b")

FROM_S = 60
"""Not before announcements have lasted so long."""
AWAKE_S, PRAYER_S = 75, 240
"""How long what was said of the Word or the preacher counts, and how long a prayer after it."""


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
