"""Tests for the shared perception-plane helpers."""

from __future__ import annotations

from seeker.config import OpenAIConfig
from seeker.openai_session import OpenAIRealtimeSession
from seeker.perception import derive_keywords
from seeker.position_tracker import PositionTracker

BLOCKS = [
    (0, "Amazing grace how sweet the sound that saved a wretch like me", "Verse 1"),
    (1, "My chains are gone. My God my Savior has ransomed me", "Chorus"),
    (2, "Paul wrote to the church in Galatia about freedom", ""),
]


class TestDeriveKeywords:
    def test_operator_terms_then_labels_then_proper_nouns_then_long_words(self):
        terms = derive_keywords(BLOCKS, limit=60, extra=["Hosanna"])
        assert terms[:3] == ["Hosanna", "Verse 1", "Chorus"]
        # Proper nouns: capitalized words that don't start a sentence.
        assert "Galatia" in terms and "Savior" in terms
        # Sentence-initial words are not proper nouns…
        assert "Amazing" not in terms and "Paul" not in terms
        # …but long distinctive lyric words are kept, short common ones are not.
        assert "sweet" not in terms and "sound" not in terms
        assert "wretch" in terms and "ransomed" in terms and "freedom" in terms

    def test_limit_caps_deck_terms_but_never_operator_terms(self):
        terms = derive_keywords(BLOCKS, limit=2, extra=["A", "B", "C"])
        assert terms == ["A", "B", "C", "Verse 1", "Chorus"]
        assert derive_keywords(BLOCKS, limit=0, extra=["Only"]) == ["Only"]

    def test_dedupes_and_sanitizes(self):
        terms = derive_keywords([], limit=10, extra=["<Bad>\nTerm", "bad term", "  "])
        assert terms == ["Bad Term"]


class TestConductorTranscriptionConfig:
    def _session(self, **overrides) -> OpenAIRealtimeSession:
        config = OpenAIConfig(api_key="k", **overrides)
        tracker = PositionTracker(blocks=BLOCKS)
        return OpenAIRealtimeSession(config, None, None, tracker=tracker)  # type: ignore[arg-type]

    def test_gpt_live_transcribe_gets_languages_and_keywords(self):
        session = self._session(transcribe_keywords=["Hosanna"], transcribe_prompt="Worship set")
        t = session._transcription()
        assert t["model"] == "gpt-live-transcribe"
        assert t["languages"] == ["en"]
        assert "language" not in t and "delay" not in t
        assert t["keywords"][0] == "Hosanna" and "Galatia" in t["keywords"]
        assert t["prompt"] == "Worship set"

    def test_whisper_keeps_legacy_shape(self):
        session = self._session(transcribe_model="gpt-realtime-whisper", transcribe_prompt="x")
        t = session._transcription()
        assert t == {"model": "gpt-realtime-whisper", "language": "en", "delay": "low"}

    def test_auto_keywords_can_be_disabled(self):
        session = self._session(transcribe_auto_keywords=0)
        assert "keywords" not in session._transcription()
