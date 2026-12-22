"""Video export action handler (converted from `Im` in `node_helper.js`).

Licensing, `exportPolicy` duration limits, ezmax watermark, and sealed file locks are excluded.
"""

from __future__ import annotations

import math
import os
import re
import subprocess
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable

from ..helpers import (
    INLINE_TTS_THRESHOLD,
    assert_timing_feasible,
    compute_predicted_output_duration,
    compute_project_duration,
    dubbing_plan_for_segments,
    emit_event,
    get_temp_dir,
    log_message,
    resolve_export_options,
    resolve_timing_plan_total,
    to_finite_float,
    unique_temp_token,
)
from ..timing.dubbing_plan import apply_global_speed_to_pieces, plan_to_timeline_pieces
from ..timing.legacy_planner import map_original_to_new, plan_timeline
from ..video.ass_generator import generate_ass_file, subtitle_text_of_seg
from ..video.encoder import (
    build_video_encoder_args,
    detect_video_encoder,
    ffprobe_bin_from_ffmpeg,
    premix_tts_clips,
    probe_alimiter_caps,
    probe_duration,
    probe_media_info,
    resolve_video_encoder,
    run_ffmpeg_with_progress,
)
from ..video.exporter import FfmpegExporter
from ..video.geometry import sanitize_composition

_DELAY_SUM_PREMIX_THRESHOLD_SEC = 600.0


def _js_round(val: float) -> int:
    return math.floor(val + 0.5)


def _is_pos_finite(val: Any) -> bool:
    if isinstance(val, bool) or val is None:
        return False
    try:
        f = float(val)
        return math.isfinite(f) and f > 0
    except (TypeError, ValueError):
        return False


def _same_path(a: Any, b: Any) -> bool:
    if not a or not b:
        return False
    return os.path.normcase(os.path.realpath(str(a))) == os.path.normcase(os.path.realpath(str(b)))


def _part_output_path(output_path: str) -> str:
    stem, ext = os.path.splitext(output_path)
    return f"{stem}.part{ext}" if ext else f"{output_path}.part"


def _probe_video_has_audio(ffprobe_bin: str, src: str) -> bool:
    kwargs: dict[str, Any] = {
        "capture_output": True,
        "text": True,
        "encoding": "utf-8",
        "errors": "replace",
    }
    if hasattr(subprocess, "CREATE_NO_WINDOW"):
        kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW
    try:
        proc = subprocess.run(
            [
                ffprobe_bin,
                "-v", "error",
                "-select_streams", "a",
                "-show_entries", "stream=codec_type",
                "-of", "csv=p=0",
                src,
            ],
            **kwargs,
        )
        return proc.returncode == 0 and bool(re.search(r"audio", proc.stdout or "", re.I))
    except Exception:
        return False


def _cleanup_paths(paths: list[str | None]) -> None:
    for p in paths:
        if p and os.path.exists(p):
            try:
                os.unlink(p)
            except OSError:
                pass


def _normalize_overlays_for_export(
    overlays: list[dict[str, Any]],
    out_w: int,
    out_h: int,
) -> list[dict[str, Any]]:
    """Convert normalized percentage overlay boxes (0..100) to clamped pixel coordinates."""
    vw = max(2, int(out_w or 1920))
    vh = max(2, int(out_h or 1080))
    min_dim = min(vw, vh)
    result: list[dict[str, Any]] = []
    for raw in overlays:
        if not isinstance(raw, dict):
            continue
        ov = dict(raw)
        if ov.get("visible") is False:
            ov["realVisible"] = False
            result.append(ov)
            continue
        ov.setdefault("realVisible", True)
        if ov.get("type") in ("filter", "audio"):
            result.append(ov)
            continue
        if ov.get("realX") is None or ov.get("realY") is None or ov.get("realWidth") is None or ov.get("realHeight") is None:
            px_x = _js_round(float(ov.get("x") or 0) / 100.0 * vw)
            px_y = _js_round(float(ov.get("y") or 0) / 100.0 * vh)
            px_w = _js_round(float(ov.get("width") or 20) / 100.0 * vw)
            px_h = _js_round(float(ov.get("height") or 12) / 100.0 * vh)
            px_x = max(0, min(px_x, vw - 2))
            px_y = max(0, min(px_y, vh - 2))
            px_w = max(2, min(px_w, vw - px_x))
            px_h = max(2, min(px_h, vh - px_y))
            ov["realX"] = px_x
            ov["realY"] = px_y
            ov["realWidth"] = px_w
            ov["realHeight"] = px_h
        if ov.get("type") == "text" and ov.get("realFontSize") is None:
            fs = float(ov.get("fontSize") or 28)
            ov["realFontSize"] = max(4, _js_round(fs * (vh / 720.0)))
        if ov.get("type") == "rect" and ov.get("realBorderWidth") is None:
            raw_bw = float(ov["borderWidth"]) if ov.get("borderWidth") is not None else 2.0
            ov["realBorderWidth"] = max(1, _js_round(raw_bw * (vh / 720.0))) if raw_bw > 0 else 0
        if ov.get("type") == "blur":
            if ov.get("realBlurRadius") is None:
                ov["realBlurRadius"] = max(12, _js_round(min_dim / 28.0))
            if ov.get("realPixelSize") is None:
                ov["realPixelSize"] = max(4, _js_round(float(ov.get("pixelSize") or 16) * (vw / 1280.0)))
            if ov.get("realDelogoBand") is None:
                ov["realDelogoBand"] = max(2, _js_round(float(ov.get("delogoBand") or 4) * (vw / 1280.0)))
        result.append(ov)
    return result


def export_video(
    data: dict[str, Any],
    settings: dict[str, Any] | None = None,
    log_fn: Callable[[str], None] | None = None,
    event_fn: Callable[[dict[str, Any]], None] | None = None,
) -> dict[str, Any]:
    settings = settings or {}
    send_log = log_fn or log_message
    send_event = event_fn or emit_event
    op_id_raw = data.get("opId")

    def emit_stage(stage: str) -> None:
        if op_id_raw:
            send_event({"type": "progress", "op": "export", "opId": op_id_raw, "stage": stage})

    source_video = data.get("sourceVideo")
    segments = data.get("segments") or []
    overlays = data.get("overlays") or []
    output_file_path = str(data.get("outputFilePath") or "")
    video_segments = data.get("videoSegments")

    if _same_path(source_video, output_file_path):
        raise RuntimeError(
            "Tên file xuất trùng với video nguồn — đổi tên file xuất để không ghi đè/mất video gốc."
        )

    emit_stage("probe")
    opts = resolve_export_options(data, settings)
    ffmpeg_bin = opts["ffmpegBin"]
    ffprobe_bin = ffprobe_bin_from_ffmpeg(ffmpeg_bin)
    exporter = FfmpegExporter(alimiter_caps=probe_alimiter_caps(ffmpeg_bin, log_fn=send_log))

    raw_speed = to_finite_float(data.get("speed"), 1.0)
    speed = raw_speed if (math.isfinite(raw_speed) and raw_speed > 0) else 1.0
    media_info = probe_media_info(str(source_video), ffprobe_bin, log_fn=send_log)

    composition = sanitize_composition(
        data.get("composition"),
        {
            "sourceWidth": media_info["width"],
            "sourceHeight": media_info["height"],
            "resolutionH": opts["resolutionH"],
        },
    )
    out_w = composition["outputWidth"] if composition else media_info["width"]
    out_h = composition["outputHeight"] if composition else media_info["height"]
    if composition:
        send_log(
            f"[Export] composition: canvas {composition['refCanvasWidth']}x{composition['refCanvasHeight']} "
            f"({composition['previewRatio']}) → output {out_w}x{out_h}, "
            f"source {media_info['width']}x{media_info['height']}"
        )
        if composition["claimedWidth"] and (
            composition["claimedWidth"] != out_w or composition["claimedHeight"] != out_h
        ):
            send_log(
                f"[Export] ⚠ UI dự đoán {composition['claimedWidth']}x{composition['claimedHeight']} "
                f"nhưng khung xuất thật là {out_w}x{out_h}."
            )

    # Probe TTS audio durations (parallel up to 8 workers)
    unique_audio_paths = list(
        dict.fromkeys(s["audioPath"] for s in segments if s and s.get("audioPath"))
    )
    dur_map: dict[str, float | None] = {}
    to_probe: list[str] = []
    for ap in unique_audio_paths:
        existing = next(
            (s for s in segments if s and s.get("audioPath") == ap and _is_pos_finite(s.get("audioDuration"))),
            None,
        )
        if existing is not None:
            dur_map[ap] = float(existing["audioDuration"])
        else:
            to_probe.append(ap)

    if to_probe:
        def _probe_one(path: str) -> tuple[str, float | None]:
            d = probe_duration(path, ffprobe_bin)
            return path, (d if _is_pos_finite(d) else None)

        with ThreadPoolExecutor(max_workers=min(8, len(to_probe))) as pool:
            for ap, d in pool.map(_probe_one, to_probe):
                dur_map[ap] = d

    segs_with_dur: list[dict[str, Any]] = [
        ({**s, "audioDuration": dur_map.get(s["audioPath"])} if (s and s.get("audioPath")) else s)
        for s in segments
    ]

    emit_stage("plan")
    project_dur = compute_project_duration(
        media_duration=media_info["duration"],
        video_segments=video_segments,
        subtitle_segments=segs_with_dur,
    )
    proj_dur_pos = project_dur if project_dur > 0 else 0.0

    # Assign ttsWindowSec for sequential TTS clips
    tts_sorted = sorted(
        (s for s in segs_with_dur if s and s.get("audioPath")),
        key=lambda s: s["startTime"],
    )
    for idx, seg in enumerate(tts_sorted):
        if idx + 1 < len(tts_sorted):
            seg["ttsWindowSec"] = max(0.0, tts_sorted[idx + 1]["startTime"] - seg["startTime"])
        else:
            seg["ttsWindowSec"] = max(0.05, proj_dur_pos - seg["startTime"])

    tts_segs = [s for s in segs_with_dur if s and s.get("audioPath")]
    plan: dict[str, Any] | None = None

    if tts_segs and opts["fitMode"] == "stretch_video":
        if _is_pos_finite(media_info["duration"]):
            all_measured = True
            plan_scenes: list[dict[str, Any]] = []
            for s in segs_with_dur:
                ad = None
                if s.get("audioPath"):
                    ad = s.get("audioDuration")
                    if not _is_pos_finite(ad):
                        all_measured = False
                        ad = None
                plan_scenes.append(
                    {
                        "id": s.get("id"),
                        "startTime": s["startTime"],
                        "endTime": s["endTime"],
                        "audioDuration": ad,
                    }
                )
            if all_measured:
                plan = plan_timeline(
                    plan_scenes,
                    media_info["duration"],
                    speed,
                    {"fitMode": opts["fitMode"], "fps": media_info["fps"]},
                )
            else:
                send_log("[export] stretch_video: some TTS clip durations are unmeasured — retiming skipped; voices may overlap")
        else:
            send_log("[export] stretch_video: media duration unknown — retiming skipped; voices may overlap")

    planned_segs: list[dict[str, Any]] | None = None
    planned_tts_segs: list[dict[str, Any]] | None = None

    if tts_segs and opts["fitMode"] == "natural_flow":
        if not _is_pos_finite(media_info["duration"]):
            raise RuntimeError("natural_flow: không đọc được thời lượng video — không thể lập timing plan.")
        unmeasured = [s for s in tts_segs if not _is_pos_finite(s.get("audioDuration"))]
        if unmeasured:
            raise RuntimeError(
                f"natural_flow: {len(unmeasured)} clip TTS chưa đo được thời lượng — tạo lại TTS rồi xuất lại."
            )
        if abs(speed - 1.0) > 0.001:
            send_log(
                f"[Export] natural_flow: áp tốc độ video toàn cục {speed}x như preview "
                "(video + giọng cùng nhịp; cụm cần chờ giọng vẫn chậm tương ứng)."
            )
        total_for_plan = resolve_timing_plan_total(
            media_duration=media_info["duration"],
            video_segments=video_segments,
            subtitle_segments=segs_with_dur,
        )
        dub_plan = dubbing_plan_for_segments(
            segs_with_dur,
            total_for_plan,
            global_voice_rate=to_finite_float(data.get("voiceRate"), 1.0),
        )
        feas = assert_timing_feasible(
            dub_plan,
            allow_infeasible=data.get("allowInfeasible") is True,
            segments=segs_with_dur,
        )
        for w in feas["warnings"]:
            send_log(f"[Export] ⚠️ {w}")

        base_timeline = plan_to_timeline_pieces(dub_plan, total_for_plan, {"fps": media_info["fps"]})
        scaled_timeline = apply_global_speed_to_pieces(base_timeline, speed)
        plan = {
            "pieces": scaled_timeline["pieces"],
            "newTotalDuration": scaled_timeline["newTotalDuration"],
        }

        unit_by_id = {u["unitId"]: u for u in dub_plan["units"]}
        planned_segs = []
        for s in segs_with_dur:
            u = unit_by_id.get(s.get("id")) if (s and s.get("audioPath")) else None
            if u:
                planned_segs.append(
                    {
                        **s,
                        "startTime": u["plannedStart"],
                        "endTime": u["plannedEnd"],
                        "ttsWindowSec": None,
                        "audioTempo": u["audioTempo"] * speed,
                    }
                )
            else:
                planned_segs.append(s)
        planned_tts_segs = [s for s in planned_segs if s and s.get("audioPath")]

        slow_clusters = [c for c in dub_plan["clusters"] if c["videoSpeed"] < 0.999]
        sped_units = sum(1 for u in dub_plan["units"] if u["audioTempo"] > 1)
        borrowed_units = sum(
            1 for u in dub_plan["units"] if u.get("borrowLeftSec", 0) > 0 or u.get("borrowRightSec", 0) > 0
        )
        min_vspd = f"{min(c['videoSpeed'] for c in slow_clusters):.2f}" if slow_clusters else "1.00"
        send_log(
            f"[Export] natural_flow: {len(dub_plan['units'])} câu, mượn gap {borrowed_units} câu, "
            f"{sped_units} câu tăng nhẹ tốc độ giọng, {len(slow_clusters)} cụm slow video (min {min_vspd}x)."
        )

    burn_segs = segs_with_dur if opts["burnSubtitles"] else []
    burn_overlays = _normalize_overlays_for_export(
        list(overlays) if opts["burnOverlays"] else [],
        out_w=out_w,
        out_h=out_h,
    )

    # Probe video overlay audio tracks
    vid_ov_srcs = list(
        dict.fromkeys(
            ov["src"] for ov in burn_overlays if ov and ov.get("type") == "video" and ov.get("src")
        )
    )
    if vid_ov_srcs:
        has_audio_map: dict[str, bool] = {}
        with ThreadPoolExecutor(max_workers=min(4, len(vid_ov_srcs))) as pool:
            for src, has_a in zip(
                vid_ov_srcs,
                pool.map(lambda s: _probe_video_has_audio(ffprobe_bin, s), vid_ov_srcs),
            ):
                has_audio_map[src] = has_a
        burn_overlays = [
            ({**ov, "mediaHasAudio": has_audio_map.get(ov["src"], False)} if (ov and ov.get("type") == "video") else ov)
            for ov in burn_overlays
        ]

    predicted_dur = compute_predicted_output_duration(
        plan=plan,
        project_content_duration=project_dur,
        export_speed=speed,
    )

    audio_segs = planned_segs if planned_segs is not None else segs_with_dur
    premixed_path: str | None = None
    delay_sum = 0.0
    for s in (planned_tts_segs if planned_tts_segs is not None else tts_segs):
        st = float(s.get("startTime") or 0.0)
        mapped = map_original_to_new(plan["pieces"], st) if plan else (st / speed)
        if math.isfinite(mapped) and mapped > 0:
            delay_sum += mapped

    if len(tts_segs) > INLINE_TTS_THRESHOLD or delay_sum > _DELAY_SUM_PREMIX_THRESHOLD_SEC:
        send_log(
            f"[Export] {len(tts_segs)} TTS clips (tổng delay ~{_js_round(delay_sum)}s) vượt ngưỡng inline "
            f"an toàn ({INLINE_TTS_THRESHOLD} clip / {int(_DELAY_SUM_PREMIX_THRESHOLD_SEC)}s delay); "
            "pre-mixing into a single track..."
        )
        emit_stage("premix")
        premixed_path = premix_tts_clips(
            planned_tts_segs if planned_tts_segs is not None else tts_segs,
            plan=plan,
            speed=speed,
            fit_mode=opts["fitMode"],
            ffmpeg_bin=ffmpeg_bin,
            log_fn=send_log,
            temp_dir=get_temp_dir(settings),
        )
        probed_mix = probe_duration(premixed_path, ffprobe_bin) if premixed_path else math.nan
        mix_dur = (
            probed_mix
            if _is_pos_finite(probed_mix)
            else (
                predicted_dur
                if predicted_dur > 0
                else (media_info["duration"] if math.isfinite(media_info["duration"]) else 0.0)
            )
        )
        if premixed_path:
            audio_segs = [
                {
                    "id": "__premixed_tts__",
                    "startTime": 0.0,
                    "endTime": mix_dur * (1.0 if plan else speed),
                    "audioDuration": mix_dur,
                    "audioPath": premixed_path,
                }
            ]
        else:
            send_log("[Export] Warning: no TTS clip files were found on disk; exporting without TTS audio.")
            audio_segs = [
                ({**s, "audioPath": None} if (s and s.get("audioPath")) else s)
                for s in (planned_segs if planned_segs is not None else segs_with_dur)
            ]

    if not premixed_path:
        missing_paths: list[str] = []
        checked: list[dict[str, Any]] = []
        for s in audio_segs:
            if s and s.get("audioPath") and not os.path.exists(s["audioPath"]):
                missing_paths.append(s["audioPath"])
                checked.append({**s, "audioPath": None})
            else:
                checked.append(s)
        audio_segs = checked
        if missing_paths:
            send_log(
                f"[Export] Cảnh báo: thiếu {len(missing_paths)} file giọng đọc trên đĩa "
                f"(ví dụ: {os.path.basename(missing_paths[0])}). Các đoạn đó sẽ không có tiếng."
            )

    is_audio_only = opts.get("exportMode") == "audio_only"
    audio_scope = opts.get("audioScope") or "mix"
    subtitle_mode = opts.get("subtitleMode") or ("burn" if opts["burnSubtitles"] else "none")
    burn_subtitles_flag = (not is_audio_only) and subtitle_mode in ("burn", "both")
    embed_soft_sub = (not is_audio_only) and subtitle_mode in ("soft", "both")

    ass_path: str | None = None
    soft_sub_path: str | None = None
    map_t = (lambda t: map_original_to_new(plan["pieces"], t)) if plan else (lambda t: t / speed)
    mapped_sub_segs = [
        {**s, "startTime": map_t(s["startTime"]), "endTime": map_t(s["endTime"])}
        for s in segs_with_dur
        if s and str(subtitle_text_of_seg(s)).strip()
    ]
    if burn_subtitles_flag and mapped_sub_segs:
        ass_path = os.path.join(get_temp_dir(settings), f"ag_subs_{unique_temp_token()}.ass")
        try:
            generate_ass_file(mapped_sub_segs, out_w, out_h, ass_path, fonts_dir=data.get("fontsDir") or None)
        except Exception:
            _cleanup_paths([premixed_path, ass_path])
            raise
        send_log(f"[Export] Rendering {len(mapped_sub_segs)} captions as a libass subtitle track.")

    if embed_soft_sub and mapped_sub_segs:
        if opts["container"] == "mkv":
            if ass_path:
                soft_sub_path = ass_path
            else:
                soft_sub_path = os.path.join(get_temp_dir(settings), f"ag_soft_{unique_temp_token()}.ass")
                generate_ass_file(mapped_sub_segs, out_w, out_h, soft_sub_path, fonts_dir=data.get("fontsDir") or None)
        else:
            from service.project_store import generate_srt_content

            soft_sub_path = os.path.join(get_temp_dir(settings), f"ag_soft_{unique_temp_token()}.srt")
            with open(soft_sub_path, "w", encoding="utf-8") as sf:
                sf.write(generate_srt_content(mapped_sub_segs, use_translation=True))
        send_log(f"[Export] Embedding soft subtitle track ({os.path.basename(soft_sub_path)}).")

    target_w: int | None = None
    target_h: int | None = None
    if not composition:
        mw, mh = media_info["width"], media_info["height"]
        if opts["resolutionH"] and mh > 0 and mw > 0 and opts["resolutionH"] != mh:
            target_h = _js_round(opts["resolutionH"] / 2.0) * 2
            target_w = max(2, _js_round(mw * target_h / mh / 2.0) * 2)
        if target_h is None and mw > 0 and mh > 0 and (mw % 2 or mh % 2):
            target_h = max(2, _js_round(mh / 2.0) * 2)
            target_w = max(2, _js_round(mw * target_h / mh / 2.0) * 2)

    src_fps_round = _js_round(float(media_info["fps"] or 0))
    target_fps = opts["fps"] if (opts["fps"] and opts["fps"] != src_fps_round) else None

    if opts["backgroundAudioPath"] and not os.path.exists(opts["backgroundAudioPath"]):
        _cleanup_paths([premixed_path, ass_path])
        raise RuntimeError("File nền tách vocal không tồn tại — hãy tách vocal lại rồi xuất.")

    eff_video_vol = 0.0 if (is_audio_only and audio_scope == "tts_only") else opts["videoVolume"]
    eff_bgm_path = None if (is_audio_only and audio_scope == "tts_only") else (
        opts.get("bgmPath") if (opts.get("bgmPath") and os.path.exists(opts["bgmPath"])) else None
    )
    eff_has_audio = (
        False if (is_audio_only and audio_scope == "tts_only")
        else (True if opts["backgroundAudioPath"] else media_info["hasAudio"])
    )

    emit_stage("graph")
    graph = exporter.build_filter_graph(
        burn_segs if burn_subtitles_flag else [],
        [] if is_audio_only else burn_overlays,
        speed,
        out_w,
        out_h,
        plan,
        {
            "composition": composition,
            "sourceDurationSec": media_info["duration"] if math.isfinite(media_info["duration"]) else None,
            "videoVolume": eff_video_vol,
            "ttsVolume": opts["ttsVolume"],
            "videoSegments": video_segments,
            "backgroundAudioPath": None if (is_audio_only and audio_scope == "tts_only") else opts["backgroundAudioPath"],
            "bgmPath": eff_bgm_path,
            "bgmVolume": opts.get("bgmVolume", 0.25),
            "bgmLoop": opts.get("bgmLoop", True),
            "autoDucking": opts.get("autoDucking", False),
            "duckingStrength": opts.get("duckingStrength", "medium"),
            "hasAudio": eff_has_audio,
            "audioSegments": audio_segs,
            "fitMode": opts["fitMode"],
            "expectedDuration": predicted_dur,
            "subtitlesAssPath": ass_path if burn_subtitles_flag else None,
            "syncSegments": segs_with_dur,
            "fontsDir": data.get("fontsDir") or None,
            "tempDir": get_temp_dir(settings),
            "targetWidth": target_w,
            "targetHeight": target_h,
            "targetFps": target_fps,
            "background": opts["background"],
            "videoTransform": opts.get("videoTransform"),
            "sourceFps": src_fps_round or 30,
        },
    )

    ff_args = ["-y", "-i", str(source_video)]
    input_count = 1
    for tp in graph.get("ttsAudioPaths") or []:
        ff_args.extend(["-i", tp])
        input_count += 1

    media_inputs = graph.get("mediaInputs") or []
    for mi in media_inputs:
        if mi.get("kind") == "image":
            if mi.get("gif"):
                ff_args.extend(["-ignore_loop", "0"])
            else:
                ff_args.extend(["-loop", "1"])
        ff_args.extend(["-i", mi["path"]])
        input_count += 1
    if media_inputs:
        send_log(f"[Export] Burning {len(media_inputs)} imported media overlay(s) into the video.")

    bg_in = graph.get("backgroundAudioInput")
    if bg_in and bg_in.get("path"):
        ff_args.extend(["-i", bg_in["path"]])
        input_count += 1
        send_log("[Export] Dùng nền tách vocal thay track âm thanh gốc.")

    bgm_in = graph.get("bgmAudioInput")
    if bgm_in and bgm_in.get("path"):
        if bgm_in.get("loop", True):
            ff_args.extend(["-stream_loop", "-1", "-i", bgm_in["path"]])
        else:
            ff_args.extend(["-i", bgm_in["path"]])
        input_count += 1
        send_log(f"[Export] Trộn nhạc nền BGM: {os.path.basename(bgm_in['path'])}")

    soft_sub_input_idx: int | None = None
    if soft_sub_path and os.path.exists(soft_sub_path):
        soft_sub_input_idx = input_count
        ff_args.extend(["-i", soft_sub_path])
        input_count += 1

    if is_audio_only:
        filter_complex = graph.get("audioFilterComplex") or ""
        if not filter_complex:
            _cleanup_paths([premixed_path, ass_path, soft_sub_path])
            raise RuntimeError("Không có track âm thanh nào để xuất audio.")
    else:
        filter_complex = graph["filterComplex"]
        if graph.get("audioFilterComplex"):
            filter_complex += "; " + graph["audioFilterComplex"]

    extra_ov_temps = list(graph.get("extraTempFiles") or [])
    filter_script_path = os.path.join(get_temp_dir(settings), f"ag_filter_{unique_temp_token()}.txt")
    all_temps = [filter_script_path, premixed_path, ass_path, soft_sub_path, *extra_ov_temps]
    try:
        with open(filter_script_path, "w", encoding="utf-8") as f:
            f.write(filter_complex)
    except Exception:
        _cleanup_paths(all_temps)
        raise

    ff_args.extend(["-filter_complex_script", filter_script_path])
    if is_audio_only:
        ff_args.extend(["-map", "[aout]", "-vn"])
        a_fmt = opts.get("audioFormat") or "mp3"
        if a_fmt == "wav":
            ff_args.extend(["-c:a", "pcm_s16le"])
        elif a_fmt == "flac":
            ff_args.extend(["-c:a", "flac"])
        elif a_fmt == "m4a":
            ff_args.extend(["-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"])
        else:
            ff_args.extend(["-c:a", "libmp3lame", "-b:a", "192k"])
        if predicted_dur > 0:
            ff_args.extend(["-t", f"{predicted_dur:.3f}"])
        ff_args.extend(["-progress", "pipe:1", "-nostats"])
        part_path = _part_output_path(output_file_path)
        ff_args.append(part_path)
        extra_cleanup = [p for p in (premixed_path, ass_path, soft_sub_path, *extra_ov_temps) if p]
        emit_stage("encode")
        send_log(f"[Export] Exporting audio-only ({a_fmt.upper()}, scope={audio_scope})...")
        run_ffmpeg_with_progress(
            ffmpeg_bin,
            ff_args,
            op_id=opts["opId"],
            output_file_path=part_path,
            filter_script_path=filter_script_path,
            expected_duration=predicted_dur,
            extra_cleanup_paths=extra_cleanup,
            encoder_label=f"Audio ({a_fmt.upper()})",
            log_fn=send_log,
            event_fn=send_event,
        )
        try:
            os.replace(part_path, output_file_path)
        except OSError as exc:
            _cleanup_paths([part_path])
            raise RuntimeError(f"Không ghi được file audio đích: {exc}") from exc
        return {
            "success": True,
            "opId": opts["opId"],
            "outputFilePath": output_file_path,
            "projectDurationSec": project_dur,
            "outputDurationSec": predicted_dur,
        }

    ff_args.extend(["-map", "[vout]"])
    produces_a = graph.get("producesAudioOut")
    if produces_a is not None:
        has_aout = bool(produces_a)
    else:
        has_aout = bool(graph.get("hasTtsAudio") or graph.get("needsAudioSpeedFilter") or graph.get("hasMediaAudio"))
    if has_aout:
        ff_args.extend(["-map", "[aout]"])
    elif bg_in:
        ff_args.extend(["-map", f"{bg_in['index']}:a?"])
    else:
        ff_args.extend(["-map", "0:a?"])

    if soft_sub_input_idx is not None:
        sub_codec = "ass" if opts["container"] == "mkv" else "mov_text"
        ff_args.extend([
            "-map", f"{soft_sub_input_idx}:0",
            "-c:s", sub_codec,
            "-metadata:s:s:0", "language=vie",
            "-disposition:s:0", "default",
        ])

    try:
        encoder = resolve_video_encoder(ffmpeg_bin, opts["codec"], opts.get("encoderPref", "auto"))
        enc_idx = len(ff_args)
        enc_args = build_video_encoder_args(encoder["name"], opts["crf"], opts["preset"], opts["bitrateKbps"])
    except Exception:
        _cleanup_paths(all_temps)
        raise

    ff_args.extend(enc_args)
    ff_args.extend(["-pix_fmt", "yuv420p"])
    if opts["codec"] == "hevc" and opts["container"] in ("mp4", "mov"):
        ff_args.extend(["-tag:v", "hvc1"])
    if opts["container"] in ("mp4", "mov"):
        ff_args.extend(["-movflags", "+faststart"])
    ff_args.extend(["-c:a", "aac", "-b:a", "192k", "-avoid_negative_ts", "make_zero"])
    if predicted_dur > 0:
        ff_args.extend(["-t", f"{predicted_dur:.3f}"])
    ff_args.extend(["-progress", "pipe:1", "-nostats"])

    part_path = _part_output_path(output_file_path)
    ff_args.append(part_path)
    extra_cleanup = [p for p in (premixed_path, ass_path, soft_sub_path, *extra_ov_temps) if p]

    final_w = target_w if (target_w and target_h) else out_w
    final_h = target_h if (target_w and target_h) else out_h

    def log_launch(enc_label: str) -> None:
        send_log(
            f"[Export] Launching FFmpeg (bin={ffmpeg_bin}, {media_info['width']}x{media_info['height']}, "
            f"encoder={enc_label}, audio={'yes' if media_info['hasAudio'] else 'no'}, "
            f"fit={opts['fitMode']}, crf={opts['crf']}, preset={opts['preset']}, out={final_w}x{final_h}, "
            f"fps={target_fps or 'source'}, codec={opts['codec']}, container={opts['container']}, "
            f"bitrate={str(opts['bitrateKbps']) + 'k' if opts['bitrateKbps'] else 'crf'}, "
            f"videoVolume={opts['videoVolume']}, ttsVolume={opts['ttsVolume']}, "
            f"burnSubtitles={opts['burnSubtitles']}, burnOverlays={opts['burnOverlays']})..."
        )

    log_launch(encoder["label"])
    emit_stage("encode")
    cpu_enc = "libx265" if opts["codec"] == "hevc" else "libx264"
    is_gpu = encoder["name"] != cpu_enc

    try:
        run_ffmpeg_with_progress(
            ffmpeg_bin,
            ff_args,
            op_id=opts["opId"],
            output_file_path=part_path,
            filter_script_path=filter_script_path,
            expected_duration=predicted_dur,
            extra_cleanup_paths=extra_cleanup,
            keep_temp_on_fail=is_gpu,
            encoder_label=encoder["label"],
            log_fn=send_log,
            event_fn=send_event,
        )
    except Exception as exc:
        if not is_gpu:
            raise
        warn_msg = (
            f"[Export] Bộ mã hoá GPU ({encoder['label']}) xuất video thất bại — thử lại bằng CPU ({cpu_enc}). "
            f"Chi tiết: {str(exc)[-400:]}"
        )
        send_log(warn_msg)
        send_event({"type": "log", "op": "export", "opId": opts["opId"], "message": warn_msg + "\n"})
        cpu_args = list(ff_args)
        cpu_enc_args = build_video_encoder_args(cpu_enc, opts["crf"], opts["preset"], opts["bitrateKbps"])
        cpu_args[enc_idx : enc_idx + len(enc_args)] = cpu_enc_args
        cpu_label = f"CPU ({cpu_enc}, all cores)"
        log_launch(cpu_label)
        run_ffmpeg_with_progress(
            ffmpeg_bin,
            cpu_args,
            op_id=opts["opId"],
            output_file_path=part_path,
            filter_script_path=filter_script_path,
            expected_duration=predicted_dur,
            extra_cleanup_paths=extra_cleanup,
            encoder_label=cpu_label,
            log_fn=send_log,
            event_fn=send_event,
        )

    try:
        os.replace(part_path, output_file_path)
    except OSError:
        time.sleep(0.5)
        try:
            os.replace(part_path, output_file_path)
        except OSError as exc:
            _cleanup_paths([part_path])
            raise RuntimeError(
                f"Xuất xong nhưng không ghi được file đích ({exc.errno or exc}) — "
                "file đang bị chương trình khác giữ? Đóng player/trình chỉnh sửa đang mở file rồi xuất lại."
            ) from exc

    return {
        "success": True,
        "opId": opts["opId"],
        "outputFilePath": output_file_path,
        "projectDurationSec": project_dur,
        "outputDurationSec": predicted_dur,
    }
