import json

import numpy as np
import pytest
from singer import GRACE, sing, windows
from test_serve import Heard, second, whole
from test_service import TALK, Day

from seeker_ears.afterwards import Keeper, settle
from seeker_ears.chords import Chords
from seeker_ears.look_back import Numbers, _day_of, differences, earlier_days, expected, sections_of
from seeker_ears.serve import Server
from seeker_ears.session import Song

DECK = {**GRACE, 4: "", 5: GRACE[1]}
"""With an empty slide, and one that is there twice."""
SHEET = [0, 1, 2, 3, 2, 3]


def recorded(folder, day, sung, order=SHEET, shown=(), planned=True):
    keeper = Keeper(folder, GRACE, order, Chords(), {"title": "Grace", "sections": []} if planned else None)
    for slide, at in shown:
        keeper.shown(slide, at)
    for t, rows in windows(sing([*sung, ("", 40_000)])[0]):
        keeper.hear(t, rows)
    return settle(keeper.save(f"{day}-100000-grace"))


def test_tells_the_sheet_the_pauses_and_what_was_on_the_screen(tmp_path):
    sung = [(GRACE[0], 4000), (GRACE[1], 1000), (GRACE[2], 9000), (GRACE[1], 1000)]
    began = sing(sung)[1]
    shown = [(0, 0), (1, began[1] - 900), (3, began[2] - 900), (None, began[3] - 500), (1, began[3] + 2000)]
    recorded(tmp_path, "20250105", sung, shown=shown)
    past = earlier_days(Song(DECK, [0, 1, 2, 3]), tmp_path, "20250112")
    assert past == {
        "slides": list(GRACE.values()),
        "sheet": [1, 2, 3, 4],
        "days": [
            {"sheet": [1, 2, 3, 4, 3, 4], "sung": [[1, None, None], [2, 9, None], [3, None, 4], [2, None, 0]]},
        ],
    }


def test_four_days_the_newest_first_and_never_today_or_another_song(tmp_path):
    sung = [(text, 3000) for text in GRACE.values()]
    for day in ("20250105", "20250112", "20250119", "20250126", "20250202", "20250209"):
        recorded(tmp_path, day, sung if day != "20250126" else sung[:3])
    recorded(tmp_path, "00000000", sung, planned=False)
    song = Song(GRACE, SHEET)
    days = earlier_days(song, tmp_path, "20250209")["days"]
    assert [len(day["sung"]) for day in days] == [4, 3, 4, 4]
    assert len(earlier_days(song, tmp_path, "20250112")["days"]) == 2
    assert earlier_days(song, tmp_path, "20250105")["days"][0]["sheet"] is None  # learned from a video
    other = Song({0: "Praise God from whom all blessings flow praise him all creatures here below"}, [0])
    assert earlier_days(other, tmp_path, "20250209") is None
    assert earlier_days(song, tmp_path / "nowhere") is None


def test_songs_learned_from_videos_count_by_the_day_in_their_names(tmp_path):
    path = recorded(tmp_path, "20250105", [(text, 3000) for text in GRACE.values()])
    names = ("0000-2025-01-12-02-grace", "00000000-20250119-02-grace", "0000-2025-01-26-02-grace", "00000000-a-grace")
    for name in names:
        (tmp_path / f"{name}.npz").write_bytes(path.read_bytes())
    path.unlink()
    assert [_day_of(tmp_path / name) for name in names] == ["20250112", "20250119", "20250126", ""]
    song = Song(GRACE, SHEET)
    assert len(earlier_days(song, tmp_path, "20250126")["days"]) == 3
    assert len(earlier_days(song, tmp_path, "20250112")["days"]) == 1


def test_a_recording_of_an_older_seeker_and_half_a_file_do_no_harm(tmp_path):
    path = recorded(tmp_path, "20250105", [(text, 9000) for text in GRACE.values()])
    with np.load(path) as kept:
        old = {key: kept[key] for key in kept.files if key not in ("ends", "shown")}
    np.savez_compressed(path, **old)
    (tmp_path / "20250112-100000-grace.npz").write_bytes(path.read_bytes()[:300])
    np.savez_compressed(tmp_path / "20250111-100000-grace.npz", slides=json.dumps(["amazing grace"]))
    days = earlier_days(Song(GRACE, SHEET), tmp_path, "20250119")["days"]
    assert days == [{"sheet": [1, 2, 3, 4, 3, 4], "sung": [[n, None, None] for n in (1, 2, 3, 4)]}]


@pytest.mark.parametrize(
    ("order", "hints"),
    [
        ([1, 2, 3, 4, 3, 9], []),  # there is no slide 9
        ([0, 2, 3, 4, 3, 4], []),
        ([1, 2, 3, 4, 3, "4"], []),
        ([1, 2, 3, 4, 3, True], []),
        ([], []),
        (None, None),
        ([2, 3, 4, 3, 4], [{"sheet_says": 2}]),  # slide 1 is lost, and nobody said so
        ([1, 2, 1, 2, 1, 2], []),  # more than a third is different
    ],
)
def test_an_answer_that_is_not_to_be_used(order, hints):
    assert expected(Song(GRACE, SHEET), order, hints) is None


def test_an_answer_becomes_slides_of_the_deck():
    song = Song(DECK, SHEET, sections=[0, 2, 4])
    assert Numbers(song).of([0, 4, 5]) == [1, 2]
    order = expected(song, [1, 2, 3, 4, 2, 3, 4], [])
    assert order == [0, 1, 2, 3, 1, 2, 3]  # the one the sheet has, of the two alike
    assert sections_of(song, order) == [0, 2, 5]
    assert expected(song, [2, 3, 4, 3, 4], [{"sheet_says": 1}]) == [1, 2, 3, 2, 3]
    assert expected(song, [1, 2, 3, 4, 3, 4], []) == SHEET
    assert expected(Song(DECK, [0, 5, 2, 3]), [1, 2, 3, 3], [{"sheet_says": 4}]) is not None


def test_in_a_deck_laid_out_as_it_is_sung_only_what_is_different_changes_its_slide():
    deck = {0: GRACE[0], 1: GRACE[1], 2: GRACE[2], 3: GRACE[1], 4: GRACE[3], 5: GRACE[1]}
    song = Song(deck, [0, 1, 2, 3, 4, 5], sections=[0, 1, 2, 3, 4, 5])
    again = expected(song, [1, 2, 2, 3, 2, 4, 2], [])
    assert again in ([0, 1, 1, 2, 3, 4, 5], [0, 3, 1, 2, 3, 4, 5])
    assert len(sections_of(song, again)) == 7
    assert expected(song, [1, 2, 3, 2, 4], []) == [0, 1, 2, 3, 4]
    assert expected(song, [1, 3, 2, 4, 2], []) == [0, 2, 3, 4, 5]


def test_what_is_different_in_plain_words():
    assert differences([0, 1, 2], [0, 1, 0, 2]) == ["slide 1 again after slide 2"]
    assert differences([0, 1, 2, 3], [0, 3]) == ["no slides 2 and 3 after slide 1"]
    assert differences([0, 1, 2], [3, 1, 2]) == ["slide 4 at the beginning instead of slide 1"]


def test_the_expected_order_is_followed_from_the_start():
    order = [0, 2, 1, 3]
    day = Day([GRACE], before=1)
    assert day.service.expect(0, order, [])
    day.sung(0, order)
    sheet = Day([GRACE], before=1)
    sheet.sung(0, order)
    when = {slide: at for at, _, slide in day.shows}
    assert [slide for _, _, slide in day.shows][:4] == order
    assert when[2] < {slide: at for at, _, slide in sheet.shows}[2]  # who expects it need not hear it first


def test_an_order_that_comes_while_the_song_is_sung_is_too_late():
    day = Day([GRACE], before=1)
    day.quiet(3)
    assert day.up == (0, 0)
    assert day.service.expect(0, [0, 2, 1, 3], [])  # its first slide waits, and nobody sings yet
    day.sung(0, [0, 2])
    order = day.service.songs[0].song.order
    assert not day.service.expect(0, [0, 1, 2, 3], [])
    assert not day.service.expect(7, [0, 1], [])
    assert day.service.songs[0].song.order == order == [0, 2, 1, 3]


def test_a_slide_that_a_person_put_up_stays_when_the_order_comes():
    day = Day([GRACE], before=1)
    day.service.moved(0, 0)
    assert day.service.expect(0, [0, 2, 1, 3], [])
    day.say(TALK)
    assert day.up is None  # nothing was changed on the screen
    day.sung(0, [0, 2, 1, 3])
    assert [slide for _, _, slide in day.shows][:3] == [2, 1, 3]


def begin(folder, **more):
    sent = []
    nothing = sing([("", 4000)])[0]
    server = Server(lambda sound: nothing, sent.append, folder, words=Heard())
    order = whole()
    for song in order["songs"]:
        song.update(more)
    server.order(order)
    return server, sent


def test_seeker_is_told_and_says_what_to_expect(tmp_path):
    recorded(tmp_path, "20250105", [(text, 3000) for text in GRACE.values()])
    server, sent = begin(tmp_path, lookBack=True)
    past = [message for message in sent if message["type"] == "past"]
    assert [message["song"] for message in past] == [0, 1]
    assert past[0]["sheet"] == [1, 2, 3, 4]
    server.order({"type": "expect", "song": 0, "order": [1, 2, 3, 2, 4], "hints": []})
    assert sent[-1] == {
        **{"type": "expects", "song": 0, "became": "used"},
        "what": ["slide 2 again after slide 3"],
    }
    assert server._service.songs[0].song.order == [0, 1, 2, 1, 3]
    second(server, 0)
    assert server._keeper._order == [0, 1, 2, 3]  # what is written down for the check is the sheet
    server.order({"type": "expect", "song": 1, "order": [9], "hints": []})
    assert (sent[-1]["became"], server._service.songs[1].song.order) == ("unfit", [0, 1, 2, 3])
    server.order({"type": "expect", "song": 1, "order": [1, 2, 3, 4], "hints": []})
    assert (sent[-1]["became"], sent[-1]["what"]) == ("same", [])


def test_nobody_is_asked_unless_seeker_wants_it_or_when_nobody_planned_the_song(tmp_path):
    recorded(tmp_path, "20250105", [(text, 3000) for text in GRACE.values()])
    assert "past" not in [message["type"] for message in begin(tmp_path)[1]]
    assert "past" not in [message["type"] for message in begin(tmp_path, lookBack=True, planned=False)[1]]
    assert "past" not in [message["type"] for message in begin(tmp_path / "new", lookBack=True)[1]]


def test_what_was_on_the_screen_is_written_down(tmp_path):
    server, _ = begin(tmp_path)
    for at in range(3):
        second(server, at)
    server.order({"type": "moved", "song": 0, "slide": 2})
    server.order({"type": "moved", "song": 1, "slide": 1})  # another one is open now
    second(server, 3)
    assert server._keeper._shown == [(1, 0)]
    server.order({"type": "screen", "song": 1, "slide": 0})
    assert [slide for slide, _ in server._keeper._shown] == [1, 0]
