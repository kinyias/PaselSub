"""Token-aware chunking engine (converted from module `Ln`)."""

from __future__ import annotations

import math
from typing import Any


def chunk_size_for_model(model: str | None, is_custom: Any = False) -> int:
    m = (model or "").lower()
    if is_custom:
        return 60
    if "flash-lite" in m or "lite" in m:
        return 600
    if "flash" in m:
        return 400
    if "pro" in m:
        return 120
    if m.startswith("gpt"):
        return 200
    if "gemini" in m:
        return 300
    return 120


def chunk_segments(segments: list[Any], max_lines: int = 120) -> list[list[Any]]:
    return [segments[i : i + max_lines] for i in range(0, len(segments), max_lines)]


def chunk_by_run(items: list[dict[str, Any]] | None, max_lines: int = 120) -> list[list[dict[str, Any]]]:
    if not items:
        return []
    if not any(it and it.get("runId") is not None for it in items):
        return chunk_segments(items, max_lines)

    runs: list[list[dict[str, Any]]] = []
    cur_run: list[dict[str, Any]] | None = None
    cur_id: Any = None
    for it in items:
        rid = it.get("runId")
        if cur_run is None or rid != cur_id:
            cur_run = []
            cur_id = rid
            runs.append(cur_run)
        cur_run.append(it)

    chunks: list[list[dict[str, Any]]] = []
    buf: list[dict[str, Any]] = []
    for run in runs:
        if buf and len(buf) + len(run) > max_lines:
            chunks.append(buf)
            buf = []
        buf.extend(run)
        if len(buf) >= max_lines:
            chunks.append(buf)
            buf = []
    if buf:
        chunks.append(buf)
    return chunks


def estimate_tokens(text: str | None) -> int:
    cjk = 0
    other = 0
    for ch in text or "":
        if ("\u4e00" <= ch <= "\u9fff") or ("\u3040" <= ch <= "\u30ff") or ("\uac00" <= ch <= "\ud7af"):
            cjk += 1
        else:
            other += 1
    return math.ceil(cjk + other / 3.5)


def chunk_token_aware(
    segments: list[dict[str, Any]],
    opts: dict[str, Any] | None = None,
) -> list[list[dict[str, Any]]]:
    options = opts or {}
    max_lines = options.get("maxLines", 200)
    token_budget = options.get("tokenBudget", 8000)
    per_line_overhead = options.get("perLineOverhead", 12)
    scene_start = options.get("sceneStart")
    if isinstance(scene_start, list):
        scene_start = set(scene_start)

    chunks: list[list[dict[str, Any]]] = []
    buf: list[dict[str, Any]] = []
    buf_tokens = 0

    def flush() -> None:
        nonlocal buf, buf_tokens
        if buf:
            chunks.append(buf)
            buf = []
            buf_tokens = 0

    for i, seg in enumerate(segments):
        tok = estimate_tokens(seg.get("text")) + per_line_overhead
        if (
            buf
            and scene_start
            and i in scene_start
            and (len(buf) >= max_lines / 2 or buf_tokens >= token_budget / 2)
        ):
            flush()
        if buf and (len(buf) >= max_lines or buf_tokens + tok > token_budget):
            flush()
        buf.append(seg)
        buf_tokens += tok

    flush()
    return chunks
