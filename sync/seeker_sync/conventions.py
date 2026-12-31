"""How a speaker marks a script. Every speaker has their own way, so it is written down in a small file, not here.

    marks:            # what a highlight in this colour means: slide, time or nothing
      green: slide
      cyan: time
    readings:         # a slide mark written like this is read aloud from the screen, and is not in the script
      - "[number]"
      - "[number-number]"
      - "[reference]"

    said:             # what is said for a word of the script that has other letters
      Main: big idea

`number` is a verse, with or without its chapter, `reference` a place in the Bible such as Luke 15:4-7. A reading
that names only verses is of the book and chapter that was named last in a slide mark.
"""

import colorsys
import re
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

import yaml

MEANINGS = ("slide", "time", "nothing")
COLOURS = {"red": 0, "orange": 30, "yellow": 60, "green": 120, "cyan": 180, "blue": 230, "purple": 275, "pink": 315}
NUMBER = r"\d{1,3}[a-c]?"
DASH = "[-\u2013\u2014]"
BOOK = r"(?:[1-3]\s*)?[^\W\d_]{2,}\.?(?:\s+of\s+[^\W\d_]+)?"
REFERENCE = rf"{BOOK}\s+\d{{1,3}}(?::{NUMBER}(?:\s*{DASH}\s*(?:\d{{1,3}}:)?{NUMBER})?)?"
CHAPTER = re.compile(rf"[\[(]\s*({BOOK}\s+\d{{1,3}})(?!\d)")


@dataclass(frozen=True)
class Conventions:
    slide: frozenset[str] = frozenset()
    """The colours of what comes with a new slide."""
    time: frozenset[str] = frozenset()
    readings: tuple[str, ...] = ()
    said: tuple[tuple[str, tuple[str, ...]], ...] = ()
    """A word of the script, and the words that are said for it."""

    def meaning(self, colour: str | None) -> str | None:
        return "slide" if colour in self.slide else "time" if colour in self.time else None

    def reading(self, mark: str, chapter: str | None) -> str | None:
        """Which verses a slide mark says are read from the screen, or None for any other mark."""
        text = " ".join(mark.split()).rstrip(" :;,.")
        for form in self.readings:
            if found := re.fullmatch(_pattern(form), text):
                what = next((part for part in found.groups() if part), text)
                return what if ":" in what or not what[0].isdigit() or not chapter else f"{chapter}:{what}"
        return None


def _pattern(form: str) -> str:
    parts = re.split(r"(number-number|number|reference)", form)
    verse = rf"(?:\d{{1,3}}:)?{NUMBER}"
    known = {"number-number": rf"{verse}\s*{DASH}\s*{verse}", "number": verse, "reference": REFERENCE}
    return r"\s*".join(f"({known[part]})" if part in known else re.escape(part) for part in parts if part)


def chapter_in(mark: str) -> str | None:
    """The book and chapter that a mark names in brackets: "Luke 15" of "[Luke 15] The lost sheep"."""
    found = CHAPTER.search(mark)
    return " ".join(found[1].split()) if found else None


def colour_name(fill: Sequence[float]) -> str | None:
    """What people call the colour of a highlight; None for white, black and grey."""
    if len(fill) != 3:
        return None
    hue, saturation, value = colorsys.rgb_to_hsv(*fill)
    if saturation < 0.25 or value < 0.4:
        return None
    apart = {name: min(abs(360 * hue - at), 360 - abs(360 * hue - at)) for name, at in COLOURS.items()}
    return min(apart, key=lambda name: apart[name])


def load(path: Path) -> Conventions:
    """Rejects what it does not know, so that a slip in the file does not go unnoticed."""
    try:
        found = yaml.safe_load(path.read_text("utf-8")) or {}
    except yaml.YAMLError as error:
        raise ValueError(f"{path.name} is not valid YAML: {error}") from None
    if not isinstance(found, dict) or set(found) - {"marks", "readings", "said"}:
        raise ValueError(f"{path.name}: there can be `marks`, `readings` and `said` in it, nothing else")
    marks, readings = found.get("marks") or {}, found.get("readings") or []
    if not isinstance(marks, dict) or not isinstance(readings, list):
        raise ValueError(f"{path.name}: `marks` has a line for each colour, and `readings` is a list")
    for colour, meaning in marks.items():
        if colour not in COLOURS:
            raise ValueError(f"{path.name}: there is no colour {colour}; there is {', '.join(COLOURS)}")
        if meaning not in MEANINGS:
            raise ValueError(f"{path.name}: {colour} can mean {', '.join(MEANINGS)}, not {meaning}")
    for form in readings:
        if not isinstance(form, str) or not re.search("number|reference", form):
            raise ValueError(f'{path.name}: a reading is written with number or reference, such as "[number]"')
    said = found.get("said") or {}
    if not isinstance(said, dict) or not all(isinstance(x, str) and x.strip() for pair in said.items() for x in pair):
        raise ValueError(f"{path.name}: `said` has a line for each word of the script, such as Main: big idea")
    of = {meaning: frozenset(c for c, m in marks.items() if m == meaning) for meaning in MEANINGS}
    return Conventions(of["slide"], of["time"], tuple(readings), tuple((k, tuple(v.split())) for k, v in said.items()))
