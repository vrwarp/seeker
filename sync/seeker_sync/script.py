"""Reads a speaker's script: a PDF, or plain text.

What the colours in a PDF mean is up to the speaker, see `conventions.py`: some words are where the next slide comes up,
others the time it should be by then. In a text file the same is written `[[words]]` and `[@10:15]`, and a heading
begins with `#`.
"""

import io
import re
from dataclasses import asdict, dataclass, field
from pathlib import Path

from .conventions import Conventions, chapter_in, colour_name
from .shorthand import atoms

CLOCK = re.compile(r"\[?@?((?:[1-9]|1[0-2]):[0-5]\d)\]?")
ITEM = re.compile(r"^(\d{1,2}|[a-z])\.$")
BELOW = 6.0
"""Points between two lines; a raised letter ("1st") is less far off its line."""

HEADING = 14
"""A line at the margin with more words than this is a paragraph."""


@dataclass
class Word:
    text: str
    cue: int | None = None
    """Which slide change this word belongs to, from 0."""
    clock: bool = False


@dataclass
class Block:
    kind: str
    """heading, point, sub or text"""
    words: list[Word] = field(default_factory=list)


@dataclass
class Mark:
    """Where a new slide comes up."""

    first: int
    last: int
    """Its words in the script."""
    text: str
    reading: str | None = None
    """The verses that are read from the screen there. They are not in the script."""


@dataclass
class Script:
    title: str
    blocks: list[Block]
    conventions: Conventions = field(default_factory=Conventions)

    @property
    def marks(self) -> list[Mark]:
        marks: dict[int, Mark] = {}
        for i, word in enumerate(self.words):
            if word.cue in marks:
                mark = marks[word.cue]
                mark.last, mark.text = i, f"{mark.text} {word.text}"
            elif word.cue is not None:
                marks[word.cue] = Mark(i, i, word.text)
        found, chapter, verse = [marks[n] for n in sorted(marks)], None, 0
        for mark in found:
            if named := chapter_in(mark.text):
                chapter, verse = named, 0
            mark.reading = self.conventions.reading(mark.text, chapter)
            if mark.reading and chapter and mark.reading.startswith(f"{chapter}:"):
                begins = int(re.match(r"\d+", mark.reading.removeprefix(f"{chapter}:"))[0])
                if begins < verse:  # it is in another chapter by now
                    chapter = None
                    mark.reading = self.conventions.reading(mark.text, None)
                verse = begins
        return found

    @property
    def words(self) -> list[Word]:
        return [word for block in self.blocks for word in block.words]

    @property
    def cues(self) -> list[int]:
        """The first word of every slide change."""
        return [mark.first for mark in self.marks]

    def atoms(self) -> list[tuple[int, str]]:
        """What can be heard, in order: the word it belongs to and the piece of it."""
        found = []
        for i, word in enumerate(self.words):
            if word.clock or ITEM.match(word.text):
                continue
            found += [(i, atom) for atom in atoms(word.text)]
        return found

    def shown(self) -> dict:
        """For the page."""
        blocks, i = [], 0
        for block in self.blocks:
            words = []
            for word in block.words:
                words.append({"i": i, "t": word.text, "cue": word.cue, "clock": word.clock})
                i += 1
            blocks.append({"kind": block.kind, "words": words})
        return {"title": self.title, "blocks": blocks, "marks": [asdict(mark) for mark in self.marks]}


def read(path: Path | str, data: bytes | None = None, conventions: Conventions | None = None) -> Script:
    """`data` is the file's content when it is not on disk."""
    path, conventions = Path(path), conventions or Conventions()
    if path.suffix.lower() == ".pdf":
        return _pdf(path, data, conventions)
    if path.suffix.lower() in (".txt", ".md"):
        return from_text((data if data is not None else path.read_bytes()).decode("utf-8"), path.stem, conventions)
    raise ValueError(f"{path.name}: only PDF and text files can be read. Save a Word file as a PDF first.")


def from_text(text: str, title: str, conventions: Conventions | None = None) -> Script:
    blocks: list[Block] = []
    cue = -1
    for line in text.splitlines():
        if not line.strip():
            continue
        heading = line.startswith("#")
        deep = line[0].isspace()
        pieces = line.lstrip("#").split()
        kind = "heading" if heading else "sub" if deep else "point" if ITEM.match(pieces[0]) else "text"
        block = Block(kind)
        inside = False
        for piece in pieces:
            if piece.startswith("[["):
                inside, cue = True, cue + 1
            clock = CLOCK.fullmatch(piece) if "@" in piece else None
            shown = clock[1] if clock else piece.replace("[[", "").replace("]]", "")
            block.words.append(Word(shown, cue if inside else None, bool(clock)))
            if "]]" in piece:
                inside = False
        blocks.append(block)
    return _checked(Script(title, blocks, conventions or Conventions()))


def _checked(script: Script) -> Script:
    if not script.atoms():
        raise ValueError(f"{script.title}: no words were found in it. A scanned page has only a picture of them.")
    return script


def _colour(shape: dict) -> str | None:
    fill = shape.get("non_stroking_color")
    return colour_name(fill) if shape.get("fill") and isinstance(fill, (tuple, list)) else None


def highlights(data: bytes) -> list[dict]:
    """The colours that words of a PDF are marked with, the most used first, for a person who says what they mean."""
    import pdfplumber

    found: dict[str, dict] = {}
    with pdfplumber.open(io.BytesIO(data)) as pdf:
        for page in pdf.pages:
            for shape in page.rects:
                if not (colour := _colour(shape)):
                    continue
                inside = [
                    c
                    for c in page.chars
                    if shape["x0"] <= (c["x0"] + c["x1"]) / 2 <= shape["x1"]
                    and shape["top"] <= (c["top"] + c["bottom"]) / 2 <= shape["bottom"]
                ]
                text = " ".join("".join(c["text"] for c in word) for word in _words(inside))
                if not text:
                    continue
                one = found.setdefault(colour, {"color": colour, "times": 0, "words": []})
                one["times"] += 1
                one["rgb"] = [float(x) for x in shape["non_stroking_color"]]
                if len(one["words"]) < 3 and text[:40] not in one["words"]:
                    one["words"].append(text[:40])
    return sorted(found.values(), key=lambda one: -one["times"])


def _pdf(path: Path, data: bytes | None, conventions: Conventions) -> Script:
    import pdfplumber

    lines: list[list[dict]] = []
    with pdfplumber.open(io.BytesIO(data) if data is not None else path) as pdf:
        for page in pdf.pages:
            marks = [(conventions.meaning(_colour(shape)), shape) for shape in page.rects]
            marks = [(meaning, shape) for meaning, shape in marks if meaning]
            bottom = None
            for char in page.chars:
                x, y = (char["x0"] + char["x1"]) / 2, (char["top"] + char["bottom"]) / 2
                on = {m for m, s in marks if s["x0"] <= x <= s["x1"] and s["top"] <= y <= s["bottom"]}
                char["mark"] = "slide" if "slide" in on else "time" if "time" in on else None
                if bottom is None or abs(char["bottom"] - bottom) > BELOW or char["x1"] < lines[-1][-1]["x0"] - 20:
                    lines.append([])
                    bottom = char["bottom"]
                lines[-1].append(char)
    blocks: list[Block] = []
    marker = _Cues()
    broken = [words for words in map(_words, lines) if words]
    margin = min((words[0][0]["x0"] for words in broken), default=0)
    for words in broken:
        first = "".join(c["text"] for c in words[0])
        if ITEM.match(first):
            blocks.append(Block("point" if first[0].isdigit() else "sub"))
        elif words[0][0]["x0"] < margin + 3:  # what goes on from the line before is indented
            blocks.append(Block("heading" if len(words) <= HEADING else "text"))
        elif not blocks or blocks[-1].kind == "heading":
            blocks.append(Block("text"))
        for word in words:
            blocks[-1].words += marker.split(word)
    return _checked(Script(_title(blocks, path.stem), blocks, conventions))


def _title(blocks: list[Block], name: str) -> str:
    """The first line of the script, or else the name of the file."""
    first = blocks[0] if blocks else None
    if first and first.kind == "heading":
        return " ".join(word.text for word in first.words)
    return re.sub(r"\s*\[(edit\d*)\]", "", name).strip()


def _words(line: list[dict]) -> list[list[dict]]:
    words: list[list[dict]] = [[]]
    for char in line:
        apart = words[-1] and char["x0"] - words[-1][-1]["x1"] > 0.25 * char["size"]
        if char["text"].isspace() or apart:
            words.append([])
        if not char["text"].isspace():
            words[-1].append(char)
    return [word for word in words if word]


class _Cues:
    """Marked words that follow each other are one slide change."""

    def __init__(self) -> None:
        self._n = -1
        self._on = False

    def split(self, chars: list[dict]) -> list[Word]:
        text = "".join(c["text"] for c in chars)
        said = [c for c in chars if c["text"].isalnum() or c["text"] in "♥<>="]
        slide = [c for c in said if c["mark"] == "slide"]
        clock = [c for c in said if c["mark"] == "time"]
        if clock and len(clock) == len(said) and CLOCK.search(text):
            return [Word(CLOCK.search(text)[1], None, True)]
        if ITEM.match(text) or not said:
            return [Word(text)]
        if not slide:
            self._on = False
            return [Word(text)]
        if not self._on:
            self._n += 1
        # A mark can end within a word, as in "Lord/help".
        self._on = said[-1]["mark"] == "slide"
        return [Word(text, self._n)]
