"""Slides misread from a small or fading picture, put right with the words that were heard.

Only what is no word is touched, because the singing is misheard too: a slide's "grace" stays when "grays" was heard. Where a slide says "you" and the singer "he", both stay as they are: that the screen
and the singing differ is what the sets are for.
"""

from __future__ import annotations

import re
from difflib import SequenceMatcher

#: How alike a line and the words heard must be, letter for letter, to be the same line.
_SAME_LINE = 0.72
#: Used at least this often, on wordfreq's scale of 0 to 8, a word is a word: "fount" is at 2.3, "letus" at 1.1, "andif" at 0.
_A_WORD = 2.0
_WRITTEN_TOGETHER = 3.5


def _plain(text: str) -> str:
    return re.sub(r"[\W\d_]+", "", text.lower().replace("\u2019", "'"))


def _is_word(text: str, least: float = _A_WORD) -> bool:
    from wordfreq import zipf_frequency

    return zipf_frequency(text, "en") >= least


def _is_strange(word: str, known: set[str]) -> bool:
    """Whether this is no word, and so was misread."""
    text = _plain(word)
    # An apostrophe within a word ("ev'ry") was put there by somebody.
    if not text or text in known or re.search(r"\w['\u2019]\w", word):
        return False
    # Words are written together often enough to be listed ("ifyou"). When both were heard, they are two.
    return not _is_word(text, _WRITTEN_TOGETHER if _split(text, known) else _A_WORD)


def mend(slides: list[str], heard: str) -> list[str]:
    """The slides with lost spaces and wrong letters corrected, where the singing tells what they should be."""
    spoken = [w for w in (w.strip("'") for w in re.findall(r"[^\W\d_]+(?:'[^\W\d_]+)*", heard.replace("\u2019", "'"))) if w]
    known = {_plain(w) for w in spoken}
    return ["\n".join(_line(line, spoken, known) for line in slide.split("\n")) for slide in slides]


def _line(line: str, spoken: list[str], known: set[str]) -> str:
    words = line.split()
    strange = [_is_strange(w, known) for w in words]
    letters = "".join(_plain(w) for w in words)
    if not spoken or not letters:
        return line
    found = _find(letters, spoken)
    if found is None:
        return line
    window, ratio = found
    if ratio == 1.0:  # every letter is right: only the spaces can be wrong
        strange = [True] * len(words) if [_plain(w) for w in words] != [_plain(w) for w in window] else [False] * len(words)
    if not any(strange):
        return line
    # Which letter of the line is which letter heard.
    joined = "".join(_plain(w) for w in window)
    matched = {}
    for a, b, size in SequenceMatcher(None, letters, joined, autojunk=False).get_matching_blocks():
        matched.update({b + i: a + i for i in range(size)})
    spans, at = [], 0
    for word in window:
        spans.append((word, range(at, at + len(_plain(word)))))
        at += len(_plain(word))

    out: list[str] = []
    i = at = 0
    while i < len(words):
        if not strange[i]:
            out.append(words[i])
            at += len(_plain(words[i]))
            i += 1
            continue
        # Neighbours are put right together: a letter may have gone to the wrong one of them.
        first, start = i, at
        while i < len(words) and strange[i]:
            at += len(_plain(words[i]))
            i += 1
        wrong = words[first:i]
        text = "".join(_plain(w) for w in wrong)
        parts = _split(text, known)
        if parts is None or ratio == 1.0:
            # The words heard that lie more here than on either side. Between two that do, letters may match nothing.
            here = [n for n, (_, span) in enumerate(spans) if 2 * sum(start <= matched.get(b, -1) < at for b in span) >= len(span)]
            parts = [w for w, _ in spans[here[0] : here[-1] + 1]] if here else None
            if parts and SequenceMatcher(None, text, "".join(_plain(p) for p in parts), autojunk=False).ratio() < 0.5:
                parts = None
        out += _dressed(parts, wrong) if parts else wrong
    return " ".join(out)


def _find(letters: str, spoken: list[str]) -> tuple[list[str], float] | None:
    """The words heard, next to one another, that are most like these letters."""
    plain = [_plain(w) for w in spoken]
    best, where = _SAME_LINE, None
    matcher = SequenceMatcher(None, autojunk=False)
    matcher.set_seq2(letters)
    for start in range(len(plain)):
        text = ""
        for end in range(start, len(plain)):
            text += plain[end]
            if len(text) > 1.3 * len(letters) + 2:
                break
            if len(text) < 0.7 * len(letters) - 2:
                continue
            matcher.set_seq1(text)
            if matcher.real_quick_ratio() > best and matcher.quick_ratio() > best and (ratio := matcher.ratio()) > best:
                best, where = ratio, (start, end + 1)
    return (spoken[where[0] : where[1]], best) if where else None


def _split(text: str, known: set[str]) -> list[str] | None:
    """The fewest words that spell it, if any do. Short ones must have been heard: too much can be spelt with those."""
    best: list[list[str] | None] = [[]] + [None] * len(text)
    for end in range(1, len(text) + 1):
        for start in range(end):
            part, so_far = text[start:end], best[start]
            if so_far is None or not (part in known or (len(part) >= 4 and _is_word(part, _WRITTEN_TOGETHER))):
                continue
            if len(part) > 1 or part in "aio":
                if best[end] is None or len(so_far) + 1 < len(best[end] or []):
                    best[end] = [*so_far, part]
    return best[-1]


def _dressed(parts: list[str], wrong: list[str]) -> list[str]:
    """In capitals if they were, and with the comma or full stop that was there."""
    written = " ".join(wrong)
    if written.upper() == written:
        parts = [p.upper() for p in parts]
    else:
        parts = [p.lower() if p.lower() not in ("i",) and not written[:1].isupper() else p for p in parts]
        parts = [parts[0][:1].upper() + parts[0][1:] if written[:1].isupper() else parts[0], *parts[1:]]
    tail = re.search(r"[^\w\s'\u2019]+$", written)
    head = re.match(r"[^\w\s'\u2019]+", written)
    parts[0] = (head.group() if head else "") + parts[0]
    parts[-1] += tail.group() if tail else ""
    return parts
