"""When was each slide's text actually sung?

The sound decides, not the operator. An acoustic model gives, every 20 ms, how likely each letter is. A search then
finds the best way to explain the whole song as a walk over the deck: any slide may follow any other, a slide may be
left early or entered at any of its lines, and between slides there may be silence or words that are on no slide.
Which slide was on screen, and when, is not used at all: a late or wrong slide must not move the truth it is
measured against.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, field

import numpy as np

from .sound import SPEECH_RATE

FRAME_MS = 20
BLANK = 0
_CONTEXT_S = 2
_WINDOW_S = 24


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
    """In nats, and the same for every song.

    Set on a synthetic singer, where 2 to 4 for `letter_off_slide` gave the same passages and 6 lost the words that
    were on no slide. Songs marked by hand are what should move them.
    """

    #: What each letter sung on no slide costs. Lyrics win where their letters are likelier than this.
    letter_off_slide: float = 3.0
    #: Going into a slide, whichever it is.
    enter: float = 4.0
    #: Going into a slide at a line other than its first, or leaving before its last word.
    enter_mid: float = 6.0
    leave_early: float = 6.0
    #: Off again for the slide that follows in the deck: only enough to settle a tie.
    in_order: float = 1.0


class Letters:
    """The acoustic model: 16 kHz sound to log probabilities, one row every 20 ms."""

    def __init__(self, model: str, tokens: str, threads: int):
        import onnxruntime

        options = onnxruntime.SessionOptions()
        options.intra_op_num_threads = threads
        self._session = onnxruntime.InferenceSession(model, options, providers=["CPUExecutionProvider"])
        self.ids: dict[str, int] = {}
        with open(tokens, encoding="utf8") as lines:
            for line in lines:
                symbol, _, number = line.rstrip("\n").rpartition(" ")
                self.ids[symbol or " "] = int(number)
        self.symbols = {number: symbol for symbol, number in self.ids.items()}

    def __call__(self, sound: np.ndarray) -> np.ndarray:
        hop = SPEECH_RATE * FRAME_MS // 1000
        frames = len(sound) // hop
        rows: list[np.ndarray] = []
        done = 0
        while done < frames:
            take = min(_WINDOW_S * 1000 // FRAME_MS, frames - done)
            first = max(0, done - _CONTEXT_S * 1000 // FRAME_MS)
            last = min(frames, done + take + _CONTEXT_S * 1000 // FRAME_MS)
            piece = sound[first * hop : last * hop].astype(np.float32)
            piece = (piece - piece.mean()) / (piece.std() + 1e-5)
            if len(piece) < SPEECH_RATE // 2:
                piece = np.pad(piece, (0, SPEECH_RATE // 2 - len(piece)))
            logits = self._session.run(None, {"x": piece[None]})[0][0]
            logits = logits - np.logaddexp.reduce(logits, axis=1, keepdims=True)
            part = logits[done - first : done - first + take]
            if len(part) < take:  # the model gives a frame or so less than the sound holds
                part = np.concatenate([part, np.repeat(logits[-1:], take - len(part), axis=0)])
            rows.append(part)
            done += take
        return np.concatenate(rows) if rows else np.zeros((0, len(self.ids)), np.float32)

    def read(self, rows: np.ndarray) -> str:
        """The likeliest letters, for a person to look at."""
        best = rows.argmax(axis=1)
        keep = [int(b) for i, b in enumerate(best) if b > 3 and (i == 0 or b != best[i - 1])]
        return " ".join("".join(self.symbols[k] for k in keep).split())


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


@dataclass
class _Chain:
    """One slide as a row of letters. Every word starts with the gap before it, which may be empty."""

    letters: list[int] = field(default_factory=list)
    word_of: list[int] = field(default_factory=list)
    words: list[str] = field(default_factory=list)
    line_starts: list[int] = field(default_factory=list)
    word_ends: list[int] = field(default_factory=list)


def _chain(text: str, ids: dict[str, int]) -> _Chain:
    chain = _Chain()
    for line in singable(text):
        first = True
        for written, letters in line:
            known = [ids[c] for c in letters if c in ids]
            if not known:
                continue
            if first:
                chain.line_starts.append(len(chain.letters))
                first = False
            chain.words.append(written)
            chain.letters += known
            chain.word_of += [len(chain.words) - 1] * len(known)
            chain.word_ends.append(len(chain.letters) - 1)
    return chain


def follow(rows: np.ndarray, slides: list[str], ids: dict[str, int], costs: Costs | None = None) -> list[Passage]:
    """The best walk over the slides. Passages on no slide come back too, without words: see `off_slide`."""
    costs = costs or Costs()
    chains = [_chain(text, ids) for text in slides]
    if len(rows) == 0 or not any(c.letters for c in chains):
        return []
    # Each letter has two states: 2i, the gap before letter i; 2i+1, the letter. The gap before a word takes the
    # model's blank or its space, whichever is likelier. After a slide comes state 0, "off": silence, or words
    # that are on no slide.
    letter = np.concatenate([np.array(c.letters, int) for c in chains])
    slide_of = np.concatenate([np.full(len(c.letters), k) for k, c in enumerate(chains)])
    offset = np.cumsum([0] + [len(c.letters) for c in chains])
    n = len(letter)
    starts = np.zeros(n, bool)  # first letter of a slide
    same = np.zeros(n, bool)  # same letter as the one before: a gap between them is needed
    word_first = np.zeros(n, bool)
    enter_at: list[int] = []
    enter_cost: list[float] = []
    leave_at: list[int] = []
    leave_cost: list[float] = []
    for k, c in enumerate(chains):
        if not c.letters:
            continue
        base = int(offset[k])
        starts[base] = True
        for i in range(len(c.letters)):
            word_first[base + i] = i == 0 or c.word_of[i] != c.word_of[i - 1]
            same[base + i] = i > 0 and c.letters[i] == c.letters[i - 1]
        for i in c.line_starts:
            enter_at.append(base + i)
            enter_cost.append(costs.enter + (0 if i == 0 else costs.enter_mid))
        for i in c.word_ends:
            leave_at.append(base + i)
            leave_cost.append(0 if i == len(c.letters) - 1 else costs.leave_early)
    entries, entry_costs = np.array(enter_at), np.array(enter_cost)
    exits, exit_costs = np.array(leave_at), np.array(leave_cost)
    # Leaving a slide by its last word straight into the next one of the deck is a little cheaper.
    follows = {int(offset[k + 1]): int(offset[k + 1]) - 1 for k in range(len(chains) - 1) if chains[k].letters and chains[k + 1].letters}

    blank = rows[:, BLANK]
    space = rows[:, ids[" "]] if " " in ids else blank
    gap = np.maximum(blank, space)
    other = rows.copy()
    other[:, [BLANK, ids.get(" ", BLANK)]] = -np.inf
    off_emit = np.maximum(gap, other.max(axis=1) - costs.letter_off_slide)

    frames = len(rows)
    never = -1e9
    at_gap = np.full(n, never)
    at_letter = np.full(n, never)
    off = 0.0
    # How each state was reached. Gap: 0 stay, 1 from the letter before, 2 entered. Letter: 0 stay, 1 from its gap,
    # 2 from the letter before.
    gap_from = np.zeros((frames, n), np.int8)
    letter_from = np.zeros((frames, n), np.int8)
    off_from = np.zeros(frames, np.int32)  # -1 stay, otherwise the letter it was left by
    entered_from = np.full((frames, len(entries)), -1, np.int32)  # -1 from off, otherwise the letter

    index = np.arange(n)
    for t in range(frames):
        emit = rows[t, letter]
        gap_emit = np.where(word_first, gap[t], blank[t])
        before_letter = np.concatenate([[never], at_letter[:-1]])
        before_letter[starts] = never

        choice = np.stack([at_gap, before_letter])
        g_from = choice.argmax(axis=0)
        g = choice[g_from, index] + gap_emit

        choice = np.stack([at_letter, at_gap, np.where(same, never, before_letter)])
        l_from = choice.argmax(axis=0)
        l = choice[l_from, index] + emit

        leaving = at_letter[exits] - exit_costs
        best_exit = int(leaving.argmax())
        out, out_by = (off, -1) if off >= leaving[best_exit] else (leaving[best_exit], int(exits[best_exit]))

        # A slide is entered from "off", or straight from the end of another slide.
        for e, (at, cost) in enumerate(zip(entries, entry_costs)):
            score, by = out - cost, out_by
            previous = follows.get(int(at))
            if previous is not None and at_letter[previous] - cost + costs.in_order > score:
                score, by = at_letter[previous] - cost + costs.in_order, previous
            if score + gap_emit[at] > g[at]:
                g[at] = score + gap_emit[at]
                g_from[at] = 2
                entered_from[t, e] = by
        gap_from[t], letter_from[t] = g_from, l_from
        off_from[t] = out_by
        off = out + off_emit[t]
        at_gap, at_letter = g, l

    # Back from the end.
    entry_of = {int(at): e for e, at in enumerate(entries)}
    leaving = at_letter[exits] - exit_costs
    best_exit = int(leaving.argmax())
    where: tuple[str, int] = ("off", 0) if off >= leaving[best_exit] else ("letter", int(exits[best_exit]))
    sung_at: list[tuple[int, int, int]] = []  # frame, letter, visit
    visit = 0
    for t in range(frames - 1, -1, -1):
        kind, i = where
        if kind == "off":
            by = int(off_from[t])
            if by >= 0:
                visit += 1
                where = ("letter", by)
        elif kind == "letter":
            sung_at.append((t, i, visit))
            how = int(letter_from[t, i])
            where = ("letter", i) if how == 0 else ("gap", i) if how == 1 else ("letter", i - 1)
        else:
            how = int(gap_from[t, i])
            if how == 1:
                where = ("letter", i - 1)
            elif how == 2:
                by = int(entered_from[t, entry_of[i]])
                visit += 1
                where = ("off", 0) if by < 0 else ("letter", by)

    passages: list[Passage] = []
    current = None
    letters: dict[int, list[int]] = {}

    def close() -> None:
        if not letters:
            return
        k = int(slide_of[next(iter(letters))])
        c, base = chains[k], int(offset[k])
        words: dict[int, list[tuple[int, int, float]]] = {}
        for i, seen in letters.items():
            score = max(float(rows[t, letter[i]]) for t in seen)
            words.setdefault(c.word_of[i - base], []).append((min(seen), max(seen), score))
        passages.append(
            Passage(
                k,
                [
                    Word(
                        c.words[w],
                        min(a for a, _, _ in spans) * FRAME_MS,
                        (max(b for _, b, _ in spans) + 1) * FRAME_MS,
                        float(np.mean([s for _, _, s in spans])),
                    )
                    for w, spans in sorted(words.items())
                ],
            )
        )

    for t, i, v in reversed(sung_at):
        if v != current:
            close()
            letters, current = {}, v
        letters.setdefault(i, []).append(t)
    close()
    return passages


def off_slide(
    rows: np.ndarray, passages: list[Passage], read, *, min_words: int = 4, min_ms: int = 3000, pause_ms: int = 4000
) -> list[Passage]:
    """Words sung between the passages: enough of them, close enough together, to be more than an ad lib."""
    ids_off = (rows[:, 5:].max(axis=1) > np.maximum(rows[:, BLANK], np.log(0.2))) if len(rows) else np.zeros(0, bool)
    found: list[Passage] = []
    edges = [0] + [ms for p in passages for ms in (p.start_ms, p.end_ms)] + [len(rows) * FRAME_MS]
    for a, b in zip(edges[::2], edges[1::2]):
        first, last = a // FRAME_MS, b // FRAME_MS
        busy = np.flatnonzero(ids_off[first:last]) + first
        if len(busy) == 0:
            continue
        for run in np.split(busy, np.flatnonzero(np.diff(busy) > pause_ms // FRAME_MS) + 1):
            start, end = int(run[0]), int(run[-1]) + 1
            heard = read(rows[start:end])
            count = len(_UNSPACED.findall(heard)) + len([w for w in _UNSPACED.sub(" ", heard).split() if len(w) > 1])
            if count >= min_words and (end - start) * FRAME_MS >= min_ms:
                words = [Word("", start * FRAME_MS, start * FRAME_MS + FRAME_MS, 0.0), Word("", (end - 1) * FRAME_MS, end * FRAME_MS, 0.0)]
                found.append(Passage(None, words, heard))
    return found
