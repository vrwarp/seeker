"""Fills `data/` with past sermons from Seeker and seeker-data. Nothing it writes goes into git.

    uv run tools/import_seeker.py SCRIPTS ~/claude/seeker-data --words FOLDER --slides FOLDER

SCRIPTS has the speaker's scripts as "2020-05-31 Title.pdf", also in folders by year. seeker-data says when each sermon
began and ended. `--words` is a folder with what was said on each
Sunday (y200531.json) and `--slides` one with slide times (20200531.json and .txt); both came from Seeker's experiments.
Only the words of the sermon are taken: the rest of a service has song lyrics.
"""

import argparse
import csv
import json
import re
import shutil
from pathlib import Path

HOME = Path(__file__).parent.parent / "data" / "sermons"
CLOSED = HOME.parent / "closed.txt"
"""Dates of Sundays that are kept unread for Seeker's own last test."""


def spans(data: Path, slides: Path | None) -> dict[str, tuple[float, float]]:
    found = {}
    with (data / "tests" / "service-parts.csv").open() as file:
        for row in csv.DictReader(file):
            if row["sermon_s"] and row["sermon_end_s"]:
                found[row["date"]] = (float(row["sermon_s"]), float(row["sermon_end_s"]))
    if slides and (slides / "parts.json").exists():
        for day, (start, end) in json.loads((slides / "parts.json").read_text()).items():
            found[f"{day[:4]}-{day[4:6]}-{day[6:]}"] = (start, end)
    return found


def slide_times(slides: Path, day: str) -> list[dict] | None:
    key, deck = slides / f"{day}.json", slides / f"{day}.txt"
    if not key.exists():
        return None
    headings = {}
    if deck.exists():
        part = deck.read_text().split("== SLIDES ==")[1].split("\n==")[0]
        for number, text in re.findall(r"^(\d+)\. (.*)$", part, re.M):
            headings[int(number)] = re.sub(r"\W", "", text.split(" | ")[0].lower())
    found = []
    for slide in json.loads(key.read_text())["slides"]:
        n = slide["n"]
        reading = re.search(r"\d", headings.get(n, "")) and headings.get(n) == headings.get(n - 1)
        found.append({"n": n, "t": slide["t"], "sure": slide.get("sure", True), "further": bool(reading)})
    return found


def main() -> None:
    closed = set(CLOSED.read_text().split())  # without this list nothing is read
    ask = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ask.add_argument("scripts", type=Path)
    ask.add_argument("seeker_data", type=Path)
    ask.add_argument("--words", type=Path)
    ask.add_argument("--slides", type=Path)
    ask.add_argument(
        "--also", action="append", default=[], metavar="DATE=FILE:START-END", help="words of one more Sunday"
    )
    given = ask.parse_args()
    known = spans(given.seeker_data, given.slides)
    also = {}
    for each in given.also:
        date, rest = each.split("=", 1)
        file, span = rest.rsplit(":", 1)
        also[date] = Path(file)
        known[date] = tuple(map(float, span.split("-")))
    for pdf in sorted(given.scripts.glob("**/*.pdf")):
        date = pdf.name[:10]
        if date in closed:
            print(f"{date}  left out: closed for Seeker's last test")
            continue
        folder = HOME / re.sub(r"\s*\[(edit\d*)\]", "", pdf.stem)
        folder.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(pdf, folder / "script.pdf")
        about = {"date": date, "title": folder.name[11:]}
        got = ["script"]
        if date in known and "Reader" not in pdf.name:
            start, end = known[date]
            about |= {"starts_s": start, "ends_s": end}
            words = also.get(date) or (given.words and given.words / f"y{date[2:].replace('-', '')}.json")
            if words and words.exists():
                kept = [w for w in json.loads(words.read_text()) if start <= w[0] <= end]
                (folder / "words.json").write_text(json.dumps(kept))
                got.append(f"{len(kept)} words")
            times = given.slides and slide_times(given.slides, date.replace("-", ""))
            if times:
                (folder / "slides.json").write_text(json.dumps(times, indent=1))
                got.append(f"{len(times)} slide times")
        (folder / "about.json").write_text(json.dumps(about, indent=1, ensure_ascii=False))
        print(f"{date}  {', '.join(got)}")


if __name__ == "__main__":
    main()
