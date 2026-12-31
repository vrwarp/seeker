from pathlib import Path

import pytest

from seeker_sync.script import from_text, read
from seeker_sync.shorthand import Lexicon, atoms

EXAMPLE = Path(__file__).parent.parent / "examples" / "lost-sheep.txt"


def test_reads_cues_clocks_and_shape():
    script = read(EXAMPLE)
    assert len(script.cues) == 6
    assert script.words[script.cues[0]].text == "Lost"
    assert [w.text for w in script.words if w.clock] == ["10:05", "10:20"]
    assert {b.kind for b in script.blocks} == {"heading", "point", "sub"}


def test_a_clock_and_an_item_number_are_not_said():
    script = from_text("1. one [@10:05] more", "x")
    assert [atom for _, atom in script.atoms()] == ["one", "more"]


def test_nothing_to_read():
    with pytest.raises(ValueError, match="no words"):
        from_text("...", "x")
    with pytest.raises(ValueError, match="PDF"):
        read("notes.docx", b"")


def test_atoms():
    assert atoms("fan/follwr?") == ["fan", "follwr"]
    assert atoms("w/") == ["w"]
    assert atoms("[18-22]") == ["eighteen", "twenty", "two"]
    assert atoms("♥s & 2nd") == ["♥", "s", "and", "second"]


@pytest.mark.parametrize(
    ("short", "said"),
    [("evrythg", "everything"), ("Kgdm", "kingdom"), ("b4", "before"), ("2day", "today"), ("evry1", "everyone"),
     ("ppl", "people"), ("follwr", "follower"), ("w/", "with"), ("b/c", "because"), ("2geth", "together"),
     ("comf", "comfortable")],
)  # fmt: skip
def test_shorthand(short, said):
    assert Lexicon(atoms(short)).hear(said)


def test_what_the_letters_do_not_tell_is_not_guessed():
    assert not Lexicon(atoms("X")).hear("jesus")


def test_a_written_out_word_is_not_shorthand():
    assert not Lexicon(["late"]).hear("legislate")
    assert not Lexicon(["fan"]).hear("fiction")


def test_a_rare_word_tells_more_than_a_common_one():
    lexicon = Lexicon(["the", "shephrd"])
    assert lexicon.hear("shepherd")[0][1] > 100 * lexicon.hear("the")[0][1]
