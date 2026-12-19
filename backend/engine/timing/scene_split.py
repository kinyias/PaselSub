"""Scene segmentation (pure-Python replacement for native module `St`).

Implements the exact contract verified by `St` in `node_helper.deobfuscated.js`:
- `ends_with_sentence(text) -> bool`
- `scene_split(segments, opts=None) -> {"scenes": [...], "sceneStartIndices": set[int]}`
- `scene_index_by_start(scene_start_indices, total_len) -> list[int]`
"""

from __future__ import annotations

import math
import re
from typing import Any, Iterable

_MAX_SEGMENTS = 200_000
_MAX_TOTAL_LEN = 1_000_000

_SENTENCE_END_RE = re.compile(r"""[.!?。！？…]["'”’)\]】》」』]*\s*$""")


def _is_finite(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def ends_with_sentence(text: str | None) -> bool:
    if not text:
        return False
    return bool(_SENTENCE_END_RE.search(str(text)))


def scene_split(
    segments: list[dict[str, Any]] | None,
    opts: dict[str, Any] | None = None,
) -> dict[str, Any]:
    if segments is not None and not isinstance(segments, list):
        raise ValueError("scene adapter: segments must be an array")
    if opts is not None and not isinstance(opts, dict):
        raise ValueError("scene adapter: opts must be an object")

    segs = segments if segments is not None else []
    if len(segs) > _MAX_SEGMENTS:
        raise ValueError(f"scene adapter: too many segments ({len(segs)} > {_MAX_SEGMENTS})")

    if not segs:
        return {"scenes": [], "sceneStartIndices": set()}

    options = opts or {}
    raw_gap = options.get("gapSec", options.get("sceneGapSec", 1.5))
    gap_threshold = float(raw_gap) if _is_finite(raw_gap) and raw_gap > 0 else 1.5
    raw_soft_gap = options.get("softGapSec", 0.8)
    soft_gap = float(raw_soft_gap) if _is_finite(raw_soft_gap) and raw_soft_gap > 0 else 0.8

    scenes: list[dict[str, Any]] = []
    start_indices: set[int] = set()
    cur_start = 0

    def flush(end_idx_exclusive: int) -> None:
        chunk = segs[cur_start:end_idx_exclusive]
        if not chunk:
            return
        scene_idx = len(scenes)
        starts = [float(s["startTime"]) for s in chunk if _is_finite(s.get("startTime"))]
        ends = [float(s["endTime"]) for s in chunk if _is_finite(s.get("endTime"))]
        st = min(starts) if starts else 0.0
        et = max(ends) if ends else st
        start_indices.add(cur_start)
        scenes.append(
            {
                "id": f"scene_{scene_idx + 1}",
                "startIndex": cur_start,
                "startTime": st,
                "endTime": et,
                "segIds": [s.get("id") for s in chunk],
            }
        )

    for i in range(1, len(segs)):
        prev = segs[i - 1]
        cur = segs[i]
        prev_end = prev.get("endTime")
        cur_start_t = cur.get("startTime")
        gap = (
            float(cur_start_t) - float(prev_end)
            if _is_finite(prev_end) and _is_finite(cur_start_t)
            else 0.0
        )
        prev_text = prev.get("text") or prev.get("sourceText") or ""
        is_break = False
        if gap >= gap_threshold:
            is_break = True
        elif gap >= soft_gap and ends_with_sentence(prev_text):
            is_break = True
        elif prev.get("sceneBreak") or cur.get("sceneBreak"):
            is_break = True
        if is_break:
            flush(i)
            cur_start = i

    flush(len(segs))
    return {"scenes": scenes, "sceneStartIndices": start_indices}


def scene_index_by_start(
    scene_start_indices: Iterable[int] | None,
    total_len: int,
) -> list[int]:
    if not isinstance(total_len, int) or isinstance(total_len, bool) or total_len < 0 or total_len > _MAX_TOTAL_LEN:
        raise ValueError(f"scene adapter: totalLen must be an integer in [0, {_MAX_TOTAL_LEN}] (got {total_len})")

    starts = sorted(int(x) for x in (scene_start_indices or []))
    if not starts:
        return [0] * total_len

    result: list[int] = []
    scene_idx = 0
    next_ptr = 1
    for i in range(total_len):
        while next_ptr < len(starts) and i >= starts[next_ptr]:
            scene_idx = next_ptr
            next_ptr += 1
        result.append(scene_idx)
    return result
