"""Timing & Dubbing plan modules."""

from .dubbing_plan import (
    DEFAULT_POLICY,
    apply_global_speed_to_pieces,
    build_dubbing_plan,
    map_plan_time,
    plan_to_timeline_pieces,
)
from .legacy_planner import (
    MAX_VOICE_SPEED,
    MIN_VIDEO_SPEED,
    TTS_TEMPO_MAX_HARD,
    map_original_to_new,
    plan_timeline,
    snap_to_frame,
    solve_stretch_scene,
)
from .scene_split import ends_with_sentence, scene_index_by_start, scene_split
from .verify_fit import RESTORE_MARGIN, verify_dubbing_fit
from .voice_rate import (
    RATE_CEILING,
    VOICE_BASE_SYL_PER_SEC,
    base_syl_per_sec,
    suggest_global_voice_rate,
)

__all__ = [
    "DEFAULT_POLICY",
    "MAX_VOICE_SPEED",
    "MIN_VIDEO_SPEED",
    "RATE_CEILING",
    "RESTORE_MARGIN",
    "TTS_TEMPO_MAX_HARD",
    "VOICE_BASE_SYL_PER_SEC",
    "apply_global_speed_to_pieces",
    "base_syl_per_sec",
    "build_dubbing_plan",
    "ends_with_sentence",
    "map_original_to_new",
    "map_plan_time",
    "plan_timeline",
    "plan_to_timeline_pieces",
    "scene_index_by_start",
    "scene_split",
    "snap_to_frame",
    "solve_stretch_scene",
    "suggest_global_voice_rate",
    "verify_dubbing_fit",
]
