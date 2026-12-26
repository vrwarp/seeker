"""One video in, one folder of songs out. What is in the folder is described in golden/README.md."""

from __future__ import annotations

import json
import re
import time
import unicodedata
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path

import numpy as np
import yaml

from . import media
from .align import Passage, follow
from .deck import GAP_MS, Song, clean, in_sung_order, merge_alike, songs_in
from .hear import Letters, Words
from .lowerthird import GOOD_LINE_HEIGHT, Line, Reading, TextReader, find_region, watch
from .mend import mend
from .models import model
from .sound import MUSIC_RATE, SPEECH_RATE, MdxVocals, RoformerVocals, Sounds

FORMAT = 1
#: Sound kept before the first slide and after the last, for singing the operator was late for or left early.
LEAD_IN_MS = 20_000
LEAD_OUT_MS = 15_000
#: A passage less certain than this is kept but not judged.
SURE = 0.2


@dataclass
class Options:
    set_name: str
    region: media.Region | None = None
    fps: float = 10.0
    threads: int = 4
    gap_ms: int = GAP_MS
    redo: bool = False


@dataclass
class _Clock:
    """Where the time went: the running cost of a service is computer time and nothing else."""

    seconds: dict[str, float] = field(default_factory=dict)

    def __call__(self, name: str, since: float) -> float:
        now = time.monotonic()
        self.seconds[name] = round(self.seconds.get(name, 0) + now - since, 1)
        return now


class Tools:
    """The models, loaded when first needed and shared between videos."""

    def __init__(self, threads: int):
        self._threads = threads
        self._made: dict[str, object] = {}

    def _once(self, name: str, make):
        if name not in self._made:
            self._made[name] = make()
        return self._made[name]

    @property
    def text(self) -> TextReader:
        return self._once("text", lambda: TextReader(self._threads))  # type: ignore[return-value]

    @property
    def separator(self) -> str:
        """Which way the voices are taken out here."""
        return "mel-band-roformer" if RoformerVocals.here() else "mdx-net"

    @property
    def vocals(self) -> RoformerVocals | MdxVocals:
        def make() -> RoformerVocals | MdxVocals:
            if RoformerVocals.here():
                return RoformerVocals(model("voices") / "MelBandRoformer.ckpt")
            return MdxVocals(str(model("vocals")), self._threads)

        return self._once("vocals", make)  # type: ignore[return-value]

    @property
    def sounds(self) -> Sounds:
        return self._once("sounds", lambda: Sounds(model("sounds"), self._threads))  # type: ignore[return-value]

    @property
    def words(self) -> Words:
        return self._once("words", lambda: Words(model("words"), self._threads))  # type: ignore[return-value]

    @property
    def letters(self) -> Letters:
        return self._once("letters", lambda: Letters(model("letters"), self._threads))  # type: ignore[return-value]


def slug(text: str) -> str:
    plain = "".join(c for c in unicodedata.normalize("NFKD", text) if not unicodedata.combining(c)).lower()
    return re.sub(r"[^\w]+", "-", re.sub(r"['\u2019]", "", plain)).strip("-_")[:48].rstrip("-") or "untitled"


def ingest(video: Path, root: Path, options: Options, tools: Tools, say=print) -> Path:
    """Extract one service. Safe to run again: finished steps are kept, and so is anything a person wrote."""
    clock, now = _Clock(), time.monotonic()
    info = media.probe(video)
    home = root / slug(video.stem)
    home.mkdir(parents=True, exist_ok=True)
    source = {"file": video.name, "bytes": video.stat().st_size, "durationMs": round(info.duration_s * 1000)}
    before = _load(home / "service.json")
    if before:
        if before["source"] != source:
            raise RuntimeError(f"{home} holds another video ({before['source']['file']}). Rename this one.")
        if before["set"] != options.set_name:
            raise RuntimeError(f"{home.name} is in the {before['set']} set already. A service stays in one set.")

    say(f"{video.name}: {info.duration_s / 60:.0f} minutes, {info.width}x{info.height}")
    readings, region, reads = _lower_third(video, home, info, options, tools, say)
    now = clock("lowerThird", now)

    readings = clean(readings)
    listed = home / "songs.yaml"
    if listed.exists():
        entries = yaml.safe_load(listed.read_text(encoding="utf8")) or []
    else:
        entries = _find_songs(video, readings, options, tools)
        listed.write_text(_SONGS_HEAD + yaml.safe_dump(entries, sort_keys=False, allow_unicode=True), encoding="utf8")
    now = clock("findSongs", now)

    wanted = [e for e in entries if e.get("song", True)]
    say(f"  {len(wanted)} songs ({len(entries) - len(wanted)} other stretches left out; see {listed})")
    ids = []
    for n, entry in enumerate(wanted):
        span = _ms(entry["start"]), _ms(entry["end"])
        floor = _ms(wanted[n - 1]["end"]) if n else 0
        ceiling = _ms(wanted[n + 1]["start"]) if n + 1 < len(wanted) else round(info.duration_s * 1000)
        clip = max(floor, span[0] - LEAD_IN_MS, 0), min(ceiling, span[1] + LEAD_OUT_MS, round(info.duration_s * 1000))
        made = songs_in(readings, spans=[span], min_slides=1)
        if not made:
            say(f"  {entry['start']} {entry.get('title', '')}: no words on screen there; left out")
            continue
        ids.append(_song(video, home, made[0], str(entry.get("title") or made[0].title), clip, options, tools, clock, say))
    _save(
        home / "service.json",
        {
            "version": FORMAT,
            "id": home.name,
            "set": options.set_name,
            "source": source,
            "region": str(region),
            "songs": ids,
            "made": {"at": datetime.now(UTC).isoformat(timespec="seconds"), "textReads": reads, "seconds": clock.seconds},
        },
    )
    spent = sum(clock.seconds.values())
    say(f"  done in {spent / 60:.1f} minutes ({', '.join(f'{k} {v:.0f}s' for k, v in clock.seconds.items())})")
    return home


_SONGS_HEAD = """\
# The stretches of this service with words on screen. Correct this and run ingest again: change a start or an end,
# split or join entries, give a title, or set `song: false` to leave one out. Times are hours:minutes:seconds.
# `musical` is how much it sounded like music (1) and not speech (0).
"""


def enlargement(letters: float, width: float) -> float:
    """How much to enlarge the lower third, `width` pixels wide with `letters` pixels high, before it is read.

    Small text is read larger; large text smaller, which is quicker. Not so far that the picture gets huge. Letters 15
    pixels high (a 360p video) keep three spaces in four at 3 times their size, and half of them at 2.
    """
    return min(float(np.clip(GOOD_LINE_HEIGHT / max(1.0, letters), 0.4, 3.0)), 1920 / width)


def _lower_third(video, home, info, options, tools, say) -> tuple[list[Reading], media.Region, int]:
    kept = _load(home / "lower-third.json")
    if kept and not options.redo and (options.region is None or kept["region"] == str(options.region)):
        readings = [
            Reading(r["startMs"], r["endMs"], reads[0], reads)
            for r in kept["readings"]
            for reads in [[[Line(l["text"], l["score"], tuple(l["box"])) for l in lines] for lines in r["reads"]]]
        ]
        return readings, media.Region.parse(kept["region"]), kept["reads"]
    region, height = options.region, None
    times = np.linspace(0, info.duration_s, 42)[1:-1]
    found = find_region((p for t in times if (p := media.picture(video, float(t))) is not None), tools.text)
    if region is None:
        if found is None:
            raise RuntimeError(f"No words were found in the lower half of {video.name}. Say where they are with --region x,y,width,height.")
        region = media.Region(*found[0])
    height = found[1] if found else GOOD_LINE_HEIGHT
    scale = enlargement(height, region.w * info.width)
    tools.text.count = 0
    say(f"  lower third: {region}, letters about {height:.0f} pixels high")
    readings = watch(media.frames(video, info, region, options.fps, scale), tools.text)
    reads = tools.text.count
    _save(
        home / "lower-third.json",
        {
            "region": str(region),
            "reads": reads,
            "readings": [
                {
                    "startMs": r.start_ms,
                    "endMs": r.end_ms,
                    "reads": [[{"text": l.text, "score": round(l.score, 3), "box": list(l.box)} for l in lines] for lines in r.reads],
                }
                for r in readings
            ],
        },
    )
    return readings, region, reads


def _find_songs(video, readings, options, tools) -> list[dict]:
    entries = []
    for song in songs_in(readings, gap_ms=options.gap_ms):
        # Six listens of ten seconds, spread over it, are enough to tell a song from a talk.
        starts = np.linspace(song.start_ms, max(song.start_ms, song.end_ms - 10_000), 6)
        musical = float(np.mean([tools.sounds.musical(media.sound(video, int(s), int(s) + 10_000, SPEECH_RATE, 1)[:, 0]) for s in starts]))
        entries.append(
            {
                "start": _clock_time(song.start_ms),
                "end": _clock_time(song.end_ms),
                "title": song.title,
                "musical": round(musical, 2),
                "song": musical >= 0.5,
            }
        )
    return entries


def _song(video, home, song: Song, title, clip, options, tools, clock, say) -> str:
    now = time.monotonic()
    start, end = clip
    name = f"{_clock_time(song.start_ms).split('.')[0].replace(':', '-')}-{slug(title)}"
    folder = home / name
    folder.mkdir(exist_ok=True)
    stamp = {"clip": list(clip), "separator": tools.separator}
    if options.redo or _load(folder / "clip.json") != stamp or not (folder / "vocals.wav").exists():
        mix = media.sound(video, start, end, MUSIC_RATE, 2)
        write_wav(folder / "audio.wav", media.sound(video, start, end, SPEECH_RATE, 1)[:, 0])
        write_wav(folder / "vocals.wav", tools.vocals(mix))
        _save(folder / "clip.json", stamp)
    vocals = read_wav(folder / "vocals.wav")
    now = clock("vocals", now)

    heard = tools.words(vocals)
    _save(folder / "heard.json", [{"startMs": h.start_ms, "endMs": h.end_ms, "text": h.text} for h in heard])
    now = clock("words", now)

    song.slides = mend(song.slides, " ".join(h.text for h in heard))
    song = merge_alike(song)
    passages = follow(tools.letters(vocals), heard, song.slides, tools.letters.ids)
    song, number = in_sung_order(song, [p.slide for p in passages if p.slide is not None])
    for p in passages:
        p.slide = None if p.slide is None else number[p.slide]
    # Words on no slide only count when they are sung: a welcome or a prayer over the pads is not a lost slide.
    sung = [p for p in passages if p.slide is not None or _sung(vocals, p, tools.sounds)]
    now = clock("align", now)

    operator = [{"t": max(0, s.t - start), "slide": s.slide} for s in song.operator]
    trouble = doubts(song, sung)
    _save(
        folder / "song.json",
        {
            "version": FORMAT,
            "id": name,
            "title": title,
            "clip": {"startMs": start, "endMs": end},
            "slides": [{"index": i, "section": s, "text": t} for i, (s, t) in enumerate(zip(song.sections, song.slides))],
            "operator": operator,
            "sung": [_passage(p) for p in sung],
            "doubts": trouble,
        },
    )
    known = [p for p in sung if p.slide is not None]
    say(
        f"  {_clock_time(song.start_ms)} {title}: {len(song.slides)} slides, {len(known)} passages sung, {len(sung) - len(known)} more on no slide"
        + (f"; CHECK: {'; '.join(trouble)}" if trouble else "")
    )
    return name


def _sung(vocals: np.ndarray, passage: Passage, sounds: Sounds) -> bool:
    piece = vocals[passage.start_ms * SPEECH_RATE // 1000 : passage.end_ms * SPEECH_RATE // 1000]
    tens = [piece[i : i + 10 * SPEECH_RATE] for i in range(0, max(1, len(piece) - 2 * SPEECH_RATE), 10 * SPEECH_RATE)]
    return float(np.mean([sounds.musical(t) for t in tens])) >= 0.5


def _passage(p: Passage) -> dict:
    out: dict = {"slide": p.slide, "startMs": p.start_ms, "lastWordMs": p.last_word_ms, "endMs": p.end_ms}
    if p.slide is None:
        return {**out, "heard": p.heard}
    confidence = round(p.confidence, 2)
    return {
        **out,
        "confidence": confidence,
        "sure": confidence >= SURE,
        "words": [{"t": w.start_ms, "end": w.end_ms, "text": w.text} for w in p.words],
    }


def doubts(song: Song, sung: list[Passage]) -> list[str]:
    """Reasons for a person to look at the song before it is trusted."""
    found = []
    known = [p for p in sung if p.slide is not None]
    if not known:
        return ["none of the words on the slides were heard"]
    shown = {s.slide for s in song.operator if s.slide is not None}
    heard = {p.slide for p in known}
    if len(shown - heard) > max(1, 0.25 * len(shown)):
        found.append(f"{len(shown - heard)} of {len(shown)} slides shown were never heard")
    unsure = [p for p in known if p.confidence < SURE]
    if len(unsure) > 0.2 * len(known):
        found.append(f"{len(unsure)} of {len(known)} passages are uncertain")
    off = sum(p.end_ms - p.start_ms for p in sung if p.slide is None)
    if off > 0.3 * (sung[-1].end_ms - sung[0].start_ms):
        found.append("much of the singing is on no slide")
    return found


def write_wav(path: Path, mono: np.ndarray) -> None:
    import wave

    with wave.open(str(path), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(SPEECH_RATE)
        out.writeframes((np.clip(mono, -1, 1) * 32767).astype("<i2").tobytes())


def read_wav(path: Path) -> np.ndarray:
    import wave

    with wave.open(str(path), "rb") as sound:
        return np.frombuffer(sound.readframes(sound.getnframes()), "<i2").astype(np.float32) / 32768


def _clock_time(ms: int) -> str:
    s = ms / 1000
    return f"{int(s // 3600)}:{int(s // 60) % 60:02d}:{s % 60:04.1f}"


def _ms(text) -> int:
    if isinstance(text, (int, float)):  # YAML reads 12:31 as a number in base sixty
        return round(text * 1000)
    total = 0.0
    for part in str(text).split(":"):
        total = total * 60 + float(part)
    return round(total * 1000)


def _load(path: Path):
    return json.loads(path.read_text(encoding="utf8")) if path.exists() else None


def _save(path: Path, data) -> None:
    # Whole or not at all: a run cut short leaves the file that was there.
    partial = path.with_suffix(".partial")
    partial.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf8")
    partial.replace(path)
