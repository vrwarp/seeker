from pathlib import Path

import pytest

from seeker_sync.script import from_text, highlights, read
from seeker_sync.shorthand import Lexicon, atoms, pieces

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


def test_a_number_is_the_same_in_digits_and_in_words():
    assert pieces("Verse 15.") == ["Verse", "fifteen."]
    assert pieces("9:23-25") == ["nine", "twenty", "three", "twenty", "five"]
    assert pieces("In 1994, a 6.7") == ["In", "nineteen", "ninety", "four,", "a", "six", "seven"]
    assert pieces("well-known - 17th 0123456") == ["well", "known", "17th", "0123456"]


def pdf(content: bytes) -> bytes:
    """One page in Helvetica, with what is drawn on it."""
    parts = [
        b"<</Type/Catalog/Pages 2 0 R>>",
        b"<</Type/Pages/Kids[3 0 R]/Count 1>>",
        b"<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Contents 4 0 R/Resources<</Font<</F 5 0 R>>>>>>",
        b"<</Length %d>>stream\n%s\nendstream" % (len(content), content),
        b"<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
    ]
    made, at = b"%PDF-1.4\n", []
    for n, part in enumerate(parts, 1):
        at.append(len(made))
        made += b"%d 0 obj%s endobj\n" % (n, part)
    table = b"".join(b"%010d 00000 n \n" % where for where in at)
    return made + b"xref\n0 6\n0000000000 65535 f \n%strailer<</Size 6/Root 1 0 R>>\nstartxref\n%d\n%%%%EOF" % (
        table,
        len(made),
    )


def test_highlights_of_a_pdf():
    drawn = b"0 1 0 rg 50 695 200 20 re f 1 1 0 rg 50 400 99 20 re f 0 g BT /F 12 Tf 52 700 Td (Lost dog) Tj ET"
    found = highlights(pdf(drawn))
    assert [(one["color"], one["words"]) for one in found] == [("green", ["Lost dog"])], "nothing is on the yellow"
