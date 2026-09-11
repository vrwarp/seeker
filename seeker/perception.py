"""Perception-plane pieces shared by every OpenAI-backed brain.

Two things live here because they are provider-independent:

  * :class:`TrackerFusionMixin` — fuses the deterministic
    :class:`~seeker.position_tracker.PositionTracker` into a realtime session:
    boundary ticks, song-mode autofire, repeat-cue and twin-section hints,
    client-held slide state, and operator-override re-anchoring. The mixin
    only needs the host to provide ``_post_state_item`` (how a text note
    reaches the model on that provider's wire).
  * :func:`derive_keywords` — turns the deck into transcription keyword
    hints, so the ASR is biased toward the lyrics, section names, and proper
    nouns it is about to hear instead of guessing at them.
"""

from __future__ import annotations

import asyncio
import re
import time
from typing import Any

from seeker.position_tracker import PositionTracker, detect_repeat_cue

TOOL_NAME = "trigger_presentation_slide"

_WORD_RE = re.compile(r"[A-Za-z][A-Za-z'\-]+")
# Words that end a sentence; the next capitalized word is not a proper noun.
_SENTENCE_END_RE = re.compile(r"[.!?\n]\s*$")
# Common words that are long enough to pass the length filter but carry no
# recognition value as hints.
_STOPWORDS = frozenset(
    """
    about above after again against almost already always another anyone
    anything around because become before behind being believe between
    beyond called cannot coming could during either enough every
    everyone everything father forever further getting giving having
    himself little looking making might morning mother myself nothing
    number others people please rather really should something sometimes
    started still taking themselves there these thing things think those
    though thought through together toward under until where whether
    which while without wonderful would yourself
    """.split()
)


def _sanitize_keyword(term: str) -> str:
    # The Realtime API rejects a session update if a keyword contains angle
    # brackets or line breaks.
    return re.sub(r"[<>\r\n]+", " ", term).strip()


def derive_keywords(
    blocks: list[tuple[int, str, str]],
    *,
    limit: int,
    extra: list[str] | None = None,
) -> list[str]:
    """Build a keyword-hint list for streaming transcription.

    Priority order: operator-supplied ``extra`` terms, then section labels,
    then proper nouns (capitalized words that do not start a sentence — names
    of people, places, books of the Bible), then long, uncommon words in
    first-seen order. Deduplicated case-insensitively and capped at *limit*;
    ``limit <= 0`` disables deck-derived terms but keeps ``extra``.
    """
    ordered: list[str] = []
    seen: set[str] = set()

    def add(term: str) -> None:
        term = _sanitize_keyword(term)
        key = term.lower()
        if term and key not in seen:
            seen.add(key)
            ordered.append(term)

    for term in extra or []:
        add(term)
    if limit <= 0:
        return ordered

    labels: list[str] = []
    proper: list[str] = []
    long_words: list[str] = []
    for _, text, label in blocks:
        if label:
            labels.append(label)
        for match in _WORD_RE.finditer(text):
            word = match.group(0)
            at_sentence_start = match.start() == 0 or bool(
                _SENTENCE_END_RE.search(text[: match.start()])
            )
            lowered = word.lower()
            if word[0].isupper() and not at_sentence_start:
                proper.append(word)
            elif len(lowered) >= 6 and lowered not in _STOPWORDS:
                long_words.append(lowered)

    budget = len(ordered) + limit
    for term in [*labels, *proper, *long_words]:
        if len(ordered) >= budget:
            break
        add(term)
    return ordered


class TrackerFusionMixin:
    """Fuse the lexical tracker into a realtime session.

    Host requirements: ``tracker``, ``mode``, ``tool_handler``, ``stats`` (with
    ``tracker_fires``), ``config`` (``tracker_autofire``,
    ``tracker_autofire_confidence``, ``tracker_autofire_margin``,
    ``hint_cooldown_s``), the flags ``_boundary_tick``, ``_last_hint_at``,
    ``_slide_state_text``, ``_running``, ``_ws``, and an async
    ``_post_state_item(text)`` that delivers a note to the model.
    """

    tracker: PositionTracker | None
    mode: str
    tool_handler: Any
    stats: dict[str, Any]
    config: Any
    _boundary_tick: bool
    _last_hint_at: float
    _slide_state_text: str
    _running: bool
    _ws: Any

    async def _post_state_item(self, text: str) -> None:  # pragma: no cover - host provides
        raise NotImplementedError

    async def _on_transcript(self, transcript: str) -> None:
        if self.tracker is None:
            return

        # Spoken leader cues ("one more time!") precede ad-lib repeats that no
        # arrangement predicts — warn the model and make it think now.
        cue = detect_repeat_cue(transcript) if self.mode == "song" else None

        self.tracker.feed(transcript)
        proposal = self.tracker.propose()

        if (
            proposal is not None
            and self.mode == "song"
            and self.config.tracker_autofire
            and proposal.confidence >= self.config.tracker_autofire_confidence
            and proposal.margin >= self.config.tracker_autofire_margin
        ):
            # Verbatim lyric evidence with a clear win over every rival
            # hypothesis (including repeats and off-plan jumps): fire without
            # waiting for a tick. The handler still applies every
            # evaluate_trigger guard.
            result = await self.tool_handler.handle(
                TOOL_NAME,
                {"next_slide_index": proposal.index, "section_label": proposal.reason},
            )
            if result.get("ok"):
                self.stats["tracker_fires"] += 1
                self._record_slide(proposal.index, source=f"tracker:{proposal.reason}")
                await self._post_state_item(self._slide_state_text)
            return

        if cue:
            self._boundary_tick = True
            await self._post_hint(
                f"[TRACKER] Leader cue heard: '{cue}'. Expect an ad-lib repeat of the "
                "current section even if the arrangement moves on — follow the singing."
            )
            return

        # Strong-but-ambiguous evidence (near-tie with a twin section or the
        # current slide → propose() returned None, or a proposal too close to
        # a rival to autofire): escalate to the model with the shortlist —
        # it can hear what text cannot show.
        strong_ambiguity = False
        if proposal is None and self.mode == "song" and self.tracker.arrangement:
            movers = [h for h in self.tracker.hypotheses() if h.reason != "current"]
            strong_ambiguity = bool(movers) and (
                movers[0].evidence >= self.tracker.propose_threshold
            )

        if proposal is not None or strong_ambiguity:
            self._boundary_tick = True
            await self._post_hint(self._format_hypotheses_hint())
        elif self.tracker.near_boundary():
            self._boundary_tick = True

    def _format_hypotheses_hint(self) -> str:
        assert self.tracker is not None
        top = [h for h in self.tracker.hypotheses() if h.evidence > 0.4][:3]
        if not top:
            return ""
        listing = "; ".join(
            f"slide {h.index}"
            + (f" '{h.label}'" if h.label else "")
            + f" ({h.reason}, {h.evidence:.2f})"
            for h in top
        )
        return (
            f"[TRACKER] The lyrics being sung match more than one slide: {listing}. "
            "Decide by ear (arrangement order, band cues, which repeat this is)."
        )

    async def _post_hint(self, text: str) -> None:
        """Inject a rate-limited advisory item for the model's next decision."""
        if not text:
            return
        now = time.monotonic()
        if now - self._last_hint_at < self.config.hint_cooldown_s:
            return
        self._last_hint_at = now
        await self._post_state_item(text)

    def _record_slide(self, index: int, source: str) -> None:
        label = ""
        if self.tracker is not None:
            self.tracker.anchor(index)
            label = self.tracker.label_for(index)
        label_part = f" ({label})" if label else ""
        self._slide_state_text = (
            f"[STATE] Slide {index}{label_part} is now on screen (via {source})."
        )

    def notify_external_slide_change(self, index: int) -> None:
        """A human moved the deck: re-anchor and tell the model to yield."""
        if self.tracker is not None:
            self.tracker.anchor(index)
        self._slide_state_text = f"[STATE] Operator manually moved to slide {index}."
        if self._running and self._ws is not None:
            asyncio.ensure_future(
                self._post_state_item(
                    f"{self._slide_state_text} Re-anchor to it and hold until the "
                    "audio clearly moves on."
                )
            )
