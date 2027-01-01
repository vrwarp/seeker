"""Past sermons, to try the follower on. They are private and stay in `data/`, which git ignores.

data/speaker.yaml                         how the speaker marks a script, see `conventions.py`
data/build.txt                            dates of the sermons that the follower was adjusted on
data/sermons/DATE TITLE/script.pdf         what the speaker wrote
                        words.json    what was said: [seconds, word], timed in the recording
                        slides.json   when each slide should have come up, seconds
                        deck.json     the words on each slide
                        guide.json    what its shorthand stands for, see `glossary.py`
                        about.json    date, title, where the sermon begins and ends, the recording
"""

import json
from dataclasses import dataclass
from pathlib import Path

from . import conventions
from .script import Script, read

HOME = Path(__file__).parent.parent / "data" / "sermons"
SPEAKER = HOME.parent / "speaker.yaml"


def build() -> set[str]:
    """The dates of the sermons that the follower was adjusted on. The others with slide times are only for testing."""
    return set((HOME.parent / "build.txt").read_text().split())


@dataclass
class Sermon:
    folder: Path

    def _json(self, name: str):
        path = self.folder / name
        return json.loads(path.read_text()) if path.exists() else None

    @property
    def script(self) -> Path:
        return next(self.folder.glob("script.*"))

    def read(self) -> Script:
        return read(self.script, conventions=speaker())

    @property
    def deck(self) -> list[str] | None:
        return self._json("deck.json")

    @property
    def guide(self) -> list[dict]:
        """To its shorthand, see `glossary.py`."""
        return self._json("guide.json") or []

    @property
    def about(self) -> dict:
        return self._json("about.json") or {}

    @property
    def words(self) -> list[tuple[float, str]] | None:
        found = self._json("words.json")
        return [(at, word) for at, word in found] if found else None

    @property
    def slides(self) -> list[dict] | None:
        return self._json("slides.json")


def speaker() -> conventions.Conventions | None:
    return conventions.load(SPEAKER) if SPEAKER.exists() else None


def sermons(home: Path = HOME) -> list[Sermon]:
    return [Sermon(path.parent) for path in sorted(home.glob("*/about.json"))]
