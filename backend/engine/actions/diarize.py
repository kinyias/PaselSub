"""Two-step voice analysis action handler:
  - Step 1 (`mode="gender"`): fast per-segment ECAPA-TDNN q8 v2 gender classification (~16 MB).
  - Step 2 (`mode="diarize"`): sherpa-onnx speaker diarization that reuses cached Step 1
    `(pMale, pFemale)` probabilities per cluster (and falls back to direct ONNX inference
    for any speaker/segment lacking cached probabilities).
"""

from __future__ import annotations

from typing import Any, Callable

import numpy as np

from service.diarization_models import get_model_paths
from ..diarization.aligner import align_segments_with_spans
from ..diarization.audio_loader import load_audio_16k_mono
from ..diarization.diarizer import run_diarization
from ..diarization.gender_classifier import (
    DEFAULT_GENDER_THRESHOLD,
    FALLBACK_GENDER_THRESHOLD,
    aggregate_cluster_gender_from_segments,
    classify_all_segments_gender,
    classify_speaker_clusters,
    classify_unassigned_segments,
)
from ..helpers import emit_event, get_temp_dir, log_message


def apply_default_gender_voices(
    speakers: list[dict[str, Any]],
    settings: dict[str, Any],
) -> list[dict[str, Any]]:
    """Fill `voiceId` from `defaultMaleVoice` / `defaultFemaleVoice` when not explicitly set."""
    male_voice = str(settings.get("defaultMaleVoice") or "").strip() or None
    female_voice = str(settings.get("defaultFemaleVoice") or "").strip() or None
    out: list[dict[str, Any]] = []
    for spk in speakers:
        item = dict(spk)
        if not item.get("voiceId"):
            g = str(item.get("gender") or "").strip().lower()
            if g == "nam" and male_voice:
                item["voiceId"] = male_voice
            elif g == "nữ" and female_voice:
                item["voiceId"] = female_voice
        out.append(item)
    return out


def diarize_video(
    data: dict[str, Any],
    settings: dict[str, Any] | None = None,
    log_fn: Callable[[str], None] | None = None,
    event_fn: Callable[[dict[str, Any]], None] | None = None,
) -> dict[str, Any]:
    """Run Step 1 (`mode="gender"`) or Step 2 (`mode="diarize"`) on a list of segments."""
    settings = settings or {}
    send_log = log_fn or log_message
    send_event = event_fn or emit_event
    op_id = data.get("opId")

    def emit_progress(stage: str, pct: float, message: str, extra: dict[str, Any] | None = None) -> None:
        if op_id:
            payload: dict[str, Any] = {
                "type": "progress",
                "op": "diarize",
                "opId": op_id,
                "stage": stage,
                "pct": pct,
                "percent": pct,
                "message": message,
            }
            if extra:
                payload.update(extra)
            send_event(payload)

    segments: list[dict[str, Any]] = list(data.get("segments") or [])
    if not segments:
        return {"segments": [], "speakers": [], "mode": "gender"}

    mode = str(data.get("mode") or "diarize").strip().lower()
    if mode not in ("gender", "diarize"):
        mode = "diarize"

    model_paths = get_model_paths(settings)
    seg_model = model_paths.get("segmentation")
    emb_model = model_paths.get("embedding")
    gen_model = model_paths.get("gender")
    if not gen_model:
        raise RuntimeError(
            "Chưa tải model ECAPA-TDNN phân biệt Nam/Nữ (~16 MB). Hãy mở Cài đặt để tải model."
        )
    has_diar_models = bool(seg_model and emb_model)

    ffmpeg_bin = settings.get("ffmpegPath") or "ffmpeg"
    temp_dir = get_temp_dir(settings)

    num_clusters_raw = data.get("numSpeakers")
    if num_clusters_raw is None:
        num_clusters_raw = settings.get("diarizationNumSpeakers", -1)
    try:
        num_clusters = int(num_clusters_raw)
    except (TypeError, ValueError):
        num_clusters = -1

    threshold_raw = data.get("threshold")
    if threshold_raw is None:
        threshold_raw = settings.get("diarizationThreshold", 0.5)
    threshold = float(threshold_raw)

    min_on = float(data.get("minDurationOn") or settings.get("diarizationMinDurationOn") or 0.3)
    min_off = float(data.get("minDurationOff") or settings.get("diarizationMinDurationOff") or 0.5)
    gender_threshold = float(data.get("genderThreshold") or DEFAULT_GENDER_THRESHOLD)

    audio_16k: np.ndarray | None = data.get("_preloadedAudio16k")
    if audio_16k is None:
        media_path = data.get("audioPath") or data.get("videoPath")
        emit_progress("extract_audio", 10.0, "Đang tách âm thanh 16kHz mono...")
        send_log("[Diarization] Đang chuẩn bị âm thanh 16kHz mono...")
        audio_16k = load_audio_16k_mono(
            str(media_path or ""),
            ffmpeg_bin=ffmpeg_bin,
            temp_dir=temp_dir,
            video_segments=data.get("videoSegments") or None,
        )

    # ── STEP 1 ONLY: Fast gender classification per segment (no sherpa-onnx diarization) ──
    if mode == "gender":
        emit_progress("gender_classify", 50.0, f"Đang phân biệt Nam/Nữ (Bước 1) cho {len(segments)} câu...")
        send_log(f"[Diarization] Bước 1 — Phân biệt Nam/Nữ trực tiếp (ECAPA-TDNN q8 v2) cho {len(segments)} câu...")
        updated_segments, classified = classify_all_segments_gender(
            audio_16k=audio_16k,
            segments=segments,
            model_path=gen_model,
            threshold=FALLBACK_GENDER_THRESHOLD,
        )
        audio_16k = None
        male_n = sum(1 for s in updated_segments if s.get("gender") == "nam")
        female_n = sum(1 for s in updated_segments if s.get("gender") == "nữ")
        send_log(f"[Diarization] ✓ Hoàn tất Bước 1: {classified}/{len(updated_segments)} câu ({male_n} nam, {female_n} nữ)")
        emit_progress(
            "done",
            100.0,
            f"Đã phân biệt giới tính: {male_n} nam · {female_n} nữ.",
            {"mode": "gender", "maleCount": male_n, "femaleCount": female_n},
        )
        return {
            "segments": updated_segments,
            "speakers": list(data.get("existingSpeakers") or []),
            "mode": "gender",
        }

    # ── STEP 2: Speaker diarization (sherpa-onnx) + reuse Step 1 probabilities when present ──
    spans: list[dict[str, Any]] = []
    if has_diar_models:
        emit_progress("diarize", 30.0, "Đang tách người nói (Bước 2 · sherpa-onnx)...")
        send_log(
            f"[Diarization] Bước 2 — Tách người nói (numSpeakers={'auto' if num_clusters <= 0 else num_clusters}, threshold={threshold:.2f})..."
        )
        try:
            spans = run_diarization(
                audio_16k=audio_16k,
                segmentation_model=str(seg_model),
                embedding_model=str(emb_model),
                num_clusters=num_clusters,
                threshold=threshold,
                min_duration_on=min_on,
                min_duration_off=min_off,
            )
            send_log(f"[Diarization] Tìm thấy {len(spans)} đoạn hội thoại từ diarization.")
        except Exception as exc:
            send_log(
                f"[Diarization] ⚠ Không tách được speaker cụ thể ({exc}) — sẽ phân biệt Nam/Nữ trực tiếp theo từng câu."
            )
            spans = []
    else:
        send_log("[Diarization] ⚠ Thiếu model segmentation/embedding — sẽ phân biệt Nam/Nữ trực tiếp theo từng câu.")

    emit_progress("align", 65.0, "Đang khớp nhân vật với phụ đề...")
    updated_segments, speakers = align_segments_with_spans(
        segments=segments,
        spans=spans,
        existing_speakers=data.get("existingSpeakers") or None,
    )

    if speakers:
        emit_progress("gender_classify", 80.0, f"Đang tổng hợp Nam/Nữ cho {len(speakers)} nhân vật...")
        unlocked_ids = [s["id"] for s in speakers if not s.get("genderLocked")]
        if unlocked_ids:
            # Reuse cached Step 1 (pMale, pFemale) per cluster to avoid redundant ONNX inference.
            cached_map = aggregate_cluster_gender_from_segments(
                segments=updated_segments,
                speaker_ids=unlocked_ids,
                threshold=gender_threshold,
            )
            missing_ids = [sid for sid in unlocked_ids if sid not in cached_map]
            if cached_map:
                send_log(f"[Diarization] Tái sử dụng kết quả Bước 1 cho {len(cached_map)}/{len(unlocked_ids)} nhân vật.")
            if missing_ids:
                send_log(f"[Diarization] Chạy ECAPA-TDNN q8 v2 cho {len(missing_ids)} nhân vật...")
                fresh_map = classify_speaker_clusters(
                    audio_16k=audio_16k,
                    segments=updated_segments,
                    speaker_ids=missing_ids,
                    model_path=gen_model,
                    threshold=gender_threshold,
                )
                cached_map.update(fresh_map)

            for spk in speakers:
                if spk.get("genderLocked"):
                    continue
                pred = cached_map.get(spk["id"])
                if pred:
                    g = pred.get("gender")
                    if not g and (pred.get("pMale", 0.0) > 0 or pred.get("pFemale", 0.0) > 0):
                        g = "nam" if pred.get("pMale", 0.0) >= pred.get("pFemale", 0.0) else "nữ"
                    spk["gender"] = g
                    spk["genderConfidence"] = pred.get("confidence")

        speakers = apply_default_gender_voices(speakers, settings)

    # Mirror speaker gender onto assigned segments (unless segment was manually locked).
    spk_by_id = {s["id"]: s for s in speakers}
    for seg in updated_segments:
        if seg.get("genderLocked") and seg.get("gender"):
            continue
        sid = seg.get("speakerId")
        if sid and sid in spk_by_id:
            spk = spk_by_id[sid]
            if spk.get("gender"):
                seg["gender"] = spk["gender"]
                seg["genderConfidence"] = spk["genderConfidence"]

    # Fallback: for any segment where speaker could NOT be identified (or lacks gender),
    # run ECAPA-TDNN v2 directly on that segment's audio so gender (nam/nữ) is still assigned.
    missing_before = sum(1 for s in updated_segments if not s.get("gender"))
    if missing_before > 0:
        emit_progress(
            "gender_classify",
            90.0,
            f"Đang phân biệt Nam/Nữ trực tiếp cho {missing_before} câu chưa rõ nhân vật...",
        )
        updated_segments, fallback_count = classify_unassigned_segments(
            audio_16k=audio_16k,
            segments=updated_segments,
            model_path=gen_model,
            threshold=FALLBACK_GENDER_THRESHOLD,
        )
        send_log(
            f"[Diarization] Đã gán giới tính trực tiếp cho {fallback_count}/{missing_before} câu chưa rõ nhân vật."
        )

    audio_16k = None

    summary = ", ".join(
        f"{s['name']} ({s['gender'] or '?'})" for s in speakers
    ) or "không xác định"
    send_log(f"[Diarization] ✓ Hoàn tất Bước 2: {len(speakers)} nhân vật — {summary}")
    emit_progress(
        "done",
        100.0,
        f"Hoàn tất phân tích {len(speakers)} nhân vật.",
        {"speakers": len(speakers), "mode": "diarize"},
    )

    return {
        "segments": updated_segments,
        "speakers": speakers,
        "mode": "diarize",
    }
