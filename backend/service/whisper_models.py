"""Manage on-demand offline Whisper Turbo + Silero VAD ONNX models for sherpa-onnx."""

from __future__ import annotations

import logging
import os
import shutil
import tarfile
import threading
import time
from typing import Any, Callable, Dict, List, Optional

import requests

from service.diarization_models import get_models_root

logger = logging.getLogger("whisper_models")

_DOWNLOAD_LOCK = threading.Lock()
_CANCELLED_OPS: set[str] = set()
_ACTIVE_OPS: set[str] = set()
_CHUNK_SIZE = 256 * 1024
_USER_AGENT = "PaselSub/1.0 (Whisper model downloader)"

WHISPER_ARCHIVE_NAME = "sherpa-onnx-whisper-turbo.tar.bz2"
WHISPER_ARCHIVE_URLS = [
    "https://huggingface.co/csukuangfj/sherpa-onnx-whisper-turbo/resolve/main/sherpa-onnx-whisper-turbo.tar.bz2",
    "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-whisper-turbo.tar.bz2",
]
WHISPER_EXPECTED_BYTES = 1_050_000_000

SILERO_VAD_FILENAME = "silero_vad.onnx"
SILERO_VAD_URLS = [
    "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx",
]
SILERO_VAD_EXPECTED_BYTES = 1_807_522


def get_whisper_models_dir(settings: Optional[Dict[str, Any]] = None) -> str:
    return os.path.join(get_models_root(settings), "whisper")


def resolve_whisper_files(settings: Optional[Dict[str, Any]] = None) -> Dict[str, Optional[str]]:
    """Locate encoder, decoder, tokens, and silero_vad files flexibly."""
    base_dir = get_whisper_models_dir(settings)
    encoder: Optional[str] = None
    decoder: Optional[str] = None
    tokens: Optional[str] = None
    vad: Optional[str] = None

    vad_cand = os.path.join(base_dir, SILERO_VAD_FILENAME)
    if os.path.isfile(vad_cand) and os.path.getsize(vad_cand) > 10_000:
        vad = vad_cand

    if os.path.isdir(base_dir):
        search_roots = [os.path.join(base_dir, "sherpa-onnx-whisper-turbo"), base_dir]
        for root in search_roots:
            if not os.path.isdir(root):
                continue
            files = os.listdir(root)
            if not encoder:
                for pref in ("turbo-encoder.int8.onnx", "turbo-encoder.onnx"):
                    p = os.path.join(root, pref)
                    if os.path.isfile(p) and os.path.getsize(p) > 100_000:
                        encoder = p
                        break
                if not encoder:
                    for fn in files:
                        if "encoder" in fn.lower() and fn.lower().endswith(".onnx"):
                            p = os.path.join(root, fn)
                            if os.path.getsize(p) > 100_000:
                                encoder = p
                                break
            if not decoder:
                for pref in ("turbo-decoder.int8.onnx", "turbo-decoder.onnx"):
                    p = os.path.join(root, pref)
                    if os.path.isfile(p) and os.path.getsize(p) > 100_000:
                        decoder = p
                        break
                if not decoder:
                    for fn in files:
                        if "decoder" in fn.lower() and fn.lower().endswith(".onnx"):
                            p = os.path.join(root, fn)
                            if os.path.getsize(p) > 100_000:
                                decoder = p
                                break
            if not tokens:
                for pref in ("turbo-tokens.txt", "tokens.txt"):
                    p = os.path.join(root, pref)
                    if os.path.isfile(p) and os.path.getsize(p) > 1000:
                        tokens = p
                        break
                if not tokens:
                    for fn in files:
                        if "tokens" in fn.lower() and fn.lower().endswith(".txt"):
                            p = os.path.join(root, fn)
                            if os.path.getsize(p) > 1000:
                                tokens = p
                                break

    return {"encoder": encoder, "decoder": decoder, "tokens": tokens, "vad": vad}


def _check_runtime_packages() -> Dict[str, bool]:
    out: Dict[str, bool] = {}
    for mod in ("numpy", "sherpa_onnx", "soundfile"):
        try:
            __import__(mod)
            out[mod] = True
        except Exception:
            out[mod] = False
    return out


def get_whisper_status(settings: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    base_dir = get_whisper_models_dir(settings)
    files = resolve_whisper_files(settings)
    pkgs = _check_runtime_packages()
    runtime_ready = all(pkgs.values())

    whisper_ready = bool(files["encoder"] and files["decoder"] and files["tokens"])
    vad_ready = bool(files["vad"])

    whisper_size = sum(
        os.path.getsize(p)
        for p in (files["encoder"], files["decoder"], files["tokens"])
        if p and os.path.isfile(p)
    )
    vad_size = os.path.getsize(files["vad"]) if (files["vad"] and os.path.isfile(files["vad"])) else 0

    models = [
        {
            "id": "whisper_turbo",
            "label": "Whisper Large-v3 Turbo (sherpa-onnx)",
            "downloaded": whisper_ready,
            "sizeBytes": whisper_size,
            "expectedSizeBytes": WHISPER_EXPECTED_BYTES,
        },
        {
            "id": "silero_vad",
            "label": "Silero VAD (Cắt khoảng lặng & timestamp)",
            "downloaded": vad_ready,
            "sizeBytes": vad_size,
            "expectedSizeBytes": SILERO_VAD_EXPECTED_BYTES,
        },
    ]

    return {
        "ready": runtime_ready and whisper_ready and vad_ready,
        "runtimeReady": runtime_ready,
        "modelsReady": whisper_ready and vad_ready,
        "packages": pkgs,
        "modelsDir": base_dir,
        "models": models,
        "totalSizeBytes": whisper_size + vad_size,
        "expectedTotalBytes": WHISPER_EXPECTED_BYTES + SILERO_VAD_EXPECTED_BYTES,
        "downloading": _DOWNLOAD_LOCK.locked(),
    }


def cancel_whisper_download(op_id: str) -> bool:
    if not op_id:
        return False
    _CANCELLED_OPS.add(op_id)
    return op_id in _ACTIVE_OPS


def _is_cancelled(op_id: str) -> bool:
    return bool(op_id) and op_id in _CANCELLED_OPS


def delete_whisper_models(settings: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    if _DOWNLOAD_LOCK.locked():
        raise RuntimeError("Đang tải model Whisper — hãy hủy trước khi xóa.")
    base_dir = get_whisper_models_dir(settings)
    freed = 0
    if os.path.isdir(base_dir):
        for root, _dirs, files in os.walk(base_dir):
            for fn in files:
                try:
                    freed += os.path.getsize(os.path.join(root, fn))
                except OSError:
                    pass
        shutil.rmtree(base_dir, ignore_errors=True)
    return {"freedBytes": freed, "status": get_whisper_status(settings)}


def _safe_extract_tar_bz2(archive_path: str, dest_dir: str) -> None:
    real_dest = os.path.realpath(dest_dir)
    with tarfile.open(archive_path, "r:bz2") as tf:
        members = tf.getmembers()
        for member in members:
            target = os.path.realpath(os.path.join(real_dest, member.name))
            if not (target == real_dest or target.startswith(real_dest + os.sep)):
                raise RuntimeError(f"Đường dẫn không an toàn trong archive: {member.name}")
        tf.extractall(real_dest, members=members)


def _download_with_fallback(
    urls: List[str],
    dest_path: str,
    expected_bytes: int,
    op_id: str,
    on_bytes: Callable[[int, int], None],
    on_log: Optional[Callable[[str], None]] = None,
) -> None:
    os.makedirs(os.path.dirname(dest_path), exist_ok=True)
    part_path = f"{dest_path}.part"
    last_err: Optional[Exception] = None
    for idx, url in enumerate(urls):
        try:
            if on_log:
                on_log(f"[Whisper] Tải từ nguồn {idx + 1}/{len(urls)}: {url}")
            with requests.get(
                url,
                stream=True,
                timeout=(15, 180),
                headers={"User-Agent": _USER_AGENT},
                allow_redirects=True,
            ) as resp:
                resp.raise_for_status()
                total = int(resp.headers.get("content-length") or 0) or expected_bytes
                downloaded = 0
                last_t = 0.0
                with open(part_path, "wb") as f:
                    for chunk in resp.iter_content(chunk_size=_CHUNK_SIZE):
                        if _is_cancelled(op_id):
                            raise RuntimeError("Đã hủy tải model Whisper theo yêu cầu.")
                        if not chunk:
                            continue
                        f.write(chunk)
                        downloaded += len(chunk)
                        now = time.monotonic()
                        if now - last_t >= 0.18:
                            on_bytes(downloaded, total)
                            last_t = now
                on_bytes(downloaded, max(downloaded, total))
            os.replace(part_path, dest_path)
            return
        except Exception as exc:
            last_err = exc
            if os.path.exists(part_path):
                try:
                    os.unlink(part_path)
                except OSError:
                    pass
            if _is_cancelled(op_id):
                raise
            if on_log:
                on_log(f"[Whisper] Nguồn {idx + 1} thất bại: {exc}")
    raise RuntimeError(f"Không tải được file model Whisper: {last_err}")


def download_whisper_models(
    settings: Optional[Dict[str, Any]] = None,
    op_id: str = "",
    force: bool = False,
    on_progress: Optional[Callable[[Dict[str, Any]], None]] = None,
    on_log: Optional[Callable[[str], None]] = None,
) -> Dict[str, Any]:
    if not _DOWNLOAD_LOCK.acquire(blocking=False):
        raise RuntimeError("Đang có tác vụ tải model Whisper khác đang chạy.")
    if op_id:
        _ACTIVE_OPS.add(op_id)
        _CANCELLED_OPS.discard(op_id)

    base_dir = get_whisper_models_dir(settings)
    os.makedirs(base_dir, exist_ok=True)

    def emit(pct: float, msg: str, stage: str = "download") -> None:
        if on_progress:
            on_progress(
                {
                    "type": "progress",
                    "op": "whisper_download",
                    "opId": op_id,
                    "stage": stage,
                    "pct": round(max(0.0, min(100.0, pct)), 1),
                    "message": msg,
                }
            )

    try:
        files = resolve_whisper_files(settings)

        # 1. Silero VAD (~1.8 MB)
        if force or not files["vad"]:
            vad_dest = os.path.join(base_dir, SILERO_VAD_FILENAME)
            emit(1.0, "Đang tải Silero VAD...")
            _download_with_fallback(
                SILERO_VAD_URLS,
                vad_dest,
                SILERO_VAD_EXPECTED_BYTES,
                op_id,
                lambda got, tot: emit(1.0 + (got / max(1, tot)) * 4.0, f"Đang tải Silero VAD ({got / 1e6:.1f} MB)..."),
                on_log,
            )

        # 2. Whisper Turbo archive
        if force or not (files["encoder"] and files["decoder"] and files["tokens"]):
            archive_path = os.path.join(base_dir, WHISPER_ARCHIVE_NAME)
            try:
                _download_with_fallback(
                    WHISPER_ARCHIVE_URLS,
                    archive_path,
                    WHISPER_EXPECTED_BYTES,
                    op_id,
                    lambda got, tot: emit(
                        5.0 + (got / max(1, tot)) * 85.0,
                        f"Đang tải Whisper Turbo: {got / 1e6:.0f} / {tot / 1e6:.0f} MB",
                    ),
                    on_log,
                )
                emit(92.0, "Đang giải nén Whisper Turbo...", "extract")
                _safe_extract_tar_bz2(archive_path, base_dir)
            finally:
                if os.path.exists(archive_path):
                    try:
                        os.unlink(archive_path)
                    except OSError:
                        pass

        emit(100.0, "Whisper Turbo Offline đã sẵn sàng!", "done")
        return get_whisper_status(settings)
    finally:
        if op_id:
            _ACTIVE_OPS.discard(op_id)
            _CANCELLED_OPS.discard(op_id)
        _DL_LOCK.release()
