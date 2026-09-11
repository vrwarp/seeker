"""Tests for the GPT-Live-1 session (no network)."""

from __future__ import annotations

import asyncio
import json
import time
from typing import Any

import pytest

from seeker.config import LiveConfig
from seeker.live_session import LiveSession
from seeker.position_tracker import PositionTracker


class FakeWebSocket:
    """Captures sent events; serves scripted incoming events."""

    def __init__(self) -> None:
        self.sent: list[dict] = []
        self._incoming: asyncio.Queue[str] = asyncio.Queue()

    def feed(self, event: dict) -> None:
        self._incoming.put_nowait(json.dumps(event))

    async def send(self, data: str) -> None:
        self.sent.append(json.loads(data))

    async def recv(self) -> str:
        return await self._incoming.get()

    async def close(self) -> None:
        pass

    def sent_types(self) -> list[str]:
        return [m["type"] for m in self.sent]

    def of_type(self, etype: str) -> list[dict]:
        return [m for m in self.sent if m["type"] == etype]


class RecordingToolHandler:
    def __init__(self, ok: bool = True) -> None:
        self.calls: list[tuple[str, dict]] = []
        self.ok = ok

    async def handle(self, name: str, args: dict[str, Any]) -> dict[str, Any]:
        self.calls.append((name, args))
        return {"ok": self.ok}


def make_session(
    handler: RecordingToolHandler | None = None,
    tracker: PositionTracker | None = None,
    mode: str = "sermon",
    **config_overrides,
) -> tuple[LiveSession, RecordingToolHandler, FakeWebSocket]:
    config = LiveConfig(api_key="test-key", **config_overrides)
    handler = handler or RecordingToolHandler()
    session = LiveSession(
        config,
        asyncio.Queue(),
        handler,
        audio_config=None,
        tracker=tracker,
        mode=mode,
        frontend_instructions="FRONTEND",
    )
    ws = FakeWebSocket()
    session._ws = ws  # bypass network
    session._running = True
    session._configured = True
    return session, handler, ws


def backend_event(inner: dict, delegation_id: str = "item_1") -> dict:
    return {"type": "response.event", "delegation_id": delegation_id, "event": inner}


TOOL = {
    "type": "function",
    "name": "trigger_presentation_slide",
    "description": "Change the slide.",
    "parameters": {"type": "object", "properties": {"next_slide_index": {"type": "integer"}}},
}


class TestSetup:
    @pytest.mark.asyncio
    async def test_session_start_splits_frontend_policy_from_backend_manuscript(self):
        session, _, ws = make_session(backend_service_tier="priority")
        ws.feed(
            {
                "type": "session.started",
                "session": {"id": "live_123", "expires_at": time.time() + 3600},
            }
        )
        await session.send_setup("BACKEND PROMPT WITH MANUSCRIPT", [TOOL])

        start = ws.of_type("session.start")[0]["session"]
        assert start["model"] == "gpt-live-1"
        assert start["instructions"] == "FRONTEND"
        assert start["audio"]["format"] == {"type": "audio/pcm", "rate": 16_000}
        backend = start["delegation"]["responses"]
        assert start["delegation"]["type"] == "responses"
        assert backend["model"] == "gpt-5.6-luna"
        assert backend["instructions"] == "BACKEND PROMPT WITH MANUSCRIPT"
        assert backend["tools"] == [TOOL]
        assert backend["parallel_tool_calls"] is False
        assert backend["max_output_tokens"] == 64
        assert backend["reasoning"] == {"effort": "none"}
        assert backend["service_tier"] == "priority"
        assert "input" not in start  # nothing to re-prime on a first start

        assert session._session_id == "live_123"
        assert session._expires_at is not None
        assert session._configured is True

    @pytest.mark.asyncio
    async def test_backend_tier_and_effort_are_omitted_when_unset(self):
        session, _, ws = make_session(backend_service_tier="", backend_reasoning_effort="")
        ws.feed({"type": "session.started", "session": {"id": "live_3"}})
        await session.send_setup("PROMPT", [])
        backend = ws.of_type("session.start")[0]["session"]["delegation"]["responses"]
        assert "service_tier" not in backend and "reasoning" not in backend

    @pytest.mark.asyncio
    async def test_restart_reprimes_frontend_via_input_and_backend_via_item(self):
        session, _, ws = make_session()
        session._slide_state_text = "[STATE] Slide 7 is now on screen (via model)."
        ws.feed({"type": "session.started", "session": {"id": "live_2"}})
        await session.send_setup("PROMPT", [])

        start = ws.of_type("session.start")[0]["session"]
        seed = start["input"][0]
        assert seed["role"] == "developer"
        assert "Slide 7" in seed["content"][0]["text"]
        items = ws.of_type("response.item.create")
        assert items and "Slide 7" in items[0]["item"]["content"][0]["text"]

    def test_gemini_style_tool_fields_are_dropped(self):
        out = LiveSession._responses_tool({**TOOL, "behavior": "NON_BLOCKING"})
        assert "behavior" not in out
        assert out["type"] == "function" and out["name"] == TOOL["name"]

    def test_runs_audio_receive_and_conduct_loops(self):
        session, _, _ = make_session()
        coros = session.run_coros()
        assert len(coros) == 3
        for c in coros:
            c.close()


class TestBackendToolCalls:
    @pytest.mark.asyncio
    async def test_nested_function_call_is_executed_returned_and_continued(self):
        session, handler, ws = make_session()
        await session._dispatch(
            backend_event(
                {
                    "type": "response.output_item.done",
                    "item": {
                        "type": "function_call",
                        "call_id": "call_1",
                        "name": "trigger_presentation_slide",
                        "arguments": '{"next_slide_index": 3}',
                    },
                }
            )
        )

        assert handler.calls == [("trigger_presentation_slide", {"next_slide_index": 3})]
        output = ws.of_type("response.item.create")[0]["item"]
        assert output["type"] == "function_call_output"
        assert output["call_id"] == "call_1"
        assert json.loads(output["output"]) == {"ok": True}
        # A delegated response waits for its tool result: continue it.
        assert ws.sent_types()[-1] == "response.create"
        assert session.stats["model_fires"] == 1
        assert session._response_active is True

    @pytest.mark.asyncio
    async def test_duplicate_call_ids_fire_once(self):
        session, handler, _ = make_session()
        item = {
            "type": "function_call",
            "call_id": "call_dup",
            "name": "trigger_presentation_slide",
            "arguments": '{"next_slide_index": 1}',
        }
        await session._dispatch(backend_event({"type": "response.output_item.done", "item": item}))
        await session._dispatch(backend_event({"type": "response.output_item.done", "item": item}))
        assert len(handler.calls) == 1

    @pytest.mark.asyncio
    async def test_rejected_trigger_does_not_count_as_fire(self):
        session, _, _ = make_session(handler=RecordingToolHandler(ok=False))
        await session._dispatch(
            backend_event(
                {
                    "type": "response.output_item.done",
                    "item": {
                        "type": "function_call",
                        "call_id": "call_2",
                        "name": "trigger_presentation_slide",
                        "arguments": '{"next_slide_index": 99}',
                    },
                }
            )
        )
        assert session.stats["model_fires"] == 0

    @pytest.mark.asyncio
    async def test_terminal_snapshot_with_empty_output_still_clears_and_counts_usage(self):
        session, _, _ = make_session()
        session._mark_response_active()
        await session._dispatch(
            backend_event(
                {
                    "type": "response.completed",
                    "response": {
                        "output": [],
                        "usage": {
                            "input_tokens": 900,
                            "output_tokens": 12,
                            "input_tokens_details": {"cached_tokens": 850},
                        },
                    },
                }
            )
        )
        assert session._response_active is False
        assert session.stats["backend_input_tokens"] == 900
        assert session.stats["backend_cached_input_tokens"] == 850
        assert session.stats["backend_output_tokens"] == 12

    @pytest.mark.asyncio
    async def test_hold_text_is_counted(self):
        session, _, _ = make_session()
        await session._dispatch(
            backend_event({"type": "response.output_text.done", "text": "HOLD"})
        )
        assert session.stats["holds"] == 1


class TestFrontendEvents:
    @pytest.mark.asyncio
    async def test_delegation_marks_backend_active(self):
        session, _, _ = make_session()
        await session._dispatch(
            {
                "type": "session.delegation.created",
                "offset_ms": 1000,
                "delegation": {"id": "item_9", "type": "delegation", "target": "responses"},
            }
        )
        assert session.stats["delegations"] == 1
        assert session._response_active is True

    @pytest.mark.asyncio
    async def test_output_audio_is_dropped(self):
        session, _, ws = make_session()
        await session._dispatch({"type": "session.output_audio.delta", "delta": "AAAA"})
        assert ws.sent == []

    @pytest.mark.asyncio
    async def test_usage_updates_and_compaction_reprimes_state(self):
        session, _, ws = make_session()
        session._slide_state_text = "[STATE] Slide 4 is now on screen (via model)."
        await session._dispatch(
            {
                "type": "session.usage.updated",
                "usage": {"seconds": 120},
                "context_window": {"usage_ratio": 0.91},
            }
        )
        assert session.stats["session_seconds"] == 120
        assert ws.of_type("session.thinking.append") == []

        await session._dispatch(
            {
                "type": "session.usage.updated",
                "usage": {"seconds": 130},
                "context_window": {"usage_ratio": 0.12},
            }
        )
        await asyncio.sleep(0)
        thinking = ws.of_type("session.thinking.append")
        assert thinking and "Slide 4" in thinking[0]["content"]
        assert thinking[0]["delegation_id"] is None

    @pytest.mark.asyncio
    async def test_context_injection_notice_is_benign(self):
        session, _, _ = make_session()
        await session._dispatch(
            {"type": "error", "error": {"code": "context_injection_incomplete", "message": "x"}}
        )

    @pytest.mark.asyncio
    async def test_expected_close_does_not_reconnect(self):
        session, _, _ = make_session()
        session._closing = True
        await session._dispatch(
            {"type": "session.closed", "reason": "close_requested", "usage": {"seconds": 45.8}}
        )
        assert session.stats["session_seconds"] == 45.8
        assert session._configured is False


class TestClock:
    @pytest.mark.asyncio
    async def test_decision_request_is_a_bare_response_create(self):
        session, _, ws = make_session()
        session._boundary_tick = True
        await session._request_decision()
        assert ws.sent[-1] == {"type": "response.create"}
        assert session._response_active is True
        assert session._boundary_tick is False
        assert session.stats["ticks"] == 1

    @pytest.mark.asyncio
    async def test_transcript_deltas_buffer_then_feed_tracker(self):
        tracker = PositionTracker(blocks=SONG_BLOCKS, arrangement=["Verse 1", "Chorus"])
        session, handler, _ = make_session(tracker=tracker, mode="song")
        for delta in ["my chains ", "are gone I've ", "been set free"]:
            await session._dispatch(
                {
                    "type": "session.input_transcript.delta",
                    "delta": delta,
                    "start_ms": 0,
                    "end_ms": 1,
                }
            )
        assert handler.calls == []  # still buffered
        await session._flush_transcript()
        assert handler.calls and handler.calls[0][1]["next_slide_index"] == 1
        assert session.stats["tracker_fires"] == 1

    @pytest.mark.asyncio
    async def test_long_fragment_flushes_without_waiting(self):
        tracker = PositionTracker(blocks=SONG_BLOCKS, arrangement=["Verse 1", "Chorus"])
        session, _, _ = make_session(tracker=tracker, mode="song")
        await session._dispatch(
            {"type": "session.input_transcript.delta", "delta": "la " * 80}
        )
        assert session._fragment == ""

    @pytest.mark.asyncio
    async def test_stale_backend_response_is_cleared_by_conduct(self):
        session, _, _ = make_session()
        session._mark_response_active()
        session._response_started_at -= LiveSession.RESPONSE_TIMEOUT_S + 1
        task = asyncio.create_task(session.conduct())
        await asyncio.sleep(0.12)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        assert session._response_active is False


SONG_BLOCKS = [
    (0, "Amazing grace how sweet the sound that saved a wretch like me", "Verse 1"),
    (1, "My chains are gone I've been set free my God my Savior has ransomed me", "Chorus"),
]


class TestTrackerFusion:
    @pytest.mark.asyncio
    async def test_state_notes_reach_both_models(self):
        tracker = PositionTracker(blocks=SONG_BLOCKS, arrangement=["Verse 1", "Chorus"])
        session, handler, ws = make_session(tracker=tracker, mode="song")
        await session._on_transcript("my chains are gone I've been set free")

        assert handler.calls and handler.calls[0][1]["next_slide_index"] == 1
        thinking = ws.of_type("session.thinking.append")
        items = ws.of_type("response.item.create")
        assert thinking and "Slide 1" in thinking[0]["content"]
        assert items and "Slide 1" in items[0]["item"]["content"][0]["text"]
        assert items[0]["item"]["role"] == "developer"

    @pytest.mark.asyncio
    async def test_boundary_evidence_requests_a_tick(self):
        tracker = PositionTracker(blocks=SONG_BLOCKS, arrangement=["Verse 1", "Chorus"])
        session, handler, _ = make_session(tracker=tracker, mode="song", tracker_autofire=False)
        await session._on_transcript("that saved a wretch like me")
        assert session._boundary_tick is True
        assert handler.calls == []

    @pytest.mark.asyncio
    async def test_operator_override_reanchors_and_informs_both_models(self):
        tracker = PositionTracker(blocks=SONG_BLOCKS, arrangement=["Verse 1", "Chorus"])
        session, _, ws = make_session(tracker=tracker, mode="song")

        session.notify_external_slide_change(1)
        await asyncio.sleep(0)

        assert tracker.current_index == 1
        assert any(
            "Operator manually moved" in m["content"]
            for m in ws.of_type("session.thinking.append")
        )
        assert any(
            "Operator manually moved" in m["item"]["content"][0]["text"]
            for m in ws.of_type("response.item.create")
        )
