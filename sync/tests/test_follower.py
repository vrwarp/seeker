from collections import deque
from pathlib import Path

import numpy as np

from seeker_sync.follower import FLOW, FREELY, Follower, _follows
from seeker_sync.script import from_text, read

HERE = Path(__file__).parent.parent / "examples"
SAID = " ".join((HERE / "lost-sheep.said.txt").read_text().split())


def follow(text, follower=None):
    follower = follower or Follower(read(HERE / "lost-sheep.txt"))
    for word in text.split():
        follower.hear(word)
    return follower


def paragraph(follower):
    script, at = read(HERE / "lost-sheep.txt"), follower.word
    for n, block in enumerate(script.blocks):
        if at < len(block.words):
            return n
        at -= len(block.words)


def upto(words):
    return SAID[: SAID.index(words) + len(words)]


def test_follows_shorthand_to_the_end():
    script = read(HERE / "lost-sheep.txt")
    follower = follow(SAID)
    assert follower.word >= script.cues[-1]
    said = {script.words[i].text for i in follower.place().said}
    assert {"dog", "flashlite,", "callg", "grumble:", "Shephrd", "grass."} <= said


def test_each_mark_is_reached_when_its_words_are_said():
    script = read(HERE / "lost-sheep.txt")
    for n, words in enumerate(["lost my dog", "Luke chapter fifteen", "a hundred sheep", "before you look for him"]):
        at = follow(upto(words)).word
        assert script.cues[n] <= at < script.cues[n + 1], words


def test_stays_during_a_story_that_is_not_in_the_script():
    follower = follow(upto("until he finds it"))
    before = follower.word
    follow(
        "Now my uncle once drove a truck through Nevada and the radio only played country songs for nine hours",
        follower,
    )
    assert abs(follower.word - before) < 12


def test_finds_the_place_after_a_section_was_left_out():
    follower = follow(upto("thought that I was crazy"))
    follow(SAID[SAID.index("Look at verse three") :], follower)
    assert follower.word >= read(HERE / "lost-sheep.txt").cues[-1]


def test_a_person_can_say_where_it_is():
    follower = Follower(read(HERE / "lost-sheep.txt"))
    follower.put(100)
    assert follower.word <= 100 and follower.word > 95
    follow("he puts it on his shoulders rejoicing", follower)
    assert follower.word > 100


def test_nothing_heard():
    place = Follower(read(HERE / "lost-sheep.txt")).place()
    assert (place.word, place.said) == (-1, [])


def test_a_jump_is_a_guess_before_it_is_the_place():
    follower = follow(upto("thought that I was crazy"))
    before, guesses = follower.word, []
    for word in SAID[SAID.index("He puts it on his") :].split():
        follower.hear(word)
        if follower.guess is not None and follower.word <= before + 5:
            guesses.append(follower.guess)
    assert guesses and guesses[-1] > before
    assert follower.word >= read(HERE / "lost-sheep.txt").cues[-1]


ASIDE = """my uncle once drove an old truck through nevada and the radio only played country music for nine hours so
when we finally stopped at a diner the waitress laughed and brought us pancakes with extra butter and a map of
california that somebody had drawn on a napkin during the summer of nineteen eighty two when gasoline was
cheap"""


def test_off_script_is_told_and_the_place_is_held():
    follower = follow(upto("until he finds it"))
    before = follower.word
    assert follower.off == 0
    follow(ASIDE, follower)
    assert follower.off > 30 and abs(follower.word - before) < 12
    follow("a sheep does not find its own way home it doesn't even know that it's lost", follower)
    assert follower.off == 0 and follower.word > before


def test_it_goes_far_only_when_it_is_sure():
    follower = follow(upto("until he finds it"))
    before, far = follower._shown, follower._size - 5
    for likely, there in ((0.3, before), (0.7, far)):
        follower._belief = np.full(follower._size, (1 - likely) / follower._size)
        follower._belief[far] += likely
        for _ in range(follower.habits.wait + 1):
            follower._settle()
        assert follower._shown == there


def test_a_word_that_fits_counts_less_while_somebody_talks_freely():
    follower = follow(upto("until he finds it"))
    for _ in range(FLOW):
        follower.hear("quux")
    assert _follows(follower._telling) == FREELY
    assert _follows(deque([1.0] * FLOW)) == 1 == _follows(deque())


def test_an_everyday_word_hardly_carries_the_place_over_a_mark():
    follower = Follower(from_text("Zebras climb by day\n\n[[Giraffes]] swim rivers saved by grace", "x"))

    def way(word, to):
        return follower._passing(word, np.array([to]), np.array([[2]])).item()

    assert way("by", 9) < 0.1 * way("saved", 9)
    assert way("by", 5) == way("saved", 5)  # the first word after the mark
    assert way("by", 3) == way("saved", 3) == 1  # no mark between them
