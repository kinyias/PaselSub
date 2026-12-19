"""Global voice rate optimizer (converted from module `Gn`)."""

from __future__ import annotations

import math
from typing import Any

from .dubbing_plan import build_dubbing_plan, plan_to_timeline_pieces

VOICE_BASE_SYL_PER_SEC: dict[str, float] = {
    "default": 4.7,
    "bv:BV562_streaming": 4.75,
    "bv:BV074_streaming": 4.75,
}

_DEFAULTS: dict[str, float] = {
    "minRate": 1,
    "maxRate": 1.3,
    "step": 0.1,
    "targetFactor": 1.08,
    "maxInfeasibleFrac": 0.03,
}

RATE_CEILING: float = _DEFAULTS["maxRate"]


def _is_num(val: Any) -> bool:
    return isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(val)


def base_syl_per_sec(voice_id: str | None) -> float:
    if voice_id and voice_id in VOICE_BASE_SYL_PER_SEC:
        return VOICE_BASE_SYL_PER_SEC[voice_id]
    return VOICE_BASE_SYL_PER_SEC["default"]


def suggest_global_voice_rate(
    units: list[dict[str, Any]] | None,
    opts: dict[str, Any] | None = None,
) -> dict[str, Any]:
    from ..translation.prompt_utils import vi_syllables

    opts = opts or {}
    cfg = {**_DEFAULTS, **opts}
    sps = base_syl_per_sec(opts.get("voiceId"))
    total_dur = float(opts.get("totalDuration") or 0)

    measured: list[dict[str, Any]] = []
    for u in units or []:
        if not u:
            continue
        st, et = u.get("startTime"), u.get("endTime")
        if not (_is_num(st) and _is_num(et) and et > st):
            continue
        natural_sec: float | None = None
        ad = u.get("audioDuration")
        if _is_num(ad) and ad > 0:
            rs = u.get("renderedSpeed")
            rendered_speed = rs if _is_num(rs) and rs > 0 else 1.0
            natural_sec = ad * rendered_speed
        else:
            sc = u.get("sylCount")
            syl_count = sc if _is_num(sc) else vi_syllables(u.get("spokenText"))
            if syl_count > 0:
                natural_sec = syl_count / sps
        if natural_sec is not None and natural_sec > 0:
            measured.append({**u, "naturalSec": natural_sec})

    if not measured:
        return {"rate": cfg["minRate"], "candidates": []}

    candidates: list[dict[str, Any]] = []
    steps = round((cfg["maxRate"] - cfg["minRate"]) / cfg["step"])
    for idx in range(steps + 1):
        rate = math.floor((cfg["minRate"] + idx * cfg["step"]) * 100 + 0.5) / 100
        scaled = [{**u, "audioDuration": u["naturalSec"] / rate} for u in measured]
        plan = build_dubbing_plan(
            scaled,
            total_dur,
            {
                "globalVoiceRate": rate,
                "policy": {**(opts.get("policy") or {}), "residualTempoCap": 1},
            },
        )
        new_total = plan_to_timeline_pieces(plan, total_dur)["newTotalDuration"]
        factor = new_total / total_dur if total_dur > 0 else 1.0
        min_v_speed = (
            min(c["videoSpeed"] for c in plan["clusters"]) if plan["clusters"] else 1
        )
        candidates.append(
            {
                "rate": rate,
                "infeasible": len(plan["infeasibleUnitIds"]),
                "factor": math.floor(factor * 1000 + 0.5) / 1000,
                "minVideoSpeed": min_v_speed,
            }
        )

    max_infeasible = max(1, math.ceil(len(measured) * cfg["maxInfeasibleFrac"]))
    chosen = next(
        (c for c in candidates if c["infeasible"] <= max_infeasible and c["factor"] <= cfg["targetFactor"]),
        None,
    )
    if chosen:
        return {"rate": chosen["rate"], "candidates": candidates}

    best = sorted(candidates, key=lambda c: (c["factor"], c["infeasible"]))[0]
    return {"rate": best["rate"], "candidates": candidates}
