"""ECAPA-TDNN q8 v2 voice gender classifier (ONNX Runtime CPU).

Model: `Alice-Sabrina-Ivy/voice-gender-classifier-onnx-q8-v2`
- Input: raw mono 16kHz float32 waveform, shape `(batch, time)` (log-mel is baked inside graph, NO external normalization).
- Output: raw pre-softmax logits, shape `(batch, 2)`, where `0 = male`, `1 = female`.
"""

from __future__ import annotations

import os
import threading
from typing import Any

import numpy as np

SAMPLE_RATE = 16000
DEFAULT_GENDER_THRESHOLD = 0.70
FALLBACK_GENDER_THRESHOLD = 0.50
MAX_WINDOW_SEC = 6.0
MIN_CLEAN_SEC = 0.40
MAX_POOL_SEC = 20.0

_SESSION_LOCK = threading.Lock()
_CACHED_MODEL_PATH: str | None = None
_CACHED_SESSION: Any = None
_CACHED_IO: tuple[str, str] | None = None


def unload_gender_model() -> None:
    """Release cached ONNX Runtime session to free memory."""
    global _CACHED_MODEL_PATH, _CACHED_SESSION, _CACHED_IO
    with _SESSION_LOCK:
        _CACHED_MODEL_PATH = None
        _CACHED_SESSION = None
        _CACHED_IO = None


def _get_session(model_path: str) -> tuple[Any, str, str]:
    import onnxruntime as ort

    with _SESSION_LOCK:
        global _CACHED_MODEL_PATH, _CACHED_SESSION, _CACHED_IO
        if _CACHED_SESSION is not None and _CACHED_MODEL_PATH == model_path and _CACHED_IO is not None:
            return _CACHED_SESSION, _CACHED_IO[0], _CACHED_IO[1]

        sess_opts = ort.SessionOptions()
        sess_opts.intra_op_num_threads = max(1, min(4, os.cpu_count() or 2))
        sess_opts.inter_op_num_threads = 1
        session = ort.InferenceSession(model_path, sess_options=sess_opts, providers=["CPUExecutionProvider"])
        in_name = session.get_inputs()[0].name
        out_name = session.get_outputs()[0].name
        _CACHED_MODEL_PATH = model_path
        _CACHED_SESSION = session
        _CACHED_IO = (in_name, out_name)
        return session, in_name, out_name


def softmax_2d(logits: np.ndarray) -> np.ndarray:
    """Numerically stable softmax over the last axis."""
    arr = np.asarray(logits, dtype=np.float64)
    shifted = arr - np.max(arr, axis=-1, keepdims=True)
    exps = np.exp(shifted)
    return exps / np.sum(exps, axis=-1, keepdims=True)


def split_windows(start: float, end: float, max_window_sec: float = MAX_WINDOW_SEC) -> list[tuple[float, float]]:
    """Split a time interval into contiguous windows each at most `max_window_sec`."""
    if end <= start:
        return []
    dur = end - start
    if dur <= max_window_sec:
        return [(start, end)]
    out: list[tuple[float, float]] = []
    cur = start
    while cur < end - 1e-6:
        nxt = min(end, cur + max_window_sec)
        # Merge very short trailing sliver into previous window if reasonable.
        if (nxt - cur) < 0.5 and out:
            prev_s, _ = out[-1]
            out[-1] = (prev_s, nxt)
        else:
            out.append((cur, nxt))
        cur = nxt
    return out


def aggregate_gender_votes(
    votes: list[tuple[float, float, float]],
    threshold: float = DEFAULT_GENDER_THRESHOLD,
) -> dict[str, Any]:
    """Compute duration-weighted softmax vote over `(p_male, p_female, duration_sec)` entries.

    Returns `{"gender": "nam" | "nữ" | None, "confidence": float, "pMale": float, "pFemale": float}`.
    """
    valid = [(pm, pf, dur) for pm, pf, dur in votes if dur > 0]
    if not valid:
        return {"gender": None, "confidence": 0.0, "pMale": 0.0, "pFemale": 0.0}

    total_w = sum(dur for _, _, dur in valid)
    p_male = sum(pm * dur for pm, _, dur in valid) / total_w
    p_female = sum(pf * dur for _, pf, dur in valid) / total_w

    conf = max(p_male, p_female)
    if conf < threshold:
        gender = None
    else:
        gender = "nam" if p_male >= p_female else "nữ"

    return {
        "gender": gender,
        "confidence": round(float(conf), 4),
        "pMale": round(float(p_male), 4),
        "pFemale": round(float(p_female), 4),
    }


def _select_clean_windows(
    segments: list[dict[str, Any]],
    speaker_id: str,
    max_pool_sec: float = MAX_POOL_SEC,
) -> list[tuple[float, float]]:
    """Select cleanest non-mixed speech windows for a speaker up to `max_pool_sec`."""
    candidates_primary: list[tuple[float, float, float]] = []
    candidates_fallback: list[tuple[float, float, float]] = []

    for seg in segments:
        if seg.get("speakerId") != speaker_id:
            continue
        start = float(seg.get("startTime", 0.0))
        end = float(seg.get("endTime", 0.0))
        dur = end - start
        if dur <= 0.15:
            continue
        is_mixed = bool(seg.get("speakerMixed"))
        if not is_mixed and dur >= MIN_CLEAN_SEC:
            # Prefer mid-length clean clips (1.0..6.0s) first.
            priority = 1.0 if 1.0 <= dur <= MAX_WINDOW_SEC else (0.8 if dur > MAX_WINDOW_SEC else 0.6)
            candidates_primary.append((priority * min(dur, MAX_WINDOW_SEC), start, end))
        else:
            candidates_fallback.append((dur, start, end))

    chosen_src = candidates_primary if candidates_primary else candidates_fallback
    chosen_src.sort(key=lambda item: item[0], reverse=True)

    windows: list[tuple[float, float]] = []
    pooled = 0.0
    for _, start, end in chosen_src:
        for ws, we in split_windows(start, end, MAX_WINDOW_SEC):
            wd = we - ws
            if wd < 0.25:
                continue
            if pooled + wd > max_pool_sec and windows:
                remain = max_pool_sec - pooled
                if remain >= 0.8:
                    windows.append((ws, ws + remain))
                    pooled += remain
                break
            windows.append((ws, we))
            pooled += wd
        if pooled >= max_pool_sec:
            break
    return windows


def predict_waveform_probs(
    session: Any,
    in_name: str,
    out_name: str,
    waveform_16k: np.ndarray,
) -> tuple[float, float]:
    """Run ECAPA-TDNN gender model on a 1D 16kHz float32 waveform and return `(p_male, p_female)`."""
    clip = np.ascontiguousarray(waveform_16k, dtype=np.float32).reshape(1, -1)
    outputs = session.run([out_name], {in_name: clip})
    logits = np.asarray(outputs[0], dtype=np.float32)
    probs = softmax_2d(logits)[0]
    # Config verified: id2label = {"0": "male", "1": "female"}
    return float(probs[0]), float(probs[1])


def classify_speaker_clusters(
    audio_16k: np.ndarray,
    segments: list[dict[str, Any]],
    speaker_ids: list[str],
    model_path: str,
    threshold: float = DEFAULT_GENDER_THRESHOLD,
    max_pool_sec: float = MAX_POOL_SEC,
) -> dict[str, dict[str, Any]]:
    """Classify gender per speaker cluster using weighted softmax voting over clean speech windows."""
    if audio_16k is None or audio_16k.size == 0 or not speaker_ids:
        return {}

    session, in_name, out_name = _get_session(model_path)
    total_samples = int(audio_16k.shape[0])
    results: dict[str, dict[str, Any]] = {}

    for sid in speaker_ids:
        windows = _select_clean_windows(segments, sid, max_pool_sec=max_pool_sec)
        votes: list[tuple[float, float, float]] = []
        for ws, we in windows:
            s_idx = max(0, min(total_samples, int(round(ws * SAMPLE_RATE))))
            e_idx = max(s_idx, min(total_samples, int(round(we * SAMPLE_RATE))))
            clip = audio_16k[s_idx:e_idx]
            if clip.size < int(0.2 * SAMPLE_RATE):
                continue
            p_male, p_female = predict_waveform_probs(session, in_name, out_name, clip)
            votes.append((p_male, p_female, float(clip.size) / SAMPLE_RATE))

        results[sid] = aggregate_gender_votes(votes, threshold=threshold)

    return results


def classify_segment_gender(
    audio_16k: np.ndarray,
    start_time: float,
    end_time: float,
    model_path: str,
    threshold: float = FALLBACK_GENDER_THRESHOLD,
    min_clip_sec: float = 0.35,
    session_bundle: tuple[Any, str, str] | None = None,
) -> dict[str, Any]:
    """Classify gender (`nam` / `nữ`) for a single segment's waveform directly.

    If a segment is shorter than `min_clip_sec`, pads symmetrically within audio bounds
    so the log-mel frontend has enough frames.
    """
    if audio_16k is None or audio_16k.size == 0 or end_time <= start_time:
        return {"gender": None, "confidence": 0.0, "pMale": 0.0, "pFemale": 0.0}

    session, in_name, out_name = session_bundle or _get_session(model_path)
    total_samples = int(audio_16k.shape[0])

    s_t = max(0.0, float(start_time))
    e_t = float(end_time)
    dur = e_t - s_t
    if dur < min_clip_sec:
        pad = (min_clip_sec - dur) / 2.0
        s_t = max(0.0, s_t - pad)
        e_t = e_t + pad

    votes: list[tuple[float, float, float]] = []
    for ws, we in split_windows(s_t, e_t, MAX_WINDOW_SEC):
        s_idx = max(0, min(total_samples, int(round(ws * SAMPLE_RATE))))
        e_idx = max(s_idx, min(total_samples, int(round(we * SAMPLE_RATE))))
        clip = audio_16k[s_idx:e_idx]
        if clip.size < int(0.15 * SAMPLE_RATE):
            continue
        p_male, p_female = predict_waveform_probs(session, in_name, out_name, clip)
        votes.append((p_male, p_female, float(clip.size) / SAMPLE_RATE))

    return aggregate_gender_votes(votes, threshold=threshold)


def classify_unassigned_segments(
    audio_16k: np.ndarray,
    segments: list[dict[str, Any]],
    model_path: str,
    threshold: float = FALLBACK_GENDER_THRESHOLD,
) -> tuple[list[dict[str, Any]], int]:
    """Ensure segments without a resolved speaker or gender still receive `nam`/`nữ`."""
    if audio_16k is None or audio_16k.size == 0 or not segments:
        return list(segments), 0

    targets = [
        idx
        for idx, seg in enumerate(segments)
        if not seg.get("speakerId") or not seg.get("gender")
    ]
    if not targets:
        return list(segments), 0

    bundle = _get_session(model_path)
    out = [dict(s) for s in segments]
    assigned_count = 0
    for idx in targets:
        seg = out[idx]
        pred = classify_segment_gender(
            audio_16k=audio_16k,
            start_time=float(seg.get("startTime", 0.0)),
            end_time=float(seg.get("endTime", 0.0)),
            model_path=model_path,
            threshold=threshold,
            session_bundle=bundle,
        )
        if pred.get("gender"):
            seg["gender"] = pred["gender"]
            seg["genderConfidence"] = pred["confidence"]
            seg["pMale"] = pred["pMale"]
            seg["pFemale"] = pred["pFemale"]
            assigned_count += 1
    return out, assigned_count


def classify_all_segments_gender(
    audio_16k: np.ndarray,
    segments: list[dict[str, Any]],
    model_path: str,
    threshold: float = FALLBACK_GENDER_THRESHOLD,
) -> tuple[list[dict[str, Any]], int]:
    """Step 1 (gender-only): classify every segment directly with ECAPA-TDNN q8 v2.

    Preserves segments where `genderLocked` is True. Stores `pMale` and `pFemale`
    so an optional Step 2 (diarization) can aggregate cluster gender without re-running ONNX.
    """
    if audio_16k is None or audio_16k.size == 0 or not segments:
        return [dict(s) for s in segments], 0

    bundle = _get_session(model_path)
    out = [dict(s) for s in segments]
    classified = 0
    for seg in out:
        if seg.get("genderLocked") and seg.get("gender"):
            continue
        pred = classify_segment_gender(
            audio_16k=audio_16k,
            start_time=float(seg.get("startTime", 0.0)),
            end_time=float(seg.get("endTime", 0.0)),
            model_path=model_path,
            threshold=threshold,
            session_bundle=bundle,
        )
        if pred.get("gender"):
            seg["gender"] = pred["gender"]
            seg["genderConfidence"] = pred["confidence"]
            seg["pMale"] = pred["pMale"]
            seg["pFemale"] = pred["pFemale"]
            classified += 1
    return out, classified


def aggregate_cluster_gender_from_segments(
    segments: list[dict[str, Any]],
    speaker_ids: list[str],
    threshold: float = DEFAULT_GENDER_THRESHOLD,
) -> dict[str, dict[str, Any]]:
    """Aggregate cached Step 1 `(pMale, pFemale)` per speaker cluster without re-running ONNX.

    Only returns speakers that have cached probabilities on at least one valid segment.
    """
    results: dict[str, dict[str, Any]] = {}
    for sid in speaker_ids:
        clean_votes: list[tuple[float, float, float]] = []
        fallback_votes: list[tuple[float, float, float]] = []
        for seg in segments:
            if seg.get("speakerId") != sid:
                continue
            pm = seg.get("pMale")
            pf = seg.get("pFemale")
            if not isinstance(pm, (int, float)) or not isinstance(pf, (int, float)):
                continue
            if pm <= 0 and pf <= 0:
                continue
            dur = max(0.0, float(seg.get("endTime", 0.0)) - float(seg.get("startTime", 0.0)))
            if dur <= 0:
                continue
            entry = (float(pm), float(pf), min(dur, MAX_WINDOW_SEC))
            if not seg.get("speakerMixed") and dur >= MIN_CLEAN_SEC:
                clean_votes.append(entry)
            else:
                fallback_votes.append(entry)
        chosen = clean_votes if clean_votes else fallback_votes
        if chosen:
            results[sid] = aggregate_gender_votes(chosen, threshold=threshold)
    return results
