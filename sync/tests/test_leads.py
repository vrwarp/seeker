from pathlib import Path

import numpy as np

from seeker_sync.conventions import load
from seeker_sync.follower import EASIER, EASIER_FOR, FRESH, MID_SENTENCE, Follower
from seeker_sync.leads import LAST, Lately, count, tell
from seeker_sync.learn import Seen, look, meanings
from seeker_sync.script import from_text
from seeker_sync.shorthand import Learned

SCRIPT = """Zebra climbs mountains under orange clouds
[[Giraffe swims rivers]]
Elephant paints castles
"""


def lately(said):
    words = Lately()
    for word in said.split():
        words.hear(word)
    return words


def test_words_count_alone_and_in_pairs_and_from_where_the_sentence_began():
    assert lately("It ended. So let's look").signs() == {
        "^",
        "so",
        "let's",
        "look",
        "^ so",
        "so let's",
        "let's look",
        "#2",
    }


def test_what_is_said_where_marks_pass_speaks_for_a_new_slide():
    aside = "and he bought bread and went home with his brother and they ate it there together at last. "
    heard = ((aside + "Now let's look closer. ") * 6).split()
    passed = [i + 3 for i, word in enumerate(heard) if word == "Now"]
    leads = tell(*count(heard, passed))
    assert leads["let's look"] > 1 > 0 > leads["bread"]
    assert not tell(*count(heard, []))


def test_it_is_learned_from_a_talk_and_kept(tmp_path):
    script = from_text(SCRIPT, "x")
    follower = Follower(script)
    heard = "the zebra climbs mountains under orange clouds. Now the giraffe swims rivers".split()
    for word in heard:
        follower.hear(word)
    seen = look(script, follower, heard)
    assert seen.there["^ now"] > seen.elsewhere["^ now"]
    seen.save(tmp_path / "one.json")
    assert Seen.load(tmp_path / "one.json") == seen
    assert meanings([seen] * 3).leads["now"] > 0


def test_a_file_from_before_teaches_nothing_about_it(tmp_path):
    (tmp_path / "old.json").write_text('{"times": {}, "among": {}, "said": {"so": 3}, "words": {}}')
    assert not meanings([Seen.load(tmp_path / "old.json")]).leads


def test_what_leads_into_a_point_makes_it_easier_to_reach():
    follower = Follower(from_text(SCRIPT, "x"), learned=Learned(leads={"so look": 9.0}))
    first = int(np.searchsorted(follower._words, follower._marks[0].first)) + 1

    def way():
        return follower._passing("giraffe", np.array([first]), np.array([[first - 1]])).item()

    for word in "the zebra climbs mountains under orange clouds. So".split():
        follower.hear(word)
    assert way() == 1
    follower.hear("look")
    assert way() == EASIER and follower.word < follower._marks[0].first
    for _ in range(LAST + EASIER_FOR):
        follower.hear("well")
    assert way() == MID_SENTENCE


def test_what_leads_into_verses_brings_them_up():
    speaker = load(Path(__file__).parent.parent / "examples" / "speaker.yaml")
    script = from_text(SCRIPT + "[[[15:3-7]]]\nPenguin builds bridges\n", "x", speaker)
    verses = script.marks[1]

    def after(verses):
        follower = Follower(script, learned=Learned(verses=verses))
        for word in "the zebra climbs mountains under orange clouds. The giraffe swims rivers. So look".split():
            follower.hear(word)
        return follower.word

    assert verses.reading and after({}) < verses.first == after({"so look": 9.0})


def test_marks_are_seldom_passed_in_mid_sentence():
    script = from_text(SCRIPT, "x")
    follower = Follower(script)
    follower.hear("So")
    first = int(np.searchsorted(follower._words, script.marks[0].first)) + 1

    def way():
        return list(follower._passing("giraffe", np.array([first - 1, first]), np.array([[first - 2]] * 2))[:, 0])

    assert way() == [1, 1]
    for _ in range(FRESH + 1):
        follower.hear("well")
    assert way() == [1, MID_SENTENCE]
