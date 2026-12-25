import subprocess

import numpy as np
import pytest

from seeker_golden.media import Region, VideoInfo, frames, picture, probe, sound


def ffmpeg(*args):
    subprocess.run(["ffmpeg", "-v", "error", "-y", *map(str, args)], check=True)


@pytest.fixture(scope="module")
def clip(tmp_path_factory):
    """Black for a second and then white, with a tone that starts with the white."""
    path = tmp_path_factory.mktemp("media") / "clip.mkv"
    ffmpeg(
        "-f", "lavfi", "-i", "color=black:s=320x180:r=25:d=1,format=yuv420p[a];color=white:s=320x180:r=25:d=2,format=yuv420p[b];[a][b]concat",
        "-f", "lavfi", "-i", "sine=1000:r=48000:d=3,volume='if(lt(t,1),0,1)':eval=frame",
        "-c:v", "libx264", "-c:a", "pcm_s16le", path,
    )  # fmt: skip
    return path


def test_probe(clip):
    info = probe(clip)
    assert (info.width, info.height) == (320, 180)
    assert info.duration_s == pytest.approx(3, abs=0.05)


def test_a_file_without_sound_or_that_is_no_video_is_refused(tmp_path):
    ffmpeg("-f", "lavfi", "-i", "color=black:s=64x64:d=0.2", tmp_path / "silent.mkv")
    with pytest.raises(RuntimeError, match="both a picture and sound; it has video"):
        probe(tmp_path / "silent.mkv")
    (tmp_path / "text.mp4").write_text("hello")
    with pytest.raises(RuntimeError, match="cannot be read"):
        probe(tmp_path / "text.mp4")
    with pytest.raises(RuntimeError, match="cannot be read"):
        probe(tmp_path / "missing.mp4")


def test_pictures_and_sound_share_one_clock(clip):
    seen = list(frames(clip, probe(clip), Region(0, 0.5, 1, 0.5), 10, 0.5))
    assert [ms for ms, _ in seen] == list(range(0, 3000, 100))
    assert seen[0][1].shape == (45, 160)
    assert next(ms for ms, image in seen if image.mean() > 128) == 1000

    heard = sound(clip, 0, 3000, 16_000, 1)[:, 0]
    assert np.flatnonzero(np.abs(heard) > 0.02)[0] / 16 == pytest.approx(1000, abs=30)


def test_sound_is_cut_where_asked(clip):
    piece = sound(clip, 500, 1500, 16_000, 2)
    assert piece.shape == (16_000, 2)
    assert np.flatnonzero(np.abs(piece[:, 0]) > 0.02)[0] / 16 == pytest.approx(500, abs=30)


def test_sound_that_starts_late_stays_in_step(clip, tmp_path):
    late = tmp_path / "late.mkv"
    ffmpeg("-i", clip, "-itsoffset", "0.5", "-i", clip, "-map", "0:v", "-map", "1:a", "-c", "copy", late)
    heard = sound(late, 0, 3000, 16_000, 1)[:, 0]
    assert np.flatnonzero(np.abs(heard) > 0.02)[0] / 16 == pytest.approx(1500, abs=30)


def test_one_picture(clip):
    assert picture(clip, 0.5).mean() < 20
    assert picture(clip, 2).mean() > 235
    assert picture(clip, 60) is None


def test_region():
    region = Region.parse("0.1,0.65,1,0.5")
    assert (region.w, region.h) == pytest.approx((0.9, 0.35))  # not past the edge
    assert Region.parse(str(region)) == region
    assert all(v % 2 == 0 for v in region.pixels(VideoInfo(1279, 719, 1)))
    for bad in ("0,0,1", "0,1,1,1", "0,0,0,1", "-0.1,0,1,1", "a,b,c,d"):
        with pytest.raises(ValueError):
            Region.parse(bad)
