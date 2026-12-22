"""Tests for BGM track mixing, sidechain auto-ducking, and STFT/iSTFT round-trip accuracy."""

from __future__ import annotations

import os
import sys

import numpy as np

BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from engine.video.exporter import FfmpegExporter
from service.vocal_separation import istft_stereo, stft_stereo


def test_legacy_graph_bgm_and_auto_ducking():
    exporter = FfmpegExporter()
    segs = [
        {
            "id": "1",
            "startTime": 1.0,
            "endTime": 3.0,
            "audioPath": "/tmp/tts1.mp3",
            "audioDuration": 1.8,
        }
    ]
    res = exporter.build_filter_graph(
        segments=segs,
        overlays=[],
        speed=1.0,
        video_w=1280,
        video_h=720,
        opts={
            "hasAudio": True,
            "videoVolume": 0.4,
            "ttsVolume": 1.5,
            "backgroundAudioPath": "/tmp/inst.flac",
            "bgmPath": "/tmp/bgm.mp3",
            "bgmVolume": 0.3,
            "bgmLoop": True,
            "autoDucking": True,
            "duckingStrength": "strong",
            "expectedDuration": 10.0,
        },
    )
    af = res["audioFilterComplex"]
    assert res["backgroundAudioInput"]["index"] == 2
    assert res["bgmAudioInput"]["index"] == 3
    assert res["bgmAudioInput"]["loop"] is True
    assert "[3:a]" in af
    assert "sidechaincompress=" in af
    assert "ratio=12" in af
    assert "aresample=44100" in af
    assert "[aout]" in af
    assert res["producesAudioOut"] is True


def test_planned_graph_bgm_and_auto_ducking():
    exporter = FfmpegExporter()
    segs = [
        {
            "id": "1",
            "startTime": 0.5,
            "endTime": 2.0,
            "audioPath": "/tmp/tts1.mp3",
            "audioDuration": 1.4,
            "audioTempo": 1.0,
        },
        {
            "id": "2",
            "startTime": 3.0,
            "endTime": 4.5,
            "audioPath": "/tmp/tts2.mp3",
            "audioDuration": 1.4,
            "audioTempo": 1.0,
        },
    ]
    plan = {
        "newTotalDuration": 6.0,
        "pieces": [
            {
                "id": "1",
                "origStart": 0.0,
                "origEnd": 6.0,
                "originalDuration": 6.0,
                "finalDuration": 6.0,
                "newStart": 0.0,
                "newEnd": 6.0,
                "videoSpeed": 1.0,
                "bedTempo": 1.0,
            }
        ],
    }
    res = exporter.build_filter_graph(
        segments=segs,
        overlays=[],
        speed=1.0,
        video_w=1280,
        video_h=720,
        plan=plan,
        opts={
            "hasAudio": True,
            "videoVolume": 0.5,
            "ttsVolume": 1.8,
            "bgmPath": "/tmp/bgm.mp3",
            "bgmVolume": 0.2,
            "autoDucking": True,
            "duckingStrength": "light",
        },
    )
    af = res["audioFilterComplex"]
    assert res["bgmAudioInput"]["index"] == 3
    assert "[abgm]" in af
    assert "[tts_bus]" in af
    assert "sidechaincompress=" in af
    assert "ratio=3" in af
    assert "[aout]" in af


def test_stft_istft_round_trip_accuracy():
    rng = np.random.default_rng(42)
    wave = rng.normal(0.0, 0.1, size=(2, 44100)).astype(np.float32)
    spec = stft_stereo(wave, n_fft=6144, hop_length=1024)
    recon = istft_stereo(spec, length=wave.shape[1], n_fft=6144, hop_length=1024)
    assert recon.shape == wave.shape
    max_err = float(np.max(np.abs(wave - recon)))
    assert max_err < 1e-4, f"STFT/iSTFT round-trip error too large: {max_err}"
