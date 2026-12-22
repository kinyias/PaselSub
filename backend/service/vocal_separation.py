"""Vocal separation service using UVR-MDX-NET ONNX (pure numpy/onnxruntime/soundfile/ffmpeg).

Also supports a fast zero-download FFmpeg center-cancel mode (`ffmpeg_fast`).
"""

from __future__ import annotations

import logging
import os
import shutil
import subprocess
import tempfile
import threading
import time
from typing import Any, Callable, Dict, List, Optional, Tuple

import numpy as np
import requests

from service.diarization_models import get_models_root

logger = logging.getLogger("vocal_separation")

MODEL_FILENAME = "UVR-MDX-NET-Inst_HQ_3.onnx"
MODEL_EXPECTED_BYTES = 66_868_624
MODEL_URLS = [
    "https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/UVR-MDX-NET-Inst_HQ_3.onnx",
    "https://huggingface.co/Blane187/all_public_uvr_models/resolve/main/UVR-MDX-NET-Inst_HQ_3.onnx",
]

_DL_LOCK = threading.Lock()
_CANCELLED_OPS: set[str] = set()
_ACTIVE_OPS: set[str] = set()
_CHUNK_BYTES = 256 * 1024
_USER_AGENT = "PaselSub/1.0 (MDX-Net model downloader)"


def _no_window_kwargs() -> dict[str, Any]:
    return {"creationflags": subprocess.CREATE_NO_WINDOW} if hasattr(subprocess, "CREATE_NO_WINDOW") else {}


def get_vocal_sep_models_dir(settings: Optional[Dict[str, Any]] = None) -> str:
    return os.path.join(get_models_root(settings), "vocal_separation")


def get_vocal_sep_model_path(settings: Optional[Dict[str, Any]] = None) -> str:
    return os.path.join(get_vocal_sep_models_dir(settings), MODEL_FILENAME)


def get_vocal_sep_status(settings: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    path = get_vocal_sep_model_path(settings)
    downloaded = os.path.isfile(path) and os.path.getsize(path) > 1024 * 1024
    size_bytes = os.path.getsize(path) if downloaded else 0
    pkgs: Dict[str, bool] = {}
    for mod in ("numpy", "onnxruntime", "soundfile"):
        try:
            __import__(mod)
            pkgs[mod] = True
        except Exception:
            pkgs[mod] = False
    runtime_ready = all(pkgs.values())
    return {
        "ready": runtime_ready and downloaded,
        "runtimeReady": runtime_ready,
        "modelDownloaded": downloaded,
        "modelPath": path if downloaded else None,
        "modelsDir": get_vocal_sep_models_dir(settings),
        "modelLabel": "UVR-MDX-NET Inst HQ 3 (ONNX)",
        "sizeBytes": size_bytes,
        "expectedSizeBytes": MODEL_EXPECTED_BYTES,
        "packages": pkgs,
        "downloading": _DL_LOCK.locked(),
    }


def cancel_vocal_sep(op_id: str) -> bool:
    if not op_id:
        return False
    _CANCELLED_OPS.add(op_id)
    return op_id in _ACTIVE_OPS


def _is_cancelled(op_id: str) -> bool:
    return bool(op_id) and op_id in _CANCELLED_OPS


def delete_vocal_sep_model(settings: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    if _DL_LOCK.locked():
        raise RuntimeError("Đang tải model tách giọng — hãy hủy trước khi xóa.")
    model_dir = get_vocal_sep_models_dir(settings)
    freed = 0
    if os.path.isdir(model_dir):
        for root, _dirs, files in os.walk(model_dir):
            for fn in files:
                try:
                    freed += os.path.getsize(os.path.join(root, fn))
                except OSError:
                    pass
        shutil.rmtree(model_dir, ignore_errors=True)
    return {"freedBytes": freed, "status": get_vocal_sep_status(settings)}


def download_vocal_sep_model(
    settings: Optional[Dict[str, Any]] = None,
    op_id: str = "",
    force: bool = False,
    on_progress: Optional[Callable[[Dict[str, Any]], None]] = None,
    on_log: Optional[Callable[[str], None]] = None,
) -> Dict[str, Any]:
    if not _DL_LOCK.acquire(blocking=False):
        raise RuntimeError("Đang có tác vụ tải model tách giọng khác đang chạy.")
    if op_id:
        _ACTIVE_OPS.add(op_id)
        _CANCELLED_OPS.discard(op_id)

    dest = get_vocal_sep_model_path(settings)
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    part = f"{dest}.part"

    def emit(pct: float, msg: str, stage: str = "download") -> None:
        if on_progress:
            on_progress(
                {
                    "type": "progress",
                    "op": "vocal_sep_download",
                    "opId": op_id,
                    "stage": stage,
                    "pct": round(max(0.0, min(100.0, pct)), 1),
                    "message": msg,
                }
            )

    try:
        if not force and os.path.isfile(dest) and os.path.getsize(dest) > 1024 * 1024:
            emit(100.0, "Model tách giọng đã sẵn sàng.", "done")
            return get_vocal_sep_status(settings)

        last_err: Optional[Exception] = None
        for idx, url in enumerate(MODEL_URLS):
            try:
                if on_log:
                    on_log(f"[VocalSep] Tải model từ nguồn {idx + 1}/{len(MODEL_URLS)}: {url}")
                emit(1.0, f"Đang kết nối tải {MODEL_FILENAME}...")
                with requests.get(
                    url,
                    stream=True,
                    timeout=(15, 120),
                    headers={"User-Agent": _USER_AGENT},
                    allow_redirects=True,
                ) as resp:
                    resp.raise_for_status()
                    total = int(resp.headers.get("content-length") or 0) or MODEL_EXPECTED_BYTES
                    got = 0
                    last_t = 0.0
                    with open(part, "wb") as f:
                        for chunk in resp.iter_content(chunk_size=_CHUNK_BYTES):
                            if _is_cancelled(op_id):
                                raise RuntimeError("Đã hủy tải model theo yêu cầu.")
                            if not chunk:
                                continue
                            f.write(chunk)
                            got += len(chunk)
                            now = time.monotonic()
                            if now - last_t >= 0.15:
                                pct = (got / max(1, total)) * 98.0
                                emit(pct, f"Đang tải {MODEL_FILENAME}: {got / 1e6:.1f} / {total / 1e6:.1f} MB")
                                last_t = now
                os.replace(part, dest)
                emit(100.0, "Đã tải xong model tách giọng MDX-Net!", "done")
                return get_vocal_sep_status(settings)
            except Exception as exc:
                last_err = exc
                if os.path.exists(part):
                    try:
                        os.unlink(part)
                    except OSError:
                        pass
                if _is_cancelled(op_id):
                    raise
                if on_log:
                    on_log(f"[VocalSep] Nguồn {idx + 1} lỗi: {exc}")
        raise RuntimeError(f"Không tải được model tách giọng: {last_err}")
    finally:
        if os.path.exists(part):
            try:
                os.unlink(part)
            except OSError:
                pass
        if op_id:
            _ACTIVE_OPS.discard(op_id)
            _CANCELLED_OPS.discard(op_id)
        _DL_LOCK.release()


def stft_stereo(wave: np.ndarray, n_fft: int = 6144, hop_length: int = 1024) -> np.ndarray:
    """Compute centered Hann-windowed STFT for stereo array `(2, samples)`.

    Returns complex64 array `(2, n_fft // 2 + 1, n_frames)`.
    """
    pad = n_fft // 2
    window = np.hanning(n_fft).astype(np.float32)
    padded = np.pad(wave, ((0, 0), (pad, pad)), mode="reflect")
    total_len = padded.shape[1]
    n_frames = 1 + (total_len - n_fft) // hop_length
    freqs = n_fft // 2 + 1
    out = np.empty((2, freqs, n_frames), dtype=np.complex64)
    for fi in range(n_frames):
        s = fi * hop_length
        frame = padded[:, s : s + n_fft] * window
        out[:, :, fi] = np.fft.rfft(frame, n=n_fft, axis=1)
    return out


def istft_stereo(spec: np.ndarray, length: int, n_fft: int = 6144, hop_length: int = 1024) -> np.ndarray:
    """Inverse centered Hann-windowed STFT matching `stft_stereo`."""
    n_frames = spec.shape[2]
    window = np.hanning(n_fft).astype(np.float32)
    win_sq = window * window
    pad = n_fft // 2
    total_len = (n_frames - 1) * hop_length + n_fft
    out = np.zeros((2, total_len), dtype=np.float32)
    norm = np.zeros((total_len,), dtype=np.float32)
    for fi in range(n_frames):
        s = fi * hop_length
        frame = np.fft.irfft(spec[:, :, fi], n=n_fft, axis=1).astype(np.float32)
        out[:, s : s + n_fft] += frame * window
        norm[s : s + n_fft] += win_sq
    valid = norm > 1e-8
    out[:, valid] /= norm[valid]
    end = min(total_len, pad + length)
    return out[:, pad:end]


def _pick_onnx_providers() -> List[str]:
    try:
        import onnxruntime as ort

        avail = ort.get_available_providers()
        preferred = ["CUDAExecutionProvider", "DmlExecutionProvider", "CPUExecutionProvider"]
        chosen = [p for p in preferred if p in avail]
        return chosen or ["CPUExecutionProvider"]
    except Exception:
        return ["CPUExecutionProvider"]


def separate_vocals(
    video_path: str,
    output_dir: str,
    mode: str = "mdx_onnx",
    settings: Optional[Dict[str, Any]] = None,
    op_id: str = "",
    on_progress: Optional[Callable[[Dict[str, Any]], None]] = None,
    on_log: Optional[Callable[[str], None]] = None,
) -> Dict[str, Any]:
    """Separate instrumental background from vocals.

    Returns `{instrumentalPath, vocalsPath, mode, durationSec}`.
    """
    settings = settings or {}
    ffmpeg_bin = settings.get("ffmpegPath") or "ffmpeg"
    if not os.path.isfile(video_path):
        raise RuntimeError(f"Không tìm thấy file video: {video_path}")

    os.makedirs(output_dir, exist_ok=True)
    inst_path = os.path.join(output_dir, "instrumental.flac")
    vocals_path = os.path.join(output_dir, "vocals.flac")

    def emit(pct: float, stage: str, msg: str) -> None:
        if on_progress:
            on_progress(
                {
                    "type": "progress",
                    "op": "vocal_sep",
                    "opId": op_id,
                    "stage": stage,
                    "pct": round(max(0.0, min(100.0, pct)), 1),
                    "message": msg,
                }
            )

    if op_id:
        _ACTIVE_OPS.add(op_id)
        _CANCELLED_OPS.discard(op_id)

    try:
        if mode == "ffmpeg_fast":
            emit(15.0, "separate", "Đang giảm giọng nói trung tâm bằng FFmpeg...")
            if on_log:
                on_log("[VocalSep] Running fast center-channel suppression via FFmpeg...")
            proc = subprocess.run(
                [
                    ffmpeg_bin,
                    "-y",
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-i",
                    video_path,
                    "-vn",
                    "-af",
                    "stereotools=mlev=0.015625:slev=1.15",
                    "-ar",
                    "44100",
                    "-ac",
                    "2",
                    "-c:a",
                    "flac",
                    inst_path,
                ],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                **_no_window_kwargs(),
            )
            if proc.returncode != 0:
                raise RuntimeError(f"FFmpeg tách nền thất bại: {proc.stderr[-500:]}")
            emit(100.0, "done", "Đã tách nền nhanh (FFmpeg) xong!")
            return {
                "instrumentalPath": inst_path,
                "vocalsPath": None,
                "mode": "ffmpeg_fast",
            }

        # MDX-Net ONNX high quality mode
        status = get_vocal_sep_status(settings)
        if not status["runtimeReady"]:
            raise RuntimeError("Thiếu thư viện Python (numpy / onnxruntime / soundfile) để chạy MDX-Net.")
        if not status["modelDownloaded"] or not status["modelPath"]:
            raise RuntimeError("Chưa tải model tách giọng UVR-MDX-NET. Hãy tải trong Cài đặt hoặc chọn chế độ Nhanh (FFmpeg).")

        import onnxruntime as ort
        import soundfile as sf

        emit(5.0, "extract", "Đang trích xuất âm thanh 44.1kHz stereo...")
        tmp_wav = os.path.join(tempfile.gettempdir(), f"ps_vsep_{os.getpid()}_{int(time.time() * 1000)}.wav")
        try:
            proc = subprocess.run(
                [
                    ffmpeg_bin,
                    "-y",
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-i",
                    video_path,
                    "-vn",
                    "-ar",
                    "44100",
                    "-ac",
                    "2",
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
                raise RuntimeError(f"Không trích xuất được audio: {proc.stderr[-500:]}")

            if _is_cancelled(op_id):
                raise RuntimeError("Đã hủy tách giọng theo yêu cầu.")

            wave, sr = sf.read(tmp_wav, dtype="float32", always_2d=True)
            wave = wave.T  # (2, samples)
        finally:
            if os.path.exists(tmp_wav):
                try:
                    os.unlink(tmp_wav)
                except OSError:
                    pass

        n_samples = wave.shape[1]
        if n_samples < 1024:
            raise RuntimeError("Âm thanh video quá ngắn để tách giọng.")

        providers = _pick_onnx_providers()
        if on_log:
            on_log(f"[VocalSep] Loading MDX-Net ONNX with providers={providers}...")
        emit(12.0, "load", "Đang nạp model UVR-MDX-NET...")
        sess = ort.InferenceSession(status["modelPath"], providers=providers)
        inp_meta = sess.get_inputs()[0]
        inp_shape = inp_meta.shape
        dim_f = int(inp_shape[2]) if (len(inp_shape) >= 4 and isinstance(inp_shape[2], int)) else 3072
        dim_t = int(inp_shape[3]) if (len(inp_shape) >= 4 and isinstance(inp_shape[3], int)) else 256
        n_fft = 6144
        hop = 1024
        chunk_samples = hop * (dim_t - 1)
        step = max(hop, chunk_samples // 2)  # 50% overlap-add

        out_inst = np.zeros((2, n_samples), dtype=np.float32)
        weight = np.zeros((n_samples,), dtype=np.float32)
        fade_win = np.hanning(chunk_samples).astype(np.float32)
        fade_win = np.maximum(fade_win, 1e-4)

        starts: List[int] = list(range(0, max(1, n_samples - chunk_samples + 1), step))
        if not starts or starts[-1] + chunk_samples < n_samples:
            starts.append(max(0, n_samples - chunk_samples))

        total_chunks = len(starts)
        inp_name = inp_meta.name

        for ci, start in enumerate(starts):
            if _is_cancelled(op_id):
                raise RuntimeError("Đã hủy tách giọng theo yêu cầu.")
            end = min(n_samples, start + chunk_samples)
            seg = wave[:, start:end]
            actual_len = seg.shape[1]
            if actual_len < chunk_samples:
                seg = np.pad(seg, ((0, 0), (0, chunk_samples - actual_len)), mode="constant")

            spec = stft_stereo(seg, n_fft=n_fft, hop_length=hop)  # (2, 3073, dim_t)
            # Pack stereo real/imag into (1, 4, dim_f, dim_t)
            spec_crop = spec[:, :dim_f, :dim_t]
            if spec_crop.shape[2] < dim_t:
                pad_t = dim_t - spec_crop.shape[2]
                spec_crop = np.pad(spec_crop, ((0, 0), (0, 0), (0, pad_t)), mode="constant")
            x = np.empty((1, 4, dim_f, dim_t), dtype=np.float32)
            x[0, 0] = spec_crop[0].real
            x[0, 1] = spec_crop[0].imag
            x[0, 2] = spec_crop[1].real
            x[0, 3] = spec_crop[1].imag

            y = sess.run(None, {inp_name: x})[0]  # (1, 4, dim_f, dim_t)
            pred_spec = np.zeros_like(spec)
            t_lim = min(dim_t, spec.shape[2])
            pred_spec[0, :dim_f, :t_lim] = y[0, 0, :, :t_lim] + 1j * y[0, 1, :, :t_lim]
            pred_spec[1, :dim_f, :t_lim] = y[0, 2, :, :t_lim] + 1j * y[0, 3, :, :t_lim]

            inst_chunk = istft_stereo(pred_spec, length=chunk_samples, n_fft=n_fft, hop_length=hop)
            use_len = min(actual_len, inst_chunk.shape[1])
            w = fade_win[:use_len] if total_chunks > 1 else np.ones((use_len,), dtype=np.float32)
            out_inst[:, start : start + use_len] += inst_chunk[:, :use_len] * w
            weight[start : start + use_len] += w

            pct = 15.0 + ((ci + 1) / total_chunks) * 78.0
            emit(pct, "separate", f"Đang tách nhạc nền ({ci + 1}/{total_chunks})...")

        valid = weight > 1e-6
        out_inst[:, valid] /= weight[valid]
        out_inst = np.clip(out_inst, -1.0, 1.0)
        out_vocals = np.clip(wave - out_inst, -1.0, 1.0)

        emit(95.0, "save", "Đang lưu file nhạc nền & giọng gốc...")
        sf.write(inst_path, out_inst.T, sr, format="FLAC", subtype="PCM_16")
        sf.write(vocals_path, out_vocals.T, sr, format="FLAC", subtype="PCM_16")
        emit(100.0, "done", "Đã tách giọng gốc giữ nhạc nền thành công!")

        return {
            "instrumentalPath": inst_path,
            "vocalsPath": vocals_path,
            "mode": "mdx_onnx",
            "durationSec": round(n_samples / float(sr), 3),
        }
    finally:
        if op_id:
            _ACTIVE_OPS.discard(op_id)
            _CANCELLED_OPS.discard(op_id)
