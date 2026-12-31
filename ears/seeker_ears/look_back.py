"""How a song went on earlier Sundays, for somebody who is asked what order to expect today, and what is done with the
answer.

Asking is Seeker's business (`src/brain/ears/look-back.ts`). Here is what it is told, and whether the answer is fit
to be used. Slides with the same words are one, and the slides are numbered from 1 for it. Neither the slides nor what
is written down of today's order are changed: only the order in which the song is listened for.
"""

import json
import re
import time
from collections.abc import Iterator
from difflib import SequenceMatcher
from pathlib import Path
from zipfile import BadZipFile

import numpy as np

from .afterwards import alike
from .letters import clean
from .session import Song
from .slips import steps

MOST_DAYS = 4
PAUSE_MS = 5000
"""A shorter one is not worth a word."""
MOST_LETTERS = 110
"""So much of a slide is told."""
SHOWN_BY_MS = 50
"""What came up so soon after the singing began was up in time."""


class Numbers:
    """The slides of a song with different words, from 1, as they come in the deck."""

    def __init__(self, song: Song):
        self.words: list[str] = []
        self.raw: list[str] = []
        self._of: dict[int, int] = {}
        for slide in sorted(song.texts):
            words = clean(song.texts[slide])
            if not words:
                continue
            if words not in self.words:
                self.words.append(words)
                self.raw.append(" ".join(song.texts[slide].split())[:MOST_LETTERS])
            self._of[slide] = self.words.index(words) + 1

    def of(self, slides: list[int]) -> list[int]:
        return [self._of[k] for k in slides if k in self._of]

    def of_words(self, words: str) -> int | None:
        if words in self.words:
            return self.words.index(words) + 1
        return next((n for n, mine in enumerate(self.words, 1) if alike(mine, words)), None)

    def slides(self, order: list[int], sheet: list[int]) -> list[int]:
        """Back to the slides of the deck. What is as on the sheet keeps its slide: a deck may be laid out in the
        order of the sheet, with a slide of its own for each repeat. Otherwise, of those with the same words, the next
        one, if possible one of the sheet's."""
        sheet = [k for k in sheet if k in self._of]
        out: list[int] = []
        last = 0
        for what, a, _, c, d in SequenceMatcher(None, self.of(sheet), order, autojunk=False).get_opcodes():
            for number in order[c:d]:
                same = [k for k, mine in self._of.items() if mine == number]
                same = [k for k in same if k in sheet] or same
                last = (
                    sheet[a + len(out) - c] if what == "equal" else min(same, key=lambda k: (k <= last, abs(k - last)))
                )
                out.append(last)
        return out


def _day_of(path: Path) -> str:
    """As in 20250105. The name of a song that was learned from a video has some zeros and then its day, or has none."""
    day = re.match(r"(?:0000-|00000000-)?(\d{4})-?(\d\d)-?(\d\d)(?!\d)", path.name)
    return "".join(day.groups()) if day and day[1] != "0000" else ""


def _days(library: Path, today: str) -> Iterator[tuple[str, dict]]:
    """What was written down of songs, the newest first, without today's. Last those of which the day is not known."""
    paths = [(_day_of(path), path) for path in library.glob("*.npz") if not path.name.endswith(".heard.npz")]
    for day, path in sorted(paths, reverse=True):
        if day >= today:
            continue
        try:
            with np.load(path) as kept:
                yield day or path.name, {key: json.loads(str(kept[key])) for key in kept.files if key != "chords"}
        except (OSError, ValueError, KeyError, BadZipFile):  # half a file
            continue


def earlier_days(song: Song, library: Path, today: str | None = None) -> dict | None:
    """The slides, today's order, and up to four earlier days, the newest first. None when it was never sung before.

    Of each day: `sheet`, the order planned then, and `sung`: the slide, the pause after it in seconds, or null, and
    what was on the screen when it began to be sung, or null when that was right or is not known. A sheet of null,
    and pauses and screens that are missing, are of a recording that did not keep them.
    """
    numbers = Numbers(song)
    ours = {word for words in numbers.words for word in words.split()}
    sheet = numbers.of(song.order)
    days: list[dict] = []
    seen: set[str] = set()
    for day, kept in _days(library, today or time.strftime("%Y%m%d")):
        if day in seen:
            continue
        try:
            words = kept["slides"]
            if len(ours & {word for text in words for word in text.split()}) < 0.4 * len(ours):
                continue
            number = {text: numbers.of_words(text) for text in words}
            if len(set(number.values()) - {None}) * 2 < len(numbers.words):
                continue
            days.append(_day(kept, words, number))
            seen.add(day)
        except (KeyError, TypeError, ValueError, IndexError):
            continue
        if len(days) == MOST_DAYS:
            break
    if not days or not sheet:
        return None
    return {"slides": numbers.raw, "sheet": sheet, "days": days}


def _day(kept: dict, words: list[str], number: dict[str, int | None]) -> dict:
    plan, ends, shown = kept.get("plan"), kept.get("ends"), kept.get("shown")
    starts = [(number[text], at) for text, at in kept["starts"]]
    sung = []
    for i, (slide, at) in enumerate(starts):
        pause = None
        if ends and i + 1 < len(starts) and starts[i + 1][1] - ends[i] > PAUSE_MS:
            pause = round((starts[i + 1][1] - ends[i]) / 1000)
        up = None
        if shown:
            before = [each for each, since in shown if since < at + SHOWN_BY_MS]
            up = 0 if not before or before[-1] is None else number[words[before[-1]]]
        sung.append([slide or 0, pause, None if up == slide else up])
    sheet = [number[words[k]] or 0 for k in plan["order"]] if plan else None
    return {"sheet": sheet, "sung": sung}


def expected(song: Song, order: object, hints: object) -> list[int] | None:
    """The slides in the order the answer expects, or None when it is not to be used. The song's own order when it
    expects no other.

    It may name only slides there are. A slide of the sheet that it leaves out altogether must be one it speaks of in
    its hints, so that none is lost by an oversight. And at most a third of the sheet may be different.
    """
    numbers = Numbers(song)
    sheet = numbers.of(song.order)
    if not isinstance(order, list) or not order or not sheet:
        return None
    if any(type(n) is not int or not 1 <= n <= len(numbers.words) for n in order):
        return None
    hints = hints if isinstance(hints, list) else []
    meant = {hint.get("sheet_says") for hint in hints if isinstance(hint, dict)}
    if set(sheet) - set(order) - meant or 3 * steps(sheet, order) > len(sheet):
        return None
    return list(song.order) if order == sheet else numbers.slides(order, song.order)


def differences(sheet: list[int], order: list[int]) -> list[str]:
    """For people to read. The slides as people count them."""
    found = []
    for what, a, b, c, d in SequenceMatcher(None, sheet, order, autojunk=False).get_opcodes():
        if what == "equal":
            continue
        out, new = sheet[a:b], order[c:d]
        after = f"after slide {order[c - 1] + 1}" if c else "at the beginning"
        if new:
            again = " again" if set(new) <= set(order[:c]) else ""
            instead = f" instead of {_named(out)}" if out else ""
            found.append(f"{_named(new)}{again} {after}{instead}")
        else:
            found.append(f"no {_named(out)} {after}")
    return found


def _named(slides: list[int]) -> str:
    numbers = [str(k + 1) for k in slides]
    if len(numbers) == 1:
        return f"slide {numbers[0]}"
    return f"slides {', '.join(numbers[:-1])} and {numbers[-1]}"


def sections_of(song: Song, order: list[int]) -> list[int]:
    """Where the sections begin in another order: with the slides they begin with in the song's own."""
    begins = {song.order[at] for at in song.sections if at < len(song.order)}
    return [at for at, slide in enumerate(order) if slide in begins or (begins and at == 0)]
