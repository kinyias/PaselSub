"""Tests for TTS script pause tag parser."""

from __future__ import annotations

import os
import sys

BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from router.tts_engines import parse_pause_segments


def test_parse_pause_segments_inline_and_vietnamese():
    text = "Xin chào các bạn [pause 0.5s] Hôm nay [nghi 1.2s] chúng ta bắt đầu [pause 2] nhé!"
    parts = parse_pause_segments(text)
    assert len(parts) == 7
    assert parts[0] == {"kind": "speech", "text": "Xin chào các bạn"}
    assert parts[1] == {"kind": "pause", "sec": 0.5}
    assert parts[2] == {"kind": "speech", "text": "Hôm nay"}
    assert parts[3] == {"kind": "pause", "sec": 1.2}
    assert parts[4] == {"kind": "speech", "text": "chúng ta bắt đầu"}
    assert parts[5] == {"kind": "pause", "sec": 2.0}
    assert parts[6] == {"kind": "speech", "text": "nhé!"}


def test_parse_pause_segments_plain_and_consecutive():
    assert parse_pause_segments("Câu thường không có thẻ") == [
        {"kind": "speech", "text": "Câu thường không có thẻ"}
    ]
    assert parse_pause_segments("   ") == []
    consec = parse_pause_segments("[pause 0.3s][nghỉ 0.7s] Alo")
    assert consec == [
        {"kind": "pause", "sec": 0.3},
        {"kind": "pause", "sec": 0.7},
        {"kind": "speech", "text": "Alo"},
    ]
