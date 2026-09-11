"""Configuration loader and dataclasses for all Seeker subsystems."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

import yaml


@dataclass
class AudioConfig:
    """Hardware audio capture configuration."""

    device_name: str = "default"
    device_index: int | None = None
    sample_rate: int = 16_000
    channels: int = 1
    chunk_duration_ms: int = 32
    queue_max_size: int = 100
    input_gain_db: float = 0.0
    audio_file: str | None = None
    play_audio: bool = False
    is_gemini_speaking: bool = False
    play_speed: float = 1.0

    @property
    def chunk_frames(self) -> int:
        """Number of PCM frames per chunk."""
        return int(self.sample_rate * (self.chunk_duration_ms / 1000))

    @property
    def chunk_bytes(self) -> int:
        """Byte size of each chunk (16-bit mono)."""
        return self.chunk_frames * 2 * self.channels


@dataclass
class GeminiConfig:
    """Gemini Multimodal Live API configuration."""

    api_key: str = ""
    # Stable alias for the 2.5 native-audio Live model. The dated preview
    # `...native-audio-09-2025` was removed 2026-03-19; pin to the stable alias
    # (not a dated snapshot) to avoid mid-deployment breakage. Verify against the
    # current Gemini model list before deploying. NOTE: 2.5 native-audio is the
    # only Gemini tier that supports NON_BLOCKING/SILENT async tool calls, which
    # Seeker relies on — do not "upgrade" to 3.1 Flash Live without confirming
    # its synchronous tool calls don't stall the fire-and-forget trigger.
    model: str = "models/gemini-live-2.5-flash-native-audio"
    endpoint: str = (
        "wss://generativelanguage.googleapis.com/ws/"
        "google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent"
    )
    target_tokens: int = 100_000
    reconnect_max_backoff_s: float = 8.0
    play_audio_response: bool = False


@dataclass
class OpenAIConfig:
    """OpenAI Realtime API configuration.

    The realtime session runs with server turn detection DISABLED — Seeker owns
    the decision clock (the "conductor"):

      * ``conductor``   — turn_detection off; Seeker commits audio and requests
                          a decision on its own cadence (gpt-realtime today).
      * ``server_vad``  — the API's VAD segments turns (A/B baseline only;
                          reproduces the Gemini failure mode on music).
      * ``full_duplex`` — no commits, no ticks; experiments only. GPT-Live-1
                          is a separate API surface — use ``provider:
                          openai_live`` (:class:`LiveConfig`) for it.
    """

    api_key: str = ""
    model: str = "gpt-realtime-2.1"
    # Streaming input transcription (the perception plane / tracker feed).
    # gpt-live-transcribe (2026-07) succeeds gpt-realtime-whisper at the same
    # price and accepts keyword biasing; whisper remains selectable.
    transcribe_model: str = "gpt-live-transcribe"
    transcribe_language: str = "en"
    transcribe_delay: str = "low"  # minimal|low|medium|high (gpt-realtime-whisper only)
    # Keyword hints bias the ASR toward terms it is about to hear. Operator
    # terms are always sent; up to `transcribe_auto_keywords` more are derived
    # from the deck (section labels, proper nouns, distinctive lyric words).
    transcribe_keywords: list[str] = field(default_factory=list)
    transcribe_auto_keywords: int = 60
    # Free-form context for the transcriber (gpt-live-transcribe only).
    transcribe_prompt: str = ""
    base_url: str = "wss://api.openai.com/v1/realtime"
    # Realtime API PCM16 audio is 24 kHz mono; capture audio is resampled if needed.
    sample_rate: int = 24_000
    turn_mode: str = "conductor"
    # Board feeds in a reverberant room benefit from far-field noise reduction.
    noise_reduction: str = "far_field"  # near_field|far_field|"" (off)
    # Realtime reasoning effort — decisions must be fast, not deep.
    reasoning_effort: str = "low"
    # Conductor cadence: never decide faster than min, never slower than max.
    tick_min_interval_s: float = 0.9
    tick_max_interval_s: float = 2.5
    # How often committed audio becomes conversation items (and transcription).
    commit_interval_s: float = 0.8
    # Never commit less than this much audio (the API rejects tiny buffers).
    min_commit_ms: int = 160
    # A decision is a tool call or the word HOLD — cap the output accordingly.
    max_response_tokens: int = 64
    reconnect_max_backoff_s: float = 8.0
    # Cache-friendly server-side truncation for 60–120 min services.
    truncation_retention_ratio: float = 0.8
    post_instructions_token_limit: int = 8_000
    # Hard 60-min session cap upstream: rotate proactively before it.
    session_rotate_s: float = 3_000.0
    # Song-mode fusion: the lexical tracker may fire verbatim lyric matches
    # directly (still routed through evaluate_trigger) without waiting a tick.
    tracker_autofire: bool = True
    tracker_autofire_confidence: float = 0.9
    # …but only when it beats every rival hypothesis (repeat vs next vs jump)
    # by this score margin; near-ties are escalated to the model instead.
    tracker_autofire_margin: float = 0.08
    # Minimum spacing between [TRACKER] hint items injected into the model's
    # context (candidate shortlists, repeat-cue alerts).
    hint_cooldown_s: float = 4.0


@dataclass
class LiveConfig:
    """GPT-Live-1 (``v1/live/sessions``) configuration — ``provider: openai_live``.

    The full-duplex frontend never calls functions itself: it hears the audio
    and decides *when* to delegate; a backend Responses model holding the
    manuscript selects the slide via ``trigger_presentation_slide``, which
    Seeker still executes behind ``evaluate_trigger``. Seeker can also tick
    that backend on its own clock (``response.create``) when the tracker
    senses a boundary. See docs/research/gpt-live-1-api.md.
    """

    api_key: str = ""
    model: str = "gpt-live-1"
    base_url: str = "wss://api.openai.com/v1/live/sessions"
    # The decision brain behind the voice frontend. Luna is the cost tier;
    # escalate to gpt-5.6-terra if decisions are wrong rather than slow.
    backend_model: str = "gpt-5.6-luna"
    backend_reasoning_effort: str = "none"  # none|minimal|low|… ("" = model default)
    # "priority" selects Fast mode (2x backend token cost; needs project
    # access) — the knob to turn if delegation→fire latency is the problem.
    backend_service_tier: str = ""  # ""|auto|default|flex|priority
    backend_max_output_tokens: int = 64  # a decision is a tool call or HOLD
    # The frontend always produces speech; Seeker discards it. Voice is
    # cosmetic but immutable per session.
    voice: str = "marin"
    # Live WebSocket PCM16 is 16 or 24 kHz; 16 kHz matches capture directly.
    sample_rate: int = 16_000
    # Store the session for a stereo WAV recording (input on the left channel)
    # — eval-harness material. Storage must be enabled for the project.
    store: bool = False
    # Client-driven backend ticks: at most this often, on tracker boundaries…
    tick_min_interval_s: float = 0.9
    # …and optionally on a cadence while new transcript arrives (0 = off; the
    # frontend's own delegations are the primary clock).
    tick_max_interval_s: float = 0.0
    # Transcript deltas are buffered this long before feeding the tracker.
    transcript_flush_s: float = 0.6
    # Rotate to a fresh session this long before the server's expires_at.
    session_rotate_margin_s: float = 120.0
    reconnect_max_backoff_s: float = 8.0
    # Song-mode tracker fusion (same semantics as OpenAIConfig).
    tracker_autofire: bool = True
    tracker_autofire_confidence: float = 0.9
    tracker_autofire_margin: float = 0.08
    hint_cooldown_s: float = 4.0


@dataclass
class ProPresenterConfig:
    """ProPresenter 7 network API configuration."""

    host: str = "127.0.0.1"
    port: int = 50001
    protocol: str = "http"
    timeout_s: float = 2.0
    use_sequential_trigger: bool = True
    health_check_interval_s: float = 30.0
    ws_password: str = ""
    sermon_uuid: str = ""
    # Closed-loop / safety controls
    # If True, the pre-flight check fires test slides — VISIBLE on the live deck.
    preflight_trigger_test: bool = False
    # How often the reconcile loop reads the actual on-screen slide (seconds).
    drift_poll_interval_s: float = 2.0
    # After a human override, suppress agent triggers for this long (seconds).
    auto_yield_cooldown_s: float = 5.0
    # Max slides the agent may jump per trigger (0 = unlimited; sequential modes only).
    max_slide_jump: int = 0

    @property
    def base_url(self) -> str:
        return f"{self.protocol}://{self.host}:{self.port}"


@dataclass
class OperatorConfig:
    """Operator HTTP control server configuration."""

    http_port: int = 8080
    http_host: str = "127.0.0.1"


@dataclass
class LoggingConfig:
    """Logging configuration."""

    level: str = "INFO"
    file: str = "seeker.log"
    console: bool = True
    latency_tracking: bool = True


@dataclass
class PromptConfig:
    """Prompt template and manuscript configuration."""

    template: str = "prompts/v1.0_baseline.txt"
    song_template: str = "prompts/v1.1_worship.txt"
    # Templates written for the OpenAI conductor regime (tick → tool or HOLD).
    openai_template: str = "prompts/v2.0_sermon_openai.txt"
    openai_song_template: str = "prompts/v2.0_worship_openai.txt"
    # GPT-Live frontend instructions (delegation policy, no manuscript); the
    # openai_* templates above become the backend prompt in that provider.
    live_frontend_template: str = "prompts/v3.0_live_frontend_sermon.txt"
    live_frontend_song_template: str = "prompts/v3.0_live_frontend_worship.txt"
    manuscript: str = ""
    mode: str = "sermon"
    anticipation_seconds: float = 1.0
    arrangement_pdf: str = ""


@dataclass
class SeekerConfig:
    """Top-level configuration aggregating all subsystem configs."""

    # Which realtime brain drives the slides: "openai" (the conductor),
    # "openai_live" (GPT-Live-1 frontend + Responses backend), or the legacy
    # "gemini" path.
    provider: str = "openai"
    audio: AudioConfig = field(default_factory=AudioConfig)
    openai: OpenAIConfig = field(default_factory=OpenAIConfig)
    openai_live: LiveConfig = field(default_factory=LiveConfig)
    gemini: GeminiConfig = field(default_factory=GeminiConfig)
    propresenter: ProPresenterConfig = field(default_factory=ProPresenterConfig)
    operator: OperatorConfig = field(default_factory=OperatorConfig)
    logging: LoggingConfig = field(default_factory=LoggingConfig)
    prompt: PromptConfig = field(default_factory=PromptConfig)


def _resolve_env_vars(value: str) -> str:
    """Replace ${ENV_VAR} references with their environment values."""
    if isinstance(value, str) and value.startswith("${") and value.endswith("}"):
        env_key = value[2:-1]
        return os.environ.get(env_key, "")
    return value


def _apply_dict(target: object, data: dict) -> None:
    """Apply a dict of values onto a dataclass instance, resolving env vars."""
    for key, value in data.items():
        if hasattr(target, key):
            if isinstance(value, str):
                value = _resolve_env_vars(value)
            setattr(target, key, value)


def load_config(path: str | Path) -> SeekerConfig:
    """Load configuration from a YAML file.

    Environment variables in the form ``${VAR_NAME}`` are resolved automatically.
    """
    path = Path(path)
    if not path.exists():
        raise FileNotFoundError(f"Config file not found: {path}")

    with path.open() as f:
        raw = yaml.safe_load(f) or {}

    config = SeekerConfig()

    if isinstance(raw.get("provider"), str):
        config.provider = raw["provider"].strip().lower()

    section_map = {
        "audio": config.audio,
        "openai": config.openai,
        "openai_live": config.openai_live,
        "gemini": config.gemini,
        "propresenter": config.propresenter,
        "operator": config.operator,
        "logging": config.logging,
        "prompt": config.prompt,
    }

    for section_name, section_obj in section_map.items():
        if section_name in raw and isinstance(raw[section_name], dict):
            _apply_dict(section_obj, raw[section_name])

    return config
