"""Tests for video transform (crop, flip, color presets) and background modes in FFmpeg exporter."""

from __future__ import annotations

import os
import sys

BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from engine.helpers import _sanitize_video_transform, resolve_export_options
from engine.video.exporter import FfmpegExporter


def test_sanitize_video_transform_clamps_and_validates():
    assert _sanitize_video_transform(None) is None
    assert _sanitize_video_transform({}) is None
    assert _sanitize_video_transform({"colorPreset": "nonexistent", "flipH": False}) is None

    vt = _sanitize_video_transform(
        {
            "flipH": True,
            "flipV": False,
            "cropTop": 60,   # clamped to 45
            "cropBottom": 45,  # summed > 80 -> scaled
            "cropLeft": 5,
            "cropRight": 5,
            "colorPreset": "cinematic",
            "colorIntensity": 1.5,  # clamped to 1.0
        }
    )
    assert vt is not None
    assert vt["flipH"] is True
    assert vt["flipV"] is False
    assert abs((vt["cropTop"] + vt["cropBottom"]) - 80.0) < 0.05
    assert vt["cropLeft"] == 5.0
    assert vt["colorPreset"] == "cinematic"
    assert vt["colorIntensity"] == 1.0


def test_filter_graph_applies_crop_flip_and_color_preset():
    exporter = FfmpegExporter()
    res = exporter.build_filter_graph(
        segments=[],
        overlays=[],
        speed=1.0,
        video_w=1080,
        video_h=1920,
        opts={
            "hasAudio": True,
            "composition": {
                "sourceWidth": 1920,
                "sourceHeight": 1080,
                "outputWidth": 1080,
                "outputHeight": 1920,
            },
            "background": {"mode": "blur", "blur": 24},
            "videoTransform": {
                "flipH": True,
                "flipV": True,
                "cropTop": 5,
                "cropBottom": 5,
                "cropLeft": 0,
                "cropRight": 0,
                "colorPreset": "vintage",
                "colorIntensity": 0.8,
            },
        },
    )
    fc = res["filterComplex"]
    assert "crop=w=" in fc
    assert "hflip" in fc
    assert "vflip" in fc
    assert "colorchannelmixer=" in fc
    assert "gblur=" in fc


def test_filter_graph_gradient_background_and_no_transform():
    exporter = FfmpegExporter()
    res = exporter.build_filter_graph(
        segments=[],
        overlays=[],
        speed=1.0,
        video_w=1080,
        video_h=1920,
        opts={
            "hasAudio": False,
            "sourceDurationSec": 10.0,
            "composition": {
                "sourceWidth": 1920,
                "sourceHeight": 1080,
                "outputWidth": 1080,
                "outputHeight": 1920,
            },
            "background": {"mode": "gradient", "color": "#112233", "color2": "#445566", "angle": 90},
        },
    )
    fc = res["filterComplex"]
    assert "gradients=" in fc
    assert "hflip" not in fc
    assert "vflip" not in fc


def test_resolve_export_options_includes_video_transform():
    opts = resolve_export_options(
        {"videoTransform": {"flipH": True, "colorPreset": "vivid", "colorIntensity": 0.7}},
        {},
    )
    assert opts["videoTransform"] is not None
    assert opts["videoTransform"]["flipH"] is True
    assert opts["videoTransform"]["colorPreset"] == "vivid"
    assert opts["videoTransform"]["colorIntensity"] == 0.7
