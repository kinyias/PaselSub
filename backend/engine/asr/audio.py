"""Audio extraction & denoise helper (converted from module `da`)."""

from __future__ import annotations

import subprocess
from typing import Any


def build_denoise_args(
    video_path: str,
    out_path: str,
    segments: list[dict[str, Any]] | None = None,
) -> list[str]:
    if segments:
        fc_parts: list[str] = []
        pads: list[str] = []
        for idx, seg in enumerate(segments):
            dur = seg["endTime"] - seg["startTime"]
            ts = seg.get("trimStart") or 0
            te = ts + dur
            fc_parts.append(f"[0:a]atrim=start={ts}:end={te},asetpts=PTS-STARTPTS[a{idx}]; ")
            pads.append(f"[a{idx}]")
        fc = "".join(fc_parts)
        fc += f"{''.join(pads)}concat=n={len(segments)}:v=0:a=1[aout]; "
        fc += "[aout]highpass=f=80,lowpass=f=8000,afftdn=nf=-25[denoised]"
        return [
            "-y", "-i", video_path,
            "-filter_complex", fc,
            "-map", "[denoised]",
            "-vn", "-ar", "16000", "-ac", "1", "-b:a", "64k",
            out_path,
        ]
    return [
        "-y", "-i", video_path,
        "-vn", "-af", "highpass=f=80,lowpass=f=8000,afftdn=nf=-25",
        "-ar", "16000", "-ac", "1", "-b:a", "64k",
        out_path,
    ]


def build_raw_extract_args(
    video_path: str,
    out_path: str,
    segments: list[dict[str, Any]] | None = None,
) -> list[str]:
    args = build_denoise_args(video_path, out_path, segments)
    if "-af" in args:
        idx = args.index("-af")
        del args[idx : idx + 2]
        return args
    if "-filter_complex" in args:
        idx = args.index("-filter_complex")
        args[idx + 1] = args[idx + 1].replace(
            "[aout]highpass=f=80,lowpass=f=8000,afftdn=nf=-25[denoised]",
            "[aout]anull[denoised]",
        )
    return args


def _run_ffmpeg(ffmpeg_bin: str, args: list[str]) -> None:
    kwargs: dict[str, Any] = {"capture_output": True, "text": True, "encoding": "utf-8", "errors": "replace"}
    if hasattr(subprocess, "CREATE_NO_WINDOW"):
        kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW
    proc = subprocess.run([ffmpeg_bin, *args], **kwargs)
    if proc.returncode != 0:
        msg = (proc.stderr or f"ffmpeg exited with code {proc.returncode}")[-500:]
        raise RuntimeError(msg)


def denoise_audio(
    ffmpeg_bin: str,
    video_path: str,
    out_path: str,
    segments: list[dict[str, Any]] | None = None,
) -> str:
    try:
        _run_ffmpeg(ffmpeg_bin, build_denoise_args(video_path, out_path, segments))
        return out_path
    except Exception as denoise_err:
        try:
            _run_ffmpeg(ffmpeg_bin, build_raw_extract_args(video_path, out_path, segments))
            return out_path
        except Exception as raw_err:
            err = RuntimeError(
                f"Không tách được audio để nhận dạng. Lọc ồn lỗi: {denoise_err}; tách audio thô cũng lỗi: {raw_err}"
            )
            err.denoise_error = denoise_err  # type: ignore[attr-defined]
            err.raw_error = raw_err  # type: ignore[attr-defined]
            raise err from raw_err
