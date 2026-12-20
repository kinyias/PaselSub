"""CapCut chunked transcriber pipeline (converted from module `Oa`)."""

from __future__ import annotations

import os
import re
import subprocess
import tempfile
import time
from typing import Any, Callable

from .capcut import CapCutASR
from .chunking import offset_segments, plan_chunk_windows

CAPCUT_CHUNK_SECONDS: float = 300
CAPCUT_CHUNK_OVERLAP: float = 5
_MAX_RETRIES = 2


def _ffprobe_from_ffmpeg(ffmpeg_path: str | None) -> str:
    if not ffmpeg_path or ffmpeg_path == "ffmpeg":
        return "ffprobe"
    return re.sub(r"ffmpeg(\.exe)?$", r"ffprobe\1", ffmpeg_path, flags=re.I)


def probe_duration(ffmpeg_path: str | None, file_path: str) -> float | None:
    try:
        kwargs: dict[str, Any] = {"capture_output": True, "text": True, "encoding": "utf-8", "errors": "replace"}
        if hasattr(subprocess, "CREATE_NO_WINDOW"):
            kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW
        proc = subprocess.run(
            [_ffprobe_from_ffmpeg(ffmpeg_path), "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file_path],
            **kwargs,
        )
        if proc.returncode != 0:
            return None
        val = float((proc.stdout or "").strip())
        return val if val > 0 else None
    except Exception:
        return None


def _slice_audio(ffmpeg_path: str, src: str, start: float, length: float | None, dst: str) -> None:
    args = [ffmpeg_path or "ffmpeg", "-y"]
    if start > 0:
        args.extend(["-ss", str(start)])
    if length is not None:
        args.extend(["-t", str(length)])
    args.extend(["-i", src, "-acodec", "libmp3lame", "-q:a", "4", dst])
    kwargs: dict[str, Any] = {"capture_output": True}
    if hasattr(subprocess, "CREATE_NO_WINDOW"):
        kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW
    proc = subprocess.run(args, **kwargs)
    if proc.returncode != 0:
        raise RuntimeError(f"ffmpeg slice exited with {proc.returncode}")


def _overlaps(a: dict[str, Any], b: dict[str, Any]) -> bool:
    ov = min(a["endTime"], b["endTime"]) - max(a["startTime"], b["startTime"])
    if ov <= 0:
        return False
    min_dur = min(a["endTime"] - a["startTime"], b["endTime"] - b["startTime"]) or 1e-9
    return (ov / min_dur) >= 0.3


def merge_capcut_segments(chunk_arrays: list[list[dict[str, Any]]] | None) -> list[dict[str, Any]]:
    flat: list[dict[str, Any]] = []
    for arr in chunk_arrays or []:
        if isinstance(arr, list):
            flat.extend(arr)
    flat.sort(key=lambda s: (s["startTime"], s["endTime"]))
    merged: list[dict[str, Any]] = []
    for seg in flat:
        if merged and _overlaps(merged[-1], seg):
            prev = merged[-1]
            longer = seg if len(seg["text"]) > len(prev["text"]) else prev
            merged[-1] = {
                "startTime": min(prev["startTime"], seg["startTime"]),
                "endTime": max(prev["endTime"], seg["endTime"]),
                "text": longer["text"],
            }
            continue
        merged.append({"startTime": seg["startTime"], "endTime": seg["endTime"], "text": seg["text"]})
    return merged


def transcribe_capcut_chunked(
    audio_path: str,
    ffmpeg_path: str = "ffmpeg",
    tdid: str | None = None,
    on_status: Callable[[str], None] | None = None,
    on_progress: Callable[[dict[str, int]], None] | None = None,
    temp_dir: str | None = None,
) -> list[dict[str, Any]]:
    duration = probe_duration(ffmpeg_path, audio_path)
    windows = plan_chunk_windows(
        duration,
        {"CHUNK_SECONDS": CAPCUT_CHUNK_SECONDS, "CHUNK_OVERLAP_SECONDS": CAPCUT_CHUNK_OVERLAP},
    )
    if len(windows) <= 1:
        if on_progress:
            on_progress({"done": 0, "total": 1})
        client = CapCutASR(tdid)
        client.mark_used()
        segs = client.transcribe(audio_path, on_status=on_status)
        if on_progress:
            on_progress({"done": 1, "total": 1})
        return offset_segments(segs, 0, duration)

    if on_status:
        on_status(f"[CapCut ASR] Long audio ({(duration or 0) / 60:.1f} min) → {len(windows)} chunks")

    tmp_dir = temp_dir or tempfile.gettempdir()
    os.makedirs(tmp_dir, exist_ok=True)
    chunk_results: list[list[dict[str, Any]]] = []
    missing: list[dict[str, Any]] = []
    if on_progress:
        on_progress({"done": 0, "total": len(windows)})

    for win in windows:
        chunk_path = os.path.join(tmp_dir, f"capcut_chunk_{int(time.time() * 1000)}_{win['index']}.mp3")
        ok = False
        last_err: Exception | None = None
        for attempt in range(1, _MAX_RETRIES + 1):
            try:
                _slice_audio(ffmpeg_path, audio_path, win["start"], win["length"], chunk_path)
                if on_status:
                    retry_tag = f" — thử lại {attempt}" if attempt > 1 else ""
                    on_status(
                        f"[CapCut ASR] Chunk {win['index'] + 1}/{len(windows)} (@{win['start'] / 60:.1f} min){retry_tag}..."
                    )
                client = CapCutASR(tdid)
                client.mark_used()
                segs = client.transcribe(chunk_path, on_status=lambda _m: None)
                chunk_results.append(offset_segments(segs, win["start"], duration))
                ok = True
                if on_progress:
                    on_progress({"done": win["index"] + 1, "total": len(windows)})
                break
            except Exception as err:
                last_err = err
                if on_status:
                    on_status(f"[CapCut ASR] Chunk {win['index'] + 1} thử {attempt} lỗi: {err}")
            finally:
                try:
                    os.unlink(chunk_path)
                except OSError:
                    pass
        if not ok:
            end_t = win["start"] + (win["length"] if win["length"] is not None else max(0.0, (duration or 0) - win["start"]))
            missing.append(
                {
                    "index": win["index"],
                    "start": win["start"],
                    "end": end_t,
                    "error": str(last_err) if last_err else "",
                }
            )

    if missing:
        ranges = ", ".join(f"{m['start'] / 60:.1f}–{m['end'] / 60:.1f} phút" for m in missing)
        err = RuntimeError(f"CapCut ASR không hoàn chỉnh: {len(missing)}/{len(windows)} đoạn lỗi (thiếu {ranges}).")
        err.code = "ASR_INCOMPLETE"  # type: ignore[attr-defined]
        err.missing_ranges = missing  # type: ignore[attr-defined]
        raise err

    merged = merge_capcut_segments(chunk_results)
    if on_status:
        on_status(f"[CapCut ASR] Done — {len(merged)} segments from {len(windows)} chunks")
    return merged


def transcribe_capcut_intl_chunked(
    audio_path: str,
    ffmpeg_path: str = "ffmpeg",
    tdid: str | None = None,
    source_lang: str | None = "auto",
    on_status: Callable[[str], None] | None = None,
    on_progress: Callable[[dict[str, int]], None] | None = None,
    temp_dir: str | None = None,
) -> list[dict[str, Any]]:
    from .capcut_intl import CapCutIntlASR

    duration = probe_duration(ffmpeg_path, audio_path)
    windows = plan_chunk_windows(
        duration,
        {"CHUNK_SECONDS": CAPCUT_CHUNK_SECONDS, "CHUNK_OVERLAP_SECONDS": CAPCUT_CHUNK_OVERLAP},
    )
    if len(windows) <= 1:
        if on_progress:
            on_progress({"done": 0, "total": 1})
        segs = CapCutIntlASR(tdid=tdid or None).transcribe(
            audio_path, source_lang=source_lang, on_status=on_status
        )
        if on_progress:
            on_progress({"done": 1, "total": 1})
        return offset_segments(segs, 0, duration)

    if on_status:
        on_status(f"[CapCut Intl ASR] Long audio ({(duration or 0) / 60:.1f} min) → {len(windows)} chunks")

    tmp_dir = temp_dir or tempfile.gettempdir()
    os.makedirs(tmp_dir, exist_ok=True)
    chunk_results: list[list[dict[str, Any]]] = []
    missing: list[dict[str, Any]] = []
    if on_progress:
        on_progress({"done": 0, "total": len(windows)})

    for win in windows:
        chunk_path = os.path.join(tmp_dir, f"capcut_intl_chunk_{int(time.time() * 1000)}_{win['index']}.mp3")
        ok = False
        last_err: Exception | None = None
        for attempt in range(1, _MAX_RETRIES + 1):
            try:
                _slice_audio(ffmpeg_path, audio_path, win["start"], win["length"], chunk_path)
                if on_status:
                    retry_tag = f" — thử lại {attempt}" if attempt > 1 else ""
                    on_status(
                        f"[CapCut Intl ASR] Chunk {win['index'] + 1}/{len(windows)} (@{win['start'] / 60:.1f} min){retry_tag}..."
                    )
                segs = CapCutIntlASR(tdid=tdid or None).transcribe(
                    chunk_path, source_lang=source_lang, on_status=on_status
                )
                chunk_results.append(offset_segments(segs, win["start"], duration))
                ok = True
                if on_progress:
                    on_progress({"done": win["index"] + 1, "total": len(windows)})
                break
            except Exception as err:
                last_err = err
                if on_status:
                    on_status(f"[CapCut Intl ASR] Chunk {win['index'] + 1} thử {attempt} lỗi: {err}")
            finally:
                try:
                    os.unlink(chunk_path)
                except OSError:
                    pass
        if not ok:
            end_t = win["start"] + (win["length"] if win["length"] is not None else max(0.0, (duration or 0) - win["start"]))
            missing.append(
                {
                    "index": win["index"],
                    "start": win["start"],
                    "end": end_t,
                    "error": str(last_err) if last_err else "",
                }
            )

    if missing:
        ranges = ", ".join(f"{m['start'] / 60:.1f}–{m['end'] / 60:.1f} phút" for m in missing)
        err = RuntimeError(
            f"CapCut Quốc tế ASR không hoàn chỉnh: {len(missing)}/{len(windows)} đoạn lỗi (thiếu {ranges})."
        )
        err.code = "ASR_INCOMPLETE"  # type: ignore[attr-defined]
        err.missing_ranges = missing  # type: ignore[attr-defined]
        raise err

    merged = merge_capcut_segments(chunk_results)
    if on_status:
        on_status(f"[CapCut Intl ASR] Done — {len(merged)} segments from {len(windows)} chunks")
    return merged
