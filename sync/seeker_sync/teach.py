"""Learns a speaker's shorthand from every past sermon in `data/`: `python -m seeker_sync.teach ../.seeker/shorthand`.

The guide does the same with each sermon that it follows itself, so this is only for a head start.
"""

import sys
from pathlib import Path

from .learn import kept, meanings
from .library import sermons
from .score import seen_in
from .serve import name_of


def main() -> None:
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    folder = Path(sys.argv[1])
    for sermon in sermons():
        if found := seen_in(sermon):
            found[1].save(folder / f"{name_of(sermon.read())}.json")
            print(sermon.folder.name)
    print(f"{len(meanings([kept(folder)]).means)} pieces of shorthand are known")


if __name__ == "__main__":
    main()
