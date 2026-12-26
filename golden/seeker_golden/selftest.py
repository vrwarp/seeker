"""A made-up service whose truth is known, taken through the whole pipeline.

It has a welcome, a song, a talk with its own lower thirds, and a second song, with a logo that never leaves the
screen and a picture that moves behind the words. The operator is late, shows a wrong slide, stays put through
words that are on no slide, and is lost at the end of the first song. The singer is a machine (see singer.py), so
a pass says the pipeline works. It says nothing about how well real singing is timed.
"""

from __future__ import annotations

import json
import subprocess
import tempfile
import wave
from dataclasses import dataclass
from difflib import SequenceMatcher
from pathlib import Path

import numpy as np

from .extract import Options, Tools, ingest
from .lowerthird import same_words
from .models import model
from .singer import RATE, Singer

WIDTH, HEIGHT, FPS = 1280, 720, 25

GRACE = [
    "Amazing grace how sweet the sound\nThat saved a wretch like me",
    "I once was lost but now am found\nWas blind but now I see",
    "Twas grace that taught my heart to fear\nAnd grace my fears relieved",
    "How precious did that grace appear\nThe hour I first believed",
]
NOT_ON_A_SLIDE = "Through many dangers toils and snares\nI have already come"
FOUNT = [
    "Come Thou fount of every blessing\nTune my heart to sing Thy grace",
    "Streams of mercy never ceasing\nCall for songs of loudest praise",
    "Teach me some melodious sonnet\nSung by flaming tongues above",
]
TALK = ["John 3:16", "Point one: grace is a gift", "Point two: grace is enough"]
SPEECH = (
    "Good morning and welcome. It is good to have you with us today. Before we begin there are a few things to say "
    "about the week ahead. The food bank is open on Tuesday and we still need help with the chairs."
)


@dataclass
class Sung:
    slide: int | None
    words: list[tuple[str, float, float]]


@dataclass
class TrueSong:
    slides: list[str]
    sung: list[Sung]
    #: (seconds, slide or None, seconds the change takes to fade)
    operator: list[tuple[float, int | None, float]]


def make(folder: Path) -> tuple[Path, list[TrueSong]]:
    singer = Singer(str(model("voice")))
    parts: list[np.ndarray] = []
    now = 0.0

    def add(audio: np.ndarray) -> float:
        nonlocal now
        start = now
        parts.append(audio.astype(np.float32))
        now += len(audio) / RATE
        return start

    def talk() -> np.ndarray:
        from scipy.signal import resample_poly

        said = []
        for sentence in SPEECH.split(". "):
            audio, rate = singer.say(sentence)
            said += [resample_poly(audio, RATE, rate) * 0.4, np.zeros(RATE // 3)]
        return np.concatenate(said)

    def sing(slides: list[str], order: list[tuple[int | None, float]], band: float, seed: int) -> list[Sung]:
        done = singer.perform([(NOT_ON_A_SLIDE if s is None else slides[s], gap) for s, gap in order], seed=seed, band=band)
        start = add(done.audio / max(1.0, float(np.abs(done.audio).max())))
        return [Sung(s, [(w.word, start + w.start, start + w.end) for w in words]) for (s, _), words in zip(order, done.passages)]

    add(talk())
    one = sing(GRACE, [(0, 4), (1, 0), (0, 1), (2, 6), (None, 0), (3, 0), (1, 0)], 1.6, 3)
    at = [p.words[0][1] for p in one]
    first = TrueSong(
        GRACE,
        one,
        [
            (at[0] - 0.6, 0, 0.0),  # ahead
            (at[1] + 2.0, 1, 0.0),  # late
            (at[2] - 0.4, 3, 0.0),  # wrong
            (at[2] + 3.0, 0, 0.0),  # put right
            (at[3] - 2.0, 2, 0.0),  # ahead, over an instrumental; stays up through words on no slide
            (at[5] + 0.3, 3, 0.0),  # in time; and then never goes to the last one
            (one[-1].words[-1][2] + 1.5, None, 0.0),
        ],
    )
    # Let the last picture go before the talk's own lower thirds.
    talk_at = add(np.concatenate([np.zeros(28 * RATE), talk(), talk(), np.zeros(28 * RATE)])) + 28
    two = sing(FOUNT, [(0, 3), (1, 0), (2, 1), (1, 0)], 0.8, 8)
    at = [p.words[0][1] for p in two]
    second = TrueSong(
        FOUNT,
        two,
        [(at[0] - 1.0, 0, 0.4), (at[1] - 0.5, 1, 0.4), (at[2] - 0.5, 2, 0.4), (at[3] - 0.2, 1, 0.4), (two[-1].words[-1][2] + 1, None, 0.4)],
    )
    add(np.zeros(3 * RATE))
    talking = [(talk_at + 6 * i, text, 0.0) for i, text in enumerate(TALK)] + [(talk_at + 18, "", 0.0)]
    shown = (
        [(t, first.slides[s] if s is not None else "", fade) for t, s, fade in first.operator]
        + talking
        + [(t, second.slides[s] if s is not None else "", fade) for t, s, fade in second.operator]
    )
    video = folder / "made-up service.mp4"
    _film(video, np.concatenate(parts), shown)
    return video, [first, second]


def _film(path: Path, audio: np.ndarray, shown: list[tuple[float, str, float]]) -> None:
    import cv2

    rng = np.random.default_rng(1)
    big = cv2.resize(rng.integers(20, 150, (30, 60, 3), dtype=np.uint8), (WIDTH + 400, HEIGHT + 200), interpolation=cv2.INTER_CUBIC)
    # Edges and grain, as a camera picture has.
    for _ in range(120):
        x, y = int(rng.integers(0, WIDTH + 300)), int(rng.integers(0, HEIGHT + 100))
        cv2.rectangle(
            big,
            (x, y),
            (x + int(rng.integers(20, 160)), y + int(rng.integers(20, 160))),
            tuple(int(v) for v in rng.integers(20, 170, 3)),
            -1,
        )
    big = cv2.add(big, rng.integers(0, 14, big.shape, dtype=np.uint8))
    layers = {"": _words(""), **{text: _words(text) for _, text, _ in shown}}
    sound = path.with_suffix(".wav")
    with wave.open(str(sound), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(RATE)
        out.writeframes((np.clip(audio, -1, 1) * 32000).astype("<i2").tobytes())
    encoder = subprocess.Popen(
        [
            "ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{WIDTH}x{HEIGHT}", "-r", str(FPS), "-i", "-",
            "-i", str(sound), "-c:v", "libx264", "-preset", "ultrafast", "-crf", "26", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", str(path),
        ],
        stdin=subprocess.PIPE,
    )  # fmt: skip
    assert encoder.stdin
    top = HEIGHT - 230
    for n in range(int(len(audio) / RATE * FPS)):
        t = n / FPS
        x, y = int(200 + 190 * np.sin(t / 7)), int(100 + 90 * np.sin(t / 5))
        frame = big[y : y + HEIGHT, x : x + WIDTH].copy()
        old, new, share = "", "", 1.0
        for when, text, fade in shown:
            # Half of a fade is over at the time given.
            if t >= when - fade / 2:
                old, new = new, text
                share = 1.0 if fade == 0 else min(1.0, (t - when + fade / 2) / fade)
        color = layers[new][0] * share + layers[old][0] * (1 - share)
        alpha = layers[new][1] * share + layers[old][1] * (1 - share)
        frame[top:] = (frame[top:] * (1 - alpha) + color).astype(np.uint8)
        encoder.stdin.write(frame.tobytes())
    encoder.stdin.close()
    if encoder.wait() != 0:
        raise RuntimeError("ffmpeg could not write the made-up video")
    sound.unlink()


def _words(text: str) -> tuple[np.ndarray, np.ndarray]:
    """Color already weighed by its opacity, and the opacity, for the bottom of the picture."""
    from PIL import Image, ImageDraw, ImageFont

    layer = Image.new("RGBA", (WIDTH, 230), (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)
    draw.text((1090, 200), "GRACE CHURCH", font=ImageFont.load_default(18), fill=(255, 255, 255, 255))
    if text:
        draw.rectangle((0, 40, WIDTH, 180), fill=(10, 10, 50, 150))
        font = ImageFont.load_default(38)
        for i, line in enumerate(text.split("\n")):
            draw.text(((WIDTH - draw.textlength(line, font=font)) / 2, 55 + 54 * i), line, font=font, fill=(255, 255, 255, 255))
    pixels = np.asarray(layer).astype(np.float32)
    alpha = pixels[:, :, 3:] / 255
    return pixels[:, :, 2::-1] * alpha, alpha


def compare(service: Path, truth: list[TrueSong]) -> list[str]:
    """What is wrong with the extraction; prints the measurements on the way."""
    wrong: list[str] = []
    listed = json.loads((service / "service.json").read_text())["songs"]
    if len(listed) != len(truth):
        return [f"{len(listed)} songs found, not {len(truth)}: {', '.join(listed)}"]
    for name, true in zip(listed, truth):
        song = json.loads((service / name / "song.json").read_text())
        clip = song["clip"]["startMs"]
        texts = [s["text"] for s in song["slides"]]
        number: dict[int | None, int | None] = {None: None}
        for i, text in enumerate(true.slides):
            found = [k for k, t in enumerate(texts) if same_words(t, text)]
            if len(found) == 1:
                number[i] = found[0]
        if len(texts) != len(true.slides) or len(number) != len(true.slides) + 1:
            wrong.append(f"{name}: slides read as {texts}")
            continue
        shows = [(o["t"] + clip, o["slide"]) for o in song["operator"]]
        expected = [(round(t * 1000), number[s]) for t, s, _ in true.operator]
        if [s for _, s in shows] != [s for _, s in expected]:
            wrong.append(f"{name}: operator showed {[s for _, s in shows]}, not {[s for _, s in expected]}")
        else:
            off = [a - b for (a, _), (b, _) in zip(shows, expected)]
            print(f"  {name}: {len(off)} slide changes, off by {min(off)} to {max(off)} ms")
            if max(map(abs, off)) > 200:
                wrong.append(f"{name}: a slide change is off by {max(off, key=abs)} ms")
        sung = [p["slide"] for p in song["sung"]]
        if sung != [number[p.slide] for p in true.sung]:
            wrong.append(f"{name}: heard {sung}, not {[number[p.slide] for p in true.sung]}")
            continue
        first, every = [], []
        for got, p in zip(song["sung"], true.sung):
            if p.slide is None:
                continue
            first.append(got["startMs"] + clip - p.words[0][1] * 1000)
            # A word the reader dropped or misspelt has no time of its own; the others are compared.
            heard, words = [w["text"].lower() for w in got["words"]], [w[0].lower() for w in p.words]
            for i, j, n in SequenceMatcher(None, heard, words, autojunk=False).get_matching_blocks():
                every += [got["words"][i + k]["t"] + clip - p.words[j + k][1] * 1000 for k in range(n)]
        print(
            f"  {name}: first words off by {min(first):.0f} to {max(first):.0f} ms; "
            f"all {len(every)} words: median {np.median(every):+.0f} ms, nine in ten within {np.percentile(np.abs(every), 90):.0f} ms"
        )
        if max(map(abs, first)) > 400:
            wrong.append(f"{name}: a first word is off by {max(first, key=abs):.0f} ms")
    return wrong


def selftest(keep: Path | None, threads: int) -> int:
    with tempfile.TemporaryDirectory() as scratch:
        folder = keep or Path(scratch)
        folder.mkdir(parents=True, exist_ok=True)
        print("Making a service whose truth is known (about a minute)", flush=True)
        video, truth = make(folder)
        service = ingest(video, folder / "data", Options(set_name="tuning", threads=threads, redo=True), Tools(threads))
        wrong = compare(service, truth)
    for line in wrong:
        print(f"WRONG  {line}")
    print("The pipeline finds what was put in." if not wrong else f"{len(wrong)} things are wrong.")
    return 1 if wrong else 0
