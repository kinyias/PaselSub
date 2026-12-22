"""Tests for Milestone 5 export formats, soft-sub options, audio-only options, and encoder resolution."""

from __future__ import annotations

import os
import sys

BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from engine.helpers import resolve_export_options
from engine.video.ass_generator import generate_ass
from engine.video.encoder import resolve_video_encoder


def test_resolve_export_options_subtitle_audio_and_encoder():
    opts = resolve_export_options(
        {
            "subtitleMode": "both",
            "exportMode": "audio_only",
            "audioFormat": "flac",
            "audioScope": "tts_only",
            "encoderPref": "cpu",
        },
        {},
    )
    assert opts["subtitleMode"] == "both"
    assert opts["burnSubtitles"] is True
    assert opts["exportMode"] == "audio_only"
    assert opts["audioFormat"] == "flac"
    assert opts["audioScope"] == "tts_only"
    assert opts["encoderPref"] == "cpu"

    soft = resolve_export_options({"subtitleMode": "soft"}, {})
    assert soft["subtitleMode"] == "soft"
    assert soft["burnSubtitles"] is False

    legacy = resolve_export_options({"burnSubtitles": False}, {})
    assert legacy["subtitleMode"] == "none"


def test_resolve_video_encoder_cpu():
    h264 = resolve_video_encoder("ffmpeg", "h264", "cpu")
    assert h264["name"] == "libx264"
    hevc = resolve_video_encoder("ffmpeg", "hevc", "cpu")
    assert hevc["name"] == "libx265"


def test_generate_ass_output_contains_sections():
    ass = generate_ass(
        [{"id": "1", "startTime": 0.5, "endTime": 2.0, "translation": "Xin chào"}],
        1920,
        1080,
    )
    assert "[Script Info]" in ass
    assert "[V4+ Styles]" in ass
    assert "[Events]" in ass
    assert "Xin chào" in ass
