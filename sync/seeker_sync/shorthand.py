"""Which spoken words a word of the script can stand for.

Speakers write in shorthand, everyone in their own. No list of it is kept here. A word of the script fits a spoken one
that has its letters in order, for most shorthand leaves letters out: "evrythg" is everything. A digit in it is read
aloud: "b4" is before. What cannot be told from the letters, such as a letter for a name, is learned from sermons that
were followed before, see `learn.py`. A loose fit says little when many common words have it, so each match is weighed
by how surprising it is.
"""

import difflib
import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field, replace
from functools import cache, lru_cache

from wordfreq import get_frequency_dict

ONES = "zero one two three four five six seven eight nine".split()
TEENS = "ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split()
TENS = "twenty thirty forty fifty sixty seventy eighty ninety".split()
ORDINALS = "first second third fourth fifth sixth seventh eighth ninth tenth".split()
ALOUD = {"1": "one?", "2": "t(?:oo?|wo)", "4": "fo(?:u?r|re)", "8": "(?:eight|ate)"}
"""How a digit sounds within a word."""

ENDINGS = "s es d ed ing er ers ly 's n en ness ful est ion ment y".split()
SMALLEST = 2e-4
"""No match is taken for more surprising than this, one in so many words."""
COMMON = 30_000
WRITTEN_OUT = 1e-6
"""A word said at least so often is taken as it stands."""


@lru_cache(maxsize=1)
def frequencies() -> dict[str, float]:
    """The commonest words and how often each is said. What has no vowel ("ppl") is written, not said."""
    top = sorted(get_frequency_dict("en").items(), key=lambda each: -each[1])
    return {w: f for w, f in top[:COMMON] if re.fullmatch(r"[a-z][a-z']*", w) and re.search("[aeiouy]", w)}


def plain(word: str) -> str:
    return re.sub(r"[^a-z0-9']", "", word.lower().replace("’", "'")).strip("'")


def number(digits: str) -> list[str]:
    """As it is said in a Bible reference: 37 is "thirty seven"."""
    n = int(digits)
    if n < 10:
        return [ONES[n]]
    if n < 20:
        return [TEENS[n - 10]]
    if n < 100:
        return [TENS[n // 10 - 2]] + ([ONES[n % 10]] if n % 10 else [])
    if len(digits) == 3:
        return [ONES[n // 100], "hundred"] + (number(str(n % 100)) if n % 100 else [])
    return []


def pieces(heard: str) -> list[str]:
    """The words that were heard one by one, and each as it is said, for one recognizer writes "verse fifteen" and
    another "verse 15"."""
    found = []
    for word in heard.replace("-", " ").replace("–", " ").split():
        shape = re.fullmatch(r"(\W*)(\d{1,4})(?:[:.](\d{1,3}))?(\W*)", word)
        said = []
        if shape:
            years = len(shape[2]) == 4 and shape[2][2:] != "00"
            said = [*number(shape[2][:2]), *number(shape[2][2:])] if years else number(shape[2])
            said += number(shape[3]) if said and shape[3] else []
        if said:
            found += [*said[:-1], said[-1] + shape[4]]
        elif plain(word):
            found.append(word)
    return found


def atoms(shown: str) -> list[str]:
    """The pieces of one word of the script that are each said on their own: "fan/follwr?" is two. A sign, such as a
    heart, is a piece too: what it stands for can be learned."""
    text = shown.replace("’", "'")
    if re.fullmatch(r"\W*\w/\w{0,2}\W*", text):  # "w/", "b/c"
        return [plain(text)]
    found: list[str] = []
    for piece in re.findall(r"[\w']+|&|[^\w\s!-/:-;?@\[-`{-~‐-‧‹›…•«»]", text):
        word = plain(piece)
        ordinal = re.fullmatch(r"(\d|10)(?:st|nd|rd|th)", word)
        if piece == "&":
            found.append("and")
        elif not word:
            if not piece.strip("'_"):
                continue
            found.append(piece)
        elif ordinal and word[0] != "0":
            found.append(ORDINALS[int(ordinal[1]) - 1])
        elif word.isdigit() and word not in ALOUD:
            found += number(word)
        else:
            found.append(word)
    return found


def _in_order(sounds: list[str]) -> str:
    """Each at the first place it can be, so that a long word is not tried in every way there is."""
    return "".join([sounds[0], *(f"(?:(?!{sound}).)*{sound}" for sound in sounds[1:])])


@lru_cache(4000)
def _rules(atom: str) -> list[tuple[re.Pattern[str], float]]:
    """Patterns for the words that `atom` can stand for, best first, and how well each fits."""
    bare = atom.replace("'", "")
    ends = "|".join(ENDINGS)
    whole = [(re.compile(re.escape(atom)), 1.0), (re.compile(f"{re.escape(atom)}(?:{ends})"), 0.5)]
    if not re.fullmatch("[a-z0-9]+", bare):
        return whole[:1]
    aloud = [ALOUD.get(letter, letter) for letter in bare]
    if len(bare) == 1:
        return whole[:1] + ([(re.compile(aloud[0]), 1.0)] if bare in ALOUD else [(re.compile(bare + "[a-z']*"), 0.3)])
    if frequencies().get(atom, 0) > WRITTEN_OUT:
        begun = [(re.compile(re.escape(bare) + "[a-z']*"), 0.1)] if len(bare) > 2 else []
        return whole[: 1 if len(bare) < 3 else 2] + begun
    return whole + [
        (re.compile("".join(aloud) + "[a-z']*"), 1.0),
        (re.compile(f"{_in_order(aloud[:-1])}.*{aloud[-1]}(?:{ends})?"), 0.8),
        (re.compile(f"{_in_order(aloud)}.*"), 0.3),
    ]


def _fit(atom: str, word: str) -> float:
    return next((fit for rule, fit in _rules(atom) if rule.fullmatch(word)), 0.0)


def _first(atom: str) -> str:
    return ALOUD.get(atom[0], atom)[0]


@lru_cache(4000)
def _usual(atom: str) -> Mapping[str, float]:
    """The words that people say and that fit. This takes long, and does not change with what is learned."""
    return {word: fit for word in _begin().get(_first(atom), ()) if (fit := _fit(atom, word))}


@cache
def _begin() -> Mapping[str, list[str]]:
    begin: dict[str, list[str]] = {}
    for word in frequencies():
        begin.setdefault(word[0], []).append(word)
    return begin


RARE = 1e-6


@dataclass(frozen=True)
class Learned:
    """What is known of a speaker from other sermons, see `learn.py`."""

    means: Mapping[str, Mapping[str, float]] = field(default_factory=dict)
    """For a piece of a script, the words it was found to stand for and how well each fits."""
    said: Mapping[str, int] = field(default_factory=dict)
    """How many times each word was said."""
    leads: Mapping[str, float] = field(default_factory=dict)
    """What is said when a new slide comes, see `leads.py`,"""
    verses: Mapping[str, float] = field(default_factory=dict)
    """and what when it is one with verses."""

    def often(self) -> Mapping[str, float]:
        """How often each word is said: as people say it, and with every sermon more as this speaker does."""
        everybody = frequencies()
        if not self.said:
            return everybody
        words = sum(self.said.values())
        both = dict.fromkeys([*everybody, *(word for word, times in self.said.items() if word and times >= 3)])
        return {word: (self.said.get(word, 0) + PEOPLE * everybody.get(word, RARE)) / (words + PEOPLE) for word in both}


PEOPLE = 20_000
"""So many words of a speaker count as much as how everybody talks."""


def together(learned: Learned | None, said: Iterable[tuple[str, tuple[str, ...]]]) -> Learned | None:
    """What was learned, and what somebody wrote down, which counts for sure."""
    means = {piece: dict.fromkeys(map(plain, words), 1.0) for name, words in said for piece in atoms(name)}
    if not means:
        return learned
    known = learned or Learned({}, {})
    return replace(known, means={**known.means, **means})


class Lexicon:
    """For the different atoms of one script: how much likelier each is than chance when a word is heard."""

    def __init__(self, distinct: list[str], learned: Learned | None = None):
        learned = learned or Learned()
        self.distinct = distinct
        self._learned = [learned.means.get(atom, {}) for atom in distinct]
        self._chance: list[float] = []
        self._said: dict[str, list[tuple[int, float]]] = {}
        often = self.often = learned.often()
        own = [word for word in often if word not in frequencies()]
        for i, atom in enumerate(distinct):
            fits = {**_usual(atom), **{word: _fit(atom, word) for word in own if word[0] == _first(atom)}}
            for word, fit in self._learned[i].items():
                fits[word] = max(fit, fits.get(word) or _fit(atom, word))
            mass = sum(fit * often.get(word, RARE) for word, fit in fits.items())
            chance = max(mass, SMALLEST)
            self._chance.append(chance)
            for word, fit in fits.items():
                if fit:
                    self._said.setdefault(word, []).append((i, fit / chance))

    def hear(self, word: str) -> list[tuple[int, float]]:
        """The atoms that `word` fits, each with how many times likelier it is there than anywhere."""
        if word not in self._said:
            found = []
            for i, atom in enumerate(self.distinct):
                fit = _fit(atom, word)
                if not fit and len(word) >= 5 and len(atom) >= 5:  # misheard
                    alike = difflib.SequenceMatcher(None, word, atom)
                    fit = 0.3 if alike.quick_ratio() >= 0.8 and alike.ratio() >= 0.8 else 0.0
                if fit:
                    found.append((i, fit / self._chance[i]))
            self._said[word] = found
        return self._said[word]
