"""Audio extraction & 16kHz mono float32 loader for diarization and gender classification."""

from __future__ import annotations

import os
import subprocess
import wave
from typing import Any

import numpy as np

from ..asr.audio import build_denoise_args, build_raw_extract_args
from ..helpers import unique_temp_token

SAMPLE_RATE = 16000


def _run_ffmpeg(ffmpeg_bin: str, args: list[str]) -> None:
    kwargs: dict[str, Any] = {
        "capture_output": True,
        "text": True,
        "encoding": "utf-8",
        "errors": "replace",
    }
    if hasattr(subprocess, "CREATE_NO_WINDOW"):
        kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW
    proc = subprocess.run([ffmpeg_bin, *args], **kwargs)
    if proc.returncode != 0:
        msg = (proc.stderr or f"ffmpeg exited with code {proc.returncode}")[-500:]
        raise RuntimeError(msg)


def _to_wav_s16_args(base_args: list[str]) -> list[str]:
    """Replace mp3/bitrate options in denoise/raw args with 16kHz mono PCM16 WAV."""
    out = list(base_args)
    if "-b:a" in out:
        idx = out.index("-b:a")
        del out[idx : idx + 2]
    # Insert PCM16 codec right before output path (last element).
    out_path = out.pop()
    out.extend(["-c:a", "pcm_s16le", "-f", "wav", out_path])
    return out


def extract_wav_16k(
    ffmpeg_bin: str,
    media_path: str,
    out_wav_path: str,
    video_segments: list[dict[str, Any]] | None = None,
) -> str:
    """Extract denoised 16kHz mono PCM16 WAV (falls back to raw extract on filter error)."""
    denoise_args = _to_wav_s16_args(build_denoise_args(media_path, out_wav_path, video_segments))
    try:
        _run_ffmpeg(ffmpeg_bin, denoise_args)
        return out_wav_path
    except Exception as denoise_err:
        raw_args = _to_wav_s16_args(build_raw_extract_args(media_path, out_wav_path, video_segments))
        try:
            _run_ffmpeg(ffmpeg_bin, raw_args)
            return out_wav_path
        except Exception as raw_err:
            raise RuntimeError(
                f"Không tách được audio 16kHz WAV. Lọc ồn lỗi: {denoise_err}; tách thô lỗi: {raw_err}"
            ) from raw_err


def _read_wav_s16_mono(wav_path: str) -> tuple[np.ndarray, int, int, int]:
    with wave.open(wav_path, "rb") as w:
        sr = w.getframerate()
        ch = w.getnchannels()
        sw = w.getsampwidth()
        frames = w.readframes(w.getnframes())
    if sw == 2:
        arr = np.frombuffer(frames, dtype=np.int16).astype(np.float32) / 32768.0
    else:
        arr = np.empty(0, dtype=np.float32)
    return arr, sr, ch, sw


def load_audio_16k_mono(
    audio_or_video_path: str,
    ffmpeg_bin: str = "ffmpeg",
    temp_dir: str | None = None,
    video_segments: list[dict[str, Any]] | None = None,
) -> np.ndarray:
    """Load any media file as normalized 16kHz mono float32 waveform in [-1.0, 1.0]."""
    if not audio_or_video_path or not os.path.isfile(audio_or_video_path):
        raise RuntimeError(f"Không tìm thấy file âm thanh/video: {audio_or_video_path}")

    # Fast path when already a 16kHz mono PCM16 WAV and no clip trimming is requested.
    if audio_or_video_path.lower().endswith(".wav") and not video_segments:
        try:
            arr, sr, ch, sw = _read_wav_s16_mono(audio_or_video_path)
            if sr == SAMPLE_RATE and ch == 1 and sw == 2 and arr.size > 0:
                return arr
        except Exception:
            pass

    target_dir = temp_dir or os.path.dirname(os.path.abspath(audio_or_video_path))
    os.makedirs(target_dir, exist_ok=True)
    tmp_wav = os.path.join(target_dir, f"diar_16k_{unique_temp_token()}.wav")
    try:
        extract_wav_16k(ffmpeg_bin, audio_or_video_path, tmp_wav, video_segments)
        arr, sr, ch, sw = _read_wav_s16_mono(tmp_wav)
        if sr != SAMPLE_RATE or ch != 1 or sw != 2:
            raise RuntimeError(f"Định dạng WAV không đúng chuẩn 16kHz mono PCM16 (sr={sr}, ch={ch}, sw={sw})")
        return arr
    finally:
        try:
            if os.path.exists(tmp_wav):
                os.unlink(tmp_wav)
        except OSError:
            pass
