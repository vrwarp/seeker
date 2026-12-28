import json

import numpy as np
from singer import GRACE, sing, windows

from seeker_ears.afterwards import Keeper, settle
from seeker_ears.check import Sung, changes, differences, report
from seeker_ears.chords import Chords
from seeker_ears.earlier import find
from seeker_ears.letters import clean
from seeker_ears.serve import Server

WORDS = [clean(text) for text in GRACE.values()]
PLAN = [("Verse 1", (0, 1)), ("Verse 2", (2, 3))]


def sung(heard, plan=PLAN, day="20261108", words=WORDS):
    order, sections = [], []
    for name, slides in plan:
        sections.append((len(order), name))
        order += slides
    return Sung(day, "Amazing Grace", words, order, sections, list(heard))


def kinds(song):
    return [(c.kind, c.section, c.planned, c.sung) for c in changes(song)]


def test_a_song_sung_as_planned_has_no_differences():
    assert changes(sung([0, 1, 2, 3])) == []


def test_a_section_sung_more_or_fewer_times():
    thrice = [PLAN[0], *[PLAN[1]] * 3]
    assert kinds(sung([0, 1, 2, 3], thrice)) == [("count", "Verse 2", 3, 1)]
    assert kinds(sung([0, 1, 0, 1, 2, 3])) == [("count", "Verse 1", 1, 2)]
    assert kinds(sung([2, 3])) == [("count", "Verse 1", 1, 0)]


def test_slides_in_another_order_every_time_are_one_difference():
    (change,) = changes(sung([0, 1, 3, 2, 3, 2], [PLAN[0], PLAN[1], PLAN[1]]))
    assert (change.kind, change.section, change.slides) == ("order", "Verse 2", (WORDS[3], WORDS[2]))


def test_a_slide_left_out_of_one_time_through():
    (change,) = changes(sung([0, 1, 2, 2, 3], [PLAN[0], PLAN[1], PLAN[1]]))
    assert (change.kind, change.slides, change.sung, change.planned) == ("without", (WORDS[3],), 1, 2)


def test_a_section_sung_again_at_the_end():
    (change,) = changes(sung([0, 1, 2, 3, 0, 1]))
    assert (change.kind, change.section, change.whole, change.after) == ("added", "Verse 1", True, WORDS[3])


def test_what_is_easily_misheard_is_not_a_difference():
    assert changes(sung([0, 3, 2, 3])) == []  # one slide in the place of another
    assert changes(sung([0, 1, 2, 3, 3])) == []  # the last slide again
    twins = [*WORDS, WORDS[1] + " oh"]
    assert changes(sung([0, 4, 2, 3], words=twins)) == []


def test_a_deck_without_sections_is_compared_slide_by_slide():
    song = sung([0, 1, 2, 3, 0, 1])
    song.sections = []
    (change,) = changes(song)
    assert (change.kind, change.section, change.slides) == ("added", "", (WORDS[0], WORDS[1]))


def test_another_song_altogether_is_not_explained():
    words = [f"{letter * 9} {letter * 7}" for letter in "abcdefghijklmnopqrst"]
    plan = [(f"Part {i}", (i,)) for i in range(20)]
    assert changes(sung(list(range(20))[::-1], plan, words=words)) is None


def test_a_change_is_suggested_when_it_was_so_on_two_days_and_mostly():
    again = [0, 1, 0, 1, 2, 3]
    days = [sung(again, day="20261108"), sung(again, day="20261025"), sung([0, 1, 2, 3], day="20261018")]
    (once,) = differences(days[:1])
    assert not once.suggested
    (twice,) = differences(days)
    assert twice.suggested and twice.days == ["20261108", "20261025"]
    days += [sung([0, 1, 2, 3], day="20261011")]
    assert not differences(days)[0].suggested  # half of the days is not mostly
    assert differences(days[2:]) == []  # sung as planned the last time: what was before does not matter


def keep(folder, name, parts, plan):
    texts = {**GRACE, 9: ""}
    keeper = Keeper(folder, texts, [0, 1, 9, 2, 3, 2, 3], Chords(), plan)
    for t, rows in dict(windows(sing([*[(GRACE[k], 4000) for k in parts], ("", 40_000)])[0])).items():
        keeper.hear(t, rows)
    return settle(keeper.save(name))


def test_from_what_was_heard_to_what_is_said(tmp_path):
    plan = {"title": "Amazing Grace", "sections": [(0, "Verse 1"), (3, "Verse 2"), (5, "Verse 2")]}
    path = keep(tmp_path, "20261025-120000-grace", [0, 1, 2, 3], plan)
    kept = json.loads(str(np.load(path)["plan"]))
    assert kept["order"] == [0, 1, 2, 3, 2, 3]  # the slide without words is out, and the sections moved up
    assert kept["sections"] == [[0, "Verse 1"], [2, "Verse 2"], [4, "Verse 2"]]
    first = report(tmp_path)
    assert first[:3] == [
        "Amazing Grace (Oct 25, 2026)",
        "  - Verse 2: sung once where the plan has it twice.",
        "    Seen once. No change suggested.",
    ]
    before = path.read_bytes()
    keep(tmp_path, "20261108-120000-grace", [0, 1, 2, 3], plan)
    assert report(tmp_path)[2] == "    The same on Oct 25, 2026 and Nov 8, 2026. Suggested: plan it once."
    assert path.read_bytes() == before


def test_a_recording_without_a_plan_is_still_followed_and_not_compared(tmp_path):
    keep(tmp_path, "00000000-service-grace", [0, 1, 2, 3], None)
    assert len(find(tmp_path, list(GRACE.values()))) == 1
    assert report(tmp_path)[0].startswith("Nothing to compare yet")
    assert report(tmp_path / "nowhere")[0].startswith("Nothing to compare yet")


def test_the_plan_reaches_the_recording(tmp_path):
    heard = iter(dict(windows(sing([*[(text, 4000) for text in GRACE.values()], ("", 32_000)])[0])).values())
    saved = []
    server = Server(lambda sound: next(heard), lambda message: None, tmp_path, lambda path: saved.append(settle(path)))
    slides = {str(k): text for k, text in GRACE.items()}
    named = {"title": "Amazing Grace", "sections": [0, 2], "names": ["Verse 1", "Verse 2"]}
    server.order({"type": "start", "song": 1, "slides": slides, "order": [0, 1, 2, 3], "shown": 0, **named})
    for i in range(65):
        server.sound(1000 * i, np.zeros(16_000, np.float32))
        server.step()
    server.order({"type": "stop"})
    assert report(tmp_path) == ["Sung as planned: 1 song."]
    assert json.loads(str(np.load(saved[0])["plan"]))["sections"] == [[0, "Verse 1"], [2, "Verse 2"]]
