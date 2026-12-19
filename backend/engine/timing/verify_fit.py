"""Dubbing feasibility verifier (converted from module `ns`)."""

from __future__ import annotations

import math
from typing import Any

from .dubbing_plan import DEFAULT_POLICY, build_dubbing_plan
from .scene_split import scene_index_by_start, scene_split

RESTORE_MARGIN: float = 1.15
_HINT_MARGIN: float = 1.05
_MIN_SYL: int = 2
_MIN_DUR: float = 0.3
_MIN_RSPS: float = 2.0
_MAX_RSPS: float = 12.0
_MIN_CONDENSE_FRAC: float = 0.5
_TIGHT_STATUSES = frozenset({"slowed", "timing_infeasible"})


def _is_num(val: Any) -> bool:
    return isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(val)


def verify_dubbing_fit(
    segments: list[dict[str, Any]] | None,
    opts: dict[str, Any] | None = None,
) -> dict[str, Any]:
    from ..translation.vi_numbers import vi_syllables_spoken

    opts = opts or {}
    policy = {**DEFAULT_POLICY, **(opts.get("policy") or {})}
    res_cap = policy["residualTempoCap"] if policy["residualTempoCap"] > 0 else 1
    total_dur = float(opts.get("totalDuration") or 0)
    raw_gvr = opts.get("globalVoiceRate")
    global_voice_rate = float(raw_gvr) if _is_num(raw_gvr) and raw_gvr > 0 else 1.0

    valid = [
        s
        for s in (segments or [])
        if s
        and _is_num(s.get("startTime"))
        and _is_num(s.get("endTime"))
        and s["endTime"] > s["startTime"]
        and _is_num(s.get("audioDuration"))
        and s["audioDuration"] > 0
    ]
    valid.sort(key=lambda s: s["startTime"])

    empty: dict[str, Any] = {
        "restores": [],
        "restoreHints": [],
        "condense": [],
        "stats": {"measured": 0, "unreliable": 0},
    }
    if not valid:
        return empty

    scene_starts = scene_split(valid)["sceneStartIndices"]
    scene_indices = scene_index_by_start(scene_starts, len(valid))

    def build_units(overrides: dict[Any, float] | None) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for idx, s in enumerate(valid):
            sid = s.get("id")
            ad = overrides[sid] if overrides and sid in overrides else s["audioDuration"]
            out.append(
                {
                    "unitId": sid,
                    "startTime": s["startTime"],
                    "endTime": s["endTime"],
                    "speakerId": s.get("speakerId") or None,
                    "sceneIndex": scene_indices[idx] or 0,
                    "audioDuration": ad,
                }
            )
        return out

    def run_plan(overrides: dict[Any, float] | None) -> dict[str, Any]:
        return build_dubbing_plan(
            build_units(overrides),
            total_dur,
            {"globalVoiceRate": global_voice_rate, "policy": policy},
        )

    base_plan = run_plan(None)
    base_by_id = {u["unitId"]: u for u in base_plan["units"]}

    def tight_set(plan: dict[str, Any]) -> set[Any]:
        return {u["unitId"] for u in plan["units"] if u["status"] in _TIGHT_STATUSES}

    base_tight = tight_set(base_plan)

    unreliable = 0
    rates: dict[Any, dict[str, float]] = {}
    for s in valid:
        spoken_syl = vi_syllables_spoken(s.get("readText") or "")
        if spoken_syl < _MIN_SYL or s["audioDuration"] < _MIN_DUR:
            unreliable += 1
            continue
        rsps = spoken_syl / s["audioDuration"]
        if rsps < _MIN_RSPS or rsps > _MAX_RSPS:
            unreliable += 1
            continue
        rates[s["id"]] = {"spokenSyl": spoken_syl, "rsps": rsps}

    def is_safe(plan: dict[str, Any], must_fit_ids: list[Any]) -> bool:
        for uid in tight_set(plan):
            if uid not in base_tight:
                return False
        by_id = {u["unitId"]: u for u in plan["units"]}
        for uid in must_fit_ids:
            u = by_id.get(uid)
            if not u or u["status"] in _TIGHT_STATUSES or u["videoSpeed"] < 0.999999999:
                return False
        return True

    restore_hints: list[Any] = []
    candidates: list[dict[str, Any]] = []
    for s in valid:
        if not s.get("hasTake") or not s.get("fullReadText"):
            continue
        sid = s["id"]
        rate_info = rates.get(sid)
        if not rate_info:
            continue
        full_syl = vi_syllables_spoken(s["fullReadText"])
        if not full_syl:
            continue
        est_dur = full_syl / rate_info["rsps"]
        base_u = base_by_id.get(sid)
        if not base_u:
            continue
        padded = est_dur * RESTORE_MARGIN
        if is_safe(run_plan({sid: padded}), [sid]):
            slack = (base_u["plannedEnd"] - base_u["plannedStart"]) / est_dur
            candidates.append(
                {
                    "id": sid,
                    "padded": padded,
                    "slack": math.floor(slack * 1000 + 0.5) / 1000,
                }
            )
        elif is_safe(run_plan({sid: est_dur * _HINT_MARGIN}), [sid]):
            restore_hints.append(sid)

    candidates.sort(key=lambda c: (-c["slack"], str(c["id"])))
    restores: list[Any] = []
    accepted: dict[Any, float] = {}
    for c in candidates:
        trial = dict(accepted)
        trial[c["id"]] = c["padded"]
        if is_safe(run_plan(trial), list(trial.keys())):
            restores.append(c["id"])
            accepted[c["id"]] = c["padded"]
        else:
            restore_hints.append(c["id"])

    restore_set = set(restores)
    condense: list[dict[str, Any]] = []
    for s in valid:
        sid = s["id"]
        if not s.get("fullReadText") or sid in restore_set:
            continue
        rate_info = rates.get(sid)
        if not rate_info:
            continue
        base_u = base_by_id.get(sid)
        if not base_u or base_u["status"] not in _TIGHT_STATUSES:
            continue
        full_syl = vi_syllables_spoken(s["fullReadText"])
        if not full_syl:
            continue
        avail_sec = (base_u["plannedEnd"] - base_u["plannedStart"]) * res_cap
        fit_syl = math.floor(avail_sec * rate_info["rsps"])
        min_syl = max(2, math.ceil(full_syl * _MIN_CONDENSE_FRAC))
        budget = max(min_syl, min(rate_info["spokenSyl"] - 1, max(fit_syl, min_syl)))
        if budget >= rate_info["spokenSyl"]:
            continue
        condense.append(
            {
                "id": sid,
                "budgetSyl": budget,
                "budgetMinSyl": min(min_syl, budget),
                "realSylPerSec": math.floor(rate_info["rsps"] * 100 + 0.5) / 100,
            }
        )

    dedup_hints = [x for x in dict.fromkeys(restore_hints) if x not in restore_set]
    return {
        "restores": restores,
        "restoreHints": dedup_hints,
        "condense": condense,
        "stats": {"measured": len(rates), "unreliable": unreliable},
    }
