"""Seeker's side door: sound and orders come in on standard input, what to show goes out on standard output.

In, one after another: a byte for the kind, four for the length (little-endian), then so many bytes.
  `J`: JSON. {"type": "start", "song": N, "slides": {"0": "words"}, "order": [0, 1], "breaks": [[1, 2, 1]], "shown": 0,
        "next": ["words of the song after it"], "sections": [0, 1]}: where in the order each section begins, if known
       {"type": "moved", "slide": 3}: a person changed the slide. {"type": "screen", "slide": 3}: slide 3 is still up.
       {"type": "stop"}
  `A`: eight bytes, the time of its first sample on the sound's clock in ms (a double), then 16 kHz mono PCM16.

Out, one JSON object a line: ready, started, step, error. A step says how long it took and how far behind it is, so
that a computer that is too slow shows.
"""

import json
import struct
import sys
import threading
import time
from collections import deque
from collections.abc import Callable
from pathlib import Path
from typing import BinaryIO, TextIO

import numpy as np

from .afterwards import Keeper, settle_later
from .earlier import find as find_earlier
from .follower import STEP_MS
from .learn import learn
from .session import Session, Song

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


class Server:
    def __init__(
        self,
        hear: Callable[[np.ndarray], np.ndarray],
        send: Callable[[dict], None],
        library: Path | None = None,
        settle: Callable[[Path], object] = settle_later,
    ):
        """`library`: the folder with what was heard of songs on other days."""
        self._hear, self._send, self._library, self._settle = hear, send, library, settle
        self._keeper: Keeper | None = None
        self._session: Session | None = None
        self._song = None
        self._sound = Sound()
        self._origin: float | None = None
        """The song's own clock starts here on the sound's."""
        self._next = STEP_MS
        self._sent = 0

    def order(self, message: dict) -> None:
        kind = message.get("type")
        if kind in ("start", "stop"):
            self.keep()
        if kind == "start":
            song = Song(
                {int(k): text for k, text in message["slides"].items()},
                [int(k) for k in message["order"]],
                {(int(a), int(b)): float(times) for a, b, times in message.get("breaks", [])},
                message.get("next", []),
                sections=[int(at) for at in message.get("sections", [])],
            )
            if self._library:
                song.earlier = find_earlier(self._library, list(song.texts.values()))
            self._session = Session(song, message.get("shown"))
            if self._library:
                starts, names = message.get("sections", []), message.get("names", [])
                sections = [(int(at), str(names[i]) if i < len(names) else "") for i, at in enumerate(starts)]
                plan = {"title": str(message.get("title", "")), "sections": sections}
                self._keeper = Keeper(self._library, song.texts, song.order, self._session.chords, plan)
            self._song, self._origin, self._next, self._sent = message.get("song"), None, STEP_MS, 0
            self._send({"type": "started", "song": self._song, "earlier": len(song.earlier)})
        elif kind == "stop":
            self._session = None
        elif self._session and kind == "moved":
            self._session.moved(int(message["slide"]))
        elif self._session and kind == "screen":
            self._session.screen_is(int(message["slide"]))

    def keep(self) -> None:
        """The song is over: write down what was heard of it."""
        keeper, self._keeper = self._keeper, None
        saved = keeper.save() if keeper else None
        if saved:
            self._settle(saved)

    def sound(self, at: float, samples: np.ndarray) -> None:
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


def read(stream: BinaryIO, take: Callable[[bytes, bytes], None]) -> None:
    while len(head := stream.read(5)) == 5:
        kind, length = head[:1], struct.unpack("<I", head[1:])[0]
        body = stream.read(length)
        if len(body) < length:
            return
        take(kind, body)


def serve(hear: Callable[[np.ndarray], np.ndarray], source: BinaryIO, out: TextIO, library: Path | None = None) -> None:
    """Until the input ends, which is how Seeker says goodbye, even when it crashes."""

    def send(message: dict) -> None:
        out.write(json.dumps(message) + "\n")
        out.flush()

    server = Server(hear, send, library)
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
    serve(listener.hear, sys.stdin.buffer, out, args.library)


if __name__ == "__main__":
    main()
