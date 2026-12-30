import json

import numpy as np
from singer import GRACE, sing, windows

from seeker_ears.afterwards import Keeper, settle
from seeker_ears.chords import RATE, Chords
from seeker_ears.earlier import Earlier, find
from seeker_ears.serve import Server
from seeker_ears.session import Session, Song

TEXTS = list(GRACE.values())
PARTS = [(GRACE[0], 3000), (GRACE[1], 1500), (GRACE[2], 6000), (GRACE[3], 1500), (GRACE[0], 5000), (GRACE[1], 1500)]
SUNG = [0, 1, 2, 3, 0, 1]
"""Before the third part is a wait that nothing sung so far today explains."""


def band(seconds: int, up: int = 0, seed: int = 3) -> np.ndarray:
    """A chord a second that hardly ever comes back, `up` half steps higher."""
    pick = np.random.default_rng(seed)
    noise = np.random.default_rng(seed + 100 + up)
    time = np.arange(RATE) / RATE
    out = []
    for _ in range(seconds):
        notes = 48 + pick.choice(24, 3, replace=False) + up
        out.append(sum(np.sin(2 * np.pi * 440 * 2 ** ((n - 69) / 12) * time) for n in notes) / 6)
    return (np.concatenate(out) + noise.normal(0, 0.01, seconds * RATE)).astype(np.float32)


def song(parts=PARTS):
    scores, began = sing([*parts, ("", 16_000)])
    return dict(windows(scores)), began[: len(parts)]


def listen(session, heard, sound, keeper=None):
    shown = []
    for t, rows in heard.items():
        step = session.hear(t, rows, sound[(t - 1000) * 16 : t * 16])
        if keeper:
            keeper.hear(t, rows)
        shown += [d for d in step.due if d.slide is not None] if step else []
    return shown


def kept(folder, **band_is):
    heard, began = song()
    session = Session(Song(GRACE, SUNG), 0)
    keeper = Keeper(folder, GRACE, SUNG, session.chords)
    listen(session, heard, band(75, **band_is), keeper)
    return settle(keeper.save()), began


def test_what_was_heard_becomes_when_each_slide_began(tmp_path):
    path, began = kept(tmp_path)
    starts = json.loads(str(np.load(path)["starts"]))
    assert [text for text, _ in starts] == [part[0].lower() for part in PARTS]
    assert np.abs(np.array([at for _, at in starts]) - began).max() <= 40
    assert [p.name for p in tmp_path.iterdir()] == [path.name]  # and nothing of what was heard is left


def test_the_order_is_found_when_the_plan_was_wrong(tmp_path):
    heard, _ = song()
    session = Session(Song(GRACE, [3, 2, 1, 0]), 0)
    keeper = Keeper(tmp_path, GRACE, [3, 2, 1, 0], session.chords)
    listen(session, heard, band(75), keeper)
    starts = json.loads(str(np.load(settle(keeper.save()))["starts"]))
    assert [text for text, _ in starts] == [part[0].lower() for part in PARTS]


def test_a_slide_not_sung_yet_today_comes_in_time_in_another_key(tmp_path):
    kept(tmp_path)
    heard, began = song()

    def third(earlier):
        shown = listen(Session(Song(GRACE, SUNG, earlier=earlier), 0), heard, band(75, up=3))
        return next(d for d in shown if d.slide == 2)

    without, with_it = third([]), third(find(tmp_path, TEXTS))
    assert not 100 <= began[2] - without.at <= 1100  # nothing today tells how long the wait is
    assert with_it.why == "earlier"
    assert 100 < began[2] - with_it.at < 1100


def test_a_song_found_late_is_compared_with_what_was_played_before(tmp_path):
    kept(tmp_path)
    heard, began = song()
    sound = band(75, up=3)
    start = 11_000  # the second slide is being sung: only now is the song found
    late = {t - start: rows for t, rows in heard.items() if t > start}

    def third(before):
        session = Session(Song(GRACE, SUNG, earlier=find(tmp_path, TEXTS)), 1, before)
        return next(d for d in listen(session, late, sound[start * 16 :]) if d.slide == 2)

    with_it = third(sound[: start * 16])
    assert with_it.why == "earlier"
    assert 100 < began[2] - start - with_it.at < 1100
    assert third(None).why != "earlier"


def garbled(text):
    return "".join(chr((ord(c) - 97 + 7) % 26 + 97) if c.isalpha() else c for c in text.lower())


def test_it_goes_on_with_the_band_when_they_sing_and_the_letters_are_of_no_use(tmp_path):
    kept(tmp_path)
    heard, began = song()
    silence = sing([("", 80_000)])[0]
    clear = sing([*((garbled(text), rest) for text, rest in PARTS), ("", 16_000)])[0]
    unsure = np.where(clear > -1, -0.5, clear)

    def shown(sung, sound, instead):
        deaf = {t: heard[t] if t <= 16_000 else rows for t, rows in windows(instead) if t in heard}
        session = Session(Song(GRACE, SUNG, earlier=find(tmp_path, TEXTS)), 0)
        out = []
        for t, rows in deaf.items():
            session.last_word = t - 2000 if sung else None
            step = session.hear(t, rows, sound[(t - 1000) * 16 : t * 16])
            out += [due for due in step.due if due.slide is not None] if step else []
        return out

    for instead in silence, unsure:
        alone = [due for due in shown(True, band(75, up=3), instead) if due.why == "unheard"]
        assert [due.slide for due in alone] == SUNG[3:]
        assert all(100 < at - due.at < 1300 for at, due in zip(began[3:], alone))
        # Nobody sings, as far as is known: a rest. Another band: nothing to go by.
        assert all(due.why != "unheard" for due in shown(False, band(75, up=3), instead))
        assert all(due.why != "unheard" for due in shown(True, band(75, seed=8), instead))
    # Clear words that are not the song's are talk, unless the band goes on in the song as it did then.
    assert [due.slide for due in shown(True, band(75, up=3), clear)] == SUNG[1:]
    assert [due.slide for due in shown(True, band(75, seed=8), clear) if due.at > began[4] - 2000] == []


def test_another_band_playing_something_else_is_not_believed(tmp_path):
    kept(tmp_path, seed=8)
    heard, _ = song()
    shown = listen(Session(Song(GRACE, SUNG, earlier=find(tmp_path, TEXTS)), 0), heard, band(75))
    assert shown and all(d.why != "earlier" for d in shown)


def test_two_other_bands_that_agree_tell_how_long_a_slide_takes(tmp_path):
    for seed in (8, 9):
        kept(tmp_path / str(seed), seed=seed)
    heard, began = song()

    def third(*seeds):
        earlier = [recording for seed in seeds for recording in find(tmp_path / str(seed), TEXTS)]
        shown = listen(Session(Song(GRACE, SUNG, earlier=earlier), 0), heard, band(75))
        return next(d for d in shown if d.slide == 2)

    assert 100 < began[2] - third(8, 9).at < 1100
    assert third(8).why != "earlier"  # one alone may have waited for its own reasons


def test_how_long_a_slide_takes_is_not_said_when_recordings_differ(tmp_path):
    kept(tmp_path)
    (one,) = find(tmp_path, TEXTS)
    (other,) = find(tmp_path, TEXTS)
    both = Earlier([one, other], dict(enumerate(text.lower() for text in TEXTS)))
    assert both.length(1, 2) is not None
    assert both.length(3, 1) is None  # never sung in this order
    other.starts = [(text, at * 1.2) for text, at in other.starts]
    assert both.length(1, 2) is None


def test_only_the_same_song_is_found_and_half_a_file_is_passed_over(tmp_path):
    kept(tmp_path)
    (tmp_path / "20990101-broken.npz").write_bytes(b"PK")
    assert len(find(tmp_path, TEXTS)) == 1
    assert len(find(tmp_path, [TEXTS[0], TEXTS[1] + " and more"])) == 1
    assert find(tmp_path, ["Holy holy holy lord god almighty", "Early in the morning our song shall rise"]) == []
    assert find(tmp_path / "nowhere", TEXTS) == []


def test_a_song_only_opened_is_not_kept(tmp_path):
    silence = dict(windows(sing([("", 70_000)])[0]))
    keeper = Keeper(tmp_path, GRACE, SUNG, Chords())
    for t, rows in silence.items():
        keeper.hear(t, rows)
    assert settle(keeper.save()) is None
    assert list(tmp_path.iterdir()) == []
    keeper = Keeper(tmp_path, GRACE, SUNG, Chords())
    keeper.hear(1000, silence[1000])
    assert keeper.save() is None


def test_chords_keep_their_place_over_a_hole_and_in_any_pieces():
    sound = band(6)
    whole, pieces = Chords(), Chords()
    whole.hear(6000, sound)
    for i in range(0, len(sound), 1234):
        piece = sound[i : i + 1234]
        pieces.hear((i + len(piece)) / 16, piece)
    assert np.allclose(whole.rows, pieces.rows, atol=1e-5)
    late = Chords()
    late.hear(6000, sound[4 * RATE :])  # the first four seconds never came
    assert len(late.rows) == len(whole.rows)
    assert np.allclose(late.rows[-20:], whole.rows[-20:], atol=1e-5)


def test_the_server_keeps_a_song_and_follows_it_the_next_time(tmp_path):
    heard, _ = song()
    sound = band(75)
    sent = []
    now = iter([*heard.values(), *heard.values()])
    server = Server(lambda window: next(now), sent.append, tmp_path / "songs", settle)
    order = {"type": "start", "song": 1, "slides": {str(k): v for k, v in GRACE.items()}, "order": SUNG, "shown": 0}
    for begin in (0, 1_000_000):
        server.order(order)
        for i in range(len(heard)):
            server.sound(begin + 1000 * i, sound[i * RATE : (i + 1) * RATE])
            server.step()
        server.order({"type": "stop"})
    assert [m["earlier"] for m in sent if m["type"] == "started"] == [0, 1]
    assert not [m for m in sent if m["type"] == "error"]
    assert any(d["why"] == "earlier" for m in sent if m["type"] == "step" for d in m["due"])
    assert list((tmp_path / "songs").glob("*.npz"))


def test_the_server_goes_by_the_last_time_only_when_nobody_planned_the_order(tmp_path):
    kept(tmp_path)
    server = Server(lambda window: None, lambda message: None, tmp_path, settle)
    order = {"type": "start", "song": 1, "slides": {str(k): v for k, v in GRACE.items()}, "order": sorted(GRACE)}
    for planned, way in ((True, sorted(GRACE)), (False, SUNG)):
        server.order({**order, "planned": planned})
        assert server._session.follower.chain[: len(way)] == way
    server.order(dict(order))
    assert server._session.follower.planned == len(GRACE)  # an older Seeker does not say


def test_the_server_says_what_is_probably_wrong_in_an_order_and_keeps_to_it(tmp_path, monkeypatch):
    kept(tmp_path)
    monkeypatch.setattr("seeker_ears.slips.LEAST_TIMES", 1)
    sent = []
    server = Server(lambda window: None, sent.append, tmp_path, settle)
    slides = {str(k): v for k, v in GRACE.items()}
    turned = [SUNG[1], SUNG[0], *SUNG[2:]]
    server.order({"type": "start", "song": 1, "title": "Grace", "slides": slides, "order": turned, "planned": True})
    found = [m for m in sent if m["type"] == "slips"]
    assert [m["title"] for m in found] == ["Grace"] and found[0]["what"]
    assert server._session.follower.chain[:2] == turned[:2]


def test_a_recording_that_was_wrong_twice_is_not_believed_until_it_is_right_again(tmp_path):
    kept(tmp_path)
    (recording,) = find(tmp_path, TEXTS)
    sound = band(75)
    _, began = song()
    words = [text.lower() for text in TEXTS]

    def ask():
        """In the second slide, twice, a second apart: when does the third begin?"""
        answers = []
        for second in (17, 18):
            chords = Chords()
            chords.hear(1000 * second, sound[: second * RATE])
            answers.append(recording.when(1000 * second, chords.rows, "second", words[1], words[2]))
        return answers[-1]

    assert abs(ask()[0] - began[2]) < 300
    recording.judge(began[2] + 5000)
    ask()
    recording.judge(began[2] + 5000)
    assert ask() is None
    recording.judge(began[2])
    assert ask() is not None
