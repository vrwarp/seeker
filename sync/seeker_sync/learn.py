"""What a speaker's own shorthand stands for, and what leads into a slide, learned from sermons that were followed.

Where a piece of the script was not made out, but the pieces around it were, what it stands for is probably among
the few words that were said there. Once is chance. When the same word is there again and again, far more often
than people say it otherwise, that is what the piece means.

What is kept is only counts, a small file for each sermon, on this computer. They belong to the speaker and are not
part of this program.
"""

import json
from collections import Counter, defaultdict
from collections.abc import Iterable
from dataclasses import dataclass, field
from pathlib import Path

from . import leads
from .follower import Follower
from .script import Script
from .shorthand import RARE, Learned, plain

BESIDE = 4
"""So many pieces around it, at most, are the nearest ones that were made out."""
AMONG = 9
"""So many words, at most, were said between those."""


@dataclass
class Seen:
    """Of each piece that was not made out: how often it was looked for, among how many words, and what they were."""

    times: Counter[str] = field(default_factory=Counter)
    among: Counter[str] = field(default_factory=Counter)
    said: Counter[str] = field(default_factory=Counter)
    """Every word that was said."""
    words: dict[str, Counter[str]] = field(default_factory=lambda: defaultdict(Counter))
    there: Counter[str] = field(default_factory=Counter)
    """What was said where a mark was passed,"""
    verses: Counter[str] = field(default_factory=Counter)
    """what where the mark was one for verses,"""
    elsewhere: Counter[str] = field(default_factory=Counter)
    """and what was said elsewhere, see `leads.py`."""

    def add(self, other: "Seen") -> None:
        self.times += other.times
        self.among += other.among
        self.said += other.said
        self.there += other.there
        self.verses += other.verses
        self.elsewhere += other.elsewhere
        for piece, words in other.words.items():
            self.words[piece] += words

    def save(self, file: Path) -> None:
        file.parent.mkdir(parents=True, exist_ok=True)
        kept = {"times": self.times, "among": self.among, "said": self.said, "words": self.words}
        kept |= {"there": self.there, "verses": self.verses, "elsewhere": self.elsewhere}
        new = file.with_suffix(".new")
        new.write_text(json.dumps(kept, ensure_ascii=False))
        new.replace(file)

    @classmethod
    def load(cls, file: Path) -> "Seen":
        kept = json.loads(file.read_text())
        words = defaultdict(Counter, {piece: Counter(found) for piece, found in kept["words"].items()})
        seen = cls(Counter(kept["times"]), Counter(kept["among"]), Counter(kept["said"]), words)
        seen.there, seen.elsewhere = Counter(kept.get("there", {})), Counter(kept.get("elsewhere", {}))
        seen.verses = Counter(kept.get("verses", {}))
        return seen


def look(script: Script, follower: Follower, heard: list[str]) -> Seen:
    """`heard`: every word that `follower` was given, in order."""
    names = [piece for _, piece in script.atoms()]
    seen, way = Seen(said=Counter(plain(word) for word in heard)), follower.way()
    for (before, start), (after, end) in zip(way, way[1:]):
        if not (1 < after - before <= BESIDE and 1 < end - start <= AMONG):
            continue
        said = {plain(word) for word in heard[start + 1 : end]} - {""}
        for piece in set(names[before + 1 : after]):
            seen.times[piece] += 1
            seen.among[piece] += len(said)
            seen.words[piece].update(said)
    seen.there, seen.verses, seen.elsewhere = leads.count(heard, *_passed(script, way))
    return seen


def _passed(script: Script, way: list[tuple[int, int]]) -> tuple[list[int], list[int]]:
    """With which of the words each mark was passed, as far as one of its first words was made out. Those for verses are
    apart."""
    words = [word for word, _ in script.atoms()]
    found = [], []
    for mark in script.marks:
        soon = next((heard for piece, heard in way if mark.first <= words[piece] < mark.first + SOON), None)
        if soon is not None:
            found[bool(mark.reading)].append(soon)
    return found


SOON = 6
TIMES = 3
SHARE = 0.2
USUAL, USUAL_SHARE = 7e-4, 0.7
"""A word that is said so often, such as "so", is near anything. It has to be there nearly every time."""
LIFT = 5.0
SPARE = 0.2


def meanings(seen: Iterable[Seen]) -> Learned:
    every = together(seen)
    often, found = Learned(said=every.said).often(), {}
    for piece, words in every.words.items():
        times, among = every.times[piece], every.among[piece]
        fits = {
            word: min(1.0, 2 * count / times)
            for word, count in words.items()
            if word != piece
            and count >= TIMES
            and count / times >= (USUAL_SHARE if often.get(word, RARE) >= USUAL else SHARE)
            and count >= LIFT * (among * often.get(word, RARE) + SPARE)
        }
        if fits:
            found[piece] = fits
    leading = leads.tell(every.there, every.elsewhere + every.verses)
    return Learned(found, every.said, leading, leads.tell(every.verses, every.elsewhere + every.there))


def together(some: Iterable[Seen]) -> Seen:
    every = Seen()
    for one in some:
        every.add(one)
    return every


def kept(folder: Path) -> Seen:
    """What all sermons showed that were followed."""
    return together(Seen.load(file) for file in sorted(folder.glob("*.json")))
