"""Tests for the configuration loader."""

from __future__ import annotations

import os
import textwrap
from pathlib import Path

from seeker.config import AudioConfig, PromptConfig, load_config


class TestAudioConfig:
    def test_chunk_frames(self):
        config = AudioConfig(sample_rate=16000, chunk_duration_ms=32)
        assert config.chunk_frames == 512

    def test_chunk_bytes_mono(self):
        config = AudioConfig(sample_rate=16000, chunk_duration_ms=32, channels=1)
        assert config.chunk_bytes == 1024

    def test_defaults(self):
        config = AudioConfig()
        assert config.sample_rate == 16000
        assert config.channels == 1
        assert config.chunk_duration_ms == 32


class TestLoadConfig:
    def test_load_valid_yaml(self, tmp_path: Path):
        config_file = tmp_path / "config.yaml"
        config_file.write_text(
            textwrap.dedent("""\
                audio:
                  device_name: "Test Device"
                  sample_rate: 44100
                gemini:
                  api_key: "my-key"
                propresenter:
                  port: 9999
            """)
        )
        config = load_config(config_file)
        assert config.audio.device_name == "Test Device"
        assert config.audio.sample_rate == 44100
        assert config.gemini.api_key == "my-key"
        assert config.propresenter.port == 9999

    def test_env_var_resolution(self, tmp_path: Path, monkeypatch):
        monkeypatch.setenv("TEST_SEEKER_KEY", "resolved-key")
        config_file = tmp_path / "config.yaml"
        config_file.write_text(
            textwrap.dedent("""\
                gemini:
                  api_key: "${TEST_SEEKER_KEY}"
            """)
        )
        config = load_config(config_file)
        assert config.gemini.api_key == "resolved-key"

    def test_missing_file_raises(self):
        import pytest
        with pytest.raises(FileNotFoundError):
            load_config("/nonexistent/config.yaml")

    def test_empty_yaml(self, tmp_path: Path):
        config_file = tmp_path / "config.yaml"
        config_file.write_text("")
        config = load_config(config_file)
        # Should return defaults
        assert config.audio.sample_rate == 16000


class TestProviderConfig:
    def test_default_provider_is_openai(self):
        from seeker.config import SeekerConfig

        assert SeekerConfig().provider == "openai"

    def test_openai_section_and_provider_load(self, tmp_path: Path, monkeypatch):
        monkeypatch.setenv("TEST_OPENAI_KEY", "sk-resolved")
        config_file = tmp_path / "config.yaml"
        config_file.write_text(
            textwrap.dedent("""\
                provider: "OpenAI"
                openai:
                  api_key: "${TEST_OPENAI_KEY}"
                  model: "gpt-realtime-2.1-mini"
                  turn_mode: "conductor"
                  tick_max_interval_s: 1.5
            """)
        )
        config = load_config(config_file)
        assert config.provider == "openai"  # normalized
        assert config.openai.api_key == "sk-resolved"
        assert config.openai.model == "gpt-realtime-2.1-mini"
        assert config.openai.tick_max_interval_s == 1.5
        # Untouched fields keep their defaults.
        assert config.openai.transcribe_model == "gpt-live-transcribe"
        assert config.openai.sample_rate == 24000

    def test_legacy_gemini_provider_selectable(self, tmp_path: Path):
        config_file = tmp_path / "config.yaml"
        config_file.write_text('provider: "gemini"\n')
        assert load_config(config_file).provider == "gemini"


class TestPromptConfig:
    def test_defaults(self):
        config = PromptConfig()
        assert config.mode == "sermon"
        assert config.song_template == "prompts/v1.1_worship.txt"
        assert config.anticipation_seconds == 1.0

    def test_load_song_mode_yaml(self, tmp_path: Path):
        config_file = tmp_path / "config.yaml"
        config_file.write_text(
            textwrap.dedent("""\
                prompt:
                  mode: "song"
                  song_template: "prompts/custom.txt"
                  anticipation_seconds: 1.5
            """)
        )
        config = load_config(config_file)
        assert config.prompt.mode == "song"
        assert config.prompt.song_template == "prompts/custom.txt"
        assert config.prompt.anticipation_seconds == 1.5


class TestLiveProviderConfig:
    def test_openai_live_section_loads(self, tmp_path: Path, monkeypatch):
        monkeypatch.setenv("TEST_OPENAI_KEY", "sk-live")
        config_file = tmp_path / "config.yaml"
        config_file.write_text(
            textwrap.dedent("""\
                provider: "openai_live"
                openai:
                  transcribe_keywords: ["Hosanna", "Emmanuel"]
                openai_live:
                  api_key: "${TEST_OPENAI_KEY}"
                  backend_model: "gpt-5.6-terra"
                  session_rotate_margin_s: 90
                  store: true
            """)
        )
        config = load_config(config_file)
        assert config.provider == "openai_live"
        assert config.openai.transcribe_keywords == ["Hosanna", "Emmanuel"]
        assert config.openai_live.api_key == "sk-live"
        assert config.openai_live.backend_model == "gpt-5.6-terra"
        assert config.openai_live.session_rotate_margin_s == 90
        assert config.openai_live.store is True
        # Untouched fields keep their defaults.
        assert config.openai_live.model == "gpt-live-1"
        assert config.openai_live.sample_rate == 16000
        assert config.prompt.live_frontend_template == "prompts/v3.0_live_frontend_sermon.txt"
