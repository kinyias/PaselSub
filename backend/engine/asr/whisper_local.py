"""Offline Whisper Turbo ASR using sherpa-onnx + Silero VAD."""

from __future__ import annotations

import logging
import os
import subprocess
import tempfile
import time
from typing import Any, Callable, Dict, List, Optional

import numpy as np

from service.whisper_models import get_whisper_status, resolve_whisper_files

logger = logging.getLogger("whisper_local")

SAMPLE_RATE = 16000


def _no_window_kwargs() -> dict[str, Any]:
    return {"creationflags": subprocess.CREATE_NO_WINDOW} if hasattr(subprocess, "CREATE_NO_WINDOW") else {}


def normalize_whisper_lang(source_lang: Optional[str]) -> str:
    """Normalize app language codes to Whisper codes (`auto` -> empty string for auto-detect)."""
    raw = str(source_lang or "").strip().lower()
    if not raw or raw == "auto":
        return ""
    if "-" in raw:
        raw = raw.split("-", 1)[0]
    if "_" in raw:
        raw = raw.split("_", 1)[0]
    supported = {
        "en", "zh", "de", "es", "ru", "ko", "fr", "ja", "pt", "tr", "pl", "ca", "nl", "ar",
        "sv", "it", "id", "hi", "fi", "vi", "he", "uk", "el", "ms", "cs", "ro", "da", "hu",
        "ta", "no", "th", "ur", "hr", "bg", "lt", "la", "mi", "ml", "cy", "sk", "te", "fa",
        "lv", "bn", "sr", "az", "sl", "kn", "et", "mk", "br", "eu", "is", "hy", "ne", "mn",
        "bs", "kk", "sq", "sw", "gl", "mr", "pa", "si", "km", "sn", "yo", "so", "af", "oc",
        "ka", "be", "tg", "sd", "gu", "am", "yi", "lo", "uz", "fo", "ht", "ps", "tk", "nn",
        "mt", "sa", "lb", "my", "bo", "tl", "mg", "as", "tt", "haw", "ln", "ha", "ba", "jw",
        "su", "yue",
    }
    return raw if raw in supported else ""


def _pick_provider() -> str:
    try:
        import onnxruntime as ort

        if "CUDAExecutionProvider" in ort.get_available_providers():
            return "cuda"
    except Exception:
        pass
    return "cpu"


class WhisperLocalASR:
    """Run offline Whisper Turbo transcription via sherpa-onnx."""

    def __init__(self, settings: Optional[Dict[str, Any]] = None) -> None:
        self.settings = settings or {}

    def transcribe(
        self,
        audio_path: str,
        ffmpeg_path: str = "ffmpeg",
        source_lang: Optional[str] = "auto",
        on_status: Optional[Callable[[str], None]] = None,
        on_progress: Optional[Callable[[Dict[str, Any]], None]] = None,
    ) -> List[Dict[str, Any]]:
        status = get_whisper_status(self.settings)
        if not status["ready"]:
            raise RuntimeError(
                "Whisper Turbo Offline chưa sẵn sàng. Hãy mở Cài đặt → Hệ thống để tải model Whisper Turbo + Silero VAD."
            )

        import sherpa_onnx
        import soundfile as sf

        files = resolve_whisper_files(self.settings)
        assert files["encoder"] and files["decoder"] and files["tokens"] and files["vad"]

        tmp_wav = os.path.join(tempfile.gettempdir(), f"ps_whisper_{os.getpid()}_{int(time.time() * 1000)}.wav")
        try:
            if on_status:
                on_status("Đang chuẩn hóa audio 16kHz mono cho Whisper Turbo...")
            proc = subprocess.run(
                [
                    ffmpeg_path or "ffmpeg",
                    "-y",
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-i",
                    audio_path,
                    "-vn",
                    "-ar",
                    str(SAMPLE_RATE),
                    "-ac",
                    "1",
                    "-c:a",
                    "pcm_f32le",
                    tmp_wav,
                ],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                **_no_window_kwargs(),
            )
            if proc.returncode != 0:
                raise RuntimeError(f"Không chuyển đổi được audio cho Whisper: {proc.stderr[-400:]}")

            samples, sr = sf.read(tmp_wav, dtype="float32")
            if samples.ndim > 1:
                samples = np.mean(samples, axis=1)
            if len(samples) == 0:
                return []
        finally:
            if os.path.exists(tmp_wav):
                try:
                    os.unlink(tmp_wav)
                except OSError:
                    pass

        # 1. Segment speech using Silero VAD
        if on_status:
            on_status("Đang phát hiện khoảng thoại (Silero VAD)...")
        vad_cfg = sherpa_onnx.VadModelConfig()
        vad_cfg.silero_vad.model = files["vad"]
        vad_cfg.silero_vad.threshold = 0.45
        vad_cfg.silero_vad.min_silence_duration = 0.4
        vad_cfg.silero_vad.min_speech_duration = 0.25
        vad_cfg.silero_vad.max_speech_duration = 24.0
        vad_cfg.silero_vad.window_size = 512
        vad_cfg.sample_rate = SAMPLE_RATE

        vad = sherpa_onnx.VoiceActivityDetector(vad_cfg, buffer_size_in_seconds=60)
        window_size = 512
        chunks: List[tuple[float, float, np.ndarray]] = []
        offset = 0
        while offset + window_size <= len(samples):
            vad.accept_waveform(samples[offset : offset + window_size])
            offset += window_size
            while not vad.empty():
                seg = vad.front
                st = seg.start / float(SAMPLE_RATE)
                arr = np.asarray(seg.samples, dtype=np.float32)
                en = st + len(arr) / float(SAMPLE_RATE)
                chunks.append((st, en, arr))
                vad.pop()
        vad.flush()
        while not vad.empty():
            seg = vad.front
            st = seg.start / float(SAMPLE_RATE)
            arr = np.asarray(seg.samples, dtype=np.float32)
            en = st + len(arr) / float(SAMPLE_RATE)
            chunks.append((st, en, arr))
            vad.pop()

        # Fallback: fixed 25s windows if VAD detected no segments
        if not chunks:
            win = 25 * SAMPLE_RATE
            for s0 in range(0, len(samples), win):
                arr = samples[s0 : s0 + win]
                if len(arr) >= SAMPLE_RATE // 4:
                    chunks.append((s0 / float(SAMPLE_RATE), (s0 + len(arr)) / float(SAMPLE_RATE), arr))

        lang_code = normalize_whisper_lang(source_lang)
        provider = _pick_provider()
        num_threads = max(2, min(8, os.cpu_count() or 4))

        if on_status:
            on_status(f"Đang nạp Whisper Turbo ({provider}, lang={lang_code or 'auto'})...")
        try:
            recognizer = sherpa_onnx.OfflineRecognizer.from_whisper(
                encoder=files["encoder"],
                decoder=files["decoder"],
                tokens=files["tokens"],
                language=lang_code,
                task="transcribe",
                num_threads=num_threads,
                provider=provider,
            )
        except Exception:
            if provider != "cpu":
                recognizer = sherpa_onnx.OfflineRecognizer.from_whisper(
                    encoder=files["encoder"],
                    decoder=files["decoder"],
                    tokens=files["tokens"],
                    language=lang_code,
                    task="transcribe",
                    num_threads=num_threads,
                    provider="cpu",
                )
            else:
                raise

        results: List[Dict[str, Any]] = []
        total = len(chunks)
        for idx, (st, en, arr) in enumerate(chunks):
            stream = recognizer.create_stream()
            stream.accept_waveform(SAMPLE_RATE, arr)
            recognizer.decode_stream(stream)
            text = str(stream.result.text or "").strip()
            if text:
                results.append(
                    {
                        "startTime": round(st, 3),
                        "endTime": round(max(st + 0.15, en), 3),
                        "text": text,
                    }
                )
            if on_progress:
                on_progress({"done": idx + 1, "total": total})

        return results
