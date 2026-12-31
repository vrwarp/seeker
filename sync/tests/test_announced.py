from pathlib import Path

from seeker_sync.announced import Announced
from seeker_sync.conventions import load
from seeker_sync.follower import Follower
from seeker_sync.script import from_text
from seeker_sync.shorthand import Lexicon, together

SPEAKER = load(Path(__file__).parent.parent / "examples" / "speaker.yaml")
SCRIPT = """[[Hello]] friends of trains
[[[2 Tim 1:1-2]]] locomotive steam engines puffing
[[[8]]] carpenters hammer wooden tables
[[[2 Tim 4:9-10]]] gardeners plant yellow tulips"""


def follow(said, script=SCRIPT, speaker=SPEAKER):
    script = from_text(script, "x", speaker)
    follower = Follower(script)
    for word in said.split():
        follower.hear(word)
    return sum(mark.first <= follower.word for mark in script.marks) - 1


def announced(said):
    ears = Announced(from_text(SCRIPT, "x", SPEAKER).marks)
    return [mark.reading for word in said.split() if (mark := ears.hear(word, 0))]


def test_a_verse_that_is_announced_is_the_place():
    assert follow("hello friends of trains now look at verse") == 0
    assert follow("hello friends of trains let us read second timothy chapter one") == 1
    assert follow("hello friends of trains locomotive steam engines puffing now look at verse eight") == 2


def test_another_passage_that_is_mentioned_is_not():
    assert announced("as we see in revelation chapter one") == []
    assert announced("as it says in john chapter three verse eight") == []
    assert announced("as it says in chapter one verse eight") == ["2 Tim 1:8"]


def test_only_the_first_reading_of_a_chapter_goes_by_the_chapter():
    assert follow("hello friends of trains locomotive steam engines puffing in second timothy chapter one") == 1


def test_it_begins_at_the_first_mark_and_not_at_the_title():
    script = "# Quarterly zebra\n# Main Idea: purple giraffes\n[[Pray]] Kangaroos jump"
    assert follow("good", script) == -1
    assert follow("good to be with you all this morning", script) == 0


def test_what_is_said_for_a_word_of_the_script():
    lexicon = Lexicon(["main"], together(None, SPEAKER.said))
    assert lexicon.hear("idea")[0][1] > 100 and not Lexicon(["main"]).hear("idea")


def test_a_word_that_was_clipped_is_understood():
    whole = announced("let us look at verse eight")
    assert whole and announced("let us look at erse eight") == whole
    assert announced("let us look at verse eighteen") == []
