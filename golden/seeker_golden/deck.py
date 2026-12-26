"""From what the lower third said to songs: which slides each has, and when the operator showed them."""

from __future__ import annotations

import re
from collections import Counter
from dataclasses import dataclass, field

from .lowerthird import Line, Reading, edits, same_words

#: Nobody reads a slide that was up for less than this.
BLEND_MS = 400
#: With nothing on screen for this long, a song may be over. Songs that run into one another leave some 14 seconds.
GAP_MS = 12_000
#: A slide that comes back after longer than this is the song sung again, not the same song going on.
_COMES_BACK_MS = 200_000
_CREDITS = re.compile(r"ccli|\u00a9|\(c\)|copyright|words (and|&) music|all rights reserved|license\s*#?\s*\d", re.I)


@dataclass
class Show:
    """The operator put a slide up, or (None) took the words off."""

    t: int
    slide: int | None


@dataclass
class Song:
    start_ms: int
    end_ms: int
    slides: list[str]
    operator: list[Show]
    #: A section label for each slide; see `sections`.
    sections: list[str] = field(default_factory=list)

    @property
    def title(self) -> str:
        return re.sub(r"[\s,.;:!?]+$", "", self.slides[0].split("\n")[0]) if self.slides else ""


def clean(readings: list[Reading]) -> list[Reading]:
    """Without credits, without what never changes (a logo, a web address), and with lost spaces put back."""
    readings = [Reading(r.start_ms, r.end_ms, _legible(r.lines), [_legible(lines) for lines in r.reads]) for r in readings]
    placed: Counter[tuple[str, int]] = Counter()
    for reading in readings:
        for key in {_spot(line) for line in reading.lines}:
            placed[key] += 1
    spoken = [r for r in readings if r.lines]
    fixtures = {key for key, count in placed.items() if len(spoken) >= 8 and count > 0.5 * len(spoken)}
    vocabulary = Counter(w for r in spoken for l in r.lines for w in _words(l.text))
    # Read in the middle of a fade: two slides at once, and neither. The one that comes next began here.
    settled: list[Reading] = []
    for reading in reversed(readings):
        if settled and reading.lines and reading.end_ms - reading.start_ms < BLEND_MS:
            settled[-1].start_ms = reading.start_ms
        else:
            settled.append(reading)
    readings = settled[::-1]
    out: list[Reading] = []

    def tidy(lines: list[Line]) -> list[Line]:
        return [
            Line(respace(line.text, vocabulary), line.score, line.box)
            for line in lines
            if _spot(line) not in fixtures and not _CREDITS.search(line.text)
        ]

    for reading in readings:
        reads = [tidy(lines) for lines in (reading.reads or [reading.lines])]
        lines = tidy(reading.lines)
        if out and same_words("\n".join(l.text for l in lines), out[-1].text):
            out[-1].end_ms = reading.end_ms
            out[-1].reads += reads
        else:
            out.append(Reading(reading.start_ms, reading.end_ms, lines, reads))
    # The first reading may have been made while the slide was still fading in. All of them say what it is.
    for reading in out:
        if reading.lines:
            reading.lines = _vote(reading.reads)
    return out


def _legible(lines: list[Line]) -> list[Line]:
    """Without lines of a single letter: those are shapes in the picture, such as a box read as 口."""
    return [line for line in lines if len(re.findall(r"\w", line.text)) > 1]


def _vote(reads: list[list[Line]]) -> list[Line]:
    """Line by line, what was read most often; then, what was read most surely."""
    reads = [lines for lines in reads if lines]
    if not reads:
        return []
    usual = Counter(len(lines) for lines in reads).most_common(1)[0][0]
    best = []
    for alike in zip(*(lines for lines in reads if len(lines) == usual)):
        votes = Counter(line.text for line in alike)
        best.append(max(alike, key=lambda line: (votes[line.text], line.score)))
    return best


def _spot(line: Line) -> tuple[str, int]:
    return re.sub(r"\W+", "", line.text).lower(), round(line.box[1] / 20)


def _words(text: str) -> list[str]:
    return re.findall(r"[^\W\d_]+(?:['\u2019][^\W\d_]+)*", text.lower())


#: Words that are not "I" and another word.
_NOT_I = {"in", "is", "it", "its", "if", "into", "inside", "ill", "ideal", "itself"}


def respace(text: str, vocabulary: Counter[str]) -> str:
    """Split a word that is really several, when the service has shown those words apart."""

    def split(match: re.Match[str]) -> str:
        word = match.group()
        low = word.lower()
        if word[0] == "I" and vocabulary[low[1:]] > 1 and not vocabulary[low] > 1 and low not in _NOT_I:
            return f"I {word[1:]}"
        if len(word) < 7:
            return word
        # best[i]: fewest words, every one seen elsewhere, that spell the first i letters.
        best: list[list[int] | None] = [[]] + [None] * len(low)
        for end in range(1, len(low) + 1):
            for start in range(max(0, end - 14), end):
                part, so_far = low[start:end], best[start]
                known = part in ("a", "i", "o") or (len(part) > 1 and vocabulary[part] > 0 and part != low)
                if so_far is not None and known and (best[end] is None or len(so_far) + 1 < len(best[end] or [])):
                    best[end] = [*so_far, start]
        cuts = best[-1]
        if not cuts or len(cuts) < 2 or (len(cuts) == 2 and vocabulary[low] > 2):
            return word
        return " ".join(word[a:b] for a, b in zip(cuts, [*cuts[1:], len(word)]))

    return re.sub(r"[^\W\d_]+(?:['\u2019][^\W\d_]+)*", split, text)


def _same_slide(a: Reading, b: Reading, vocabulary: Counter[str]) -> bool:
    """Two readings of one slide, or two slides that differ by a word?"""
    x, y = _words(a.text), _words(b.text)
    if "".join(x) == "".join(y):
        return True
    if len(x) != len(y):
        # A space or an apostrophe read differently, but the same letters otherwise.
        joined = "".join(x), "".join(y)
        return len(min(joined, key=len)) > 12 and edits(*joined) <= 1
    for p, q in zip(x, y):
        if p == q:
            continue
        # Words that are both used elsewhere ("good" and "God") are two words, however alike they look.
        if edits(p, q) > max(1, len(p) // 5) or (vocabulary[p] > 1 and vocabulary[q] > 1):
            return False
    return True


def songs_in(
    readings: list[Reading], *, gap_ms: int = GAP_MS, min_slides: int = 3, spans: list[tuple[int, int]] | None = None
) -> list[Song]:
    """Cut the service into runs of slides. `spans` gives the cuts instead, when a person has made them.

    A run ends where nothing was on screen for `gap_ms`, unless a slide from before the gap comes back after it:
    then it was an instrumental and the song goes on, with whatever was in between.
    """
    vocabulary = Counter(w for r in readings for l in r.lines for w in _words(l.text))
    if spans is None:
        runs: list[list[Reading]] = []
        for reading in (r for r in readings if r.lines):
            if runs and reading.start_ms - runs[-1][-1].end_ms < gap_ms:
                runs[-1].append(reading)
            else:
                runs.append([reading])
        merged: list[list[Reading]] = []
        for run in runs:
            back = next(
                (
                    n
                    for n, before in enumerate(merged)
                    if run[0].start_ms - before[-1].end_ms < _COMES_BACK_MS
                    and any(_same_slide(a, b, vocabulary) for a in before for b in run)
                ),
                None,
            )
            if back is None:
                merged.append(run)
            else:
                merged[back:] = [[reading for part in [*merged[back:], run] for reading in part]]
        spans = [(run[0].start_ms, run[-1].end_ms) for run in merged]
    songs = []
    for start, end in spans:
        song = _song([r for r in readings if r.end_ms > start and r.start_ms < end], start, end, vocabulary)
        if len(song.slides) >= min_slides:
            songs.append(song)
    return songs


def _song(readings: list[Reading], start: int, end: int, vocabulary: Counter[str]) -> Song:
    slides: list[list[Reading]] = []
    operator: list[Show] = []
    for reading in readings:
        at = max(reading.start_ms, start)
        if not reading.lines:
            operator.append(Show(at, None))
            continue
        index = next((i for i, same in enumerate(slides) if any(_same_slide(reading, other, vocabulary) for other in same)), None)
        if index is None:
            index = len(slides)
            slides.append([])
        slides[index].append(reading)
        operator.append(Show(at, index))
    if not operator or operator[-1].slide is not None:
        operator.append(Show(end, None))
    texts = ["\n".join(line.text for line in _vote([lines for r in same for lines in r.reads])) for same in slides]
    changes = [s for i, s in enumerate(operator) if i == 0 or s.slide != operator[i - 1].slide]
    return Song(start, end, texts, changes)


def merge_alike(song: Song) -> Song:
    """The song with slides that have the same words made one: the screen is as right with either.

    A word sung twice on one slide and once on the other ("holy, holy" and "holy") does not make them two.
    """
    number: dict[tuple[str, ...], int] = {}
    slides, new = [], []
    for text in song.slides:
        words = _words(text)
        key = tuple(w for i, w in enumerate(words) if i == 0 or w != words[i - 1])
        if key not in number:
            number[key] = len(slides)
            slides.append(text)
        new.append(number[key])
    shows = [Show(s.t, None if s.slide is None else new[s.slide]) for s in song.operator]
    return Song(song.start_ms, song.end_ms, slides, [s for i, s in enumerate(shows) if i == 0 or s.slide != shows[i - 1].slide])


def in_sung_order(song: Song, sung: list[int]) -> tuple[Song, list[int]]:
    """The song with its slides in the order they were first sung, and the new number of each old one.

    They were numbered as they first appeared, and a wrong slide appears too soon. A slide that was never sung goes
    behind the one that was on screen before it.
    """
    order = list(dict.fromkeys(sung))
    shown = [s.slide for s in song.operator if s.slide is not None]
    for i, slide in enumerate(shown):
        if slide not in order:
            order.insert(order.index(shown[i - 1]) + 1 if i else 0, slide)
    number = {old: new for new, old in enumerate(order)}
    moved = Song(
        song.start_ms,
        song.end_ms,
        [song.slides[old] for old in order],
        [Show(s.t, None if s.slide is None else number[s.slide]) for s in song.operator],
    )
    moved.sections = sections(len(order), [number[s] for s in sung])
    return moved, [number[old] for old in range(len(order))]


def sections(count: int, order: list[int]) -> list[str]:
    """Slides that always follow one another are a section. A guess: the video does not say "Chorus"."""
    after: dict[int, set[int]] = {i: set() for i in range(count)}
    came_from: dict[int, set[int]] = {i: set() for i in range(count)}
    for a, b in zip(order, order[1:]):
        if a != b:
            after[a].add(b)
            came_from[b].add(a)
    part = 0
    labels = []
    for i in range(count):
        if i == 0 or after[i - 1] != {i} or came_from[i] != {i - 1}:
            part += 1
        labels.append(f"Part {part}")
    return labels
