"""Phase 5 — Main daemon orchestrator and lifecycle manager."""

from __future__ import annotations

import asyncio
import enum
import logging
import re
import time
from pathlib import Path
from typing import Any

import aiohttp
from aiohttp import web

from seeker.audio_capture import create_audio_task
from seeker.brain import RealtimeBrain
from seeker.config import SeekerConfig
from seeker.gemini_session import GeminiSession
from seeker.live_session import LiveSession
from seeker.manuscript_parser import Manuscript, load_manuscript
from seeker.openai_session import OpenAIRealtimeSession
from seeker.position_tracker import PositionTracker
from seeker.prompt_builder import (
    build_frontend_prompt,
    build_system_prompt,
    get_tool_declaration,
    load_prompt_template,
)
from seeker.propresenter_client import ProPresenterClient, ProPresenterToolHandler
from seeker.tracking import TrackingState

log = logging.getLogger(__name__)


async def _normalize_arrangement_with_llm(
    raw_arrangement: str,
    slide_labels: list[str],
    api_key: str,
) -> str:
    """Use Gemini text API to normalize arrangement abbreviations to match slide labels."""
    import aiohttp as _aiohttp

    url = (
        "https://generativelanguage.googleapis.com/v1beta/models/"
        "gemini-2.5-flash:generateContent?key=" + api_key
    )
    prompt = (
        "You are given a raw song arrangement from a PDF and a list of slide section labels "
        "from ProPresenter. Convert the arrangement into a numbered list where each entry uses "
        "the EXACT slide label name from the ProPresenter list. If a section has no matching slide "
        "(like 'Intro' or 'Instrumental'), keep the original name.\n\n"
        "Output ONLY the numbered list, nothing else. Example:\n"
        "1. Intro\n2. Verse 1\n3. Chorus 1\n4. Verse 2\n5. Chorus 1\n\n"
        f"ProPresenter slide labels: {slide_labels}\n\n"
        f"Raw arrangement:\n{raw_arrangement}"
    )
    payload = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {"temperature": 0.0},
    }
    try:
        async with _aiohttp.ClientSession() as session:
            async with session.post(url, json=payload, timeout=_aiohttp.ClientTimeout(total=30)) as resp:
                if resp.status != 200:
                    log.warning("LLM arrangement normalization failed (HTTP %d)", resp.status)
                    return ""
                data = await resp.json()
                text = data["candidates"][0]["content"]["parts"][0]["text"]
                log.info("LLM-normalized arrangement:\n%s", text.strip())
                return text.strip()
    except Exception as exc:
        log.warning("LLM arrangement normalization failed: %r", exc)
        return ""


def _expand_arrangement_abbrev(line: str) -> str:
    """Expand common arrangement abbreviations to match ProPresenter labels."""
    stripped = line.strip()
    # Remove performance notes after " - " (e.g. "V2 - Susanna" → "V2")
    section = re.split(r'\s*-\s+', stripped)[0].strip()
    # Remove modifiers like "x2", "x3", trailing notes in parens
    section = re.sub(r'\s*x\d+', '', section, flags=re.IGNORECASE)
    section = re.sub(r'\s*\(.*?\)', '', section)
    section = section.strip(' ,')
    if not section:
        return ""

    upper = section.upper()

    # Exact/prefix mappings — order matters (longer matches first)
    mappings = [
        # Verse variants
        (r'^V(\d+)$', r'Verse \1'),
        (r'^V$', 'Verse'),
        # Pre-chorus
        (r'^PC(\d*)$', lambda m: f'Pre-Chorus{" " + m.group(1) if m.group(1) else ""}'),
        # Chorus variants: C1A → Chorus 1, C1B → Chorus 1, C2 → Chorus 2, C → Chorus
        (r'^C(\d+)[A-Z]?$', r'Chorus \1'),
        (r'^C$', 'Chorus'),
        # Bridge variants
        (r'^B(\d+)([a-z])?$', lambda m: f'Bridge {m.group(1)}{m.group(2) or ""}'),
        (r'^B$', 'Bridge'),
        # Pass through known full names
        (r'^(Intro|Outro|Instrumental|Interlude|Ending|Turnaround|Bridge|Chorus|Verse).*$', r'\1'),
    ]

    for pattern, repl in mappings:
        m = re.match(pattern, section, re.IGNORECASE)
        if m:
            if callable(repl):
                return repl(m)
            return m.expand(repl)

    # Return as-is if no mapping matched (e.g. quoted lyrics, "Sing a Little Louder")
    return section


def _extract_arrangement(pdf_path: str, song_title: str) -> str:
    """Extract the arrangement for a specific song from an arrangement sheet PDF.

    Returns a numbered section-order list with expanded labels, or empty string.
    """
    try:
        import fitz  # pymupdf
    except ImportError:
        log.warning("pymupdf not installed — cannot read arrangement PDF")
        return ""

    path = Path(pdf_path)
    if not path.exists():
        log.warning("Arrangement PDF not found: %s", pdf_path)
        return ""

    text = ""
    doc = fitz.open(str(path))
    for page in doc:
        text += page.get_text()
    doc.close()

    # Split into song blocks — each starts with a song title line followed by
    # a key in parentheses, e.g. "Freedom (G)" or "1K HALLELUJAHS (D)"
    blocks = re.split(r'\n(?=\S+.*?\([A-G][b#]?\))', text)

    # Find the block whose header best matches the song title
    title_lower = song_title.lower().strip()
    for block in blocks:
        header = block.strip().split('\n')[0].lower()
        # Check if the song title words appear in the header
        if title_lower in header or all(w in header for w in title_lower.split()):
            # Trim: stop at lines that look like a different section (prayer, another song, etc.)
            lines = block.strip().split('\n')
            kept: list[str] = []
            for i, line in enumerate(lines):
                stripped = line.strip()
                if i > 2 and re.match(r'^(.*Prayer|Offering|Benediction|Closing)\b', stripped, re.IGNORECASE):
                    break
                if i > 2 and re.match(r'^.+\s*-\s*[A-G][b#]?$', stripped):
                    break
                kept.append(stripped)

            # Return raw arrangement lines (skip title + lead vocalist header)
            raw_lines = [l for l in kept[2:] if l.strip().strip('\u200b')]
            result = '\n'.join(raw_lines)
            log.info("Raw arrangement for '%s':\n%s", song_title, result)
            return result

    log.warning("No arrangement found for '%s' in PDF", song_title)
    return ""


class DaemonState(enum.Enum):
    INITIALIZING = "initializing"
    DORMANT = "dormant"
    ACTIVATING = "activating"
    STREAMING = "streaming"
    RECONNECTING = "reconnecting"
    ERROR = "error"
    KILLED = "killed"


class SeekerDaemon:
    """Top-level orchestrator that wires all subsystems together."""

    def __init__(self, config: SeekerConfig) -> None:
        self.config = config
        self.state = DaemonState.INITIALIZING

        # Subsystem handles (created on activation)
        self._audio_queue: asyncio.Queue[bytes] | None = None
        self._brain: RealtimeBrain | None = None
        self._http_session: aiohttp.ClientSession | None = None
        self._pp_client: ProPresenterClient | None = None
        self._task_group_tasks: list[asyncio.Task[Any]] = []

        # Shared slide-tracking state (single source of truth for current/commanded slide)
        self._tracking = TrackingState()

        # Metrics
        self.session_start: float | None = None
        self.trigger_latencies: list[float] = []
        self.error_count = 0
        self.override_count = 0

    @property
    def current_slide_index(self) -> int:
        """The slide currently believed to be on screen (observed when possible)."""
        return self._tracking.current_index

    @property
    def total_slides(self) -> int:
        return self._tracking.total_slides

    # ------------------------------------------------------------------
    # Lifecycle
    # ------------------------------------------------------------------

    async def start(self, manuscript_path: str | None = None) -> None:
        """Entry-point: set up operator server, then wait for activation."""
        log.info("Seeker daemon starting...")
        self.state = DaemonState.DORMANT

        if manuscript_path or self.config.prompt.mode == "song":
            await self.activate(manuscript_path)

    async def activate(self, manuscript_path: str | None = None) -> None:
        """Transition from DORMANT → STREAMING."""
        self.state = DaemonState.ACTIVATING
        mode = self.config.prompt.mode

        self._http_session = aiohttp.ClientSession()
        self._pp_client = ProPresenterClient(self.config.propresenter, self._http_session)

        # ProPresenter pre-flight check (read-only by default — never moves the
        # live deck unless the operator explicitly opts in, so activating mid-service
        # cannot cause a visible slide jump).
        log.info("Running ProPresenter pre-flight check...")
        pres = await self._pp_client.get_active_presentation()
        if not pres:
            log.warning("ProPresenter pre-flight check failed: no active presentation found.")
        elif self.config.propresenter.preflight_trigger_test:
            test_indices = [i for i in (0, 1, 0) if i < pres.slide_count]
            if test_indices:
                log.warning(
                    "Pre-flight TRIGGER test enabled — moving live slides: %s", test_indices
                )
                for idx in test_indices:
                    success = await self._pp_client.trigger_index(pres.uuid, idx)
                    if not success:
                        log.error("Failed to trigger slide %d during pre-flight check.", idx)
                        break
                    await asyncio.sleep(0.5)
        else:
            log.info(
                "Pre-flight OK: '%s' (%d slides). Trigger test skipped "
                "(set propresenter.preflight_trigger_test: true to enable).",
                pres.name,
                pres.slide_count,
            )

        provider = self.config.provider
        # Both OpenAI brains decide from the conductor-regime prompts (tick →
        # tool or HOLD); for GPT-Live that prompt becomes the backend's.
        openai_prompts = provider in ("openai", "openai_live")

        if mode == "song":
            # In song mode, fetch lyrics from ProPresenter
            slides = await self._pp_client.get_presentation_slides()
            manuscript = Manuscript.from_slide_infos(
                slides, title=pres.name if pres else ""
            )
            log.info(
                "Song mode: fetched %d slides from ProPresenter (%s)",
                len(slides),
                manuscript.title,
            )
            template = load_prompt_template(
                self.config.prompt.openai_song_template
                if openai_prompts
                else self.config.prompt.song_template
            )
            tool_decl = get_tool_declaration("song", provider)
            presentation_uuid = pres.uuid if pres else ""

            # Load arrangement
            song_arrangement = ""
            arr_path = self.config.prompt.arrangement_pdf
            if arr_path:
                if arr_path.endswith(".txt"):
                    # Plain text arrangement file — use as-is
                    song_arrangement = Path(arr_path).read_text(encoding="utf-8").strip()
                    log.info("Loaded arrangement from text file:\n%s", song_arrangement)
                else:
                    # PDF arrangement — extract and normalize
                    raw_arrangement = _extract_arrangement(arr_path, manuscript.title)
                    if raw_arrangement:
                        slide_labels = [s.group_name for s in slides]
                        normalized = await _normalize_arrangement_with_llm(
                            raw_arrangement, slide_labels, self.config.gemini.api_key,
                        )
                        if normalized:
                            song_arrangement = normalized
                        else:
                            expanded_lines = [_expand_arrangement_abbrev(l) for l in raw_arrangement.split('\n') if l.strip()]
                            song_arrangement = '\n'.join(f"{i+1}. {l}" for i, l in enumerate(expanded_lines) if l)
        else:
            # Sermon mode: load manuscript from file
            song_arrangement = ""
            presentation_uuid = pres.uuid if pres else ""
            if not manuscript_path:
                raise ValueError("Manuscript path required for sermon mode")
            log.info("Activating with manuscript: %s", manuscript_path)
            manuscript = load_manuscript(manuscript_path)
            template = load_prompt_template(
                self.config.prompt.openai_template
                if openai_prompts
                else self.config.prompt.template
            )
            tool_decl = get_tool_declaration("sermon", provider)

        # Seed shared tracking state. Non-linear jumps (chorus returns, out-of-order
        # scripture) are legitimate in song mode and v1.1 dual-mode manuscripts, so
        # the locality guard is only enforced for plain sequential sermon tracking.
        allow_nonlinear = (mode == "song") or (manuscript.version == "1.1")
        max_jump = self.config.propresenter.max_slide_jump or None
        self._tracking = TrackingState(total_slides=len(manuscript.blocks))
        try:
            observed = await self._pp_client.get_current_slide_index()
            if observed is not None:
                self._tracking.current_index = observed
        except Exception:  # noqa: BLE001 - pre-flight is best-effort
            pass

        system_prompt = build_system_prompt(
            template,
            manuscript,
            anticipation_seconds=(
                self.config.prompt.anticipation_seconds if mode == "song" else None
            ),
            mode=mode if mode == "song" else "",
            song_arrangement=song_arrangement if mode == "song" else "",
        )

        # Create subsystems
        self._audio_queue = asyncio.Queue(maxsize=self.config.audio.queue_max_size)
        tool_handler = ProPresenterToolHandler(
            self._pp_client,
            presentation_uuid,
            state=self._tracking,
            max_jump=max_jump,
            allow_nonlinear=allow_nonlinear,
            auto_yield_cooldown_s=self.config.propresenter.auto_yield_cooldown_s,
        )

        if openai_prompts:
            # The deterministic lexical tracker rides along in both modes: it
            # paces decision ticks, and in song mode may autofire verbatim
            # lyric matches. Sermon content is paraphrased, so no arrangement
            # (and therefore no autofire) is wired there.
            arrangement_lines: list[str] | None = None
            if mode == "song":
                if song_arrangement:
                    arrangement_lines = [
                        line for line in song_arrangement.splitlines() if line.strip()
                    ]
                else:
                    # No arrangement sheet: deck order is the default plan
                    # (still just a prior — the tracker handles ad-lib
                    # repeats and jumps either way).
                    arrangement_lines = []
                    for block in manuscript.blocks:
                        if not arrangement_lines or arrangement_lines[-1] != block.section_label:
                            arrangement_lines.append(block.section_label)
                    arrangement_lines = [label for label in arrangement_lines if label]
            tracker = PositionTracker(
                blocks=[(b.index, b.content, b.section_label) for b in manuscript.blocks],
                arrangement=arrangement_lines or None,
            )
            tracker.anchor(self._tracking.current_index)
            if provider == "openai_live":
                # The frontend gets policy and a deck outline only; the
                # manuscript-bearing system prompt is the backend's.
                frontend_template = load_prompt_template(
                    self.config.prompt.live_frontend_song_template
                    if mode == "song"
                    else self.config.prompt.live_frontend_template
                )
                frontend_instructions = build_frontend_prompt(
                    frontend_template,
                    manuscript,
                    mode=mode if mode == "song" else "",
                    anticipation_seconds=(
                        self.config.prompt.anticipation_seconds if mode == "song" else None
                    ),
                )
                self._brain = LiveSession(
                    self.config.openai_live,
                    self._audio_queue,
                    tool_handler,
                    self.config.audio,
                    tracker=tracker,
                    mode=mode,
                    frontend_instructions=frontend_instructions,
                )
            else:
                self._brain = OpenAIRealtimeSession(
                    self.config.openai,
                    self._audio_queue,
                    tool_handler,
                    self.config.audio,
                    tracker=tracker,
                    mode=mode,
                )
        else:
            self._brain = GeminiSession(
                self.config.gemini, self._audio_queue, tool_handler, self.config.audio
            )

        log.info("Connecting realtime brain (provider=%s)...", provider)
        await self._brain.connect()
        await self._brain.send_setup(system_prompt, [tool_decl])

        self.session_start = time.monotonic()
        self.state = DaemonState.STREAMING
        log.info("Streaming — tracking %d slides.", self.total_slides)

        # Run concurrent tasks
        if self.config.audio.audio_file:
            from seeker.file_audio import create_file_audio_task
            audio_task_coro = create_file_audio_task(self.config.audio, self._audio_queue)
        else:
            audio_task_coro = create_audio_task(self.config.audio, self._audio_queue)

        tasks = [
            asyncio.create_task(audio_task_coro),
            *(asyncio.create_task(coro) for coro in self._brain.run_coros()),
            asyncio.create_task(self._reconcile_loop()),
        ]
        try:
            await asyncio.gather(*tasks)
        finally:
            for t in tasks:
                if not t.done():
                    t.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            await self.deactivate()

    async def _reconcile_loop(self) -> None:
        """Closed-loop drift detection and operator auto-yield.

        Periodically reads the slide that is *actually* on screen and reconciles it
        against what the agent commanded:

          * If the observed slide matches the last agent command, it's just the
            agent's own change being reflected — adopt it as the known position.
          * If the observed slide changed to something the agent did *not* command,
            a human operator moved it. Flag an override, re-anchor to where the
            operator went, and (via ``auto_yield_cooldown_s``) suppress agent
            triggers for a short window so Seeker yields instead of fighting them.

        This is what turns the previously fire-and-forget trigger into a self-correcting
        loop. It is best-effort: ProPresenter read failures are tolerated (the slide
        status endpoint can be unavailable or return nothing), and the loop exits on
        cancellation when the session ends.
        """
        state = self._tracking
        interval = self.config.propresenter.drift_poll_interval_s
        cooldown = self.config.propresenter.auto_yield_cooldown_s
        try:
            while True:
                await asyncio.sleep(interval)
                if self._pp_client is None:
                    continue
                observed = await self._pp_client.get_current_slide_index()
                now = time.monotonic()

                # Clear a stale override once the operator has settled.
                if (
                    state.operator_override
                    and state.override_at is not None
                    and (now - state.override_at) >= cooldown
                ):
                    state.operator_override = False
                    log.info("Auto-yield cooldown elapsed — resuming automatic advance.")

                if observed is None or observed == state.current_index:
                    continue

                if observed == state.commanded_index:
                    # The agent's own slide change, now confirmed on screen.
                    state.current_index = observed
                else:
                    # A human moved the slide. Yield and re-anchor.
                    log.warning(
                        "Operator override detected: on-screen slide %d but agent last "
                        "commanded %d. Yielding for %.1fs and re-anchoring.",
                        observed,
                        state.commanded_index,
                        cooldown,
                    )
                    state.operator_override = True
                    state.override_at = now
                    state.current_index = observed
                    self.override_count += 1
                    if self._brain is not None:
                        self._brain.notify_external_slide_change(observed)
        except asyncio.CancelledError:
            return

    async def deactivate(self) -> None:
        """Gracefully stop streaming and return to DORMANT."""
        log.info("Deactivating...")
        if self._brain:
            await self._brain.disconnect()
        if self._http_session:
            await self._http_session.close()
        self.state = DaemonState.DORMANT
        log.info("Returned to dormant state.")

    async def kill(self) -> None:
        """Emergency stop — sever the model connection immediately."""
        log.warning("KILL SWITCH activated.")
        if self._brain:
            await self._brain.disconnect()
        if self._http_session:
            await self._http_session.close()
        self.state = DaemonState.KILLED
        log.warning("Daemon killed. Manual control restored.")

    # ------------------------------------------------------------------
    # Status
    # ------------------------------------------------------------------

    def get_status(self) -> dict[str, Any]:
        duration = 0.0
        if self.session_start:
            duration = time.monotonic() - self.session_start

        avg_latency = (
            sum(self.trigger_latencies) / len(self.trigger_latencies)
            if self.trigger_latencies
            else 0.0
        )
        last_latency = self.trigger_latencies[-1] if self.trigger_latencies else 0.0

        status = {
            "state": self.state.value,
            "provider": self.config.provider,
            "current_slide_index": self._tracking.current_index,
            "commanded_slide_index": self._tracking.commanded_index,
            "total_slides": self._tracking.total_slides,
            "operator_override": self._tracking.operator_override,
            "override_count": self.override_count,
            "session_duration_s": round(duration, 1),
            "brain_connected": self._brain is not None
            and getattr(self._brain, "_running", False),
            "propresenter_connected": self._pp_client is not None,
            "audio_queue_depth": self._audio_queue.qsize() if self._audio_queue else 0,
            "last_trigger_latency_ms": round(last_latency, 1),
            "avg_trigger_latency_ms": round(avg_latency, 1),
            "errors_count": self.error_count,
        }
        brain_stats = getattr(self._brain, "stats", None)
        if brain_stats:
            status["brain"] = dict(brain_stats)
        return status


# ------------------------------------------------------------------
# Operator HTTP server
# ------------------------------------------------------------------


class OperatorServer:
    """Lightweight HTTP API for operator controls (kill-switch, status, etc.)."""

    def __init__(self, daemon: SeekerDaemon, config: SeekerConfig) -> None:
        self.daemon = daemon
        self.config = config
        self._app = web.Application()
        self._app.router.add_get("/api/status", self._handle_status)
        self._app.router.add_get("/api/health", self._handle_health)
        self._app.router.add_post("/api/activate", self._handle_activate)
        self._app.router.add_post("/api/deactivate", self._handle_deactivate)
        self._app.router.add_post("/api/kill", self._handle_kill)

    async def start(self) -> None:
        runner = web.AppRunner(self._app)
        await runner.setup()
        site = web.TCPSite(
            runner,
            self.config.operator.http_host,
            self.config.operator.http_port,
        )
        await site.start()
        log.info(
            "Operator server listening on %s:%d",
            self.config.operator.http_host,
            self.config.operator.http_port,
        )

    # -- Route handlers --

    async def _handle_status(self, _request: web.Request) -> web.Response:
        return web.json_response(self.daemon.get_status())

    async def _handle_health(self, _request: web.Request) -> web.Response:
        return web.json_response({"ok": True})

    async def _handle_activate(self, request: web.Request) -> web.Response:
        body = await request.json() if request.content_length else {}
        manuscript = body.get("manuscript", self.daemon.config.prompt.manuscript)
        if not manuscript and self.daemon.config.prompt.mode != "song":
            return web.json_response({"error": "No manuscript specified"}, status=400)
        asyncio.create_task(self.daemon.activate(manuscript or None))
        return web.json_response({"status": "activating"})

    async def _handle_deactivate(self, _request: web.Request) -> web.Response:
        await self.daemon.deactivate()
        return web.json_response({"status": "dormant"})

    async def _handle_kill(self, _request: web.Request) -> web.Response:
        await self.daemon.kill()
        return web.json_response({"status": "killed"})
