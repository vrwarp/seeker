"""A song that came without an arrangement: it is likely sung in the order of the last time, not in that of the deck."""

from .afterwards import alike
from .letters import clean
from .session import Song

MOST_OF_IT = 0.5
"""So much of the deck must have been sung then. Less, and the recording began late or was of something else."""


def order_of_last_time(song: Song) -> list[int] | None:
    """The slides as they came on the newest earlier Sunday that has most of them, or None when there is none.

    Slides that were not sung then are left out: the follower still finds them by ear.
    """
    deck = [slide for slide in song.order if clean(song.texts.get(slide, ""))]
    words = {slide: clean(song.texts[slide]) for slide in deck}
    for recording in song.earlier:
        order: list[int] = []
        for text, _ in recording.starts:
            same = [k for k in deck if words[k] == text] or [k for k in deck if alike(words[k], text)]
            if not same:
                continue
            # A deck may hold the same words more than once: the next of them is meant.
            slide = next((k for k in same if order and k > order[-1]), same[0])
            if not order or slide != order[-1]:
                order.append(slide)
        if deck and len(set(order)) >= MOST_OF_IT * len(set(deck)):
            return order
    return None


def go_by_last_time(song: Song, message: dict) -> None:
    """Puts that order in the place of the deck's, in `song` and in the `message` it came with, which is written down
    for the check after the service. A section begins where one of the deck's did."""
    order = order_of_last_time(song)
    if order is None:
        return
    names = message.get("names", [])
    begins = {song.order[at]: str(names[i]) if i < len(names) else "" for i, at in enumerate(song.sections)}
    sections = [at for at, slide in enumerate(order) if slide in begins or (begins and at == 0)]
    message["names"] = [begins.get(order[at], "") for at in sections]
    message["order"], message["sections"] = order, sections
    song.order, song.sections = order, sections
