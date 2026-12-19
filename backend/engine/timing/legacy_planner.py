"""Legacy timeline planner & stretch scene solver (converted from module `gn`)."""

from __future__ import annotations

import math
from typing import Any

MAX_VOICE_SPEED: float = 1.2
MIN_VIDEO_SPEED: float = 0.7
TTS_TEMPO_MAX_HARD: float = 2.5

_EPS = 1e-6


def _is_num(val: Any) -> bool:
    return isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(val)


def snap_to_frame(t: float, fps: float) -> float:
    return round(t * fps) / fps if fps > 0 else t


def solve_stretch_scene(
    audio_dur: float,
    video_dur: float,
    max_voice_speed: float = MAX_VOICE_SPEED,
    min_video_speed: float = MIN_VIDEO_SPEED,
) -> dict[str, Any]:
    ratio = audio_dur / video_dur
    if ratio <= 1:
        return {
            "finalDuration": video_dur,
            "videoSpeed": 1,
            "audioTempo": 1,
            "audioTrimSec": None,
        }
    if ratio <= max_voice_speed:
        return {
            "finalDuration": video_dur,
            "videoSpeed": 1,
            "audioTempo": ratio,
            "audioTrimSec": None,
        }
    final_duration = audio_dur / max_voice_speed
    video_speed = video_dur / final_duration
    audio_tempo = max_voice_speed
    audio_trim_sec: float | None = None
    if video_speed < min_video_speed:
        video_speed = min_video_speed
        final_duration = video_dur / min_video_speed
        audio_tempo = audio_dur / final_duration
        if audio_tempo > TTS_TEMPO_MAX_HARD:
            audio_tempo = TTS_TEMPO_MAX_HARD
            audio_trim_sec = final_duration
    return {
        "finalDuration": final_duration,
        "videoSpeed": video_speed,
        "audioTempo": audio_tempo,
        "audioTrimSec": audio_trim_sec,
    }


def _make_gap(start: float, end: float, speed: float, seg_id: Any = None) -> dict[str, Any]:
    orig_dur = end - start
    return {
        "type": "gap",
        "id": seg_id if seg_id is not None and seg_id != "" else None,
        "hasTts": False,
        "origStart": start,
        "origEnd": end,
        "originalDuration": orig_dur,
        "audioDuration": None,
        "finalDuration": orig_dur / speed,
        "videoSpeed": speed,
        "audioTempo": speed,
        "bedTempo": speed,
    }


def plan_timeline(
    scenes: list[dict[str, Any]] | None,
    total_duration: float | None,
    global_speed: float = 1,
    opts: dict[str, Any] | None = None,
) -> dict[str, Any]:
    opts = opts or {}
    fit_mode = "stretch_video" if opts.get("fitMode") == "stretch_video" else "speed_up_tts"
    max_voice_speed = opts["maxVoiceSpeed"] if opts.get("maxVoiceSpeed") is not None else MAX_VOICE_SPEED
    g_speed = global_speed if _is_num(global_speed) and global_speed > 0 else 1
    fps = opts.get("fps") if _is_num(opts.get("fps")) and opts["fps"] > 0 else 0

    valid: list[dict[str, Any]] = []
    for s in scenes or []:
        if not s:
            continue
        st, et = s.get("startTime"), s.get("endTime")
        if _is_num(st) and _is_num(et) and et > st:
            item = dict(s)
            item["startTime"] = snap_to_frame(st, fps)
            item["endTime"] = snap_to_frame(et, fps)
            valid.append(item)
    valid.sort(key=lambda x: x["startTime"])

    last_end = valid[-1]["endTime"] if valid else 0
    raw_total = total_duration if _is_num(total_duration) and total_duration > last_end else last_end
    snapped_total = snap_to_frame(raw_total, fps)

    pieces: list[dict[str, Any]] = []
    cursor = 0.0
    for idx, scene in enumerate(valid):
        st = max(cursor, scene["startTime"])
        if st - cursor > _EPS:
            pieces.append(_make_gap(cursor, st, g_speed))

        ad = scene.get("audioDuration")
        audio_dur = ad if _is_num(ad) and ad > 0 else None
        scene_dur = scene["endTime"] - st
        if scene_dur <= _EPS:
            cursor = max(cursor, scene["endTime"])
            continue

        if audio_dur is None:
            pieces.append(_make_gap(st, scene["endTime"], g_speed, scene.get("id")))
        elif fit_mode == "speed_up_tts":
            next_with_tts = next(
                (
                    nxt
                    for nxt in valid[idx + 1 :]
                    if _is_num(nxt.get("audioDuration")) and nxt["audioDuration"] > 0
                ),
                None,
            )
            avail = next_with_tts["startTime"] - scene["startTime"] if next_with_tts else scene_dur
            needed_tempo = max(1, audio_dur / avail) if avail > _EPS else 1
            audio_tempo = min(TTS_TEMPO_MAX_HARD, needed_tempo)
            pieces.append(
                {
                    "type": "scene",
                    "id": scene.get("id"),
                    "hasTts": True,
                    "origStart": st,
                    "origEnd": scene["endTime"],
                    "originalDuration": scene_dur,
                    "audioDuration": audio_dur,
                    "finalDuration": scene_dur,
                    "videoSpeed": g_speed,
                    "audioTempo": audio_tempo,
                    "bedTempo": g_speed,
                    "voicePlayedDuration": audio_dur / audio_tempo,
                }
            )
        else:
            min_v_speed = opts.get("minVideoSpeed", MIN_VIDEO_SPEED)
            if min_v_speed is None:
                min_v_speed = MIN_VIDEO_SPEED
            solved = solve_stretch_scene(audio_dur, scene_dur, max_voice_speed, min_v_speed)
            final_dur = solved["finalDuration"]
            v_speed = solved["videoSpeed"]
            a_tempo = solved["audioTempo"]
            a_trim = solved["audioTrimSec"]
            pieces.append(
                {
                    "type": "scene",
                    "id": scene.get("id"),
                    "hasTts": True,
                    "origStart": st,
                    "origEnd": scene["endTime"],
                    "originalDuration": scene_dur,
                    "audioDuration": audio_dur,
                    "finalDuration": final_dur,
                    "videoSpeed": v_speed,
                    "audioTempo": a_tempo,
                    "audioTrimSec": a_trim if a_trim is not None else None,
                    "bedTempo": v_speed,
                    "voicePlayedDuration": min(audio_dur / a_tempo, final_dur),
                }
            )
        cursor = max(cursor, scene["endTime"])

    if snapped_total - cursor > _EPS:
        pieces.append(_make_gap(cursor, snapped_total, g_speed))

    if not pieces:
        return {"pieces": [], "newTotalDuration": 0}

    new_cursor = 0.0
    for p in pieces:
        p["newStart"] = new_cursor
        new_cursor += p["finalDuration"]
        p["newEnd"] = new_cursor

    return {"pieces": pieces, "newTotalDuration": new_cursor}


def map_original_to_new(pieces: list[dict[str, Any]], t: float) -> float:
    if not pieces:
        return t
    lo, hi = 0, len(pieces) - 1
    found = -1
    while lo <= hi:
        mid = (lo + hi) >> 1
        p = pieces[mid]
        if t < p["origStart"] - _EPS:
            hi = mid - 1
        elif t > p["origEnd"] + _EPS:
            lo = mid + 1
        else:
            found = mid
            break
    if found >= 0:
        while found > 0 and t <= pieces[found - 1]["origEnd"] + _EPS:
            found -= 1
        p = pieces[found]
        frac = (t - p["origStart"]) / p["originalDuration"] if p["originalDuration"] > 1e-9 else 0
        return p["newStart"] + frac * p["finalDuration"]
    last = pieces[-1]
    if t > last["origEnd"]:
        return last["newEnd"] + (t - last["origEnd"]) / last["videoSpeed"]
    return pieces[0]["newStart"]
