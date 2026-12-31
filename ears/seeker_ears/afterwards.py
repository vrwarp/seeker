"""When a song is over: where was each slide sung? Now all of it was heard, which is far easier than live.

Seeker keeps no sound. What it keeps of a song, in the library, is how well each moment fitted each letter, until this
has read it, then only when each slide began and ended, what was on the screen, and what the band played as chord
colours (`chords.py`).
"""

import json
import os
import subprocess
import sys
import time
from difflib import SequenceMatcher
from pathlib import Path

import numpy as np

from .chords import HOP_MS, Chords
from .letters import BLANK, FRAME_MS, INDEX, clean, packed, runs

JUMP, AGAIN, START = 14.0, 6.0, 3.0
"""What it costs to go on with a slide that is not the next planned, with the same one, and with the first."""
OTHER = 2.5
"""What it costs, a row, when something is sung or said that is on no slide."""
PROOF = 9
SHORTEST_MS = 60_000
LONGEST_MS = 20 * 60_000


def alike(a: str, b: str) -> bool:
    """The same slide, give or take how it was typed."""
    return a == b or SequenceMatcher(None, a, b, autojunk=False).ratio() > 0.7


def align(scores: np.ndarray, slides: list[str], order: list[int]) -> list[tuple[int, int, int]]:
    """The likeliest way through the song: (slide, when it began and when it ended in ms), in the order
    sung. Slides may come in any order; the planned one is only the cheapest."""
    count = len(slides)
    letters: list[int] = []
    first, last, owner = [], [], []
    for i, text in enumerate(slides):
        first.append(len(letters))
        letters += [INDEX[c] for c in text if c in INDEX]
        last.append(len(letters) - 1)
        owner += [i] * (len(letters) - first[-1])
    symbols, first, last = np.array(letters), np.array(first), np.array(last)
    cost = np.full((count, count), JUMP)
    np.fill_diagonal(cost, AGAIN)
    for a, b in zip(order, order[1:]):
        cost[a, b] = 0
    never, size, everyone = -1e9, len(symbols), np.arange(count)
    starts = np.zeros(size, bool)
    starts[first] = True
    double = np.zeros(size, bool)
    double[1:] = symbols[1:] == symbols[:-1]
    # Three kinds of state: on a letter, in the blank after it, and between slides after one of them.
    on, after, between, before = np.full(size, never), np.full(size, never), np.full(count, never), 0.0
    how_on = np.empty((len(scores), size), np.int8)
    how_after = np.empty((len(scores), size), bool)
    how_between = np.empty((len(scores), count), np.int8)
    came_from = np.empty((len(scores), count), np.int16)
    options = np.full((4, size), never)
    for t, row in enumerate(scores):
        blank = row[BLANK]
        enter = between[:, None] - cost
        source = enter.argmax(0)
        value = enter[source, everyone]
        source = np.where(before - START > value, -1, source)
        value = np.maximum(value, before - START)
        options[0] = on
        options[1, 1:], options[2, 1:] = on[:-1], after[:-1]
        options[1, double | starts] = options[2, starts] = never
        options[3, first] = value
        how_on[t] = options.argmax(0)
        came_from[t] = source
        how_after[t] = on > after
        ends = np.stack([between, on[last], after[last]])
        how_between[t] = ends.argmax(0)
        other = max(blank, float(row.max()) - OTHER)
        on, after, between = options.max(0) + row[symbols], np.maximum(on, after) + blank, ends.max(0) + other
        before += other
    kind, at = max(
        (on[last].max(), ("on", int(last[on[last].argmax()]))),
        (after[last].max(), ("after", int(last[after[last].argmax()]))),
        (between.max(), ("between", int(between.argmax()))),
        key=lambda pair: pair[0],
    )[1]
    found = []
    ended = None
    """The last letter of the slide that is being gone through, backwards."""
    for t in range(len(scores) - 1, -1, -1):
        if kind == "after":
            kind = "on" if how_after[t, at] else kind
        elif kind == "between":
            step = how_between[t, at]
            if step:
                kind, at = ("on" if step == 1 else "after"), int(last[at])
        else:
            step = how_on[t, at]
            ended = t if ended is None else ended
            if step == 3:
                slide = owner[at]
                found.append((slide, t * FRAME_MS, (ended + 1) * FRAME_MS))
                ended = None
                kind, at = "between", int(came_from[t, slide])
                if at < 0:
                    break
            elif step:
                at -= 1
                kind = "after" if step == 2 else "on"
    return found[::-1]


def was_sung(scores: np.ndarray, slides: list[str]) -> bool:
    """At least half of the slides were plainly heard. A song that was only opened teaches nothing."""
    best = scores.argmax(1)
    letters = best[(best != np.concatenate([[BLANK], best[:-1]])) & (best > 4)]
    names = {column: letter for letter, column in INDEX.items()}
    heard = "".join(names[int(c)] for c in letters)
    plain = [max(runs(heard, packed(text)), default=0) >= min(PROOF, len(text.replace(" ", ""))) for text in slides]
    return sum(plain) * 2 >= len(plain)


class Keeper:
    """Writes down a song while it is sung."""

    def __init__(self, folder: Path, texts: dict[int, str], order: list[int], chords: Chords, plan: dict | None = None):
        """`plan`: the title and the sections, as (where in `order`, name), when `order` is what somebody planned."""
        self._folder, self._chords = folder, chords
        slides = list(dict.fromkeys(text for text in map(clean, texts.values()) if text))
        self._slides = slides
        self._order = [slides.index(clean(texts[k])) for k in order if clean(texts.get(k, ""))]
        self._plan = None
        if plan is not None:
            sung = [bool(clean(texts.get(k, ""))) for k in order]
            sections = [(sum(sung[:at]), name) for at, name in plan.get("sections", [])]
            self._plan = {"title": plan.get("title", ""), "order": self._order, "sections": sections}
        self._shown: list[tuple[int | None, int]] = []
        self._place = {k: slides.index(clean(text)) for k, text in texts.items() if clean(text)}
        self._rows: list[np.ndarray] = []
        self._done = 0
        self._last: tuple[int, np.ndarray] | None = None

    def hear(self, t: int, rows: np.ndarray) -> None:
        if t > LONGEST_MS:
            return
        self._last = (t, rows)
        self._take(t, rows, t // FRAME_MS - 75)  # what is heard best has some sound after it, too

    def shown(self, slide: int | None, at: float) -> None:
        """`slide` came up at `at`, ms, or with None the words came off. For whoever looks back at the song."""
        place = self._place.get(slide)
        if at <= LONGEST_MS and (not self._shown or self._shown[-1][0] != place):
            self._shown.append((place, round(at)))

    def _take(self, t: int, rows: np.ndarray, until: int) -> None:
        end = t // FRAME_MS
        begin = max(self._done, end - len(rows))
        if until <= begin:
            return
        if begin > self._done:
            hole = np.full((begin - self._done, rows.shape[1]), -20.0, np.float16)
            hole[:, BLANK] = 0
            self._rows.append(hole)
        self._rows.append(rows[len(rows) - (end - begin) : len(rows) - (end - until)].astype(np.float16))
        self._done = until

    def save(self, name: str | None = None) -> Path | None:
        """To the library, to be read by `settle`. None when it was too short to be a song."""
        if self._last is None or self._last[0] < SHORTEST_MS or not self._slides:
            return None
        self._take(*self._last, self._last[0] // FRAME_MS)
        self._folder.mkdir(parents=True, exist_ok=True)
        words = "-".join(self._slides[0].replace("'", "").split()[:5])
        path = self._folder / f"{name or time.strftime('%Y%m%d-%H%M%S-') + words}.heard.npz"
        with open(path, "wb") as file:
            np.savez_compressed(
                file,
                scores=np.concatenate(self._rows),
                chords=self._chords.rows[: int(LONGEST_MS / HOP_MS)].astype(np.float16),
                words=json.dumps(
                    {"slides": self._slides, "order": self._order, "plan": self._plan, "shown": self._shown}
                ),
            )
        return path


def settle(path: Path | None) -> Path | None:
    """Turn what was heard into a recording to follow. Not a song after all: None, and it is thrown away."""
    if path is None:
        return None
    with np.load(path) as heard:
        words = json.loads(str(heard["words"]))
        scores, chords = heard["scores"].astype(np.float32), heard["chords"]
    out = None
    if was_sung(scores, words["slides"]):
        sung = align(scores, words["slides"], words["order"])
        starts = [(words["slides"][k], at) for k, at, _ in sung]
        out = path.with_name(path.name.replace(".heard.npz", ".npz"))
        half = out.with_suffix(".half")
        with open(half, "wb") as file:
            kept = {"starts": json.dumps(starts), "slides": json.dumps(words["slides"])}
            kept["ends"] = json.dumps([end for _, _, end in sung])
            if words.get("shown"):
                kept["shown"] = json.dumps(words["shown"])  # these two for `look_back`
            if words.get("plan"):
                kept["plan"] = json.dumps(words["plan"])  # for `check`
            np.savez_compressed(file, chords=chords, **kept)
        half.replace(out)
    path.unlink()
    return out


def settle_later(path: Path) -> None:
    """In a process of its own, and not in a hurry: the next song is being sung."""
    subprocess.Popen(
        [sys.executable, "-m", "seeker_ears.afterwards", str(path)],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )


if __name__ == "__main__":
    os.nice(10)
    for each in sys.argv[1:]:
        settle(Path(each))
