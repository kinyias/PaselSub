"""Top-level helper functions & constants (converted from `node_helper.js` exports).

License/grant checks and ezmaxsub-specific sealed file locks are excluded per user request.
"""

from __future__ import annotations

import json
import math
import os
import random
import shutil
import sys
import tempfile
import time
from typing import Any

from .timing.dubbing_plan import build_dubbing_plan
from .timing.scene_split import scene_index_by_start, scene_split
from .video.ass_generator import (
    generate_ass,
    generate_ass_file,
    spoken_take_of_seg,
    spoken_text_of_seg,
    subtitle_text_of_seg,
)
from .video.color_presets import COLOR_FILTER_PRESETS_DATA
from .video.encoder import build_video_encoder_args, is_ffmpeg_resource_exhaustion
from .video.exporter import ExportPolicyError

_VALID_COLOR_PRESET_IDS = {p["id"] for p in COLOR_FILTER_PRESETS_DATA.get("presets", []) if p.get("id")}

ONE_FRAME_TOLERANCE: float = 1.0 / 24.0
INLINE_TTS_THRESHOLD: int = 40
_TEMP_PREFIXES = (
    "ag_filter_",
    "ag_subs_",
    "ag_tts_premixed_",
    "denoised_",
    "ag_ttsmix_",
    "capcut_chunk_",
    "capcut_intl_chunk_",
    "dubbing_tts_",
    "pipeline_",
)
_TEMP_MAX_AGE_SEC = 86_400.0
_SUGGESTED_ACTIONS = ["shorten_text", "split_segment", "widen_cue", "regenerate_tts"]
_tmp_seq = 0


def get_temp_dir(settings: dict[str, Any] | None = None) -> str:
    """Resolve configurable temp directory for audio chunks & export scratch files."""
    raw = ""
    if isinstance(settings, dict):
        raw = str(settings.get("tempAudioDir") or "").strip()
    if raw:
        expanded = os.path.abspath(os.path.expanduser(raw))
        try:
            os.makedirs(expanded, exist_ok=True)
            return expanded
        except OSError:
            pass
    return tempfile.gettempdir()


def get_temp_storage_info(settings: dict[str, Any] | None = None) -> dict[str, Any]:
    """Return resolved temp dir path, whether custom, file count, and total size in bytes."""
    raw = str((settings or {}).get("tempAudioDir") or "").strip() if isinstance(settings, dict) else ""
    tmp_dir = get_temp_dir(settings)
    is_custom = bool(raw) and os.path.normcase(os.path.abspath(os.path.expanduser(raw))) == os.path.normcase(tmp_dir)
    total_bytes = 0
    file_count = 0
    try:
        for entry in os.scandir(tmp_dir):
            if not is_custom and not entry.name.startswith(_TEMP_PREFIXES):
                continue
            try:
                if entry.is_dir(follow_symlinks=False):
                    for root, _dirs, files in os.walk(entry.path):
                        for fn in files:
                            fp = os.path.join(root, fn)
                            try:
                                total_bytes += os.path.getsize(fp)
                                file_count += 1
                            except OSError:
                                pass
                else:
                    total_bytes += entry.stat().st_size
                    file_count += 1
            except OSError:
                pass
    except OSError:
        pass
    return {
        "tempDir": tmp_dir,
        "configuredDir": raw,
        "isCustom": is_custom,
        "fileCount": file_count,
        "sizeBytes": total_bytes,
    }


def clear_temp_files(settings: dict[str, Any] | None = None) -> dict[str, Any]:
    """Remove temp audio chunks/scratch files (scoped by prefixes when using OS temp)."""
    raw = str((settings or {}).get("tempAudioDir") or "").strip() if isinstance(settings, dict) else ""
    tmp_dir = get_temp_dir(settings)
    is_custom = bool(raw) and os.path.normcase(os.path.abspath(os.path.expanduser(raw))) == os.path.normcase(tmp_dir)
    removed = 0
    freed_bytes = 0
    try:
        entries = list(os.scandir(tmp_dir))
    except OSError:
        return {"removed": 0, "freedBytes": 0, "tempDir": tmp_dir}
    for entry in entries:
        if not is_custom and not entry.name.startswith(_TEMP_PREFIXES):
            continue
        try:
            if entry.is_dir(follow_symlinks=False):
                for root, _dirs, files in os.walk(entry.path):
                    for fn in files:
                        try:
                            freed_bytes += os.path.getsize(os.path.join(root, fn))
                        except OSError:
                            pass
                shutil.rmtree(entry.path, ignore_errors=True)
            else:
                try:
                    freed_bytes += entry.stat().st_size
                except OSError:
                    pass
                os.unlink(entry.path)
            removed += 1
        except OSError:
            pass
    return {"removed": removed, "freedBytes": freed_bytes, "tempDir": tmp_dir}


def unique_temp_token() -> str:
    global _tmp_seq
    _tmp_seq += 1
    rand = "".join(random.choices("0123456789abcdefghijklmnopqrstuvwxyz", k=6))
    return f"p{os.getpid()}_{int(time.time() * 1000)}_{_tmp_seq}_{rand}"


def cleanup_stale_temps(temp_dir: str | None = None) -> int:
    tmp_dir = temp_dir or tempfile.gettempdir()
    cutoff = time.time() - _TEMP_MAX_AGE_SEC
    removed = 0
    try:
        entries = list(os.scandir(tmp_dir))
    except OSError:
        return 0
    for entry in entries:
        if not entry.name.startswith(_TEMP_PREFIXES):
            continue
        try:
            if entry.stat().st_mtime > cutoff:
                continue
            if entry.is_dir(follow_symlinks=False):
                shutil.rmtree(entry.path, ignore_errors=True)
            else:
                os.unlink(entry.path)
            removed += 1
        except OSError:
            pass
    return removed


def log_message(msg: Any) -> None:
    text = str(msg).rstrip("\r\n")
    for line in text.split("\n"):
        sys.stdout.write(f"LOG: {line.rstrip(chr(13))}\n")
    sys.stdout.flush()


def emit_event(payload: dict[str, Any]) -> None:
    sys.stdout.write(f"EVENT: {json.dumps(payload, ensure_ascii=False)}\n")
    sys.stdout.flush()


def to_finite_float(val: Any, fallback: float) -> float:
    if isinstance(val, bool) or val is None:
        return fallback
    try:
        f = float(val)
        return f if math.isfinite(f) else fallback
    except (TypeError, ValueError):
        return fallback


def _clamp_int(val: Any, lo: int, hi: int, fallback: int) -> int:
    n = math.floor(to_finite_float(val, float(fallback)) + 0.5)
    return max(lo, min(hi, n))


def _sanitize_background(bg: Any) -> dict[str, Any] | None:
    import re

    if not isinstance(bg, dict):
        return None
    mode = str(bg.get("mode") or "")
    if mode not in ("solid", "gradient", "blur"):
        return None

    def hex_col(c: Any, default: str) -> str:
        s = str(c or "")
        return s.lower() if re.match(r"^#[0-9a-fA-F]{6}$", s) else default

    angle = math.floor(to_finite_float(bg.get("angle"), 180) + 0.5)
    return {
        "mode": mode,
        "color": hex_col(bg.get("color"), "#000000"),
        "color2": hex_col(bg.get("color2"), "#0e0e12"),
        "angle": angle if angle in (45, 90, 135, 180) else 180,
        "blur": min(80, max(4, math.floor(to_finite_float(bg.get("blur"), 24) + 0.5))),
    }


def _sanitize_video_transform(vt: Any) -> dict[str, Any] | None:
    if not isinstance(vt, dict):
        return None
    flip_h = bool(vt.get("flipH"))
    flip_v = bool(vt.get("flipV"))

    def clamp_crop(val: Any) -> float:
        return max(0.0, min(45.0, to_finite_float(val, 0.0)))

    crop_t = clamp_crop(vt.get("cropTop"))
    crop_b = clamp_crop(vt.get("cropBottom"))
    crop_l = clamp_crop(vt.get("cropLeft"))
    crop_r = clamp_crop(vt.get("cropRight"))
    if crop_l + crop_r > 80.0:
        scale = 80.0 / (crop_l + crop_r)
        crop_l *= scale
        crop_r *= scale
    if crop_t + crop_b > 80.0:
        scale = 80.0 / (crop_t + crop_b)
        crop_t *= scale
        crop_b *= scale

    raw_preset = str(vt.get("colorPreset") or "").strip() or None
    color_preset = raw_preset if (raw_preset and raw_preset in _VALID_COLOR_PRESET_IDS) else None
    color_intensity = max(0.0, min(1.0, to_finite_float(vt.get("colorIntensity"), 1.0)))

    if not (flip_h or flip_v or crop_t > 0 or crop_b > 0 or crop_l > 0 or crop_r > 0 or (color_preset and color_intensity > 0)):
        return None

    return {
        "flipH": flip_h,
        "flipV": flip_v,
        "cropTop": round(crop_t, 2),
        "cropBottom": round(crop_b, 2),
        "cropLeft": round(crop_l, 2),
        "cropRight": round(crop_r, 2),
        "colorPreset": color_preset,
        "colorIntensity": round(color_intensity, 3),
    }


def resolve_export_options(data: dict[str, Any], settings: dict[str, Any]) -> dict[str, Any]:
    fit_modes = {"speed_up_tts", "stretch_video", "natural_flow"}
    presets = {"ultrafast", "superfast", "veryfast", "faster", "fast", "medium", "slow", "slower", "veryslow"}
    res_set = {480, 720, 1080, 1440, 2160}
    fps_set = {24, 25, 30, 50, 60}
    codecs = {"h264", "hevc"}
    containers = {"mp4", "mov", "mkv"}

    fit = data.get("fitMode") or "natural_flow"
    preset = data.get("preset") or settings.get("exportPreset") or "medium"
    res_h = math.floor(to_finite_float(data.get("resolutionH"), 0) + 0.5)
    fps = math.floor(to_finite_float(data.get("fps"), 0) + 0.5)
    bitrate = math.floor(to_finite_float(data.get("bitrateKbps"), 0) + 0.5)
    codec = str(data.get("codec") or "")
    container = str(data.get("container") or "")
    bg_audio = data.get("backgroundAudioPath")
    bgm_path = data.get("bgmPath")
    duck_strength = str(data.get("duckingStrength") or "medium").lower()
    if duck_strength not in ("light", "medium", "strong"):
        duck_strength = "medium"

    raw_enc_pref = str(data.get("encoderPref") or "auto").strip().lower()
    encoder_pref = raw_enc_pref if raw_enc_pref in ("auto", "nvenc", "qsv", "amf", "cpu") else "auto"

    raw_sub_mode = str(data.get("subtitleMode") or "").strip().lower()
    if raw_sub_mode in ("burn", "soft", "both", "none"):
        subtitle_mode = raw_sub_mode
    else:
        subtitle_mode = "burn" if data.get("burnSubtitles") is not False else "none"

    raw_exp_mode = str(data.get("exportMode") or "video").strip().lower()
    export_mode = "audio_only" if raw_exp_mode == "audio_only" else "video"

    raw_a_fmt = str(data.get("audioFormat") or "mp3").strip().lower()
    audio_format = raw_a_fmt if raw_a_fmt in ("mp3", "wav", "flac", "m4a") else "mp3"

    raw_a_scope = str(data.get("audioScope") or "mix").strip().lower()
    audio_scope = "tts_only" if raw_a_scope == "tts_only" else "mix"

    return {
        "opId": data.get("opId") or f"export_{int(time.time() * 1000)}",
        "fitMode": fit if fit in fit_modes else "natural_flow",
        "crf": _clamp_int(data["crf"] if data.get("crf") is not None else settings.get("exportCrf"), 0, 51, 18),
        "preset": preset if preset in presets else "medium",
        "resolutionH": res_h if res_h in res_set else None,
        "fps": fps if fps in fps_set else None,
        "bitrateKbps": bitrate if 500 <= bitrate <= 200_000 else None,
        "codec": codec if codec in codecs else "h264",
        "container": container if container in containers else "mp4",
        "encoderPref": encoder_pref,
        "videoVolume": to_finite_float(data.get("videoVolume"), to_finite_float(settings.get("videoVolume"), 1.0)),
        "ttsVolume": to_finite_float(data.get("ttsVolume"), to_finite_float(settings.get("ttsVolume"), 1.5)),
        "burnSubtitles": subtitle_mode in ("burn", "both"),
        "subtitleMode": subtitle_mode,
        "exportMode": export_mode,
        "audioFormat": audio_format,
        "audioScope": audio_scope,
        "burnOverlays": data.get("burnOverlays") is not False,
        "background": _sanitize_background(data.get("background")),
        "videoTransform": _sanitize_video_transform(data.get("videoTransform")),
        "backgroundAudioPath": bg_audio if isinstance(bg_audio, str) and bg_audio else None,
        "bgmPath": bgm_path if isinstance(bgm_path, str) and bgm_path else None,
        "bgmVolume": max(0.0, min(3.0, to_finite_float(data.get("bgmVolume"), 0.25))),
        "bgmLoop": data.get("bgmLoop") is not False,
        "autoDucking": bool(data.get("autoDucking")),
        "duckingStrength": duck_strength,
        "ffmpegBin": data.get("ffmpegBinPath") or settings.get("ffmpegPath") or "ffmpeg",
    }


def valid_video_segments(
    video_segments: list[dict[str, Any]] | None,
    media_duration: float | None = None,
) -> list[dict[str, float]]:
    if not isinstance(video_segments, list) or not video_segments:
        return []
    dur_limit = (
        float(media_duration)
        if isinstance(media_duration, (int, float)) and not isinstance(media_duration, bool) and math.isfinite(media_duration) and media_duration > 0
        else None
    )
    out: list[dict[str, float]] = []
    for seg in video_segments:
        if not seg:
            continue
        try:
            st = float(seg["startTime"])
            et = float(seg["endTime"])
            ts = float(seg["trimStart"])
        except (KeyError, TypeError, ValueError):
            continue
        if not (math.isfinite(st) and math.isfinite(et) and math.isfinite(ts)):
            continue
        if et <= st or st < 0 or ts < 0:
            continue
        if dur_limit is not None and ts + (et - st) > dur_limit + ONE_FRAME_TOLERANCE:
            continue
        out.append({"startTime": st, "endTime": et, "trimStart": ts})
    out.sort(key=lambda s: s["startTime"])
    return out


def compute_project_duration(
    media_duration: float | None = None,
    video_segments: list[dict[str, Any]] | None = None,
    subtitle_segments: list[dict[str, Any]] | None = None,
) -> float:
    md = (
        float(media_duration)
        if isinstance(media_duration, (int, float)) and not isinstance(media_duration, bool) and math.isfinite(media_duration) and media_duration > 0
        else None
    )
    vsegs = valid_video_segments(video_segments, media_duration)
    if vsegs:
        return max(s["endTime"] for s in vsegs)
    if md is not None:
        return md
    if isinstance(subtitle_segments, list) and subtitle_segments:
        mx = 0.0
        for s in subtitle_segments:
            try:
                et = float(s.get("endTime")) if s else math.nan
                if math.isfinite(et) and et > mx:
                    mx = et
            except (TypeError, ValueError):
                pass
        return mx
    return 0.0


def resolve_timing_plan_total(
    media_duration: float | None = None,
    video_segments: list[dict[str, Any]] | None = None,
    subtitle_segments: list[dict[str, Any]] | None = None,
) -> float:
    proj = compute_project_duration(media_duration, video_segments, subtitle_segments)
    pos = proj if proj > 0 else 0.0
    md_finite = isinstance(media_duration, (int, float)) and not isinstance(media_duration, bool) and math.isfinite(media_duration)
    res = min(pos, float(media_duration)) if (pos > 0 and md_finite) else (pos or (float(media_duration) if md_finite else 0.0))
    return res if (math.isfinite(res) and res > 0) else 0.0


def dubbing_plan_for_segments(
    segments: list[dict[str, Any]] | None,
    total_duration: float,
    global_voice_rate: float = 1.0,
    policy: dict[str, Any] | None = None,
) -> dict[str, Any]:
    valid = [
        s
        for s in (segments or [])
        if s
        and isinstance(s.get("startTime"), (int, float))
        and isinstance(s.get("endTime"), (int, float))
    ]
    valid.sort(key=lambda s: s["startTime"])
    starts = scene_split(valid)["sceneStartIndices"]
    sc_idx = scene_index_by_start(starts, len(valid))
    units: list[dict[str, Any]] = []
    for i, s in enumerate(valid):
        ad = s.get("audioDuration")
        if s.get("audioPath") and isinstance(ad, (int, float)) and not isinstance(ad, bool) and math.isfinite(ad) and ad > 0:
            units.append(
                {
                    "unitId": s.get("id"),
                    "startTime": s["startTime"],
                    "endTime": s["endTime"],
                    "audioDuration": ad,
                    "speakerId": s.get("speakerId") or None,
                    "sceneIndex": sc_idx[i] if i < len(sc_idx) else 0,
                }
            )
    return build_dubbing_plan(units, total_duration, {"globalVoiceRate": global_voice_rate, "policy": policy})


def _round3(val: Any) -> float:
    return math.floor(to_finite_float(val, 0.0) * 1000 + 0.5) / 1000


def _mmss(sec: Any) -> str:
    s = max(0, math.floor(to_finite_float(sec, 0.0)))
    return f"{s // 60:02d}:{s % 60:02d}"


def build_timing_infeasible_details(
    plan: dict[str, Any] | None,
    segments: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    seg_by_id = {str(s["id"]): s for s in (segments or []) if s and s.get("id") is not None}
    raw_min = to_finite_float((plan or {}).get("policy", {}).get("minVideoSpeed"), 0.4)
    inf_ids = {str(x) for x in ((plan or {}).get("infeasibleUnitIds") or [])}
    units_out: list[dict[str, Any]] = []
    for u in (plan or {}).get("units") or []:
        uid = str(u.get("unitId"))
        if uid not in inf_ids:
            continue
        seg = seg_by_id.get(uid)
        win = max(0.0, to_finite_float(u.get("plannedEnd"), 0) - to_finite_float(u.get("plannedStart"), 0))
        vs = to_finite_float(u.get("videoSpeed"), 1.0)
        if vs <= 0:
            vs = 1.0
        cap = win / vs
        ad = to_finite_float(u.get("audioDuration"), 0)
        at = to_finite_float(u.get("audioTempo"), 1.0)
        if at <= 0:
            at = 1.0
        req = ad / at
        units_out.append(
            {
                "segment_id": uid,
                "start_time": to_finite_float(seg.get("startTime") if seg else u.get("plannedStart"), 0),
                "end_time": to_finite_float(seg.get("endTime") if seg else u.get("plannedEnd"), 0),
                "text": spoken_text_of_seg(seg)[:160],
                "audio_duration": _round3(ad),
                "audio_tempo": at,
                "planned_start": to_finite_float(u.get("plannedStart"), 0),
                "planned_end": to_finite_float(u.get("plannedEnd"), 0),
                "capacity": _round3(cap),
                "required_seconds": _round3(req),
                "overflow_seconds": _round3(max(0.0, req - cap)),
                "video_speed": vs,
                "min_video_speed": raw_min,
            }
        )
    return {
        "segment_ids": [u["segment_id"] for u in units_out],
        "units": units_out,
        "min_video_speed": raw_min,
        "suggested_actions": list(_SUGGESTED_ACTIONS),
    }


def assert_timing_feasible(
    plan: dict[str, Any] | None,
    allow_infeasible: bool = False,
    segments: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    if not plan or plan.get("feasible") is not False:
        return {"warnings": []}
    details = build_timing_infeasible_details(plan, segments)
    if allow_infeasible is True:
        return {
            "warnings": [
                f"{len(details['units'])} câu quá dài — xuất bản nháp theo yêu cầu, "
                "các câu này có thể chồng tiếng lên câu sau (giữ nguyên toàn bộ tiếng, không cắt)."
            ],
            "details": details,
        }
    n = len(details["units"])
    samples = ", ".join(_mmss(u["start_time"]) for u in details["units"][:3])
    suffix = f" — bắt đầu ở {samples}{'…' if n > 3 else ''}" if samples else ""
    msg = (
        f"{n} câu lồng tiếng dài hơn khoảng trống trên timeline "
        f"(đã mượn khoảng trống và slow video tới {details['min_video_speed']}x){suffix}. "
        "Rút gọn/tách câu, nới cue hoặc tạo lại giọng rồi xuất lại."
    )
    raise ExportPolicyError("TIMING_INFEASIBLE", msg, details)


def compute_predicted_output_duration(
    plan: dict[str, Any] | None = None,
    project_content_duration: float | None = None,
    export_speed: float = 1.0,
) -> float:
    if plan and isinstance(plan.get("newTotalDuration"), (int, float)) and math.isfinite(plan["newTotalDuration"]) and plan["newTotalDuration"] > 0:
        return float(plan["newTotalDuration"])
    spd = float(export_speed) if (isinstance(export_speed, (int, float)) and math.isfinite(export_speed) and export_speed > 0) else 1.0
    if isinstance(project_content_duration, (int, float)) and math.isfinite(project_content_duration) and project_content_duration > 0:
        return float(project_content_duration) / spd
    return 0.0


__all__ = [
    "INLINE_TTS_THRESHOLD",
    "ONE_FRAME_TOLERANCE",
    "ExportPolicyError",
    "assert_timing_feasible",
    "build_timing_infeasible_details",
    "build_video_encoder_args",
    "cleanup_stale_temps",
    "clear_temp_files",
    "compute_predicted_output_duration",
    "compute_project_duration",
    "dubbing_plan_for_segments",
    "emit_event",
    "generate_ass",
    "generate_ass_file",
    "get_temp_dir",
    "get_temp_storage_info",
    "is_ffmpeg_resource_exhaustion",
    "log_message",
    "resolve_export_options",
    "resolve_timing_plan_total",
    "spoken_take_of_seg",
    "spoken_text_of_seg",
    "subtitle_text_of_seg",
    "to_finite_float",
    "unique_temp_token",
    "valid_video_segments",
]
