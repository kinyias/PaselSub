"""Audio silence trimming & tempo normalization (converted from module `Bo`)."""

from __future__ import annotations

import math
import os
import re
import subprocess
from typing import Any

TTS_TRIM_VER: int = 1
_NOISE_DB = -45
_MIN_SILENCE_SEC = 0.03
_PAD_SEC = 0.04
_MIN_KEEP_SEC = 0.08


def _run_ffmpeg(ffmpeg_bin: str, args: list[str]) -> tuple[str, str]:
    kwargs: dict[str, Any] = {"capture_output": True, "text": True, "encoding": "utf-8", "errors": "replace"}
    if hasattr(subprocess, "CREATE_NO_WINDOW"):
        kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW
    proc = subprocess.run([ffmpeg_bin, *args], **kwargs)
    if proc.returncode not in (0, 1):
        raise RuntimeError(proc.stderr or f"ffmpeg exited with {proc.returncode}")
    return proc.stdout or "", proc.stderr or ""


def _parse_duration(stderr: str) -> float | None:
    m = re.search(r"Duration:\s*(\d+):(\d+):([\d.]+)", stderr)
    if not m:
        return None
    return int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))


def detect_edges(audio_path: str, ffmpeg_bin: str = "ffmpeg") -> dict[str, float | None]:
    _, stderr = _run_ffmpeg(
        ffmpeg_bin,
        ["-hide_banner", "-i", audio_path, "-af", f"silencedetect=noise={_NOISE_DB}dB:d={_MIN_SILENCE_SEC}", "-f", "null", "-"],
    )
    duration = _parse_duration(stderr)
    starts = [float(x) for x in re.findall(r"silence_start:\s*(-?[\d.]+)", stderr)]
    ends = [float(x) for x in re.findall(r"silence_end:\s*(-?[\d.]+)", stderr)]

    lead_end: float | None = None
    if starts and starts[0] <= 0.01 and ends:
        lead_end = ends[0]

    tail_start: float | None = None
    if starts:
        last_start = starts[-1]
        last_end = ends[-1] if ends else None
        if last_end is None or last_end < last_start or (duration and last_end >= duration - 0.02):
            if len(starts) != 1 or lead_end is None or last_start > 0.01:
                tail_start = last_start

    return {"duration": duration, "leadEnd": lead_end, "tailStart": tail_start}


def trim_edge_silence(audio_path: str, ffmpeg_bin: str = "ffmpeg") -> dict[str, Any]:
    tmp_path: str | None = None
    try:
        edges = detect_edges(audio_path, ffmpeg_bin)
        dur = edges["duration"]
        if not dur or dur <= _MIN_KEEP_SEC:
            return {"trimmed": False}
        start = max(0.0, edges["leadEnd"] - _PAD_SEC) if edges["leadEnd"] is not None else 0.0
        end = min(dur, edges["tailStart"] + _PAD_SEC) if edges["tailStart"] is not None else dur
        if end - start < _MIN_KEEP_SEC:
            return {"trimmed": False}
        if start <= 0.005 and end >= dur - 0.005:
            return {"trimmed": False}
        ext = os.path.splitext(audio_path)[1].lower()
        codec = ["-c:a", "pcm_s16le"] if ext == ".wav" else ["-c:a", "libmp3lame", "-b:a", "128k"]
        tmp_path = f"{audio_path}.trim{ext or '.mp3'}"
        _run_ffmpeg(
            ffmpeg_bin,
            [
                "-y", "-hide_banner", "-loglevel", "error",
                "-i", audio_path,
                "-af", f"atrim=start={start:.3f}:end={end:.3f},asetpts=PTS-STARTPTS",
                *codec, tmp_path,
            ],
        )
        if os.path.getsize(tmp_path) < 128:
            raise RuntimeError("trimmed output too small")
        os.replace(tmp_path, audio_path)
        tmp_path = None
        return {"trimmed": True, "durationBefore": dur, "start": start, "end": end}
    except Exception:
        if tmp_path:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass
        return {"trimmed": False}


def apply_atempo(audio_path: str, tempo: float, ffmpeg_bin: str = "ffmpeg") -> dict[str, Any]:
    if not isinstance(tempo, (int, float)) or isinstance(tempo, bool) or not math.isfinite(tempo) or tempo <= 0 or abs(tempo - 1) < 0.01:
        return {"applied": False}
    tmp_path: str | None = None
    try:
        ext = os.path.splitext(audio_path)[1].lower()
        codec = ["-c:a", "pcm_s16le"] if ext == ".wav" else ["-c:a", "libmp3lame", "-b:a", "128k"]
        tmp_path = f"{audio_path}.tempo{ext or '.mp3'}"
        clamped = min(2.0, max(0.5, float(tempo)))
        _run_ffmpeg(
            ffmpeg_bin,
            [
                "-y", "-hide_banner", "-loglevel", "error",
                "-i", audio_path,
                "-af", f"atempo={clamped:.4f}",
                *codec, tmp_path,
            ],
        )
        if os.path.getsize(tmp_path) < 128:
            raise RuntimeError("tempo output too small")
        os.replace(tmp_path, audio_path)
        tmp_path = None
        return {"applied": True}
    except Exception:
        if tmp_path:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass
        return {"applied": False}
