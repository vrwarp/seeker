from seeker_sync import script
from seeker_sync.follower import Follower
from seeker_sync.glossary import means, with_guide
from seeker_sync.shorthand import Learned

GUIDE = [
    {"short": "OT", "means": ["Old Testament"]},
    {"short": "KoG", "means": ["the kingdom of God", "kingdom"]},
    {"short": "2", "means": ["to", "two"]},
    {"short": "a/b", "means": ["left", "out"]},
    {"short": "x"},
]


def test_small_words_count_only_when_they_are_all_of_it():
    found = means(GUIDE)
    assert found["ot"] == {"old": 1.0, "testament": 1.0} or found["ot"] == {"testament": 1.0}
    assert found["kog"]["kingdom"] == 1.0 and "the" not in found["kog"] and "of" not in found["kog"]
    assert found["2"] == {"to": 1.0, "two": 0.5}
    assert "x" not in found and "a" not in found


def test_what_was_learned_stays_beside_the_guide():
    known = with_guide(Learned(means={"ot": {"testament": 0.4, "outside": 0.3}}), GUIDE)
    assert known.means["ot"]["testament"] == 1.0 and known.means["ot"]["outside"] == 0.3


def test_the_follower_can_be_told_in_the_middle():
    text = "People read the OT slowly\n\n" + "They KoG then QX again and QX more"
    follower = Follower(script.from_text(text, "t"))
    for word in "people read the".split():
        follower.hear(word)
    before = follower.word
    follower.knows(with_guide(None, GUIDE))
    assert follower.word == before
    follower.hear("testament")
    assert follower.word == 3
