from collections import Counter

from seeker_sync import pupil
from seeker_sync.learn import Seen
from seeker_sync.pupil import Pupil
from seeker_sync.script import from_text

SCRIPT = """Zebra Q climbs mountains
Giraffe Q swims rivers
Elephant Q paints castles
Penguin Q builds bridges
"""
SAID = """the zebra captain climbs mountains and the giraffe captain swims rivers and the elephant captain
paints castles"""


def test_it_learns_from_what_it_has_followed_and_keeps_the_guide(monkeypatch):
    monkeypatch.setattr(pupil, "FROM", 15)
    monkeypatch.setattr(pupil, "EVERY", 1)
    follower = Pupil(from_text(SCRIPT, "x"), guide=[{"short": "rivers", "means": ["streams"]}])
    assert "q" not in follower.known.means
    follower.hear(SAID)
    assert "captain" in follower.known.means["q"] and follower.known.means["rivers"] == {"streams": 1.0}


def test_a_talk_of_a_speaker_who_is_known_teaches_nothing_at_once(monkeypatch):
    monkeypatch.setattr(pupil, "FROM", 1)
    monkeypatch.setattr(pupil, "EVERY", 1)
    follower = Pupil(from_text(SCRIPT, "x"), seen=Seen(said=Counter({"so": pupil.KNOWN})))
    follower.hear(SAID)
    follower.explain([{"short": "rivers", "means": ["streams"]}])
    assert "q" not in follower.known.means and "rivers" in follower.known.means


def test_a_copy_goes_its_own_way():
    follower = Pupil(from_text(SCRIPT, "x"))
    follower.hear("the zebra")
    other = follower.copy()
    other.hear("climbs")
    assert follower.heard == ["the", "zebra"] and other.heard == ["the", "zebra", "climbs"]
