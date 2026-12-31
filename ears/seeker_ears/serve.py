"""Seeker's side door: sound and orders come in on standard input, what to show goes out on standard output.

In, one after another: a byte for the kind, four for the length (little-endian), then so many bytes.
  `J`: JSON. {"type": "start", "song": N, "slides": {"0": "words"}, "order": [0, 1], "breaks": [[1, 2, 1]], "shown": 0,
        "next": ["words of the song after it"], "sections": [0, 1]}: where in the order each section begins, if known.
        "planned": false says that the order is only the deck's: that of the last time is better, where there is one
       {"type": "moved", "slide": 3}: a person changed the slide. {"type": "screen", "slide": 3}: slide 3 is still up.
       {"type": "stop"}
     For a whole service, in place of start:
       {"type": "service", "songs": [{"song": 1, "slides": ..., "order": ..., ...}], "before": 4, "communion": false,
        "announcements": false}: `before` so many of the songs comes the sermon, and `now` may say how late it is.
        With "special": true something else comes between the last song and the announcements, with "late": true
        between the last song of all and the blessing
       {"type": "moved", "song": 1, "slide": 3}, {"type": "screen", "song": 1, "slide": 3}, the latter with a song of
       null when something else is up. {"type": "part", "part": "sermon"}: a person opened what belongs to it, or
       with an `at`, it has been so since then.
       {"type": "leave", "on": true}: somebody else listens for the sermon after the announcements as well
       A song with "lookBack": true is answered with `past`, when it was sung before. {"type": "expect", "song": 1,
       "order": [1, 2, 2], "hints": [...]}: what somebody who looked back at it expects, by the numbers of `past`
       {"type": "add", "song": {"song": 7, "slides": ..., ...}}: one nobody planned, and it is next
  `A`: eight bytes, the time of its first sample on the sound's clock in ms (a double), then 16 kHz mono PCM16.

Out, one JSON object a line: ready, started, step, error. A step says how long it took and how far behind it is, so
that a computer that is too slow shows. A step of a service has a song in each `due`, and `parts`: what part began.
`slips` says of a song by its `title` `what` is probably wrong in its order, because the earlier Sundays agree on it.
`past` says how a song went on earlier Sundays (`look_back.py`), `expects` what became of the answer: "used", "same" as
the sheet, "unfit", or too "late", and `what` is different.
"""

import json
import struct
import sys
import threading
import time
from collections import deque
from collections.abc import Callable
from pathlib import Path
from typing import BinaryIO, Protocol, TextIO

import numpy as np

from .afterwards import Keeper, settle_later
from .earlier import find as find_earlier
from .follower import STEP_MS
from .last_time import go_by_last_time
from .learn import learn
from .look_back import differences, earlier_days, expected, sections_of
from .second_ear import SecondEar
from .service import WORD_LAG_S, Service
from .session import Session, Song
from .slips import slips
from .watcher import Watcher
from .words import Words

RATE = 16_000
WINDOW = 10 * RATE
BEFORE_MS = 4000
"""How much of what was heard just before a song was opened belongs to it: people do not wait for that to sing."""


class Sound:
    """The last ten seconds, and what the tempo has not heard yet."""

    def __init__(self):
        self.window = np.zeros(WINDOW, np.float32)
        self.fresh: list[np.ndarray] = []
        self.end: float | None = None
        """The sound's clock at the end of the window, ms."""

    def add(self, at: float, samples: np.ndarray) -> None:
        length = 1000 * len(samples) / RATE
        if self.end is not None:
            # A hole is filled with silence, so that everything after it stays in its place.
            missing = round((at - self.end) * RATE / 1000)
            if missing > RATE // 100:
                samples = np.concatenate([np.zeros(min(missing, WINDOW), np.float32), samples])
        self.window = np.concatenate([self.window, samples])[-WINDOW:]
        self.fresh.append(samples)
        self.end = at + length


def song_of(message: dict) -> Song:
    return Song(
        {int(k): text for k, text in message["slides"].items()},
        [int(k) for k in message["order"]],
        {(int(a), int(b)): float(times) for a, b, times in message.get("breaks", [])},
        message.get("next", []),
        sections=[int(at) for at in message.get("sections", [])],
    )


class Server:
    def __init__(
        self,
        hear: Callable[[np.ndarray], np.ndarray],
        send: Callable[[dict], None],
        library: Path | None = None,
        settle: Callable[[Path], object] = settle_later,
        words: Words | None = None,
        watcher: bool = True,
        second: SecondEar | None = None,
    ):
        """`library`: the folder with what was heard of songs on other days. `words`: what a whole service needs.
        `watcher`: whether a whole service gets a second look at the slide that is up. `second`:
        listens as well while the sermon may begin."""
        self._hear, self._send, self._library, self._settle = hear, send, library, settle
        self._keeper: Keeper | None = None
        self._session: Session | None = None
        self._service: Service | None = None
        self._words, self._watch, self._second = words, watcher, second
        self._plans: dict[int, dict] = {}
        """What the songs of the service came as, by the song."""
        self._slips: list[dict] = []
        """What to say of the order of songs, once they have started."""
        self._song = None
        self._sound = Sound()
        self._origin: float | None = None
        """The song's own clock starts here on the sound's."""
        self._kept: Session | None = None
        """Of a whole service: the song that is being written down."""
        self._next = STEP_MS
        self._sent = 0

    def order(self, message: dict) -> None:
        kind = message.get("type")
        if kind in ("start", "stop", "service"):
            self.keep()
            self._session = self._service = None
        if kind == "start":
            song = self._song_of(message)
            self._session = Session(song, message.get("shown"))
            self._write_down(song, self._session, message)
            self._song, self._origin, self._next, self._sent = message.get("song"), None, STEP_MS, 0
            self._send({"type": "started", "song": self._song, "earlier": len(song.earlier)})
            self._say_slips()
        elif kind == "service":
            self._begin_service(message)
        elif self._service:
            self._order_in_service(self._service, message)
        elif self._session and kind == "moved":
            self._session.moved(int(message["slide"]))
            if self._keeper and self._origin is not None and self._sound.end is not None:
                self._keeper.shown(int(message["slide"]), self._sound.end - self._origin)
        elif self._session and kind == "screen":
            self._session.screen_is(int(message["slide"]))

    def _song_of(self, message: dict) -> Song:
        song = song_of(message)
        if self._library:
            song.earlier = find_earlier(self._library, list(song.texts.values()))
            if message.get("planned") is False:
                go_by_last_time(song, message)
            elif what := slips(song):
                self._slips.append({"type": "slips", "title": str(message.get("title", "")), "what": what})
        return song

    def _write_down(self, song: Song, session: Session, message: dict) -> None:
        if self._library:
            starts, names = message.get("sections", []), message.get("names", [])
            sections = [(int(at), str(names[i]) if i < len(names) else "") for i, at in enumerate(starts)]
            plan = {"title": str(message.get("title", "")), "sections": sections}
            # The sheet's order, also when another one is expected.
            order = [int(k) for k in message["order"]]
            self._keeper = Keeper(self._library, song.texts, order, session.chords, plan)
            if session.screen is not None:
                self._keeper.shown(session.screen, 0)

    def _begin_service(self, message: dict) -> None:
        if self._words is None:
            raise ValueError("the word recognizer is not loaded: start seeker-ears with --service")
        songs = [(int(each["song"]), self._song_of(each)) for each in message["songs"]]
        self._plans = {id(song): each for (_, song), each in zip(songs, message["songs"])}
        self._service = Service(
            songs,
            int(message["before"]),
            bool(message.get("communion")),
            bool(message.get("announcements")),
            Watcher() if self._watch else None,
            special=bool(message.get("special")),
            late=bool(message.get("late")),
        )
        self._service.now = float(message.get("now", 0)) / 1000
        self._sound, self._kept = Sound(), None
        self._send({"type": "started", "song": None, "earlier": sum(len(song.earlier) for _, song in songs)})
        self._say_slips()
        for (_, song), each in zip(songs, message["songs"]):
            if each.get("lookBack"):
                self._tell_earlier_days(song, each)

    def _say_slips(self) -> None:
        found, self._slips = self._slips, []
        for message in found:
            self._send(message)

    def _order_in_service(self, service: Service, message: dict) -> None:
        kind = message.get("type")
        if kind == "moved":
            service.moved(int(message["song"]), int(message["slide"]))
            self._was_shown(service, message)
        elif kind == "screen":
            song = message.get("song")
            service.screen_is(None if song is None else int(song), int(message.get("slide") or 0))
            self._was_shown(service, message)
        elif kind == "part":
            service.opened(str(message["part"]), message.get("at"))
        elif kind == "expect":
            self._expect(service, message)
        elif kind == "leave":
            service.parts.leave_sermon(bool(message.get("on")), service.now)
        elif kind == "add":
            song = self._song_of(message["song"])
            self._plans[id(song)] = message["song"]
            service.add(int(message["song"]["song"]), song)
            self._say_slips()

    def _tell_earlier_days(self, song: Song, message: dict) -> None:
        """How this song went before, for Seeker to have somebody look back at it. The answer comes as `expect`."""
        if not self._library or message.get("planned") is False:
            return
        told = earlier_days(song, self._library)
        if told:
            self._send({"type": "past", "song": int(message["song"]), **told})

    def _was_shown(self, service: Service, message: dict) -> None:
        now = service.following
        if self._keeper and now and now[1] is self._kept and self._plans[id(now[0])].get("song") == message.get("song"):
            self._keeper.shown(int(message.get("slide") or 0), 1000 * service.now - now[2])

    def _expect(self, service: Service, message: dict) -> None:
        number = int(message["song"])
        song = next((part.song for part in service.songs if part.number == number), None)
        if song is None:
            return
        order = expected(song, message.get("order"), message.get("hints"))
        sheet = song.order
        if order is None:
            became = "unfit"
        elif order == sheet:
            became = "same"
        else:
            became = "used" if service.expect(number, order, sections_of(song, order)) else "late"
        what = differences(sheet, order) if became == "used" else []
        self._send({"type": "expects", "song": number, "became": became, "what": what})

    def keep(self) -> None:
        """The song is over: write down what was heard of it."""
        keeper, self._keeper = self._keeper, None
        saved = keeper.save() if keeper else None
        if saved:
            self._settle(saved)

    def sound(self, at: float, samples: np.ndarray) -> None:
        if self._service:
            self._sound.add(at, samples)
            self._words.hear(self._sound.end, samples)
            return
        if self._session is None:
            return
        if self._origin is None:
            before = self._sound.end
            if before is not None and 0 <= at - before < 2000:
                self._origin = at - BEFORE_MS
                self._next = BEFORE_MS + STEP_MS
                self._sent = BEFORE_MS
                self._sound.fresh = []
            else:
                self._sound, self._origin = Sound(), at
        self._sound.add(at, samples)

    def step(self, waiting_ms: float = 0) -> None:
        """Listen once, when a second of new sound has come. `waiting_ms`: sound that has come and is not here yet."""
        if self._service:
            self._step_in_service(self._service, waiting_ms)
            return
        if self._session is None or self._origin is None or self._sound.end is None:
            return
        t = int(self._sound.end - self._origin)
        if t < self._next:
            return
        began = time.monotonic()
        rows = self._hear(self._sound.window)
        fresh, self._sound.fresh = np.concatenate(self._sound.fresh), []
        step = self._session.hear(t, rows, fresh)
        if self._keeper:
            self._keeper.hear(t, rows)
            for due in step.due if step else []:
                self._keeper.shown(due.slide, due.at)
        self._next += STEP_MS
        if self._next <= t:  # the seconds missed in a stall are not made up: the present is what counts
            self._next = t + STEP_MS
        if step is None:
            return
        report, evidence = step.report, self._session.evidence
        heard = evidence.text(self._sent).strip()
        self._sent = t - 200
        self._send(
            {
                "type": "step",
                "song": self._song,
                "at": self._origin + t,
                "took": round(1000 * (time.monotonic() - began)),
                "behind": round(waiting_ms),
                "heard": heard,
                "slide": self._session.near(report.slide),
                "word": report.word,
                "sure": report.sure,
                "off": report.off,
                "inSong": step.in_song,
                "over": step.over,
                "measure": None if step.measure is None else round(step.measure),
                "due": [
                    {"at": self._origin + d.at, "slide": d.slide, "why": d.why, "after": d.after} for d in step.due
                ],
            }
        )

    def _step_in_service(self, service: Service, waiting_ms: float) -> None:
        end = self._sound.end
        if sum(map(len, self._sound.fresh)) < RATE:
            return
        began = time.monotonic()
        fresh, self._sound.fresh = np.concatenate(self._sound.fresh), []
        rows = self._hear(self._sound.window)
        words = self._words.take()
        for at, word in words:
            service.word(at, word)
        self._listen_twice(service, end, fresh)
        step = service.hear(end, rows, fresh)
        now = service.following
        if (now[1] if now else None) is not self._kept:
            self.keep()
            self._kept = now[1] if now else None
            if now:
                self._write_down(now[0], now[1], self._plans[id(now[0])])
        if self._keeper and now:
            self._keeper.hear(round(end) - now[2], rows)
            for show in step.shows:
                if self._plans[id(now[0])].get("song") == show.song:
                    self._keeper.shown(show.slide, show.at - now[2])
        if self._words.failed:
            self._send({"type": "error", "message": f"spoken words are not heard: {self._words.failed}"})
            self._words.failed = None
        if service.watcher_failed:
            self._send({"type": "error", "message": f"slides get no second look any more: {service.watcher_failed}"})
            service.watcher_failed = None
        self._send(
            {
                "type": "service",
                "at": end,
                "took": round(1000 * (time.monotonic() - began)),
                "behind": round(waiting_ms),
                "heard": step.heard,
                "spoken": " ".join(word for _, word in words),
                "song": step.song,
                "slide": step.slide,
                "word": step.word,
                "sure": step.sure,
                "inSong": step.in_song,
                "measure": None if step.measure is None else round(step.measure),
                "due": [{"at": d.at, "song": d.song, "slide": d.slide, "why": d.why} for d in step.shows],
                "parts": [{"at": at, "part": part} for at, part in step.parts],
            }
        )

    def _listen_twice(self, service: Service, end: float, sound: np.ndarray) -> None:
        if self._second is None:
            return
        if not service.parts.wants_better(end / 1000):
            self._second.rest()
            return
        try:
            words = self._second.hear(end, sound)
        except Exception as error:  # the quick one goes on without it
            self._second = None
            self._send({"type": "error", "message": f"the second ear is off: {type(error).__name__}: {error}"})
            return
        service.parts.better(end / 1000, [(at / 1000 + WORD_LAG_S, word) for at, word in words])


def read(stream: BinaryIO, take: Callable[[bytes, bytes], None]) -> None:
    while len(head := stream.read(5)) == 5:
        kind, length = head[:1], struct.unpack("<I", head[1:])[0]
        body = stream.read(length)
        if len(body) < length:
            return
        take(kind, body)


def serve(
    hear: Callable[[np.ndarray], np.ndarray],
    source: BinaryIO,
    out: TextIO,
    library: Path | None = None,
    words: Words | None = None,
    watcher: bool = True,
    second: SecondEar | None = None,
) -> None:
    run(lambda send: Server(hear, send, library, words=words, watcher=watcher, second=second), source, out)


class Listening(Protocol):
    """What can stand behind the side door."""

    def order(self, message: dict) -> None: ...
    def sound(self, at: float, samples: np.ndarray) -> None: ...
    def step(self, waiting_ms: float = 0.0) -> None: ...
    def keep(self) -> None: ...


def run(make: Callable[[Callable[[dict], None]], Listening], source: BinaryIO, out: TextIO) -> None:
    """Until the input ends, which is how Seeker says goodbye, even when it crashes. `make` is given what sends an
    answer. The script guide (`sync/`) runs in here too."""

    def send(message: dict) -> None:
        out.write(json.dumps(message) + "\n")
        out.flush()

    server = make(send)
    waiting: deque[tuple[bytes, bytes]] = deque()
    came = threading.Condition()
    over = False

    def take(kind: bytes, body: bytes) -> None:
        with came:
            waiting.append((kind, body))
            came.notify()

    def listen() -> None:
        nonlocal over
        read(source, take)
        with came:
            over = True
            came.notify()

    threading.Thread(target=listen, daemon=True).start()
    while True:
        with came:
            came.wait_for(lambda: waiting or over)
            if not waiting:
                break
            batch = list(waiting)
            waiting.clear()
        for kind, body in batch:
            try:
                if kind == b"J":
                    server.order(json.loads(body))
                elif kind == b"A":
                    samples = np.frombuffer(body[8:], "<i2").astype(np.float32) / 32768
                    server.sound(struct.unpack("<d", body[:8])[0], samples)
                    if len(batch) < 5:
                        server.step()
            except Exception as error:  # a bad order must not end the service
                send({"type": "error", "message": f"{type(error).__name__}: {error}"})
        if len(batch) >= 5:
            try:
                server.step(100.0 * len(batch))
            except Exception as error:
                send({"type": "error", "message": f"{type(error).__name__}: {error}"})
    server.keep()


def main() -> None:
    import argparse
    import os

    parser = argparse.ArgumentParser(prog="seeker-ears", description=__doc__.split("\n")[0])
    parser.add_argument("--model", help="the folder with the model, when it is not in its usual place")
    parser.add_argument("--download", action="store_true", help="fetch the model (2.3 GB) if it is not here, then stop")
    parser.add_argument("--library", type=Path, help="the folder to keep what was heard of songs in, for the next time")
    parser.add_argument("--learn", type=Path, nargs="+", help="songs seeker-golden took from videos, for the library")
    parser.add_argument(
        "--service", action="store_true", help="be ready for whole services: also load, or fetch, the word recognizer"
    )
    parser.add_argument("--no-watcher", action="store_true", help="whole services: no second look at the slide shown")
    parser.add_argument(
        "--second-ear",
        action="store_true",
        help="whole services: also load, or fetch, a better model for the sermon's start",
    )
    args = parser.parse_args()
    if args.learn and not args.library:
        parser.error("--learn needs a --library to put them in")
    # What the libraries print must not land between the answers.
    out = os.fdopen(os.dup(1), "w")
    os.dup2(2, 1)
    from .listener import Listener, download, find

    try:
        folder = download(args.model) if args.download else find(args.model)
    except Exception as error:
        sys.exit(f"the listening model is not on this computer ({error}): fetch it with seeker-ears --download")
    words = None
    if args.service:
        from . import words as speech

        try:
            where = speech.download() if args.download else speech.find()
            words = None if args.download else Words(speech.Recognizer(where))
        except ImportError as error:
            sys.exit(
                f"whole services need sherpa-onnx ({error}): install ears with its service extra, see ears/README.md"
            )
        except Exception as error:
            sys.exit(
                f"the word recognizer is not on this computer ({error}): fetch it with seeker-ears --download --service"
            )
    second = None
    if args.second_ear and args.service:
        from . import second_ear

        try:
            where = second_ear.download() if args.download else second_ear.find()
            second = None if args.download else SecondEar(second_ear.Transcriber(where))
        except Exception as error:
            sys.exit(
                f"the second ear is not on this computer ({error}): "
                "fetch it with seeker-ears --download --service --second-ear"
            )
    if args.download:
        print(folder, file=sys.stderr)
        return
    began = time.monotonic()
    listener = Listener(folder)
    if args.learn:
        for folder in args.learn:
            learned = learn(folder, args.library, listener.hear)
            print(f"{folder.name}: {'learned' if learned else 'nothing new to learn'}", file=sys.stderr, flush=True)
        return
    out.write(
        json.dumps({"type": "ready", "device": listener.device, "loadMs": round(1000 * (time.monotonic() - began))})
        + "\n"
    )
    out.flush()
    serve(listener.hear, sys.stdin.buffer, out, args.library, words, not args.no_watcher, second)


if __name__ == "__main__":
    main()
