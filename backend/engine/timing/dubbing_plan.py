"""Modern dubbing plan & cluster engine (converted from module `ht`)."""

from __future__ import annotations

import math
from typing import Any

DEFAULT_POLICY: dict[str, float] = {
    "borrowSideMaxSec": 0.6,
    "borrowSideMaxFrac": 0.5,
    "borrowTotalMaxSec": 1,
    "borrowTotalMaxFrac": 0.8,
    "safetyGapSec": 0.08,
    "minVideoSpeed": 0.4,
    "maxVideoSpeed": 1,
    "clusterMaxGapSec": 0.5,
    "clusterMergeSpeedEps": 0.05,
    "residualTempoCap": 1.06,
}

_EPS = 1e-6


def _is_num(val: Any) -> bool:
    return isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(val)


def _clamp(val: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, val))


def _round3(val: float) -> float:
    return math.floor(val * 1000 + 0.5) / 1000 if val >= 0 else math.ceil(val * 1000 - 0.5) / 1000


def _floor3(val: float) -> float:
    return math.floor(val * 1000 + 1e-9) / 1000


def _ceil3(val: float) -> float:
    return math.ceil(val * 1000 - 1e-9) / 1000


def build_dubbing_plan(
    units: list[dict[str, Any]] | None,
    total_duration: float | None,
    opts: dict[str, Any] | None = None,
) -> dict[str, Any]:
    opts = opts or {}
    policy = {**DEFAULT_POLICY, **(opts.get("policy") or {})}
    raw_gvr = opts.get("globalVoiceRate", 1)
    global_voice_rate = raw_gvr if _is_num(raw_gvr) and raw_gvr > 0 else 1
    total_dur = (
        float(total_duration)
        if _is_num(total_duration) and total_duration > 0
        else math.inf
    )

    items: list[dict[str, Any]] = []
    for u in units or []:
        if not u:
            continue
        st, et, ad = u.get("startTime"), u.get("endTime"), u.get("audioDuration")
        if _is_num(st) and _is_num(et) and et > st and _is_num(ad) and ad > 0:
            items.append(u)
    items.sort(key=lambda x: x["startTime"])

    working: list[dict[str, Any]] = []
    for u in items:
        window = u["endTime"] - u["startTime"]
        speech = u["audioDuration"]
        working.append(
            {
                "unitId": u.get("unitId"),
                "sceneIndex": u.get("sceneIndex") if u.get("sceneIndex") is not None else 0,
                "speakerId": u.get("speakerId") or None,
                "origStart": u["startTime"],
                "origEnd": u["endTime"],
                "windowSec": window,
                "speech": speech,
                "deficit": max(0.0, speech - window),
                "borrowLeftSec": 0.0,
                "borrowRightSec": 0.0,
            }
        )

    def max_side(w: dict[str, Any]) -> float:
        return min(policy["borrowSideMaxSec"], policy["borrowSideMaxFrac"] * w["windowSec"])

    def max_total(w: dict[str, Any]) -> float:
        return min(policy["borrowTotalMaxSec"], policy["borrowTotalMaxFrac"] * w["windowSec"])

    def rem_total(w: dict[str, Any]) -> float:
        return max(0.0, max_total(w) - w["borrowLeftSec"] - w["borrowRightSec"])

    n = len(working)
    for i in range(n + 1):
        prev_u = working[i - 1] if i > 0 else None
        next_u = working[i] if i < n else None
        gap_start = prev_u["origEnd"] if prev_u else 0.0
        gap_end = next_u["origStart"] if next_u else total_dur
        if not math.isfinite(gap_end) and not next_u:
            continue
        gap = gap_end - gap_start
        if gap <= _EPS:
            continue
        if prev_u and next_u:
            if prev_u["sceneIndex"] != next_u["sceneIndex"]:
                continue
            gap -= policy["safetyGapSec"]
            if gap <= _EPS:
                continue

        want_left = min(prev_u["deficit"], max_side(prev_u), rem_total(prev_u)) if prev_u else 0.0
        want_right = min(next_u["deficit"], max_side(next_u), rem_total(next_u)) if next_u else 0.0
        if want_left + want_right <= _EPS:
            continue

        if want_left + want_right <= gap:
            give_left = want_left
            give_right = want_right
        else:
            give_left = gap * want_left / (want_left + want_right)
            give_right = gap - give_left
            give_left = min(give_left, want_left)
            give_right = min(gap - give_left, want_right)
            give_left = min(gap - give_right, want_left)

        if prev_u and give_left > _EPS:
            prev_u["borrowRightSec"] += give_left
            prev_u["deficit"] = max(0.0, prev_u["deficit"] - give_left)
        if next_u and give_right > _EPS:
            next_u["borrowLeftSec"] += give_right
            next_u["deficit"] = max(0.0, next_u["deficit"] - give_right)

    for w in working:
        w["plannedStart"] = w["origStart"] - w["borrowLeftSec"]
        w["plannedEnd"] = w["origEnd"] + w["borrowRightSec"]
        w["plannedWindow"] = w["plannedEnd"] - w["plannedStart"]

    for w in working:
        needed = w["speech"] / w["plannedWindow"] if w["speech"] > _EPS else 1.0
        w["audioTempo"] = _clamp(max(1.0, needed), 1.0, policy["residualTempoCap"])
        w["effSpeech"] = w["speech"] / w["audioTempo"]

    raw_clusters = [
        {"sceneIndex": w["sceneIndex"], "units": [w]}
        for w in working
        if w["effSpeech"] > w["plannedWindow"] + _EPS
    ]
    infeasible_ids: list[Any] = []
    for idx, c in enumerate(raw_clusters):
        c["id"] = f"cluster_{idx + 1}"
        min_speed = 1.0
        for u in c["units"]:
            req = u["plannedWindow"] / u["effSpeech"] if u["effSpeech"] > _EPS else 1.0
            min_speed = min(min_speed, req)
        c["videoSpeed"] = _clamp(min_speed, policy["minVideoSpeed"], policy["maxVideoSpeed"])
        for u in c["units"]:
            u["clusterId"] = c["id"]
            u["videoSpeed"] = c["videoSpeed"]
            stretched_win = u["plannedWindow"] / c["videoSpeed"]
            if u["effSpeech"] > stretched_win + 0.001:
                u["status"] = "timing_infeasible"
                infeasible_ids.append(u["unitId"])
            else:
                u["status"] = "slowed"
        c["sourceStart"] = min(u["plannedStart"] for u in c["units"])
        c["sourceEnd"] = max(u["plannedEnd"] for u in c["units"])

    for w in working:
        if w.get("clusterId"):
            continue
        hit = next(
            (
                c
                for c in raw_clusters
                if w["plannedStart"] < c["sourceEnd"] - _EPS and w["plannedEnd"] > c["sourceStart"] + _EPS
            ),
            None,
        )
        w["videoSpeed"] = hit["videoSpeed"] if hit else 1.0
        if hit:
            w["clusterId"] = hit["id"]
        w["status"] = "borrowed" if (w["borrowLeftSec"] > _EPS or w["borrowRightSec"] > _EPS) else "fits"

    merged_clusters: list[dict[str, Any]] = []
    for c in raw_clusters:
        prev = merged_clusters[-1] if merged_clusters else None
        if (
            prev
            and prev["sceneIndex"] == c["sceneIndex"]
            and c["sourceStart"] - prev["sourceEnd"] <= policy["clusterMaxGapSec"] + _EPS
            and abs(prev["videoSpeed"] - c["videoSpeed"]) <= policy["clusterMergeSpeedEps"]
            and (prev["videoSpeed"] < 1 - _EPS or c["videoSpeed"] < 1 - _EPS)
        ):
            prev["videoSpeed"] = min(prev["videoSpeed"], c["videoSpeed"])
            prev["sourceEnd"] = c["sourceEnd"]
            prev["units"].extend(c["units"])
            for u in prev["units"]:
                u["clusterId"] = prev["id"]
                u["videoSpeed"] = prev["videoSpeed"]
        else:
            merged_clusters.append(c)

    src_cursor = 0.0
    out_cursor = 0.0
    out_clusters: list[dict[str, Any]] = []
    for c in merged_clusters:
        gap = c["sourceStart"] - src_cursor
        if gap > _EPS:
            out_cursor += gap
        span = c["sourceEnd"] - c["sourceStart"]
        c["outputStart"] = out_cursor
        c["outputEnd"] = out_cursor + span / c["videoSpeed"]
        out_cursor = c["outputEnd"]
        src_cursor = c["sourceEnd"]
        out_clusters.append(
            {
                "id": c["id"],
                "sourceStart": _round3(c["sourceStart"]),
                "sourceEnd": _round3(c["sourceEnd"]),
                "videoSpeed": _floor3(c["videoSpeed"]),
                "outputStart": _round3(c["outputStart"]),
                "outputEnd": _round3(c["outputEnd"]),
            }
        )

    return {
        "version": 1,
        "globalVoiceRate": global_voice_rate,
        "policy": policy,
        "units": [
            {
                "unitId": w["unitId"],
                "audioDuration": _round3(w["speech"]),
                "audioTempo": _ceil3(w.get("audioTempo", 1)),
                "borrowLeftSec": _round3(w["borrowLeftSec"]),
                "borrowRightSec": _round3(w["borrowRightSec"]),
                "plannedStart": _round3(w["plannedStart"]),
                "plannedEnd": _round3(w["plannedEnd"]),
                "clusterId": w.get("clusterId") or None,
                "videoSpeed": _floor3(w.get("videoSpeed", 1)),
                "status": w.get("status") or "fits",
            }
            for w in working
        ],
        "clusters": out_clusters,
        "feasible": len(infeasible_ids) == 0,
        "infeasibleUnitIds": infeasible_ids,
    }


def plan_to_timeline_pieces(
    plan: dict[str, Any],
    total_duration: float | None,
    opts: dict[str, Any] | None = None,
) -> dict[str, Any]:
    opts = opts or {}
    fps = opts.get("fps") if _is_num(opts.get("fps")) and opts["fps"] > 0 else 0

    def snap(t: float) -> float:
        return round(t * fps) / fps if fps > 0 else t

    clusters = plan.get("clusters") or []
    raw_total = (
        total_duration
        if _is_num(total_duration) and total_duration > 0
        else (clusters[-1]["sourceEnd"] if clusters else 0.0)
    )
    snapped_total = snap(raw_total)
    pieces: list[dict[str, Any]] = []
    cursor = 0.0

    def push_piece(start: float, end: float, speed: float, pid: Any = None) -> None:
        if end - start <= _EPS:
            return
        dur = end - start
        pieces.append(
            {
                "type": "gap" if speed == 1 else "zone",
                "id": pid or None,
                "origStart": start,
                "origEnd": end,
                "originalDuration": dur,
                "videoSpeed": speed,
                "bedTempo": speed,
                "audioTempo": 1,
                "finalDuration": dur / speed,
            }
        )

    for c in clusters:
        cs = snap(c["sourceStart"])
        ce = min(snap(c["sourceEnd"]), snapped_total)
        push_piece(cursor, min(cs, snapped_total), 1)
        push_piece(max(cursor, cs), ce, c["videoSpeed"], c.get("id"))
        cursor = max(cursor, ce)
        if cursor >= snapped_total - _EPS:
            break

    push_piece(cursor, snapped_total, 1)

    new_cursor = 0.0
    for p in pieces:
        p["newStart"] = new_cursor
        new_cursor += p["finalDuration"]
        p["newEnd"] = new_cursor

    return {"pieces": pieces, "newTotalDuration": new_cursor}


def map_plan_time(pieces: list[dict[str, Any]] | None, t: float) -> float:
    if not pieces:
        return t
    for p in pieces:
        if t <= p["origEnd"] + _EPS:
            if t < p["origStart"] - _EPS:
                return p["newStart"]
            frac = (t - p["origStart"]) / p["originalDuration"] if p["originalDuration"] > _EPS else 0.0
            frac = max(0.0, min(1.0, frac))
            return p["newStart"] + frac * p["finalDuration"]
    last = pieces[-1]
    return last["newEnd"] + (t - last["origEnd"])


def apply_global_speed_to_pieces(timeline: dict[str, Any], speed: float) -> dict[str, Any]:
    if not _is_num(speed) or speed <= 0 or abs(speed - 1) <= 0.001:
        return timeline
    s = float(speed)
    return {
        "pieces": [
            {
                **p,
                "videoSpeed": p["videoSpeed"] * s,
                "bedTempo": p["bedTempo"] * s,
                "finalDuration": p["finalDuration"] / s,
                "newStart": p["newStart"] / s,
                "newEnd": p["newEnd"] / s,
            }
            for p in (timeline.get("pieces") or [])
        ],
        "newTotalDuration": timeline["newTotalDuration"] / s,
    }
