"""Tests for offline Whisper Turbo ASR selector, language normalization, and status API."""

from __future__ import annotations

import os
import sys
import tempfile

BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from engine.asr.selector import choose_asr_engines
from engine.asr.whisper_local import normalize_whisper_lang
from service.whisper_models import get_whisper_status


def test_selector_supports_whisper_turbo():
    choice = choose_asr_engines("whisper_turbo", "vi", {})
    assert choice["engines"] == ["whisper_turbo"]
    assert choice["missingGroqKey"] is False


def test_normalize_whisper_lang():
    assert normalize_whisper_lang("auto") == ""
    assert normalize_whisper_lang("") == ""
    assert normalize_whisper_lang("zh-CN") == "zh"
    assert normalize_whisper_lang("vi") == "vi"
    assert normalize_whisper_lang("en-US") == "en"
    assert normalize_whisper_lang("ja") == "ja"
    assert normalize_whisper_lang("unknown_lang") == ""


def test_get_whisper_status_in_empty_dir():
    with tempfile.TemporaryDirectory() as tmp:
        st = get_whisper_status({"modelsDir": tmp})
        assert st["modelsReady"] is False
        assert st["ready"] is False
        assert len(st["models"]) == 2
        assert st["totalSizeBytes"] == 0
