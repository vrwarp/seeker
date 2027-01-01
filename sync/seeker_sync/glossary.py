"""A guide to the shorthand of one script, written by a language model that was given the script and its slides.

What a speaker's shorthand stands for is learned from sermons that were followed, see `learn.py`. Of a new speaker
there are none. A model that reads the whole script can tell most of it at once: "OT" is the Old Testament, "2" is
mostly "to".
"""

from collections.abc import Iterable, Mapping
from dataclasses import replace

from .shorthand import RARE, Learned, atoms, frequencies, pieces, plain

SECOND = 0.5
"""How well a meaning fits that is not the first one named."""
SMALL_WORD = 7e-4
"""A word that is said so often, such as "the", says nothing when it is only a part of what a piece stands for."""


def means(guide: Iterable[Mapping]) -> dict[str, dict[str, float]]:
    """`guide`: entries of `short`, a piece of the script, and `means`, what it may stand for, the likeliest first."""
    often, found = frequencies(), {}
    for entry in guide:
        short, named = entry.get("short"), entry.get("means")
        if not isinstance(short, str) or not isinstance(named, list):
            continue
        piece = atoms(short)
        if len(piece) != 1:
            continue
        fits = found.setdefault(piece[0], {})
        for at, meaning in enumerate(named):
            said = {plain(word) for word in pieces(str(meaning))} - {"", piece[0]}
            for word in said:
                if len(said) == 1 or often.get(word, RARE) < SMALL_WORD:
                    fits[word] = max(fits.get(word, 0.0), SECOND if at else 1.0)
    return {piece: fits for piece, fits in found.items() if fits}


def with_guide(learned: Learned | None, guide: Iterable[Mapping]) -> Learned:
    """What was learned, and the guide."""
    known = learned or Learned()
    both = {piece: dict(fits) for piece, fits in known.means.items()}
    for piece, fits in means(guide).items():
        there = both.setdefault(piece, {})
        there.update({word: max(fit, there.get(word, 0.0)) for word, fit in fits.items()})
    return replace(known, means=both)
