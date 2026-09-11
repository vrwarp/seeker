"""Phase 3 — Prompt template builder for Gemini system instructions."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from seeker.config import GeminiConfig
from seeker.manuscript_parser import Manuscript

# Default tool declaration for slide triggering
SLIDE_TOOL_DECLARATION: dict[str, Any] = {
    "name": "trigger_presentation_slide",
    "description": (
        "Update the live presentation to the slide."
    ),
    "parameters": {
        "type": "OBJECT",
        "properties": {
            "next_slide_index": {
                "type": "INTEGER",
                "description": (
                    "The 0-based index of the next slide to display."
                ),
            }
        },
        "required": ["next_slide_index"],
    },
    "behavior": "NON_BLOCKING",
}

SONG_SLIDE_TOOL_DECLARATION: dict[str, Any] = {
    "name": "trigger_presentation_slide",
    "description": (
        "Jump to a specific slide in the live presentation. In song mode, "
        "slides can be triggered non-linearly to handle repeated sections "
        "(e.g. returning to the chorus). The next_slide_index is the 0-based "
        "index of the target slide from the manuscript."
    ),
    "parameters": {
        "type": "OBJECT",
        "properties": {
            "next_slide_index": {
                "type": "INTEGER",
                "description": (
                    "The 0-based index of the target slide to display, "
                    "corresponding to the slide_block index in the manuscript."
                ),
            },
            "section_label": {
                "type": "STRING",
                "description": "Section being triggered (e.g. 'Chorus'). For logging only.",
            },
        },
        "required": ["next_slide_index"],
    },
}


# OpenAI Realtime API tool schema: flat function objects with lowercase
# JSON-Schema types (vs Gemini's nested declarations with proto-style types).
OPENAI_SLIDE_TOOL_DECLARATION: dict[str, Any] = {
    "type": "function",
    "name": "trigger_presentation_slide",
    "description": (
        "Change the live presentation to the given slide. Call this the moment "
        "the speaker has moved into the content of that slide."
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "next_slide_index": {
                "type": "integer",
                "description": "The 0-based index of the slide to display.",
            },
        },
        "required": ["next_slide_index"],
    },
}

OPENAI_SONG_SLIDE_TOOL_DECLARATION: dict[str, Any] = {
    "type": "function",
    "name": "trigger_presentation_slide",
    "description": (
        "Change the live lyrics to the given slide. Slides are triggered "
        "non-linearly to follow the arrangement (e.g. returning to a chorus). "
        "Fire so the slide is on screen just BEFORE its first line is sung."
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "next_slide_index": {
                "type": "integer",
                "description": (
                    "The 0-based index of the target slide, matching the "
                    "slide_block index in the manuscript."
                ),
            },
            "section_label": {
                "type": "string",
                "description": "Section being triggered (e.g. 'Chorus'). For logging only.",
            },
        },
        "required": ["next_slide_index"],
    },
}


def get_tool_declaration(mode: str = "sermon", provider: str = "gemini") -> dict[str, Any]:
    """Return the tool declaration for the given mode in the provider's schema."""
    if provider in ("openai", "openai_live"):
        if mode == "song":
            return OPENAI_SONG_SLIDE_TOOL_DECLARATION
        return OPENAI_SLIDE_TOOL_DECLARATION
    if mode == "song":
        return SONG_SLIDE_TOOL_DECLARATION
    return SLIDE_TOOL_DECLARATION


def load_prompt_template(path: str | Path) -> str:
    """Load a prompt template from disk."""
    return Path(path).read_text(encoding="utf-8")


def build_system_prompt(
    template: str,
    manuscript: Manuscript,
    *,
    anticipation_seconds: float | None = None,
    mode: str = "",
    song_arrangement: str = "",
) -> str:
    """Inject the manuscript XML into the prompt template."""
    result = template.replace("{manuscript_xml}", manuscript.to_xml(mode=mode))
    if anticipation_seconds is not None:
        result = result.replace("{anticipation_seconds}", str(anticipation_seconds))
    result = result.replace("{song_arrangement}", song_arrangement)
    return result


def build_deck_outline(manuscript: Manuscript, mode: str = "") -> str:
    """A short outline of the deck for a prompt that must not carry the manuscript.

    Song mode lists every slide's label and opening words — small enough for
    the GPT-Live frontend, and exactly what it needs to hear a boundary
    coming. Sermon mode gives only the shape of the message plus the scripture
    references the preacher may call out.
    """
    if mode == "song":
        lines = []
        for block in manuscript.blocks:
            opening = " ".join(block.content.split())[:60]
            label = f" [{block.section_label}]" if block.section_label else ""
            lines.append(f"- slide {block.index}{label}: {opening}")
        return "\n".join(lines)

    scripture = [b for b in manuscript.blocks if b.block_type == "scripture"]
    teaching = [b for b in manuscript.blocks if b.block_type != "scripture"]
    parts = [f"{len(teaching)} teaching blocks in order"]
    if scripture:
        refs = ", ".join(b.reference for b in scripture if b.reference)
        parts.append(f"{len(scripture)} scripture readings" + (f" ({refs})" if refs else ""))
    return "; ".join(parts) + "."


def build_frontend_prompt(
    template: str,
    manuscript: Manuscript,
    *,
    mode: str = "",
    anticipation_seconds: float | None = None,
) -> str:
    """Fill a GPT-Live frontend template: deck outline and timing, no manuscript."""
    result = template.replace("{deck_outline}", build_deck_outline(manuscript, mode))
    if anticipation_seconds is not None:
        result = result.replace("{anticipation_seconds}", str(anticipation_seconds))
    return result


def build_setup_payload(
    system_prompt: str,
    tools: list[dict[str, Any]],
    config: GeminiConfig,
    resumption_handle: str | None = None,
) -> dict[str, Any]:
    """Construct the full ``BidiGenerateContentSetup`` JSON payload."""
    return {
        "setup": {
            "model": config.model,
            "generationConfig": {
                "responseModalities": ["TEXT"],
                "temperature": 0.0,
            },
            "systemInstruction": {
                "parts": [{"text": system_prompt}],
            },
            "tools": [{"functionDeclarations": tools}],
            "realtimeInputConfig": {
                "mediaResolution": "MEDIA_RESOLUTION_LOW",
            },
            "contextWindowCompression": {
                "slidingWindow": {
                    "targetTokens": config.target_tokens,
                },
            },
            "sessionResumption": {
                "handle": resumption_handle,
            },
        }
    }
