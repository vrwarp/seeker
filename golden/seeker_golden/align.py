"""When was each slide's text actually sung?

The sound decides, not the operator. One model writes down the words it hears; another gives, every 20 ms, how likely
each letter is. The words say what was sung: a search finds the best way to explain them as a walk over the deck, in
which any slide may follow any other, a slide may be left early or entered anywhere, and there may be words that are
on no slide. The letters then say when. Which slide was on screen, and when, is not used at all: a late or wrong
slide must not move the truth it is measured against.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass
from difflib import SequenceMatcher
from functools import lru_cache

import numpy as np

FRAME_MS = 20
#: The letters model's symbol for "no letter here".
BLANK = 0


@dataclass
class Heard:
    """What the words model wrote down for one piece of the sound."""

    start_ms: int
    end_ms: int
    text: str


@dataclass
class Word:
    text: str
    start_ms: int
    end_ms: int
    #: Mean log likelihood of its letters, 0 at best.
    score: float


@dataclass
class Passage:
    """The words of one slide, once through; or, with `slide` None, words that are on no slide."""

    slide: int | None
    words: list[Word]
    #: For words on no slide, what the model heard. A hint for a person, not a transcript.
    heard: str = ""

    @property
    def start_ms(self) -> int:
        return self.words[0].start_ms

    @property
    def last_word_ms(self) -> int:
        return self.words[-1].start_ms

    @property
    def end_ms(self) -> int:
        return self.words[-1].end_ms

    @property
    def confidence(self) -> float:
        """0 to 1: the typical likelihood of a letter, by the median word so that one bad word does not decide."""
        return float(np.exp(np.median([w.score for w in self.words]))) if self.words else 0.0


@dataclass
class Costs:
    """In points, where a word heard as it is on the slide earns `same`. The same for every song.

    Set on the five songs of one service of the tuning set. Songs marked by hand are what should move them.
    """

    same: float = 2.0
    #: A word heard nearly as it is on the slide, and one heard as another word.
    alike: float = 1.0
    other: float = -1.5
    #: A word heard that is not on the slide, and each word of the slide that was not heard.
    extra: float = 1.5
    skipped: float = 1.0
    #: Going into a slide, at its first word, at another line, or anywhere else; and leaving it before its last word.
    enter: float = 2.0
    enter_line: float = 3.0
    enter_mid: float = 4.0
    leave_early: float = 2.0
    #: Off for the slide that follows in the deck: only enough to settle a tie.
    in_order: float = 0.25


_UNSPACED = re.compile(r"[\u3040-\u30ff\u3400-\u9fff\u0e00-\u0e7f]")


def singable(text: str) -> list[list[tuple[str, str]]]:
    """Per line, its words as (as written, letters sung). Directions in brackets and bare numbers are dropped."""
    lines = []
    for line in re.sub(r"\([^)]*\)|\[[^\]]*\]", lambda m: m.group()[1:-1], text).split("\n"):
        words: list[tuple[str, str]] = []
        for written in re.split(r"[\s\-\u2013\u2014/]+", line):
            plain = unicodedata.normalize("NFKC", written).lower().replace("\u2019", "'").replace("\u2018", "'")
            letters = "".join(c for c in plain if c.isalpha() or unicodedata.category(c) == "Mn" or c == "'").strip("'")
            if not letters:
                continue
            if _UNSPACED.search(letters):
                words += [(c, c) for c in letters]
            else:
                words.append((written, letters))
        if words:
            lines.append(words)
    return lines


@lru_cache(maxsize=100_000)
def _alike(a: str, b: str) -> bool:
    return SequenceMatcher(None, a, b, autojunk=False).ratio() >= 0.75


@dataclass
class _Visit:
    """One time on a slide: from which word heard to which, and which word of the slide each of them is."""

    slide: int
    first: int
    last: int
    #: (word heard, word of the slide, whether they are alike)
    pairs: list[tuple[int, int, bool]]


def _walk(heard: list[str], slides: list[list[str]], line_starts: list[set[int]], costs: Costs) -> list[_Visit]:
    """The best way over the slides through the words heard."""
    places = [(k, i) for k, words in enumerate(slides) for i in range(len(words))]
    if not heard or not places:
        return []
    n = len(places)
    slide = np.array([k for k, _ in places])
    index = np.array([i for _, i in places])
    first = index == 0
    last = np.array([i == len(slides[k]) - 1 for k, i in places])
    # The last word of the slide before, for the first words that have one.
    before = np.where(first & (np.arange(n) > 0) & (np.roll(slide, 1) == slide - 1), np.arange(n) - 1, -1)
    line = np.array([i in line_starts[k] for k, i in places])
    going_in = np.where(first, costs.enter, np.where(line, costs.enter_line, costs.enter_mid))
    going_out = np.where(last, 0.0, costs.leave_early)
    never = -1e9
    at = np.full(n, never)
    off = 0.0
    steps = np.arange(n)
    # How each place was reached: 0 stayed (a word that is not there), 1 to 3 that many words on, 4 came in.
    how: list[np.ndarray] = []
    came_from: list[np.ndarray] = []
    off_from: list[int] = []  # the place left for "off", or -1
    for word in heard:
        gain = np.array(
            [costs.same if word == slides[k][i] else costs.alike if _alike(word, slides[k][i]) else costs.other for k, i in places]
        )
        leaving = at - going_out
        best = int(leaving.argmax())
        out, by = (off, -1) if off >= leaving[best] else (float(leaving[best]), best)
        source, origin = np.full(n, out), np.full(n, by)
        in_order = np.where(before >= 0, at[before] + costs.in_order, never)
        source, origin = np.where(in_order > source, in_order, source), np.where(in_order > source, before, origin)
        ways = [at - costs.extra]
        for on in (1, 2, 3):
            moved = np.concatenate([np.full(on, never), at[:-on]]) if on < n else np.full(n, never)
            ways.append(np.where(index >= on, moved - (on - 1) * costs.skipped, never) + gain)
        ways.append(source - going_in + gain)
        table = np.stack(ways)
        choice = table.argmax(axis=0)
        how.append(choice)
        came_from.append(origin)
        off_from.append(by)
        at, off = table[choice, steps], out

    visits: list[_Visit] = []
    leaving = at - going_out
    place = int(leaving.argmax())
    if off >= leaving[place]:
        place = -1
    current: _Visit | None = None
    for t in range(len(heard) - 1, -1, -1):
        if place < 0:
            place = off_from[t]
            continue
        k, i = places[place]
        if current is None:
            current = _Visit(k, t, t, [])
        way = int(how[t][place])
        if way:
            current.pairs.insert(0, (t, i, heard[t] == slides[k][i] or _alike(heard[t], slides[k][i])))
        if way == 4:
            current.first = t
            visits.append(current)
            current, place = None, int(came_from[t][place])
        else:
            place -= way
    return visits[::-1]


def _is_sung(visit: _Visit, words: int, line_starts: set[int], before: int, after: int) -> bool:
    """Whether what was heard is that slide, and not a few words that are also on it.

    `before` and `after` are how many words that are on no slide come right before and after.
    """
    there = {i for _, i, alike in visit.pairs if alike}
    found = len(there)
    edges = [*sorted(line_starts), words]
    whole_line = any(there.issuperset(range(a, b)) for a, b in zip(edges, edges[1:]))
    if found < min(2, words) or (found < 5 and found < 0.5 * words and not whole_line):
        return False
    # "And so we come to the morning, please sit down": talk, even if a slide says "come to the morning".
    return found >= 5 or before < 3 or after < 3


#: The first letters of a word are not believed where they are if they are less likely than this (0 to 1) there, and
_FAINT = 0.1
#: the rest of the word comes more than this long after them.
_APART_MS = 500


def place(rows: np.ndarray, words: list[str], ids: dict[str, int]) -> list[tuple[int, int, float] | None]:
    """First frame, last frame and score of each word, when all of them are sung in this order."""
    letters, word_of = [], []
    for w, word in enumerate(words):
        for c in word:
            if c in ids:
                letters.append(ids[c])
                word_of.append(w)
    if not letters or 2 * len(letters) > len(rows):
        return [None] * len(words)
    # States: 2i the gap before letter i, 2i+1 the letter. A gap takes the model's blank or its space.
    count = 2 * len(letters) + 1
    symbol = np.zeros(count, int)
    symbol[1::2] = letters
    # From letter to letter without a gap, unless they are the same: then a gap is what tells them apart.
    straight = np.zeros(count, bool)
    straight[3::2] = symbol[3::2] != symbol[1:-2:2]
    gap = np.maximum(rows[:, BLANK], rows[:, ids[" "]]) if " " in ids else rows[:, BLANK]
    never = -1e9
    score = np.full(count, never)
    score[0] = 0.0
    back = np.zeros((len(rows), count), np.int8)
    states = np.arange(count)
    for t in range(len(rows)):
        emit = rows[t, symbol]
        emit[::2] = gap[t]
        ways = np.stack(
            [
                score,
                np.concatenate([[never], score[:-1]]),
                np.where(straight, np.concatenate([[never, never], score[:-2]]), never),
            ]
        )
        back[t] = ways.argmax(axis=0)
        score = ways[back[t], states] + emit
    state = count - 1 if score[-1] >= score[-2] else count - 2
    seen: dict[int, list[int]] = {}
    for t in range(len(rows) - 1, -1, -1):
        if state % 2:
            seen.setdefault(state // 2, []).append(t)
        state -= int(back[t, state])
    found: list[tuple[int, int, float] | None] = []
    for w in range(len(words)):
        mine = [i for i in seen if word_of[i] == w]
        if not mine:
            found.append(None)
            continue
        mine.sort()
        # A letter is as sure as its surest frame.
        surest = [max(float(rows[t, letters[i]]) for t in seen[i]) for i in mine]
        # One hardly heard goes wherever it costs least, which may be in the sound before the word.
        start = 0
        for n, (i, after) in enumerate(zip(mine, mine[1:])):
            if np.exp(surest[n]) >= _FAINT:
                break
            if min(seen[after]) - max(seen[i]) > _APART_MS // FRAME_MS:
                start = n + 1
        frames = [t for i in mine[start:] for t in seen[i]]
        found.append((min(frames), max(frames), float(np.mean(surest))))
    return found


#: Words of a slide that were not heard are looked for if no more than this many are missing together,
_MISSING = 3
#: and believed if their letters are this likely (0 to 1) and they are this close to the words that were heard.
_FOUND = 0.2
#: One further out than a word that is not that likely must be this likely.
_CLEAR = 0.5
_CLOSE_MS = 1500


@dataclass
class _Token:
    """A word to be found in the letters."""

    letters: str
    #: Which word heard it is; None for a word of the slide that was not heard.
    heard: int | None
    #: The visit it belongs to and which word of the slide it is, if it is one.
    visit: int = -1
    word: int = -1
    #: Before the words of the visit that were heard (-1), among them (0), or after them (1).
    side: int = 0
    #: Those missing together have a number.
    group: int = -1


def _with_missing(tokens: list[_Token], visits: list[_Visit], deck: list[list[tuple[str, str]]]) -> tuple[list[_Token], list[list[_Token]]]:
    """The tokens of a piece with the words that may be missing put in; and for each group of those, what it replaced.

    What was heard where words are missing may be those words misheard ("a may sing grace"), so it makes room.
    """
    out: list[_Token] = []
    instead: list[list[_Token]] = []

    def missing(v: int, words: range, side: int, most: int) -> list[_Token]:
        """The words, in place of up to `most` others at the end of `out`."""
        if not 0 < len(words) <= _MISSING:
            return []
        others = 0
        while others < len(out) and out[-1 - others].word < 0:
            others += 1
        if others > most:
            others = 0
        instead.append(out[len(out) - others :])
        del out[len(out) - others :]
        return [_Token(deck[visits[v].slide][i][1], None, v, i, side, len(instead) - 1) for i in words]

    for token in tokens:
        v = token.visit
        if token.word < 0:
            out.append(token)
            continue
        known = [i for _, i, alike in visits[v].pairs if alike]
        at = known.index(token.word)
        if at:
            words = range(known[at - 1] + 1, token.word)
            out += missing(v, words, 0, len(words) + 2)
        else:
            out += missing(v, range(token.word), -1, token.word + 2)
        out.append(token)
        if at == len(known) - 1:
            out += missing(v, range(token.word + 1, len(deck[visits[v].slide])), 1, 0)
    return out, instead


def _find_words(
    rows: np.ndarray, tokens: list[_Token], visits: list[_Visit], deck: list[list[tuple[str, str]]], ids: dict[str, int]
) -> list[tuple[_Token, tuple[int, int, float]]]:
    """Where the words of one piece are, those not heard included where the letters bear them out."""
    tried, instead = _with_missing(tokens, visits, deck)
    if instead:
        times = place(rows, [token.letters for token in tried], ids)
        sound = [at is not None and np.exp(at[2]) >= _FOUND for at in times]
        near = [a is not None and b is not None and b[0] - a[1] <= _CLOSE_MS // FRAME_MS for a, b in zip(times, times[1:])]
        keep = [token.heard is not None or (token.side == 0 and sound[n]) for n, token in enumerate(tried)]
        # From the words heard outwards, up to the last that is there; a slurred one between is there too.
        for step, side in ((-1, -1), (1, 1)):
            for n, token in enumerate(tried):
                if token.heard is None or token.word < 0:
                    continue
                last, m, least = n, n + step, _FOUND
                while 0 <= m < len(tried) and tried[m].side == side and near[min(m, m - step)]:
                    if times[m] is not None and np.exp(times[m][2]) >= least:  # type: ignore[index]
                        last = m
                    else:
                        least = _CLEAR
                    m += step
                for k in range(min(n, last), max(n, last) + 1):
                    keep[k] = True
        found = {token.group for token, kept in zip(tried, keep) if kept}
        tokens = []
        for n, token in enumerate(tried):
            if token.group >= 0 and token.group not in found and (n == 0 or tried[n - 1].group != token.group):
                tokens += instead[token.group]
            if keep[n]:
                tokens.append(token)
    times = place(rows, [token.letters for token in tokens], ids)
    return [(token, at) for token, at in zip(tokens, times) if at]


def follow(
    rows: np.ndarray,
    heard: list[Heard],
    slides: list[str],
    ids: dict[str, int],
    costs: Costs | None = None,
    *,
    min_words: int = 4,
    min_ms: int = 3000,
    pause_ms: int = 4000,
) -> list[Passage]:
    """The passages, in the order they were sung.

    Words on no slide come back as passages too, where there are enough of them, close enough together, to be more
    than an ad lib. Whether they were sung or said is not known here.
    """
    lines = [singable(text) for text in slides]
    deck = [[pair for line in made for pair in line] for made in lines]
    line_starts = [{sum(len(line) for line in made[:n]) for n in range(len(made))} for made in lines]
    said: list[str] = []
    piece_of: list[int] = []
    for p, piece in enumerate(heard):
        words = [letters for line in singable(piece.text) for _, letters in line]
        said += words
        piece_of += [p] * len(words)

    visits = _walk(said, [[letters for _, letters in words] for words in deck], line_starts, costs or Costs())
    taken = np.full(len(said), -1)
    for v, visit in enumerate(visits):
        taken[visit.first : visit.last + 1] = v

    def loose(at: int, step: int) -> int:
        """How many words on no slide follow one another from here."""
        count = 0
        while 0 <= at < len(said) and taken[at] < 0:
            count, at = count + 1, at + step
        return count

    for v, visit in enumerate(visits):
        if not _is_sung(visit, len(deck[visit.slide]), line_starts[visit.slide], loose(visit.first - 1, -1), loose(visit.last + 1, 1)):
            taken[taken == v] = -1

    # The letters look for a word as the slide has it. Where another word was heard, they decide which of the two it is.
    tokens = [_Token(word, t) for t, word in enumerate(said)]
    for v, visit in enumerate(visits):
        for t in range(visit.first, visit.last + 1):
            if taken[t] == v:
                tokens[t].visit = v
        for t, i, alike in visit.pairs:
            if taken[t] == v and alike:
                tokens[t].word, tokens[t].letters = i, deck[visit.slide][i][1]
    times: list[tuple[int, int, float] | None] = [None] * len(said)
    words_of: dict[int, list[tuple[int, Word]]] = {}

    def word(text: str, at: tuple[int, int, float]) -> Word:
        return Word(text, at[0] * FRAME_MS, (at[1] + 1) * FRAME_MS, at[2])

    for p, piece in enumerate(heard):
        first = piece.start_ms // FRAME_MS
        here = [token for token, n in zip(tokens, piece_of) if n == p]
        for token, (start, end, score) in _find_words(rows[first : piece.end_ms // FRAME_MS], here, visits, deck, ids):
            at = start + first, end + first, score
            if token.heard is not None:
                times[token.heard] = at
            if token.word >= 0:
                words_of.setdefault(token.visit, []).append((token.word, word(deck[visits[token.visit].slide][token.word][0], at)))
    # "We walk beside the river" for "you walk beside the river": the slide is sung from the word that was sung for its first.
    # Only where other words were sung for just those that are missing: after an "oh" it is an ad lib.
    for v, words in words_of.items():
        first, start = min((i, w.start_ms) for i, w in words)
        instead = {i: t for t, i, alike in visits[v].pairs if not alike and taken[t] == v}
        if any(i not in instead for i in range(first)) or loose(visits[v].first - 1, -1):
            continue
        for i in range(first - 1, -1, -1):
            at = times[instead[i]]
            if not at or np.exp(at[2]) < _FOUND or not 0 <= start - at[1] * FRAME_MS <= _CLOSE_MS:
                break
            start = at[0] * FRAME_MS
            words.append((i, word(deck[visits[v].slide][i][0], at)))
    passages = [Passage(visits[v].slide, [w for _, w in sorted(words, key=lambda w: w[0])]) for v, words in words_of.items()]

    run: list[int] = []
    for t in range(len(said) + 1):
        more = t < len(said) and taken[t] < 0
        if more and not times[t]:
            continue
        if run and not (more and times[t][0] - times[run[-1]][1] <= pause_ms // FRAME_MS and (taken[run[-1] : t] < 0).all()):  # type: ignore[index]
            words = [word(said[i], times[i]) for i in run]  # type: ignore[arg-type]
            if len(run) >= min_words and words[-1].end_ms - words[0].start_ms >= min_ms:
                passages.append(Passage(None, words, " ".join(said[i] for i in run)))
            run = []
        if more:
            run.append(t)
    return sorted(passages, key=lambda p: p.start_ms)
