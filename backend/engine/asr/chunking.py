"""Transcription chunking & deduplication (pure-Python replacement for native module `Ia`)."""

from __future__ import annotations

import math
import re
from typing import Any

CHUNK_SECONDS: float = 45
CHUNK_OVERLAP_SECONDS: float = 3
CHUNK_DEDUPE_GAP: float = 0.6

_MAX_WINDOWS = 100_000
_MAX_SEGMENTS = 200_000
_MAX_TEXT_LEN = 1_000_000
_MAX_CHUNK_ARRAYS = 100_000

_PUNCT_RE = re.compile(r"[\s\.,!?;:\"'`~@#$%^&*()\-_+=\[\]{}<>/\\|。，！？；：、“”‘’（）《》【】—…·]+")


def _is_finite(val: Any) -> bool:
    return isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(val)


def plan_chunk_windows(
    duration: float | None,
    opts: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    if opts is not None and not isinstance(opts, dict):
        raise ValueError("transcriptionChunker adapter: plan opts must be an object")
    options = opts or {}
    chunk_sec = options.get("CHUNK_SECONDS", CHUNK_SECONDS)
    overlap_sec = options.get("CHUNK_OVERLAP_SECONDS", CHUNK_OVERLAP_SECONDS)
    if not _is_finite(chunk_sec) or chunk_sec <= 0:
        raise ValueError("transcriptionChunker adapter: CHUNK_SECONDS must be a positive finite number")
    if not _is_finite(overlap_sec) or overlap_sec < 0:
        raise ValueError("transcriptionChunker adapter: CHUNK_OVERLAP_SECONDS must be a non-negative finite number")

    dur = float(duration) if _is_finite(duration) else None
    if dur is None or dur <= 0:
        return [{"index": 0, "start": 0, "length": None}]

    est = math.ceil(dur / chunk_sec)
    if not math.isfinite(est) or est > _MAX_WINDOWS:
        raise ValueError(f"transcriptionChunker adapter: plan would exceed {_MAX_WINDOWS} windows")

    windows: list[dict[str, Any]] = []
    start = 0.0
    idx = 0
    while start < dur - 1e-12:
        length = min(dur - start, chunk_sec + overlap_sec)
        windows.append({"index": idx, "start": start, "length": length})
        start += chunk_sec
        idx += 1
    return windows


def offset_segments(
    segs: list[dict[str, Any]] | None,
    window_start: float,
    duration: float | None = None,
) -> list[dict[str, Any]]:
    items = segs if isinstance(segs, list) else []
    if len(items) > _MAX_SEGMENTS:
        raise ValueError(f"transcriptionChunker adapter: too many segments ({len(items)} > {_MAX_SEGMENTS})")
    if not _is_finite(window_start):
        raise ValueError("transcriptionChunker adapter: windowStart must be a finite number")
    dur = float(duration) if _is_finite(duration) and duration > 0 else None

    out: list[dict[str, Any]] = []
    for i, s in enumerate(items):
        if not isinstance(s, dict):
            raise ValueError(f"transcriptionChunker adapter: segment[{i}] must be an object")
        text = s.get("text")
        if text is not None and text != "" and not isinstance(text, str):
            raise ValueError(f"transcriptionChunker adapter: segment[{i}].text must be a string when truthy")
        clean = (text or "").strip()
        if not clean:
            continue
        if len(clean) > _MAX_TEXT_LEN:
            raise ValueError(f"transcriptionChunker adapter: segment[{i}].text too long")
        try:
            st = float(s.get("startTime", 0)) + float(window_start)
            et = float(s.get("endTime", 0)) + float(window_start)
        except (TypeError, ValueError):
            continue
        if not (_is_finite(st) and _is_finite(et)):
            continue
        st = max(0.0, st)
        if dur is not None:
            et = min(dur, et)
        if et <= st:
            continue
        copy = dict(s)
        copy["startTime"] = st
        copy["endTime"] = et
        copy["text"] = clean
        out.append(copy)
    return out


def normalize_text(text: str | None) -> str:
    if text and not isinstance(text, str):
        raise ValueError("transcriptionChunker adapter: text must be a string when truthy")
    s = text or ""
    if len(s) > _MAX_TEXT_LEN:
        raise ValueError(f"transcriptionChunker adapter: text too long ({len(s)} > {_MAX_TEXT_LEN})")
    return _PUNCT_RE.sub("", s.lower())


def is_duplicate(a: dict[str, Any], b: dict[str, Any], gap: float) -> bool:
    if not isinstance(a, dict) or not isinstance(b, dict):
        raise ValueError("transcriptionChunker adapter: segments must be objects")
    if not _is_finite(a.get("startTime")) or not _is_finite(b.get("startTime")):
        raise ValueError("transcriptionChunker adapter: segment startTime must be finite")
    if not _is_finite(gap):
        raise ValueError("transcriptionChunker adapter: gap must be a finite number")
    if abs(float(b["startTime"]) - float(a["startTime"])) > gap:
        return False
    na = normalize_text(a.get("text"))
    nb = normalize_text(b.get("text"))
    if not na or not nb:
        return False
    if na == nb:
        return True
    shorter, longer = (na, nb) if len(na) <= len(nb) else (nb, na)
    if len(shorter) >= 3 and shorter in longer:
        return True
    return False


def merge_chunked_segments(
    chunk_segment_arrays: list[list[dict[str, Any]]] | None,
    opts: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    if opts is not None and not isinstance(opts, dict):
        raise ValueError("transcriptionChunker adapter: merge opts must be an object")
    gap = (opts or {}).get("CHUNK_DEDUPE_GAP", CHUNK_DEDUPE_GAP)
    if not _is_finite(gap):
        raise ValueError("transcriptionChunker adapter: CHUNK_DEDUPE_GAP must be a finite number")

    arrays = chunk_segment_arrays or []
    if not isinstance(arrays, list):
        raise ValueError("transcriptionChunker adapter: chunkSegmentArrays must be an array")
    if len(arrays) > _MAX_CHUNK_ARRAYS:
        raise ValueError(f"transcriptionChunker adapter: too many chunk arrays ({len(arrays)} > {_MAX_CHUNK_ARRAYS})")

    flat: list[dict[str, Any]] = []
    for arr in arrays:
        if isinstance(arr, list):
            for seg in arr:
                if not isinstance(seg, dict):
                    raise ValueError("transcriptionChunker adapter: segment must be an object")
                if not _is_finite(seg.get("startTime")) or not _is_finite(seg.get("endTime")):
                    raise ValueError("transcriptionChunker adapter: segment startTime/endTime must be finite")
                flat.append(dict(seg))
                if len(flat) > _MAX_SEGMENTS:
                    raise ValueError(f"transcriptionChunker adapter: too many segments (>{_MAX_SEGMENTS})")

    flat.sort(key=lambda s: (s["startTime"], s["endTime"]))
    merged: list[dict[str, Any]] = []
    for seg in flat:
        if merged and is_duplicate(merged[-1], seg, gap):
            if len(seg.get("text") or "") > len(merged[-1].get("text") or ""):
                merged[-1] = seg
            continue
        merged.append(seg)
    return merged
