"""One video through everything but the models that hear. See service.py; `seeker-golden selftest` has the real ones."""

import json
import shutil

import pytest
import service
import yaml

from seeker_golden import cli, extract
from seeker_golden.extract import Options, ingest, read_wav
from seeker_golden.selftest import compare


@pytest.fixture(scope="module")
def video(tmp_path_factory):
    return service.film(tmp_path_factory.mktemp("video") / "Sunday 1.mp4")


@pytest.fixture(scope="module")
def tools():
    return service.Tools()


@pytest.fixture(autouse=True)
def short_lead_in(monkeypatch):
    # So that the clip does not begin where the video does, and times have to be moved.
    monkeypatch.setattr(extract, "LEAD_IN_MS", 2000)


@pytest.fixture(scope="module")
def extracted(video, tools, tmp_path_factory):
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(extract, "LEAD_IN_MS", 2000)
        return ingest(video, tmp_path_factory.mktemp("data"), Options("golden", gap_ms=6000), tools)


@pytest.fixture
def home(extracted, tmp_path):
    """A copy of the extracted service, to change."""
    return shutil.copytree(extracted, tmp_path / extracted.name)


def again(video, home, tools, **options):
    return ingest(video, home.parent, Options(**{"set_name": "golden", "gap_ms": 6000, **options}), tools)


def load(path):
    return json.loads(path.read_text(encoding="utf8"))


def only_song(home):
    [name] = load(home / "service.json")["songs"]
    return home / name


def test_finds_what_was_shown_and_sung(extracted):
    assert compare(extracted, service.truth()) == []


def test_leaves_the_talk_out_but_lists_it(extracted):
    entries = yaml.safe_load((extracted / "songs.yaml").read_text(encoding="utf8"))
    assert [e["song"] for e in entries] == [False, True]


def test_writes_the_folder_the_readme_describes(extracted):
    about = load(extracted / "service.json")
    assert (about["version"], about["id"], about["set"]) == (1, "sunday-1", "golden")
    assert about["source"]["file"] == "Sunday 1.mp4"
    assert about["source"]["durationMs"] == pytest.approx(33_000, abs=100)

    folder = only_song(extracted)
    song = load(folder / "song.json")
    assert song["id"] == folder.name
    assert song["clip"]["startMs"] == pytest.approx(12_500, abs=150)
    assert song["doubts"] == []
    for passage in song["sung"]:
        assert passage["startMs"] <= passage["lastWordMs"] <= passage["endMs"]
        assert ("heard" in passage) if passage["slide"] is None else passage["sure"]
    length = song["clip"]["endMs"] - song["clip"]["startMs"]
    for name in ("audio.wav", "vocals.wav"):
        assert len(read_wav(folder / name)) / 16 == pytest.approx(length, abs=50)


def test_a_second_run_keeps_corrections_and_does_no_work_twice(video, home, tools):
    listed = home / "songs.yaml"
    listed.write_text(listed.read_text(encoding="utf8").replace("Amazing grace how sweet the sound", "Grace, corrected"), encoding="utf8")
    old = only_song(home).name
    reads, separated = tools.text.count, tools.separated
    again(video, home, tools)
    assert tools.text.count == reads
    song = only_song(home)
    assert song.name != old and song.name.endswith("grace-corrected")
    assert load(song / "song.json")["title"] == "Grace, corrected"
    # The new name is a new folder, so its sound is taken out once; the third time it is there.
    assert tools.separated == separated + 1
    again(video, home, tools)
    assert tools.separated == separated + 1


def test_a_corrected_start_moves_the_clip(video, home, tools):
    listed = home / "songs.yaml"
    entries = yaml.safe_load(listed.read_text(encoding="utf8"))
    entries[1]["start"] = "0:00:18"
    listed.write_text(yaml.safe_dump(entries), encoding="utf8")
    again(video, home, tools)
    assert load(only_song(home) / "song.json")["clip"]["startMs"] == 16_000


def test_a_service_stays_in_one_set(video, home, tools):
    before = (home / "service.json").read_bytes()
    with pytest.raises(RuntimeError, match="stays in one set"):
        again(video, home, tools, set_name="tuning")
    assert (home / "service.json").read_bytes() == before


def test_another_video_of_the_same_name_does_not_replace_it(video, home, tools, tmp_path):
    other = tmp_path / "other" / video.name
    other.parent.mkdir()
    other.write_bytes(video.read_bytes() + b"\0" * 100)
    with pytest.raises(RuntimeError, match="holds another video"):
        again(other, home, tools)


def test_the_command_carries_on_after_a_bad_file(video, home, tools, tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(cli, "Tools", lambda threads: tools)
    bad = tmp_path / "broken.mp4"
    bad.write_text("not a video")
    code = cli.main(["ingest", str(bad), str(video), "--set", "golden", "--data", str(home.parent)])
    said = capsys.readouterr()
    assert code == 1
    assert "broken.mp4" in said.err and "cannot be read" in said.err
    assert "1 songs" in said.out and "done in" in said.out


def test_voices_taken_out_another_way_are_not_kept(video, home, tools, monkeypatch):
    separated = tools.separated
    monkeypatch.setattr(service.Tools, "separator", "a better one")
    again(video, home, tools)
    assert tools.separated == separated + 1


def test_what_was_heard_is_kept_to_look_at(extracted):
    heard = load(only_song(extracted) / "heard.json")
    assert "Amazing grace" in " ".join(h["text"] for h in heard)
    assert all(h["startMs"] < h["endMs"] for h in heard)
