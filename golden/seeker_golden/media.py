"""Pictures and sound out of a video, through ffmpeg. Time 0 is the start of the file for both."""

from __future__ import annotations

import json
import subprocess
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

import numpy as np


@dataclass
class VideoInfo:
    width: int
    height: int
    duration_s: float


@dataclass
class Region:
    """A part of the picture, as shares of its width and height."""

    x: float
    y: float
    w: float
    h: float

    @classmethod
    def parse(cls, text: str) -> Region:
        parts = [float(p) for p in text.split(",")]
        if len(parts) != 4 or not (0 <= parts[0] < 1 and 0 <= parts[1] < 1 and 0 < parts[2] <= 1 and 0 < parts[3] <= 1):
            raise ValueError(f"a region is x,y,width,height as shares of the picture, like 0,0.65,1,0.35; got {text!r}")
        return cls(parts[0], parts[1], min(parts[2], 1 - parts[0]), min(parts[3], 1 - parts[1]))

    def pixels(self, info: VideoInfo) -> tuple[int, int, int, int]:
        even = lambda v: int(v) // 2 * 2  # noqa: E731
        x, y = even(self.x * info.width), even(self.y * info.height)
        return x, y, max(2, even(self.w * info.width)), max(2, even(self.h * info.height))

    def __str__(self) -> str:
        return ",".join(f"{v:.3f}" for v in (self.x, self.y, self.w, self.h))


def probe(path: Path) -> VideoInfo:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "stream=codec_type,width,height:format=duration", "-of", "json", str(path)],
        capture_output=True,
        text=True,
    )
    if out.returncode != 0:
        raise RuntimeError(f"{path} cannot be read as a video: {out.stderr.strip()}")
    found = json.loads(out.stdout)
    kinds = {s.get("codec_type"): s for s in found.get("streams", [])}
    if "video" not in kinds or "audio" not in kinds:
        raise RuntimeError(f"{path} needs both a picture and sound; it has {', '.join(sorted(k for k in kinds if k)) or 'neither'}")
    return VideoInfo(kinds["video"]["width"], kinds["video"]["height"], float(found["format"]["duration"]))


def frames(path: Path, info: VideoInfo, region: Region, fps: float, scale: float = 1.0) -> Iterator[tuple[int, np.ndarray]]:
    """(milliseconds, grey picture) of the region, `fps` times a second."""
    x, y, w, h = region.pixels(info)
    out_w, out_h = max(2, round(w * scale)), max(2, round(h * scale))
    command = [
        "ffmpeg", "-v", "error", "-nostdin", "-i", str(path), "-map", "0:v:0", "-an", "-sn",
        "-vf", f"fps={fps}:start_time=0,crop={w}:{h}:{x}:{y},scale={out_w}:{out_h}:flags=bicubic,format=gray",
        "-f", "rawvideo", "-",
    ]  # fmt: skip
    size = out_w * out_h
    process = subprocess.Popen(command, stdout=subprocess.PIPE, bufsize=size * 4)
    assert process.stdout
    n = 0
    try:
        while len(data := process.stdout.read(size)) == size:
            yield round(n * 1000 / fps), np.frombuffer(data, np.uint8).reshape(out_h, out_w)
            n += 1
        if process.wait() != 0:
            raise RuntimeError(f"ffmpeg stopped while reading the pictures of {path}")
    finally:
        process.stdout.close()
        process.kill()
        process.wait()


def picture(path: Path, at_s: float) -> np.ndarray | None:
    """One whole frame, blue-green-red."""
    import cv2

    out = subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-nostdin",
            "-ss",
            f"{at_s:.3f}",
            "-i",
            str(path),
            "-map",
            "0:v:0",
            "-frames:v",
            "1",
            "-f",
            "image2pipe",
            "-c:v",
            "bmp",
            "-",
        ],
        capture_output=True,
    )
    return cv2.imdecode(np.frombuffer(out.stdout, np.uint8), cv2.IMREAD_COLOR) if out.stdout else None


def sound(path: Path, start_ms: int, end_ms: int, rate: int, channels: int) -> np.ndarray:
    """Samples as floats, shape (n, channels)."""
    out = subprocess.run(
        [
            "ffmpeg", "-v", "error", "-nostdin", "-ss", f"{start_ms / 1000:.3f}", "-i", str(path),
            "-t", f"{(end_ms - start_ms) / 1000:.3f}", "-map", "0:a:0", "-vn",
            # Sound that starts late or has holes is padded, so that it stays in step with the picture.
            "-af", "aresample=async=1:first_pts=0", "-ac", str(channels), "-ar", str(rate), "-f", "f32le", "-",
        ],
        capture_output=True,
    )  # fmt: skip
    if out.returncode != 0:
        raise RuntimeError(f"ffmpeg could not read the sound of {path}: {out.stderr.decode(errors='replace').strip()}")
    return np.frombuffer(out.stdout, np.float32).reshape(-1, channels)
