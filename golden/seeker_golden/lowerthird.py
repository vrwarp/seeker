"""What the lower third said, and when it changed.

Reading text costs about a third of a second; looking at a picture costs almost nothing. So every sampled picture is
only compared with the last text that was read: are its letters still there? The text is read again when they are
not, and now and then in case a change was missed. When the words turn out to be different, the moment of the
change is looked for among the pictures since they were last seen, so reading late does not make the time late.
"""

from __future__ import annotations

import re
from collections import deque
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field

import cv2
import numpy as np

#: How many pixels high a line of text should be for the reader to see the spaces between words.
GOOD_LINE_HEIGHT = 48
#: The share of a line's strokes that must be in the picture for the line to be up. The same words give 0.98 and
#: more, even over a moving picture; other words in their place still cover up to 0.83.
STILL_THERE = 0.92


@dataclass
class Line:
    text: str
    score: float
    #: Left, top, right, bottom, in pixels of the picture that was read.
    box: tuple[int, int, int, int]


@dataclass
class Reading:
    """What was on screen from `start_ms` to `end_ms`. No lines: nothing."""

    start_ms: int
    end_ms: int
    lines: list[Line] = field(default_factory=list)
    #: Every time it was read, `lines` included. One reading drops a letter now and then; several outvote it.
    reads: list[list[Line]] = field(default_factory=list)

    @property
    def text(self) -> str:
        return "\n".join(line.text for line in self.lines)


Reader = Callable[[np.ndarray], list[Line]]


class TextReader:
    """RapidOCR (PP-OCR models, in the package itself), with its boxes put together into lines."""

    def __init__(self, threads: int, min_score: float = 0.6):
        from rapidocr_onnxruntime import RapidOCR

        # By itself it enlarges every picture until the short side is 736. A strip would become many times larger than
        # its letters need, which takes five times as long and reads no better.
        self._ocr = RapidOCR(intra_op_num_threads=threads, det_limit_side_len=64, det_limit_type="min")
        self._min_score = min_score
        self.count = 0

    def __call__(self, image: np.ndarray) -> list[Line]:
        self.count += 1
        if image.ndim == 2:
            image = cv2.cvtColor(image, cv2.COLOR_GRAY2BGR)
        found, _ = self._ocr(image, use_cls=False)
        pieces: list[Line] = []
        for corners, text, score in found or []:
            if float(score) < self._min_score or not re.search(r"\w", text):
                continue
            xs, ys = [p[0] for p in corners], [p[1] for p in corners]
            pieces.append(Line(text.strip(), float(score), (int(min(xs)), int(min(ys)), int(max(xs)), int(max(ys)))))
        return _join(pieces)


def _join(pieces: list[Line]) -> list[Line]:
    """Pieces at the same height are one line."""
    rows: list[list[Line]] = []
    for piece in sorted(pieces, key=lambda p: p.box[1] + p.box[3]):
        middle = (piece.box[1] + piece.box[3]) / 2
        row = rows[-1] if rows else None
        if row and abs(middle - np.mean([(p.box[1] + p.box[3]) / 2 for p in row])) < 0.5 * (piece.box[3] - piece.box[1]):
            row.append(piece)
        else:
            rows.append([piece])
    lines = []
    for row in rows:
        row.sort(key=lambda p: p.box[0])
        text = row[0].text
        for left, right in zip(row, row[1:]):
            # Boxes that overlap have read the same letter twice.
            if right.box[0] < left.box[2] and text[-1:].lower() == right.text[:1].lower():
                text += right.text[1:]
            else:
                text += " " + right.text
        boxes = np.array([p.box for p in row])
        box = (int(boxes[:, 0].min()), int(boxes[:, 1].min()), int(boxes[:, 2].max()), int(boxes[:, 3].max()))
        lines.append(Line(text, min(p.score for p in row), box))
    return lines


_KERNEL = cv2.getStructuringElement(cv2.MORPH_RECT, (17, 17))
_NEAR = np.ones((3, 3), np.uint8)


def strokes(image: np.ndarray) -> np.ndarray:
    """Thin things much lighter or darker than what is around them: letters, mostly. 0 or 1."""
    light = cv2.morphologyEx(image, cv2.MORPH_TOPHAT, _KERNEL)
    dark = cv2.morphologyEx(image, cv2.MORPH_BLACKHAT, _KERNEL)
    return (np.maximum(light, dark) > 60).astype(np.uint8)


def _still_there(line: np.ndarray, now: np.ndarray) -> float:
    """How much of a line's strokes is in the picture now."""
    total = int(line.sum())
    return float((line & cv2.dilate(now, _NEAR)).sum()) / total if total else 1.0


def _alike(a: np.ndarray, b: np.ndarray) -> float:
    total = int(a.sum()) + int(b.sum())
    if total < 40:
        return 1.0
    return float((a & cv2.dilate(b, _NEAR)).sum() + (b & cv2.dilate(a, _NEAR)).sum()) / total


def same_words(a: str, b: str) -> bool:
    """The same text, allowing for a letter or two read differently."""
    x, y = _plain(a), _plain(b)
    if x == y:
        return True
    return bool(x and y) and edits(x, y) <= max(1, 0.04 * max(len(x), len(y)))


def _plain(text: str) -> str:
    return re.sub(r"[\W_]+", "", text).lower()


def _same_line(a: Line, b: Line) -> bool:
    return abs(a.box[1] - b.box[1]) < 0.5 * (a.box[3] - a.box[1]) and same_words(a.text, b.text)


def edits(a: str, b: str) -> int:
    row = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        previous, row[0] = row[0], i
        for j, y in enumerate(b, 1):
            previous, row[j] = row[j], min(row[j] + 1, row[j - 1] + 1, previous + (x != y))
    return row[-1]


def watch(
    pictures: Iterable[tuple[int, np.ndarray]],
    read: Reader,
    *,
    reread_ms: tuple[int, int] = (2500, 20_000),
    idle_ms: tuple[int, int] = (1000, 4000),
    settle_ms: int = 800,
) -> list[Reading]:
    """Follow the lower third through the pictures.

    Text that stays is read again after `reread_ms`, from the first to the second as it goes on staying. While no
    text is up, a moving picture can look like letters all the time: `idle_ms` is how often that is believed.
    """
    readings: list[Reading] = []
    lines: list[Line] = []
    parts: list[np.ndarray] = []  # the strokes of each line, for "are they still there?"
    seen = np.zeros((1, 1), np.uint8)  # all strokes when last read
    read_at: int | None = None
    suspect_at: int | None = None
    recent: deque[tuple[int, np.ndarray]] = deque()  # since the text was last known to be up, packed
    before: np.ndarray | None = None
    wait = reread_ms[0]  # until the next look at text that seems not to have changed
    idle = idle_ms[0]
    at = 0

    def cut(mask: np.ndarray, found: list[Line]) -> list[np.ndarray]:
        out = []
        for line in found:
            part = np.zeros_like(mask)
            l, t, r, b = (max(0, v) for v in line.box)
            part[t:b, l:r] = mask[t:b, l:r]
            out.append(part)
        return out

    def there(what: list[np.ndarray], mask: np.ndarray) -> float:
        return min((_still_there(part, mask) for part in what), default=1.0)

    for at, image in pictures:
        mask = strokes(image)
        recent.append((at, np.packbits(mask)))
        while at - recent[0][0] > reread_ms[1] + 2 * settle_ms:
            recent.popleft()

        if read_at is None:
            suspect = True
        elif lines:
            # A letter gone, or as many strokes again beside the ones known (a second line faded in).
            suspect = there(parts, mask) < STILL_THERE or int(mask.sum()) > 1.4 * int(seen.sum()) + 200
        else:
            suspect = at - read_at >= idle and int(mask.sum()) > 150 and _alike(mask, seen) < 0.8
        settled = before is not None and _alike(mask, before) > 0.9
        before = mask
        if suspect and suspect_at is None:
            suspect_at = at
        elif not suspect:
            suspect_at = None
        due = read_at is not None and at - read_at >= wait and int(mask.sum()) > 150
        if not ((suspect_at is not None and (settled or at - suspect_at >= settle_ms)) or due):
            continue

        # Nothing that could be letters is not worth reading.
        found = read(image) if int(mask.sum()) > 150 else []
        first = read_at is None
        read_at, suspect_at = at, None
        if not first and same_words("\n".join(l.text for l in found), "\n".join(l.text for l in lines)):
            readings[-1].reads.append(found)
            lines, parts, seen = found, cut(mask, found), mask
            wait, idle = min(2 * wait, reread_ms[1]), min(idle + 500, idle_ms[1])
            continue
        new = cut(mask, found)
        # Lines that are in both, a logo for one, say nothing about when the others changed.
        arriving = [part for part, line in zip(new, found) if not any(_same_line(line, old) for old in lines)]
        leaving = [part for part, line in zip(parts, lines) if not any(_same_line(line, now) for now in found)]
        changed = at
        for when, packed in recent:
            then = np.unpackbits(packed, count=mask.size).reshape(mask.shape)
            gone = 1 - there(leaving, then) if leaving else None
            come = there(arriving, then) if arriving else None
            if come is not None and gone is not None:
                over = come > 1 - gone and come > 0.5
            else:
                over = (come if come is not None else gone if gone is not None else 1.0) > 0.5
            if over:
                changed = when
                break
        if readings:
            readings[-1].end_ms = changed
        readings.append(Reading(changed, changed, found, [found]))
        lines, parts, seen = found, new, mask
        wait, idle = reread_ms[0], idle_ms[0]
        recent.clear()
        recent.append((at, np.packbits(mask)))
    if readings:
        readings[-1].end_ms = at
        readings[0].start_ms = 0
    return readings


def find_region(pictures: Iterable[np.ndarray], read: Reader) -> tuple[tuple[float, float, float, float], float] | None:
    """Where the words are, as shares of the picture, and the height of a line in pixels.

    Looks at the lower half only: words on the wall behind the band are not the lower third.
    """
    boxes = []
    for image in pictures:
        height, width = image.shape[:2]
        # The letters of a small picture are too small to find surely.
        times = max(1, round(720 / height))
        half = image[height // 2 :]
        for line in read(cv2.resize(half, None, fx=times, fy=times, interpolation=cv2.INTER_CUBIC) if times > 1 else half):
            l, t, r, b = (v / times for v in line.box)
            boxes.append((l / width, 0.5 + t / height, r / width, 0.5 + b / height, b - t))
    if len(boxes) < 4:
        return None
    all_boxes = np.array(boxes)
    top, bottom = np.percentile(all_boxes[:, 1], 5), np.percentile(all_boxes[:, 3], 95)
    margin = 1.2 * float(np.median(all_boxes[:, 3] - all_boxes[:, 1]))
    y0, y1 = max(0.5, top - margin), min(1.0, bottom + margin)
    # The whole width: a longer line than the ones sampled must fit.
    return (0.0, float(y0), 1.0, float(y1 - y0)), float(np.median(all_boxes[:, 4]))
