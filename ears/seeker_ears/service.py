"""A whole service: which song it is, where in it, who has the screen, and what is on it.

Song after song goes through a `Session`; `Parts` says what is spoken. In here is what neither can know alone: that a
song is over because somebody talks, that the band left one out or went back to it, that the preacher is done because
the next song is sung. And the screen: the next song's first slide is up before anybody sings it, no words stay up
while somebody talks, and while somebody else has the screen nothing is touched.
"""

from collections import deque
from dataclasses import dataclass, field

import numpy as np

from .follower import STEP_MS
from .leaving import Leaving
from .letters import SYMBOLS, Evidence, clean, longest_run, packed
from .parts import ANNOUNCEMENTS, BACK, BLESSING, COMMUNION, END, SERMON, SHORTEST_SERMON, Parts, spoken
from .session import Belief, Session, Song
from .watcher import Watcher

HEARD_RUN = 14
"""Letters in a row, or points of likeness, that count as hearing a song which is not expected."""
CLEARLY = 6
"""And so many more than any other song has."""
TALK_RATE = 1.9
"""Words a second that nobody sings."""

WORD_LAG_S = 2
"""A word counts from so long after it was said: that is when the recognizer usually has it."""

OPEN_QUIET_S = 5
"""The next song's first slide comes up when nobody has said a word for so long."""
OPEN_QUIET_AFTER_TALK_S = 10
OPEN_WAIT_S = 75
"""A first slide nobody has sung by then was put up too early: people pray in silence. It comes down. In 52 services
those that were right were sung within 60 s."""
"""The same after the sermon, when whoever took over goes on talking."""
TALK_WORDS = 8
"""Words in five seconds that take a slide down again."""
OFFERING_SLIDE_S = 12
"""A slide about the offering stays up at least so long. People at the desk leave it for 13 to 46 seconds."""
RETRY_S = 5
BEFORE_S = 60
"""So much of the sound before a song's clock began is kept, to compare with earlier recordings."""


@dataclass
class Show:
    at: float
    """On the sound's clock, ms."""
    song: int
    """The number the caller gave it."""
    slide: int | None
    why: str


@dataclass
class ServiceStep:
    shows: list[Show]
    parts: list[tuple[float, str]]
    """What part of the service began, and when (ms)."""
    song: int | None
    """The song that is listened for, or sung."""
    slide: int | None = None
    word: int = 0
    sure: float = 0.0
    in_song: bool = False
    measure: float | None = None
    heard: str = ""


@dataclass(eq=False)
class _Part:
    """One song of the running order, and what has become of it."""

    number: int
    song: Song
    planned: int
    letters: np.ndarray = field(init=False)
    whole: np.ndarray = field(init=False)
    slides: dict[int, np.ndarray] = field(init=False)
    words: set[str] = field(init=False)
    skipped: bool = False
    begun: float | None = None
    """When its first slide came up because it was sung."""
    over: bool = False
    shown: int = 0
    """How many slides of it have been up."""

    def __post_init__(self):
        texts = {k: clean(text) for k, text in self.song.texts.items()}
        self.letters = packed("|".join(texts.values()))
        self.whole = packed(" ".join(texts.values()))
        self.slides = {k: packed(text) for k, text in texts.items() if text}
        self.words = {word.replace("'", "") for text in texts.values() for word in text.split()}

    @property
    def first(self) -> int | None:
        return next((k for k in self.song.order if k in self.slides), None)

    def far(self) -> float:
        return self.shown / max(1, len(self.song.order))


def likeness(heard: str, text: np.ndarray) -> float:
    """How well `heard` fits its best place in `text`: a point for a right letter, one off for a wrong, missing or
    extra one."""
    row = np.zeros(len(text) + 1)
    slope = np.arange(len(text) + 1.0)
    best = 0.0
    for letter in heard:
        new = np.zeros_like(row)
        new[1:] = np.maximum(0, np.maximum(row[:-1] + np.where(text == ord(letter), 1.0, -1.0), row[1:] - 1))
        row = np.maximum(new, np.maximum.accumulate(new + slope) - slope)
        best = max(best, float(row.max()))
    return best


def letters_of(rows: np.ndarray) -> str:
    top = rows.argmax(1)
    before = np.concatenate([[-1], top[:-1]])
    return "".join(SYMBOLS[s] for s, p in zip(top, before) if s != p and (SYMBOLS[s] or " ") != " ")


class _Loudness:
    """How loud it is, every 50 ms, in dB."""

    def __init__(self):
        self.levels: deque[float] = deque(maxlen=20 * 60 * 20)
        self._rest = np.zeros(0, np.float32)

    def hear(self, sound: np.ndarray) -> None:
        sound = np.concatenate([self._rest, sound])
        count = len(sound) // 800
        self._rest = sound[count * 800 :]
        power = (sound[: count * 800].reshape(count, 800) ** 2).mean(1)
        self.levels.extend(20 * np.log10(np.sqrt(power) + 1e-6))

    def dropped(self, seconds: float) -> bool:
        """Whether a second of the last four was far below what it was over the last `seconds`."""
        levels = np.array(self.levels)[-int(seconds * 20) :]
        if len(levels) < 100:
            return False
        ends = [len(levels) - 20 * back for back in range(4)]
        return max(np.percentile(levels[end - 20 : end], 15) for end in ends) < np.median(levels) - 16


class _Screen:
    """What should be up, from slides that are due, words that are spoken, and the part of the service."""

    def __init__(self, service: "Service"):
        self._service = service
        self._due: list[tuple[float, _Part, int | None, str]] = []
        self.up: tuple[_Part, int] | None = None
        """What is on the screen, as far as is known here."""
        self._sung: tuple[_Part, int] | None = None
        self._why = ""
        self.last: _Part | None = None
        """The song that was on last."""
        self.unsure = False
        """This began in the middle of the service: which song was the last one is not known until one is heard."""
        self._opening: _Part | None = None
        self._opened = 0.0
        self._in_vain: _Part | None = None
        """Its first slide has been up for nothing: not again before somebody has talked."""
        self._talked_over = False
        self._reflecting = False
        """Communion is explained or taken: its song may come late, but not over the words."""
        self._calm = 0
        self._long_talk = False
        self._hold = self._again = 0.0
        """No first slide before the one, and nothing at all before the other: people are not worked against."""
        self.ended = False
        self.leaving = Leaving(likeness)

    def due(self, at: float, part: _Part, slide: int | None, why: str) -> None:
        self._due.append((at, part, slide, why))

    def _apply(self, at: float, part: _Part, slide: int | None, why: str) -> None:
        self._why = why
        if slide is None:
            self._sung = None
            part.over = part.over or why == "over"
            return
        if part.begun is None:
            part.begun = at
        part.over = False
        part.shown += 1
        self.last, self._sung = part, (part, slide)
        self._talked_over, self._opening = False, None

    def person(self, part: _Part, slide: int) -> None:
        """Somebody put this slide up."""
        self._due = []
        self._apply(self._service.now, part, slide, "")
        self.up, self._hold, self._again = (part, slide), 0.0, 0.0
        self.leaving.forget()

    def stays(self, part: _Part | None, slide: int) -> None:
        """What was asked for did not happen: this is still up, or something that is no song."""
        self._due = []
        self.leaving.forget()
        if part:
            self._sung = self.up = (part, slide)
            self._hold = self._service.now + RETRY_S
        else:
            self.up, self._again = None, self._service.now + RETRY_S

    def song_over(self, part: _Part, talked: bool = False) -> None:
        part.over = True
        if self._sung and self._sung[0] is part:
            self._sung = None
        service = self._service
        if talked and COMMUNION in service.parts.told and part is service.first_after_sermon():
            self._reflecting, self._calm = True, 0

    def song_begins(self, part: _Part) -> None:
        if part.begun is None:
            part.begun = self._service.now
        if self._opening is part and self._sung is None and part.first is not None:
            self._sung = (part, part.first)  # it stays, until its slides are due
        self.last, self._opening = part, None

    def past_the_songs(self) -> None:
        """The songs before the sermon are over, whether or not they were heard here."""
        before = self._service.songs[: self._service.before]
        if before and (self.last is None or self.last in before):
            self.last = before[-1]
            self.last.over = True

    def part(self, name: str) -> None:
        """What is up is no longer a song's: whoever is told of this part shows what belongs to it, or nothing."""
        if name == BACK:
            return
        self._sung = self._opening = self.up = None
        self._due = []
        self._why = name
        if name == COMMUNION and self.last is not self._service.first_after_sermon():
            self._reflecting, self._calm = True, 0
        elif name == "offering":
            self._hold = self._service.now + OFFERING_SLIDE_S
        elif name == SERMON:
            self.past_the_songs()
        elif name in (BLESSING, END):
            self.ended = True

    def settle(self) -> None:
        """What was due by now is up, before anything else is found out: that a song is over, for one."""
        self._due.sort(key=lambda due: due[0])
        while self._due and self._due[0][0] <= self._service.now:
            self._apply(*self._due.pop(0))

    def step(self) -> list[Show]:
        """What to change now, and until the next step a second from now."""
        now = self._service.now
        shows: list[Show] = []
        self.settle()
        self._find_end(now)
        self._find_opening(now)
        self._find_talk(now)
        self._show(now, shows)
        part = self._sung[0] if self._sung else None
        if part and self.leaving.hear(round(now), part.number, part.song):
            self._show(now, shows)
        while self._due and self._due[0][0] < now + STEP_MS / 1000:
            at, *rest = self._due.pop(0)
            self._apply(at, *rest)
            self._show(at, shows)
        return shows

    def _show(self, at: float, shows: list[Show]) -> None:
        want, why = self._sung, self._why
        if want is None and self._opening is not None and self._opening.first is not None:
            want, why = (self._opening, self._opening.first), "opening"
        if self._sung and self._talked_over:
            want, why = None, "talk"
        if want and self._reflecting and want[0] is self._service.first_after_sermon():
            want, why = None, "reflecting"
        if at >= self._again and (why != "opening" or at >= self._hold):
            sung = want if want and why != "opening" else None
            self.leaving.follow(at, sung[0].number if sung else None, sung[1] if sung else None)
            if want and self.leaving.instead is not None:
                want, why = (want[0], self.leaving.instead), "heard"
        if want == self.up or at < self._again or (why == "opening" and at < self._hold):
            return
        before, self.up = self.up, want
        if want:
            shows.append(Show(1000 * at, want[0].number, want[1], why))
        elif before:
            shows.append(Show(1000 * at, before[0].number, None, why or "over"))

    def _find_end(self, now: float) -> None:
        """Most of the sheet was up, no word for four seconds, and it is far quieter: the song is over."""
        part = self.last
        if part is None or part.over or part.begun is None or now - part.begun <= 30 or part.far() < 0.6:
            return
        if self._service.said(4) == 0 and self._service.loudness.dropped(now - part.begun):
            part.over = True
            if self._sung and self._sung[0] is part:
                self._sung = None

    def _find_opening(self, now: float) -> None:
        service = self._service
        part = service.after(self.last)
        back = BACK in service.parts.told
        first = part is not None and part is service.first_after_sermon()
        may = part is not None and not self.ended and part.begun is None and (self.last is None or self.last.over)
        may = may and not (self.unsure and self.last is None)
        if not may or (first and not back) or (service.held and not back):
            self._opening = None
            return
        if first and not self._long_talk and now - service.parts.told[BACK] >= 45:
            self._long_talk = service.said(45) >= 70
        quiet = OPEN_QUIET_AFTER_TALK_S if first and self._long_talk else OPEN_QUIET_S
        if self._opening is not None and self._opening is not part:
            self._opening = None
        if service.said(5) >= TALK_WORDS:
            self._in_vain = None
        if self._opening is None:
            at_start = self.last is None and now < 3
            if self._sung is None and part is not self._in_vain and (at_start or service.said(quiet) == 0):
                self._opening, self._opened = part, now
        elif service.said(5) >= TALK_WORDS:
            self._opening = None
        elif now - self._opened >= OPEN_WAIT_S:
            self._opening, self._in_vain, self._why = None, part, "unsung"

    def _find_talk(self, now: float) -> None:
        """Late in a song, words that are not the song's: somebody prays or speaks over the last chords."""
        if self._sung and not self._talked_over and self._sung[0].far() >= 0.7:
            part = self._sung[0]
            words = [word.replace("'", "") for word in self._service.lately(5)]
            known = sum(word in part.words for word in words)
            if len(words) >= TALK_WORDS and known <= 0.6 * len(words):
                self._talked_over = self._service.run_of(part) < 8
        if self._reflecting:
            first = self._service.first_after_sermon()
            if self._sung and self._sung[0] is first:
                self._calm = self._calm + 1 if self._service.said(10) < 18 else 0
            # Four seconds of singing, or the song after it.
            if self._calm >= 4 or (self._sung and self._sung[0] is not first):
                self._reflecting = False


@dataclass
class _Listening:
    """One song being followed."""

    part: _Part
    session: Session
    origin: int
    """Its own clock starts here, ms."""
    heard: bool = False
    since: float | None = None
    talked_out: bool = False
    """Somebody talks: over for the service, though the song may still come back."""
    talk: int = 0
    far: int = 0


class Service:
    """Give it words with `word` as they come and a second of sound with `hear`, once a second. Times in ms."""

    def __init__(
        self, songs: list[tuple[int, Song]], before: int, communion=False, announcements=False, watcher=None, **planned
    ):
        """`songs`: in the order planned, each with a number of the caller's. `before`: how many precede the sermon.
        `planned`: what else the plan says, for `Parts`. `watcher`: who takes a second look at the slide that is up, if
        anybody."""
        self.songs = [_Part(number, song, at) for at, (number, song) in enumerate(songs)]
        self.before = before
        self.parts = Parts(before, len(songs), communion, announcements, **planned)
        self.loudness = _Loudness()
        self.now = 0.0
        """Seconds, on the sound's clock."""
        self._words: deque[tuple[float, str]] = deque()
        self._waiting: deque[tuple[float, str]] = deque()
        self._screen = _Screen(self)
        self._watcher: Watcher | None = watcher
        self.watcher_failed: str | None = None
        """Why there is no second look any more, until somebody has said so."""
        self._believed: tuple[_Part, Belief] | None = None
        """What is thought of the song that was listened to in this step."""
        self._at = 0
        """The song that is listened for: a place in `songs`."""
        self._on: _Listening | None = None
        self._old: dict | None = None
        """The song that just ended, listened to a little longer: bands take the last chorus once more."""
        self._left: dict | None = None
        """The song before, in case they go back to it."""
        self._return = False
        self._changed = -9.0
        self._turned: tuple[_Part, set, float] | None = None
        self._during_sermon: list[tuple[float, _Part]] = []
        self._guessed: _Part | None = None
        """A song that had not been sung when the blessing seemed to begin."""
        self._rows: deque[np.ndarray] = deque(maxlen=2)
        self._sound: deque[np.ndarray] = deque(maxlen=BEFORE_S)
        """The seconds before this one. A song is often found by its words, when the band has long begun."""

    @property
    def following(self) -> tuple[Song, Session, int] | None:
        """The song that is listened for or sung, and when its own clock began, ms."""
        return (self._on.part.song, self._on.session, self._on.origin) if self._on else None

    # For the screen ----------------------------------------------------------------------------------------

    @property
    def held(self) -> bool:
        """Somebody else has the screen."""
        told = self.parts.told
        return (SERMON in told or ANNOUNCEMENTS in told) and BACK not in told

    def said(self, seconds: float) -> int:
        return sum(at > self.now - seconds for at, _ in self._words)

    def lately(self, seconds: float) -> list[str]:
        return [word for at, word in self._words if at > self.now - seconds]

    def after(self, part: _Part | None) -> _Part | None:
        at = 0 if part is None else self.songs.index(part) + 1
        return self.songs[at] if at < len(self.songs) else None

    def first_after_sermon(self) -> _Part | None:
        return self.songs[self.before] if self.before < len(self.songs) else None

    def run_of(self, part: _Part) -> int:
        """The longest run of letters of this song in what was just heard."""
        return max((longest_run(letters_of(rows), part.whole) for rows in self._rows), default=0)

    # What people do ----------------------------------------------------------------------------------------

    def moved(self, number: int, slide: int) -> None:
        """A person put a slide of this song up: that is where the service is, or is about to be."""
        at = next((q for q, part in enumerate(self.songs) if part.number == number), None)
        if at is None:
            return
        part = self.songs[at]
        self._guessed = None
        if at < self.before:
            for name in (ANNOUNCEMENTS, SERMON, BACK, COMMUNION, BLESSING, END):
                self.parts.told.pop(name, None)
            self.parts.phase = "worship"
        else:
            if BLESSING in self.parts.told:
                self.parts.take_back_blessing()
            self.parts.told.setdefault(SERMON, self.now)
            self.parts.told.setdefault(BACK, self.now)
            self.parts.phase = "response"
        self._screen.ended = False
        if self._on and self._on.part is part:
            self._on.session.moved(slide)
        else:
            self._at, self._old, self._left = at, None, None
            self._changed = self.now
            self._follow(slide)
        self._screen.person(part, slide)
        if self._watcher:
            self._watcher.person(number, slide, self.now)

    def screen_is(self, number: int | None, slide: int) -> None:
        """What was asked for did not happen: this slide is still up, or with no `number` something else."""
        part = next((part for part in self.songs if part.number == number), None)
        if part and self._on and self._on.part is part:
            self._on.session.screen_is(slide)
        self._screen.stays(part, slide)
        if self._watcher:
            if part:
                self._watcher.person(part.number, slide, self.now)
            else:
                self._watcher.nothing_of_a_song()

    def opened(self, name: str, since: float | None = None) -> None:
        """A person opened what belongs to this part of the service. `since`: when, ms, if it was before now."""
        parts, now = self.parts, self.now
        if since is not None:
            self.now = since / 1000
        if name in (SERMON, ANNOUNCEMENTS):
            if name in parts.told and BACK not in parts.told:
                self.now = now
                return
            for later in (name, SERMON, BACK, COMMUNION, BLESSING, END):
                parts.told.pop(later, None)
            if name == SERMON:
                parts.told.setdefault(ANNOUNCEMENTS, self.now)
            parts.hand_over(self.now)
        elif name == BACK:
            parts.told.setdefault(SERMON, self.now)
            parts.take_back(self.now)
            self._at = max(self._at, self.before)
        elif name == BLESSING:
            parts.told.setdefault(SERMON, self.now)
            parts.told.setdefault(BACK, self.now)
            self._at = max(self._at, self.before)
            parts.bless(self.now)
        else:
            if name in (COMMUNION, END):  # the sermon is over, whoever heard it
                parts.told.setdefault(SERMON, self.now)
                parts.told.setdefault(BACK, self.now)
                self._at = max(self._at, self.before)
                if name == END:
                    parts.told.setdefault(BLESSING, self.now)
                    parts.phase = "closing"
                elif parts.phase != "response":
                    parts.phase = "communion"
            parts.say(self.now, name)
        parts.news = [news for news in parts.news if news[1] != name]
        if name in (ANNOUNCEMENTS, SERMON, BACK, COMMUNION, BLESSING, END):
            self._screen.past_the_songs()
        self._screen.unsure = self._screen.unsure or since is not None
        self._screen.part(name)
        self.now = now

    def add(self, number: int, song: Song) -> None:
        """A song nobody planned: it is next."""
        at = min(self._at + (1 if self._on and self._on.heard else 0), len(self.songs))
        self.songs.insert(at, _Part(number, song, at))
        self.parts.total += 1
        if at < self.before or (at == self.before and BACK not in self.parts.told):
            self.before += 1
            self.parts.before += 1

    def expect(self, number: int, order: list[int], sections: list[int]) -> bool:
        """This song is likely to be sung in this order. False when it is too late: it is being sung, or was."""
        part = next((part for part in self.songs if part.number == number), None)
        on = self._on if self._on and self._on.part is part else None
        if part is None or part.over or part.shown > 1 or (on and on.heard):
            return False
        part.song.order, part.song.sections = order, sections
        if on:
            self._follow(on.session.screen)
        return True

    # What is heard -----------------------------------------------------------------------------------------

    def word(self, at: float, word: str) -> None:
        """A word somebody said at `at`, or something like it."""
        self._waiting.append((at / 1000 + WORD_LAG_S, word))

    def _take_words(self) -> None:
        while self._waiting and self._waiting[0][0] <= self.now:
            now, word = self._waiting.popleft()
            self._words.append((now, spoken(word)))
            if self._watcher:
                self._watcher.word(now - WORD_LAG_S, word)
            self.parts.word(now, word)
            self._hear_blessing(now)
        while self._words and self._words[0][0] < self.now - 60:
            self._words.popleft()

    def _hear_blessing(self, now: float) -> None:
        """The words of a blessing count though the last song never seemed to end."""
        parts, on = self.parts, self._on
        if BLESSING in parts.told or parts.phase not in ("response", "closing") or self._at < self.before:
            return
        if BACK not in parts.told or now - parts.told[BACK] <= 150 or not parts.blessing_words():
            return
        if on and on.heard and not on.talked_out:
            on.talked_out = True
            self._song_ends(now)
        parts.bless(now)

    def _number(self) -> int:
        """The place the song has for `Parts`: the last one when everything after it was left out."""
        if self._at < self.before:
            rest = self.songs[self._at + 1 : self.before]
            if rest and all(part.skipped for part in rest):
                return self.before - 1
        return self._at

    def _song_ends(self, now: float, talked: bool = False) -> None:
        self.parts.song(now, self._number(), False)
        if self._at < len(self.songs):
            self._screen.song_over(self.songs[self._at], talked)

    def _song_begins(self) -> None:
        self.parts.song(self.now, self._at, True)
        self._screen.song_begins(self.songs[self._at])

    def _follow(self, shown: int | None = None) -> None:
        part = self.songs[self._at]
        after = self.songs[self._at + 1 : self._at + 2]
        part.song.next = [text for each in after for text in each.song.texts.values()]
        session = Session(part.song, shown, np.concatenate(self._sound) if self._sound else None)
        self._on = _Listening(part, session, round(1000 * self.now) - STEP_MS)
        if self._return:
            self._on.heard, self._on.since, self._return = True, self.now - 99, False

    def _go(self, at: int) -> None:
        self._at, self._on = at, None

    def hear(self, t: float, rows: np.ndarray | None, sound: np.ndarray) -> ServiceStep:
        """`rows`: the letter scores of the last four seconds, up to `t`, ms. `sound`: the last second."""
        self.now = t / 1000
        self.loudness.hear(sound)
        if rows is not None:
            self._rows.append(rows)
            self._screen.leaving.rows(round(self.now), rows)
        self._take_words()
        self.parts.tick(self.now)
        self._believed = None
        step = self._listen(rows, sound) if rows is not None else None
        self._sound.append(sound)
        news, self.parts.news = self.parts.news, []
        # A slide that is due now was found from what came before the news.
        for _, name in news:
            self._screen.part(name)
        shows = self._screen.step()
        if self._watcher:
            try:
                shows = shows + self._look_again(rows, sound, shows)
            except Exception as error:  # the service goes on without it
                self._watcher, self.watcher_failed = None, f"{type(error).__name__}: {error}"
        on = self._on
        told = ServiceStep(shows, [(1000 * at, name) for at, name in news], on.part.number if on else None)
        if on and step:
            told.slide, told.word, told.sure = on.session.near(step.report.slide), step.report.word, step.report.sure
            told.in_song, told.measure = step.in_song, step.measure
            told.heard = on.session.evidence.text(round(t) - on.origin - 1200).strip()
        return told

    def _look_again(self, rows: np.ndarray | None, sound: np.ndarray, shows: list[Show]) -> list[Show]:
        """What the watcher changes on the screen. Nothing else in here gets to know of it."""
        watcher = self._watcher
        watcher.hear(self.now, rows, sound)
        for show in shows:
            watcher.shown(show.song, show.slide, show.at / 1000, show.why)
        if self._screen.up is None:
            watcher.nothing_of_a_song()
        if self._believed is None:
            return []
        part, belief = self._believed
        change = watcher.step(self.now, part.number, part.song, belief, bool(shows))
        return [Show(1000 * self.now, change.song, change.slide, change.why)] if change else []

    def _listen(self, rows: np.ndarray, sound: np.ndarray):
        now, parts = self.now, self.parts
        if parts.phase == "sermon":
            parts.singing = False
            self._hear_sermon_end(rows)
        if parts.phase in ("sermon", "between") and self._at >= self.before and BACK not in parts.told:
            self._on = None
            return None
        # Two and a half minutes of talk are the sermon, whatever songs the plan still has. Sung words are none.
        waiting = parts.announcing and now - parts.since < parts.longest
        if parts.phase in ("worship", "between") and self._at > 0 and SERMON not in parts.told and not waiting:
            sung = self._on is not None and self._on.heard and not self._on.talked_out
            if not sung and parts.rate(now, 150, parts.song_ended) >= TALK_RATE and not parts.in_special:
                if parts.special and ANNOUNCEMENTS not in parts.told:
                    parts.songs_over(now)
                else:
                    parts.hand_over(now)
        self._guess_blessing()
        if SERMON in parts.told and self._at < self.before:
            self._go(self.before)
        if self._at >= len(self.songs) or (BLESSING in parts.told and self._guessed is not self.songs[self._at]):
            return None
        if self._on is None:
            self._follow()
        self._hear_old(rows, sound)
        on = self._on
        on.session.last_word = 1000 * (self._words[-1][0] - WORD_LAG_S) - on.origin if self._words else None
        step = on.session.hear(round(1000 * now) - on.origin, rows, sound)
        if step is None:
            return None
        if self._watcher:
            self._believed = on.part, on.session.belief(step)
        for due in step.due:
            self._screen.due((on.origin + due.at) / 1000, on.part, due.slide, due.why)
        self._screen.settle()
        self._hear_beginning(on, step)
        self._hear_talk(on, step)
        if self._goes_back(on) or (not (on.heard and step.over) and self._goes_on(on)):
            return None
        if on.heard and step.over:
            self._finish(on)
            return None
        return step

    def _hear_sermon_end(self, rows: np.ndarray) -> None:
        """The way back that no prayer shows: silence, or the next song."""
        now, parts = self.now, self.parts
        if BACK in parts.told or now - parts.since <= SHORTEST_SERMON:
            return
        last = parts.last()
        if last is not None and 12 <= now - last < 60 and self._at >= self.before:
            parts.take_back(now)
        heard = letters_of(rows[-200:])
        songs = self.songs[self.before :]
        if BACK in parts.told or not songs:
            return
        part = max(songs, key=lambda part: longest_run(heard, part.letters))
        if longest_run(heard, part.letters) < HEARD_RUN:
            return
        self._during_sermon.append((now, part))
        near, far = (5, 25) if part is songs[0] else (12, 40)
        if not any(each is part and near <= now - at <= far for at, each in self._during_sermon):
            return
        for each in songs[: songs.index(part)]:
            each.skipped = True
        self.songs.remove(part)
        self.songs.insert(self.before, part)
        self._go(self.before)
        self._changed = now
        parts.take_back(now)
        parts.phase, parts.singing = "response", False

    def _guess_blessing(self) -> None:
        """A song of the response that nobody sings, and somebody talks: the blessing."""
        now, parts = self.now, self.parts
        rest = self.songs[self._at :]
        heard = self._on is not None and self._on.heard
        if self._at > self.before and rest and not heard and parts.phase == "response":
            table = parts.at_the_table(now) or (
                COMMUNION in parts.told and self._at == self.before + 1 and now - parts.song_ended < 270
            )
            talk = parts.rate(now, 60) >= TALK_RATE and not table and not parts.late
            words = all(part.skipped for part in rest) and parts.blessing_words()
            if BLESSING not in parts.told and (talk or words):
                parts.phase, parts.since = "closing", now
                parts.bless(now)
                self._guessed = rest[0]
        if self._at < self.before or not rest:
            return
        after = rest[1] if len(rest) > 1 else None
        if after and after.skipped and self._on and self._on.talked_out and parts.phase == "closing":
            self._go(self._at + 1)
            self._guessed = after
        elif rest[0].skipped and not heard:
            self._guessed = rest[0]

    def _hear_beginning(self, on: _Listening, step) -> None:
        if not step.in_song or on.heard or step.report.sure <= 0.7:
            return
        on.heard, on.since = True, self.now
        if self._guessed is on.part and BLESSING in self.parts.told:
            self.parts.take_back_blessing()
            self._screen.ended = False
            self._guessed = None
        self._song_begins()

    def _hear_talk(self, on: _Listening, step) -> None:
        """Talk that goes on ends a song, the later in the song the sooner. When they sing on, so does the song."""
        on.far = max(on.far, on.session._place)
        on.talk = on.talk + 1 if on.session.talk.on else 0
        far = on.far / len(on.part.song.order)
        if on.heard and not on.talked_out:
            if (on.talk >= 8 and far >= 0.8) or (on.talk >= 45 and far >= 0.6) or on.talk >= 120:
                on.talked_out = True
                self._ended_before(20)
        elif on.talked_out and any(due.slide is not None for due in step.due):
            if self.parts.phase != "sermon" and on.session.talk.singing:
                on.talked_out = False
                self._song_begins()

    def _ended_before(self, seconds: float) -> None:
        """The song ended when the talk began: the words since then are read again."""
        parts, then = self.parts, self.now - seconds
        again = [each for each in parts.words if each[0] > then]
        parts.words = [each for each in parts.words if each[0] <= then]
        self._song_ends(then, talked=True)
        count = len(parts.news)
        for at, word in again:
            parts.word(at, word)
        parts.news[count:] = [(self.now, name) for _, name in parts.news[count:]]

    def _hear_old(self, rows: np.ndarray, sound: np.ndarray) -> None:
        """The song that just ended may go on after all."""
        old, now = self._old, self.now
        if old is None:
            return
        part: _Part = old["on"].part
        if self._on.heard or now - old["at"] > old["keep"] or self._at <= old["index"]:
            if old["up"] and not self._on.heard:
                self._screen.due(now, part, None, "over")
            self._old = None
            return
        on: _Listening = old["on"]
        t = round(1000 * now) - on.origin
        step = on.session.hear(t, rows, sound)
        heard = "".join(letter for _, letter, _ in on.session.evidence.letters(t - 6000))
        run, slide = max((longest_run(heard, text), slide) for slide, text in part.slides.items())
        if run >= HEARD_RUN and run >= longest_run(heard, self._on.part.letters) + 3:
            if not old["up"] or now > old["until"]:
                self._screen.due(now, part, slide, "heard")
            old["up"], old["until"] = True, now + 9
            old["keep"] = max(old["keep"], now - old["at"] + 25)
        elif old["up"] and now > old["until"]:
            self._screen.due(now, part, None, "over")
            old["up"] = False
        if old["up"] and step:
            for due in step.due:
                if due.slide is not None:
                    self._screen.due((on.origin + due.at) / 1000, part, due.slide, due.why)

    def _recent(self, on: _Listening) -> str:
        evidence: Evidence = on.session.evidence
        return "".join(letter for _, letter, _ in evidence.letters(round(1000 * self.now) - on.origin - 8000))

    def _goes_back(self, on: _Listening) -> bool:
        """They sing the song before again."""
        left, now = self._left, self.now
        if left and (now - left["at"] > 90 or on.part is not left["to"]):
            left = self._left = None
        if left is None or self.parts.phase == "sermon":
            return False
        heard = self._recent(on)
        if len(heard) >= 8:
            old, new = likeness(heard, left["part"].letters), likeness(heard, on.part.letters)
            if old >= max(HEARD_RUN, new + CLEARLY):
                left["hits"].append(now)
            elif new >= max(HEARD_RUN, old + CLEARLY):
                left["hits"] = []
        if not left["hits"] or now - left["hits"][0] < 6:
            return False
        self._go(self.songs.index(left["part"]))
        on.part.begun = None
        left["part"].over = False
        self._screen.song_begins(left["part"])
        self._changed, self._left, self._old, self._return = now, None, None, True
        self._first_set_again()
        return True

    def _first_set_again(self) -> None:
        if self._at < self.before and self.parts.phase == "between":
            self.parts.phase = "worship"

    def _goes_on(self, on: _Listening) -> bool:
        """Any later song of this half of the service may be the one that is sung, not only the next."""
        now, songs = self.now, self.songs
        end = self.before if self._at < self.before else len(songs)
        rest = songs[self._at + 1 : end]
        heard = self._recent(on)
        if now - self._changed <= 5 or len(heard) < 8 or not rest:
            return False
        points = [likeness(heard, part.letters) for part in rest]
        best = max(range(len(rest)), key=lambda q: (points[q], q))
        if points[best] < max(HEARD_RUN, likeness(heard, on.session.evidence.song) + CLEARLY):
            return False
        wanted = rest[best]
        brief = on.heard and on.since is not None and now - on.since < 45
        if self._turned and self._turned[0] is on.part and (not on.heard or brief):
            # The last turn was a mistake: the plan's order again, and then from there.
            for part in self._turned[1]:
                part.skipped = False
            songs[self._at : end] = sorted(songs[self._at : end], key=lambda part: part.planned)
            self._forget(on)
            self._turned = None
        elif on.heard and not on.talked_out:
            self._song_ends(now)
        if on.heard and not brief:
            place = self._at + 1
            self._screen.song_over(on.part)
        else:
            place = self._at
            if on.heard:
                self._forget(on)
        at = songs.index(wanted)
        passed = {part for part in songs[place:at] if part is not on.part and not part.skipped}
        wanted.skipped = False
        songs.insert(place, songs.pop(at))
        for part in passed:
            part.skipped = True
        self._turned = (wanted, passed, now)
        self._left = {"part": on.part, "to": wanted, "at": now, "hits": []} if on.heard else None
        self._go(place)
        self._changed = now
        self._first_set_again()
        return True

    def _forget(self, on: _Listening) -> None:
        """It was never this song."""
        on.heard, on.part.begun, on.part.over, on.part.shown = False, None, False, 0
        self._screen.song_over(on.part)
        on.part.over = False
        if self._screen.last is on.part:
            at = self.songs.index(on.part)
            self._screen.last = next((part for part in reversed(self.songs[:at]) if part.begun is not None), None)

    def _finish(self, on: _Listening) -> None:
        now = self.now
        if on.talked_out:
            self._screen.song_over(on.part)
        else:
            self._song_ends(now)
        self._old = {"on": on, "index": self._at, "at": now, "keep": 30.0, "up": False, "until": 0.0}
        self._go(self._at + 1)
        self._changed = now
        self._left = None
        if self._at < len(self.songs) and self._at != self.before:
            self._left = {"part": on.part, "to": self.songs[self._at], "at": now, "hits": []}
