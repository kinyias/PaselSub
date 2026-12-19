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
_ALL_VOICES: list[dict[str, Any]] = list(_RAW["allV"])
_DEFAULT_VOICE: dict[str, Any] = _RAW["defV"]

_CAPCUT_INTL_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "capcut_intl_voices.json")
_CAPCUT_INTL_VOICES: list[dict[str, Any]] = []
_CAPCUT_INTL_BY_ID: dict[str, dict[str, Any]] = {}
if os.path.isfile(_CAPCUT_INTL_PATH):
    with open(_CAPCUT_INTL_PATH, "r", encoding="utf-8") as _cf:
        _loaded = json.load(_cf)
    if isinstance(_loaded, list):
        _CAPCUT_INTL_VOICES = [v for v in _loaded if isinstance(v, dict) and v.get("voiceId")]
        _CAPCUT_INTL_BY_ID = {str(v["voiceId"]): v for v in _CAPCUT_INTL_VOICES}
        _ALL_VOICES.extend(_CAPCUT_INTL_VOICES)


def get_capcut_intl_voice_meta(voice_id: str) -> dict[str, Any] | None:
    vid = str(voice_id or "").strip()
    if vid in _CAPCUT_INTL_BY_ID:
        return _CAPCUT_INTL_BY_ID[vid]
    if not vid.startswith("cci:"):
        return _CAPCUT_INTL_BY_ID.get(f"cci:{vid}")
    return None


def get_all_voices() -> list[dict[str, Any]]:
    return _ALL_VOICES


def get_default_voice() -> dict[str, Any]:
    return _DEFAULT_VOICE


def get_voices_by_engine(engine: str) -> list[dict[str, Any]]:
    return [v for v in _ALL_VOICES if v.get("engine") == engine]


def get_voices_by_region(region: str) -> list[dict[str, Any]]:
    return [v for v in _ALL_VOICES if v.get("region") == region]
