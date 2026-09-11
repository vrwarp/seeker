"""GPT-Live-1 session — a full-duplex frontend with a delegated decision brain.

GPT-Live-1 runs on ``v1/live/sessions``, not the Realtime API, and its
frontend never emits function calls: it listens continuously, decides *when*
to delegate, and a backend Responses model selects the tool. Seeker's planes
map onto that split (see docs/research/gpt-live-1-api.md):

  * The frontend is the act-anytime ears. It hears the band, the breath, the
    build-up, and emits ``session.delegation.created`` at slide boundaries.
    It also talks — the session is billed flat per minute, so its speech
    costs nothing, and nobody hears it because Seeker drops the audio.
  * The backend (``delegation.responses``) holds the manuscript/arrangement in
    its instructions and owns ``trigger_presentation_slide``. Every call still
    arrives here, where the ``evaluate_trigger`` guards sit.
  * Seeker keeps its own tick: when the tracker senses a boundary it queues a
    ``[TRACKER]`` item and sends ``response.create`` — the conductor clock, on
    the same backend the frontend delegates to.
  * Native ``session.input_transcript.delta`` fragments feed the tracker.

Context appends are fire-and-forget on purpose: their acknowledgements wait
for the audio timeline, not the wire, and awaiting them hangs.
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import random
import time
from collections.abc import Coroutine
from typing import Any

import websockets
from websockets.asyncio.client import ClientConnection

from seeker.brain import ToolHandler
from seeker.config import LiveConfig
from seeker.openai_session import LinearResampler
from seeker.perception import TrackerFusionMixin
from seeker.position_tracker import PositionTracker

log = logging.getLogger(__name__)

# Nested Responses events that end a backend run.
_TERMINAL_RESPONSE_EVENTS = (
    "response.completed",
    "response.done",
    "response.failed",
    "response.incomplete",
    "response.cancelled",
)


class LiveSession(TrackerFusionMixin):
    """Manages a GPT-Live-1 WebSocket session as a silent slide brain.

    Responsibilities:
      - Start the session with the frontend policy prompt, 16 kHz PCM, and a
        Responses backend carrying the manuscript and the slide tool.
      - Stream audio continuously; drop the frontend's output audio.
      - Unwrap nested backend events, execute function calls locally, return
        outputs, and continue the backend response.
      - Feed transcript deltas to the tracker; tick the backend on tracker
        boundaries; rotate ahead of ``expires_at`` and reconnect with backoff,
        re-priming the fresh session from client-held state.
    """

    # A backend run that never reports completion must not block ticks forever.
    RESPONSE_TIMEOUT_S = 20.0
    # Buffered transcript text is handed to the tracker at this size regardless
    # of the flush timer, so a long uninterrupted phrase cannot pile up.
    FRAGMENT_FLUSH_CHARS = 160

    def __init__(
        self,
        config: LiveConfig,
        audio_queue: asyncio.Queue[bytes],
        tool_handler: ToolHandler,
        audio_config: Any = None,
        tracker: PositionTracker | None = None,
        mode: str = "sermon",
        frontend_instructions: str = "",
    ) -> None:
        self.config = config
        self.audio_queue = audio_queue
        self.tool_handler = tool_handler
        self.audio_config = audio_config
        self.tracker = tracker
        self.mode = mode
        self.frontend_instructions = frontend_instructions

        self._ws: ClientConnection | None = None
        self._running = False
        self._configured = False
        self._closing = False
        self._reconnect_lock = asyncio.Lock()
        self._system_prompt = ""
        self._tools: list[dict] = []

        src_rate = getattr(audio_config, "sample_rate", config.sample_rate) or config.sample_rate
        self._resampler = LinearResampler(src_rate, config.sample_rate)

        # Session facts from session.started
        self._session_id = ""
        self._expires_at: float | None = None  # unix seconds

        # Decision-clock state
        self._response_active = False
        self._response_started_at = 0.0
        self._boundary_tick = False
        self._transcript_since_decision = False
        self._last_tick_at = 0.0
        self._last_hint_at = 0.0
        self._handled_call_ids: set[str] = set()

        # Transcript delta buffer (fed to the tracker as fragments)
        self._fragment = ""
        self._last_delta_at = 0.0

        # Compaction watch: a sharp drop in context usage means the frontend
        # was replaced and lost appended context.
        self._last_context_ratio: float | None = None

        # Client-held anchor for reconnect/rotation re-priming.
        self._slide_state_text = ""

        # Metrics (surfaced via daemon /api/status)
        self.stats: dict[str, Any] = {
            "ticks": 0,
            "delegations": 0,
            "model_fires": 0,
            "tracker_fires": 0,
            "holds": 0,
            "rotations": 0,
            "backend_input_tokens": 0,
            "backend_cached_input_tokens": 0,
            "backend_output_tokens": 0,
            "session_seconds": 0.0,
            "context_usage_ratio": 0.0,
        }

    # ------------------------------------------------------------------
    # Connection lifecycle
    # ------------------------------------------------------------------

    async def connect(self) -> None:
        """Open the WSS connection to the Live API."""
        headers = {"Authorization": f"Bearer {self.config.api_key}"}
        self._configured = False
        self._closing = False
        self._ws = await websockets.connect(self.config.base_url, additional_headers=headers)
        self._running = True
        self._response_active = False
        self._fragment = ""
        log.info("GPT-Live WebSocket connected (model=%s).", self.config.model)

    async def disconnect(self, reconnecting: bool = False) -> None:
        """Ask the server to finalize, then close the socket."""
        if not reconnecting:
            self._running = False
        self._closing = True
        if self._ws is not None:
            try:
                await self._ws.send(json.dumps({"type": "session.close"}))
            except Exception:
                pass
            try:
                await self._ws.close()
            except Exception:
                pass
            self._ws = None
        self._configured = False
        log.info("GPT-Live WebSocket disconnected.")

    async def send_setup(self, system_prompt: str, tools: list[dict]) -> None:
        """Start the session: frontend policy up front, manuscript in the backend."""
        assert self._ws is not None
        self._system_prompt = system_prompt
        self._tools = tools

        await self._send({"type": "session.start", "session": self._session_config()})
        started = await self._await_event("session.started")
        session = started.get("session", {})
        self._session_id = session.get("id", "")
        expires_at = session.get("expires_at")
        self._expires_at = float(expires_at) if expires_at else None
        self._configured = True
        self._last_tick_at = time.monotonic()
        log.info(
            "Live session %s started (backend=%s, expires in %s).",
            self._session_id or "?",
            self.config.backend_model,
            f"{self._expires_at - time.time():.0f}s" if self._expires_at else "unknown",
        )

        # A fresh session (rotation or reconnect) already carries the client-
        # held anchor in `input` for the frontend; queue it for the backend too.
        if self._slide_state_text:
            await self._queue_backend_item(
                f"Session restarted. {self._slide_state_text} Continue tracking from there."
            )

    def _session_config(self) -> dict[str, Any]:
        cfg = self.config
        responses: dict[str, Any] = {
            "model": cfg.backend_model,
            "instructions": self._system_prompt,
            "tools": [self._responses_tool(t) for t in self._tools],
            "tool_choice": "auto",
            "parallel_tool_calls": False,
            # The API floor is 16; a decision is a tool call or HOLD.
            "max_output_tokens": max(16, cfg.backend_max_output_tokens),
        }
        if cfg.backend_reasoning_effort:
            responses["reasoning"] = {"effort": cfg.backend_reasoning_effort}
        if cfg.backend_service_tier:
            responses["service_tier"] = cfg.backend_service_tier

        session: dict[str, Any] = {
            "model": cfg.model,
            "instructions": self.frontend_instructions,
            "audio": {
                "format": {"type": "audio/pcm", "rate": cfg.sample_rate},
                "output": {"voice": cfg.voice},
            },
            "delegation": {"type": "responses", "responses": responses},
            "store": cfg.store,
        }
        if self._slide_state_text:
            session["input"] = [
                {
                    "type": "message",
                    "role": "developer",
                    "content": [
                        {
                            "type": "input_text",
                            "text": (
                                f"Session restarted. {self._slide_state_text} "
                                "Continue tracking from there."
                            ),
                        }
                    ],
                }
            ]
        return session

    @staticmethod
    def _responses_tool(tool: dict[str, Any]) -> dict[str, Any]:
        """Realtime-style function declarations are Responses-shaped already."""
        out = {"type": "function", "name": tool.get("name", "")}
        for key in ("description", "parameters", "strict"):
            if key in tool:
                out[key] = tool[key]
        return out

    def run_coros(self) -> list[Coroutine[Any, Any, None]]:
        """Long-running coroutines for the daemon to supervise."""
        return [self.stream_audio(), self.receive_messages(), self.conduct()]

    # ------------------------------------------------------------------
    # Audio streaming (egress)
    # ------------------------------------------------------------------

    async def stream_audio(self) -> None:
        """Continuously read capture chunks and append them.

        The frontend needs audio at all times — silence included — and never
        segments it; appends carry no acknowledgement.
        """
        while self._running:
            try:
                pcm = await asyncio.wait_for(self.audio_queue.get(), timeout=1.0)
            except TimeoutError:
                continue
            if self._ws is None or not self._configured:
                continue

            pcm = self._resampler.process(pcm)
            if len(pcm) % 2:
                # PCM16 appends must contain whole samples.
                pcm = pcm[:-1]
            if not pcm:
                continue
            message = {
                "type": "session.input_audio.append",
                "audio": base64.b64encode(pcm).decode("ascii"),
            }
            try:
                await self._ws.send(json.dumps(message))
            except websockets.exceptions.ConnectionClosed:
                log.debug("WebSocket closed during audio append.")
                continue

    # ------------------------------------------------------------------
    # Seeker's own clock: transcript flushing, tracker ticks, rotation
    # ------------------------------------------------------------------

    async def conduct(self) -> None:
        """Flush transcript fragments, tick the backend on boundaries, rotate.

        The frontend's delegations are the primary clock; this loop adds the
        tracker's boundary ticks (and an optional cadence) on top, and rotates
        the session ahead of the server's expiry.
        """
        cfg = self.config
        try:
            while self._running:
                await asyncio.sleep(0.05)
                if self._ws is None or not self._configured or not self._running:
                    continue

                now = time.monotonic()

                if self._fragment and now - self._last_delta_at >= cfg.transcript_flush_s:
                    await self._flush_transcript()

                if self._response_active and (
                    now - self._response_started_at >= self.RESPONSE_TIMEOUT_S
                ):
                    log.warning("Backend response never completed — clearing the active flag.")
                    self._response_active = False

                if (
                    self._expires_at is not None
                    and time.time() >= self._expires_at - cfg.session_rotate_margin_s
                    and not self._response_active
                ):
                    log.info("Rotating session ahead of its expiry.")
                    self.stats["rotations"] += 1
                    await self._reconnect()
                    continue

                since_tick = now - self._last_tick_at
                boundary_due = self._boundary_tick and since_tick >= cfg.tick_min_interval_s
                cadence_due = (
                    cfg.tick_max_interval_s > 0
                    and self._transcript_since_decision
                    and since_tick >= cfg.tick_max_interval_s
                )
                if (boundary_due or cadence_due) and not self._response_active:
                    await self._request_decision()
        except asyncio.CancelledError:
            return

    async def _flush_transcript(self) -> None:
        text = self._fragment.strip()
        self._fragment = ""
        if not text:
            return
        log.info("Hearing: %s", text)
        self._transcript_since_decision = True
        await self._on_transcript(text)

    async def _request_decision(self) -> None:
        """Run the backend on Seeker's clock (any queued [TRACKER] item is in)."""
        if self._ws is None:
            return
        try:
            await self._ws.send(json.dumps({"type": "response.create"}))
        except websockets.exceptions.ConnectionClosed:
            return
        self._mark_response_active()
        self._boundary_tick = False
        self._transcript_since_decision = False
        self._last_tick_at = time.monotonic()
        self.stats["ticks"] += 1

    def _mark_response_active(self) -> None:
        self._response_active = True
        self._response_started_at = time.monotonic()

    # ------------------------------------------------------------------
    # Message reception (ingress)
    # ------------------------------------------------------------------

    async def receive_messages(self) -> None:
        """Listen for server events and dispatch."""
        silence_s = 0
        while self._running:
            # Park while a (re)connect handshake owns the socket.
            if self._ws is None or not self._configured:
                await asyncio.sleep(0.2)
                continue
            try:
                raw = await asyncio.wait_for(self._ws.recv(), timeout=30.0)
                silence_s = 0
            except TimeoutError:
                silence_s += 30
                log.warning("No event from GPT-Live for %ds", silence_s)
                continue
            except websockets.exceptions.ConnectionClosed:
                if not self._running:
                    break
                log.warning("WebSocket closed unexpectedly — reconnecting.")
                await self._reconnect()
                continue

            try:
                event = json.loads(raw)
            except json.JSONDecodeError:
                log.warning("Undecodable event from server.")
                continue
            await self._dispatch(event)

    async def _dispatch(self, event: dict[str, Any]) -> None:
        etype = event.get("type", "")

        if etype == "session.input_transcript.delta":
            delta = event.get("delta", "")
            if delta:
                # Fragments concatenate exactly as received; the tracker
                # tokenizes for itself.
                self._fragment += delta
                self._last_delta_at = time.monotonic()
                if len(self._fragment) >= self.FRAGMENT_FLUSH_CHARS:
                    await self._flush_transcript()
            return

        if etype == "session.output_audio.delta":
            return  # nobody listens to the frontend

        if etype == "session.output_transcript.delta":
            log.debug("Frontend speech: %s", event.get("delta", ""))
            return

        if etype == "session.delegation.created":
            delegation = event.get("delegation", {})
            self.stats["delegations"] += 1
            log.info(
                "Frontend delegated (%s, +%sms).",
                delegation.get("target", "?"),
                event.get("offset_ms", "?"),
            )
            if delegation.get("target") == "responses":
                self._mark_response_active()
            return

        if etype == "response.event":
            await self._on_backend_event(event.get("event") or {})
            return

        if etype == "session.usage.updated":
            self._on_usage(event)
            return

        if etype == "session.closed":
            reason = event.get("reason", "?")
            usage = event.get("usage", {})
            if usage.get("seconds") is not None:
                self.stats["session_seconds"] = usage["seconds"]
            self._configured = False
            if self._running and not self._closing:
                log.warning("Live session closed by server (%s) — reconnecting.", reason)
                await self._reconnect()
            else:
                log.info("Live session closed (%s).", reason)
            return

        if etype == "error":
            err = event.get("error", {})
            code = err.get("code") or ""
            # Appends acknowledge on the audio timeline; a session ending with
            # one still pending is not a fault of ours.
            if code == "context_injection_incomplete":
                log.debug("Live API notice: %s", code)
            else:
                log.error("Live API error: %s", err)
            return

        if etype in (
            "session.started",
            "session.updated",
            "session.instructions.appended",
            "session.thinking.appended",
            "session.commentary.appended",
            "session.input_audio.muted",
            "session.input_audio.unmuted",
            "info",
        ):
            log.debug("Live event: %s", etype)
            return

        log.debug("Unhandled live event type: %s", etype)

    async def _on_backend_event(self, inner: dict[str, Any]) -> None:
        """Handle one nested Responses event from the delegated backend."""
        itype = inner.get("type", "")

        if itype == "response.created":
            self._mark_response_active()
            return

        if itype == "response.output_item.done":
            item = inner.get("item", {})
            if item.get("type") == "function_call":
                await self._handle_function_call(item)
            return

        if itype == "response.output_text.done":
            text = (inner.get("text") or "").strip()
            if text:
                self.stats["holds"] += 1
                log.debug("Decision: %s", text)
            return

        if itype in _TERMINAL_RESPONSE_EVENTS:
            self._response_active = False
            response = inner.get("response", {})
            usage = response.get("usage", {})
            self.stats["backend_input_tokens"] += usage.get("input_tokens", 0)
            self.stats["backend_output_tokens"] += usage.get("output_tokens", 0)
            details = usage.get("input_tokens_details", {})
            self.stats["backend_cached_input_tokens"] += details.get("cached_tokens", 0)
            if itype not in ("response.completed", "response.done"):
                log.warning("Backend response ended with %s: %s", itype, response.get("error"))
            return

        log.debug("Backend event: %s", itype)

    def _on_usage(self, event: dict[str, Any]) -> None:
        seconds = event.get("usage", {}).get("seconds")
        if seconds is not None:
            self.stats["session_seconds"] = seconds
        ratio = event.get("context_window", {}).get("usage_ratio")
        if ratio is None:
            return
        self.stats["context_usage_ratio"] = ratio
        if (
            self._last_context_ratio is not None
            and self._last_context_ratio - ratio >= 0.25
            and self._slide_state_text
        ):
            # The frontend was compacted; its appended state is gone.
            log.info(
                "Context compacted (%.2f → %.2f) — re-priming state.",
                self._last_context_ratio,
                ratio,
            )
            asyncio.ensure_future(self._append_thinking(self._slide_state_text))
        self._last_context_ratio = ratio

    # ------------------------------------------------------------------
    # Tool calls
    # ------------------------------------------------------------------

    async def _handle_function_call(self, item: dict[str, Any]) -> None:
        call_id = item.get("call_id", "")
        if not call_id or call_id in self._handled_call_ids:
            return
        self._handled_call_ids.add(call_id)

        name = item.get("name", "")
        try:
            args = json.loads(item.get("arguments") or "{}")
        except json.JSONDecodeError:
            log.warning("Tool call %s had undecodable arguments.", name)
            args = {}

        log.info("Backend tool call: %s(%s)", name, args)
        result = await self.tool_handler.handle(name, args)

        await self._send_json_safe(
            {
                "type": "response.item.create",
                "item": {
                    "type": "function_call_output",
                    "call_id": call_id,
                    "output": json.dumps(result),
                },
            }
        )
        # A delegated response waits for its tool results and must be
        # continued explicitly; the follow-up is a few tokens at most.
        await self._send_json_safe({"type": "response.create"})
        self._mark_response_active()

        if result.get("ok"):
            self.stats["model_fires"] += 1
            index = args.get("next_slide_index")
            if isinstance(index, int):
                self._record_slide(index, source="model")

    # ------------------------------------------------------------------
    # Context channels (the TrackerFusionMixin wire adapter)
    # ------------------------------------------------------------------

    async def _post_state_item(self, text: str) -> None:
        """Deliver a note to both models: quietly to the frontend, as an item to the backend."""
        if not text:
            return
        await self._append_thinking(text)
        await self._queue_backend_item(text)

    async def _append_thinking(self, text: str) -> None:
        await self._send_json_safe(
            {
                "type": "session.thinking.append",
                "delegation_id": None,
                "content": text,
            }
        )

    async def _queue_backend_item(self, text: str) -> None:
        await self._send_json_safe(
            {
                "type": "response.item.create",
                "item": {
                    "type": "message",
                    "role": "developer",
                    "content": [{"type": "input_text", "text": text}],
                },
            }
        )

    # ------------------------------------------------------------------
    # Reconnect / rotation
    # ------------------------------------------------------------------

    async def _reconnect(self) -> None:
        """Reconnect with backoff and re-prime the fresh session.

        Live sessions cannot be resumed: position lives on the client
        (tracker + slide state text), so a fresh session costs only the
        re-priming developer item. Rotation and a server close can race into
        this; the lock makes the second caller wait for the first.
        """
        if self._reconnect_lock.locked():
            async with self._reconnect_lock:
                return
        async with self._reconnect_lock:
            await self.disconnect(reconnecting=True)
            attempt = 0
            while self._running:
                try:
                    await self.connect()
                    if self._system_prompt:
                        await self.send_setup(self._system_prompt, self._tools)
                    log.info("Reconnected to GPT-Live (attempt %d).", attempt + 1)
                    return
                except Exception as exc:
                    delay = min(
                        2**attempt + random.uniform(0, 1),
                        self.config.reconnect_max_backoff_s,
                    )
                    log.warning(
                        "Reconnect attempt %d failed: %s. Retrying in %.1fs",
                        attempt + 1,
                        exc,
                        delay,
                    )
                    await asyncio.sleep(delay)
                    attempt += 1

    # ------------------------------------------------------------------
    # Internals
    # ------------------------------------------------------------------

    async def _send(self, payload: dict[str, Any]) -> None:
        assert self._ws is not None
        await self._ws.send(json.dumps(payload))

    async def _send_json_safe(self, payload: dict[str, Any]) -> None:
        if self._ws is None:
            return
        try:
            await self._ws.send(json.dumps(payload))
        except websockets.exceptions.ConnectionClosed:
            log.warning("Cannot send %s: WebSocket closed.", payload.get("type"))

    async def _await_event(self, expected_type: str, timeout: float = 15.0) -> dict[str, Any]:
        """Read events until *expected_type* arrives (startup handshake only)."""
        assert self._ws is not None
        deadline = time.monotonic() + timeout
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError(f"Timed out waiting for {expected_type}")
            raw = await asyncio.wait_for(self._ws.recv(), timeout=remaining)
            event = json.loads(raw)
            if event.get("type") == expected_type:
                return event
            if event.get("type") == "error":
                raise RuntimeError(f"Live API error during setup: {event.get('error')}")
            log.debug("Ignoring %s while waiting for %s", event.get("type"), expected_type)
