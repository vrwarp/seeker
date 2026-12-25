"""seeker-golden: videos of services in, songs with their slides and timing out."""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

from .extract import Options, Tools, ingest
from .media import Region


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="seeker-golden", description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    take = commands.add_parser("ingest", help="extract the songs of one or more videos")
    take.add_argument("videos", nargs="+", type=Path)
    take.add_argument("--set", required=True, choices=["golden", "tuning"], help="which set the services belong to")
    take.add_argument("--data", type=Path, default=Path("golden-data"), help="where the sets live (default: golden-data)")
    take.add_argument("--region", type=Region.parse, help="the lower third as x,y,width,height shares; found by itself when left out")
    take.add_argument("--fps", type=float, default=10.0, help="pictures looked at a second (default: 10)")
    take.add_argument("--threads", type=int, default=os.cpu_count() or 4)
    take.add_argument("--redo", action="store_true", help="start over instead of keeping finished steps")
    check = commands.add_parser("selftest", help="make a service whose truth is known, extract it, and compare")
    check.add_argument("--keep", type=Path, help="keep the video and the result in this folder")
    check.add_argument("--threads", type=int, default=os.cpu_count() or 4)
    args = parser.parse_args(argv)

    if args.command == "selftest":
        from .selftest import selftest

        return selftest(args.keep, args.threads)
    tools, failed = Tools(args.threads), 0
    for video in args.videos:
        options = Options(set_name=args.set, region=args.region, fps=args.fps, threads=args.threads, redo=args.redo)
        try:
            ingest(video, args.data, options, tools)
        except (RuntimeError, OSError) as error:
            # One bad file must not stop a night's worth of the others.
            print(f"{video}: {error}", file=sys.stderr)
            failed += 1
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
