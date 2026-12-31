from collections import Counter

from seeker_sync.follower import Follower
from seeker_sync.learn import Seen, load, look, meanings
from seeker_sync.script import from_text
from seeker_sync.shorthand import Lexicon

SCRIPT = """Zebra Q climbs mountains
Giraffe Q swims rivers
Elephant Q paints castles
Penguin Q builds bridges
Unrelated ZQ ending
"""
SAID = """the zebra captain climbs mountains and the giraffe captain swims rivers and the elephant captain
paints castles and then the penguin captain builds bridges"""


def taught(said=SAID):
    script = from_text(SCRIPT, "x")
    follower, heard = Follower(script), said.split()
    for word in heard:
        follower.hear(word)
    return look(script, follower, heard)


def test_a_word_that_is_always_said_there_is_what_it_means():
    learned = meanings([taught()])
    assert set(learned.means["q"]) == {"captain"}
    assert not Lexicon(["q"]).hear("captain") and Lexicon(["q"], learned).hear("captain")[0][1] > 100


def test_once_is_chance():
    assert "q" not in meanings([taught("the zebra captain climbs mountains")]).means


def test_how_often_a_speaker_says_a_word_counts():
    learned = meanings([Seen(said={"mountains": 500, "the": 500})])
    assert Lexicon(["mountains"], learned).hear("mountains")[0][1] < Lexicon(["mountains"]).hear("mountains")[0][1]


def test_it_is_kept_in_files(tmp_path):
    taught().save(tmp_path / "library" / "one.json")
    assert load(tmp_path / "library") == meanings([taught()])
    assert not load(tmp_path / "nothing").means


def test_an_everyday_word_has_to_be_there_nearly_every_time():
    def seen(times, word):
        return Seen(times={"q": 10}, among={"q": 20}, said={"other": 1000}, words={"q": Counter({word: times})})

    assert "q" in meanings([seen(5, "captain")]).means and "q" not in meanings([seen(5, "so")]).means
    assert "q" in meanings([seen(9, "so")]).means


def test_a_file_that_counted_a_lone_dash_does_no_harm():
    learned = meanings([Seen(said=Counter({"": 5, "bread": 5}))])
    assert Lexicon(["brd"], learned).hear("bread")
