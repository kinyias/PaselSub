"""Unified voice registry (loads exact data from `voices_data.json`, converted from `Qn, Do, Fo, Oo, Ro, pi`)."""

from __future__ import annotations

import json
import os
from typing import Any

_DATA_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "voices_data.json")
with open(_DATA_PATH, "r", encoding="utf-8") as _f:
    _RAW = json.load(_f)

ICL_RESOURCE_IDS: dict[str, str] = _RAW["qn"]["ICL_RESOURCE_IDS"]
VN_HASH_SPEAKERS: dict[str, str] = _RAW["qn"]["VN_HASH_SPEAKERS"]
EDGE_VOICES: list[dict[str, Any]] = _RAW["doV"]
ELEVENLABS_STANDARD_VOICES: list[dict[str, Any]] = _RAW["foV"]
ELEVENLABS_PREVIEWS: dict[str, str] = _RAW["ooV"]
ELEVENLABS_VI_VOICES: list[dict[str, Any]] = _RAW["roV"]
_ALL_VOICES: list[dict[str, Any]] = _RAW["allV"]
_DEFAULT_VOICE: dict[str, Any] = _RAW["defV"]


def get_all_voices() -> list[dict[str, Any]]:
    return _ALL_VOICES


def get_default_voice() -> dict[str, Any]:
    return _DEFAULT_VOICE


def get_voices_by_engine(engine: str) -> list[dict[str, Any]]:
    return [v for v in _ALL_VOICES if v.get("engine") == engine]


def get_voices_by_region(region: str) -> list[dict[str, Any]]:
    return [v for v in _ALL_VOICES if v.get("region") == region]
