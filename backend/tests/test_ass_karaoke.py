"""Tests for word-level ASS karaoke generation (highlight, fill, box modes)."""

from __future__ import annotations

import os
import sys

BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from engine.video.ass_generator import _compute_word_timings, generate_ass


def test_compute_word_timings_spans_page_accurately():
    timings = _compute_word_timings(["Xin chào", "các bạn"], 1.0, 3.0)
    assert len(timings) == 4
    assert abs(timings[0]["start"] - 1.0) < 1e-6
    assert abs(timings[-1]["end"] - 3.0) < 1e-6
    assert sum(t["durCs"] for t in timings) >= 195


def test_generate_ass_karaoke_fill_mode():
    seg = {
        "id": "1",
        "startTime": 0.0,
        "endTime": 2.0,
        "translation": "Xin chào các bạn",
        "karaokeEnabled": True,
        "karaokeMode": "fill",
        "karaokeColor": "#FFD700",
        "fontColor": "#FFFFFF",
    }
    ass = generate_ass([seg], 1280, 720)
    assert "\\kf" in ass
    assert "\\2c&HFFFFFF&" in ass
    assert "\\1c&H00D7FF&" in ass


def test_generate_ass_karaoke_highlight_mode():
    seg = {
        "id": "1",
        "startTime": 0.0,
        "endTime": 2.0,
        "translation": "Một hai ba",
        "karaokeEnabled": True,
        "karaokeMode": "highlight",
        "karaokeColor": "#00FF88",
        "karaokeScale": 115,
        "bgEnabled": True,
    }
    ass = generate_ass([seg], 1280, 720)
    assert ass.count("Dialogue: 0,") == 1  # static background layer (no flicker)
    assert ass.count("Dialogue: 1,") == 3  # 3 word slices
    assert "\\fscx115\\fscy115\\b1" in ass
    assert "\\1c&H88FF00&" in ass


def test_generate_ass_karaoke_box_mode():
    seg = {
        "id": "1",
        "startTime": 1.0,
        "endTime": 2.5,
        "translation": "Test box",
        "karaokeEnabled": True,
        "karaokeMode": "box",
        "karaokeColor": "#FFD700",
        "karaokeScale": 108,
    }
    ass = generate_ass([seg], 1280, 720)
    assert ass.count("Dialogue: 1,") == 2
    assert "\\3c&H00D7FF&" in ass
