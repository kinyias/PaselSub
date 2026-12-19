"""Timing plan and dubbing fit verification action handlers.

Converted from `bm` and `Nm` in `node_helper.js`.
"""

from __future__ import annotations

import math
from typing import Any

from ..helpers import dubbing_plan_for_segments, resolve_timing_plan_total, to_finite_float
from ..timing.scene_split import scene_index_by_start, scene_split
from ..timing.verify_fit import verify_dubbing_fit
from ..timing.voice_rate import suggest_global_voice_rate


def _is_pos_finite(val: Any) -> bool:
    if isinstance(val, bool) or val is None:
        return False
    try:
        f = float(val)
        return math.isfinite(f) and f > 0
    except (TypeError, ValueError):
        return False


def compute_timing_plan(data: dict[str, Any] | None = None) -> dict[str, Any]:
    d = data or {}
    segments = d.get("segments") or []
    fallback_total = to_finite_float(d.get("totalDuration"), 0.0)
    has_media_or_vsegs = _is_pos_finite(d.get("mediaDuration")) or (
        isinstance(d.get("videoSegments"), list) and len(d["videoSegments"]) > 0
    )
    total_duration = (
        resolve_timing_plan_total(
            media_duration=to_finite_float(d.get("mediaDuration"), math.nan),
            video_segments=d.get("videoSegments"),
            subtitle_segments=segments,
        )
        if has_media_or_vsegs
        else 0.0
    ) or fallback_total

    plan = dubbing_plan_for_segments(
        segments,
        total_duration,
        global_voice_rate=to_finite_float(d.get("globalVoiceRate"), 1.0),
        policy=d.get("policy") or None,
    )
    plan["totalDuration"] = total_duration

    if d.get("suggestRate") is True:
        valid = [
            s
            for s in segments
            if s
            and isinstance(s.get("startTime"), (int, float))
            and not isinstance(s.get("startTime"), bool)
            and isinstance(s.get("endTime"), (int, float))
            and not isinstance(s.get("endTime"), bool)
        ]
        valid.sort(key=lambda s: s["startTime"])
        starts = scene_split(valid)["sceneStartIndices"]
        sc_idx = scene_index_by_start(starts, len(valid))
        rate_units: list[dict[str, Any]] = []
        for i, s in enumerate(valid):
            ad = s.get("audioDuration")
            has_ad = _is_pos_finite(ad)
            spoken = s.get("spokenText") or None
            if not has_ad and not (isinstance(spoken, str) and spoken.strip()):
                continue
            rate_units.append(
                {
                    "unitId": s.get("id"),
                    "startTime": s["startTime"],
                    "endTime": s["endTime"],
                    "spokenText": spoken,
                    "audioDuration": float(ad) if has_ad else None,
                    "renderedSpeed": to_finite_float(s.get("renderedSpeed"), 1.0),
                    "sceneIndex": sc_idx[i] if i < len(sc_idx) else 0,
                }
            )
        plan["rateSuggestion"] = suggest_global_voice_rate(
            rate_units,
            {
                "totalDuration": total_duration,
                "voiceId": d.get("voiceId") or None,
                "policy": d.get("policy") or None,
            },
        )
    return plan


def verify_dubbing_fit_action(data: dict[str, Any] | None = None) -> dict[str, Any]:
    d = data or {}
    return verify_dubbing_fit(
        d.get("segments") or [],
        {
            "totalDuration": to_finite_float(d.get("totalDuration"), 0.0),
            "globalVoiceRate": to_finite_float(d.get("globalVoiceRate"), 1.0),
            "policy": d.get("policy") or None,
        },
    )
