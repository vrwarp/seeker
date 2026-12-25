import hashlib
import io
import tarfile

import pytest

from seeker_golden import models


@pytest.fixture
def published(tmp_path, monkeypatch):
    """A release page on this disk: publish(name, path, data, leaves)."""
    page, cache = tmp_path / "page", tmp_path / "cache"
    page.mkdir()
    monkeypatch.setattr(models, "_BASE", page.as_uri() + "/")
    monkeypatch.setenv("SEEKER_GOLDEN_MODELS", str(cache))

    def publish(path, data, leaves, checksum=None):
        (page / path).write_bytes(data)
        monkeypatch.setitem(models.MODELS, "voice", (path, checksum or hashlib.sha256(data).hexdigest(), leaves))
        return page / path

    publish.cache = cache
    return publish


def archive(**files):
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode="w:bz2") as tar:
        for name, text in files.items():
            member = tarfile.TarInfo(name.replace("__", "/"))
            member.size = len(text)
            tar.addfile(member, io.BytesIO(text))
    return out.getvalue()


def test_fetched_once(published):
    source = published("voice.onnx", b"a model", "voice.onnx")
    got = models.model("voice")
    assert got == published.cache / "voice.onnx" and got.read_bytes() == b"a model"
    source.unlink()
    assert models.model("voice") == got


def test_an_archive_is_unpacked(published):
    published("voice.tar.bz2", archive(voice__tokens=b"a 1"), "voice")
    assert (models.model("voice") / "tokens").read_bytes() == b"a 1"
    assert [p.name for p in published.cache.iterdir()] == ["voice"]


def test_a_file_that_is_not_the_one_expected_is_not_kept(published):
    published("voice.onnx", b"something else", "voice.onnx", checksum="0" * 64)
    with pytest.raises(RuntimeError, match="is not the file expected"):
        models.model("voice")
    assert list(published.cache.iterdir()) == []
