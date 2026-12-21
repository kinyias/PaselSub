"""Manage on-demand ONNX models for speaker diarization & ECAPA-TDNN gender classification.

Models are stored under `%LOCALAPPDATA%/PaselSub/models/diarization` on Windows
(or `~/.local/share/PaselSub/models/diarization` on POSIX), unless overridden by
`settings["modelsDir"]`.
"""

from __future__ import annotations

import logging
import os
import shutil
import sys
import tarfile
import threading
import time
from typing import Any, Callable, Dict, List, Optional

import requests

logger = logging.getLogger("diarization_models")

_DOWNLOAD_LOCK = threading.Lock()
_CANCELLED_OPS: set[str] = set()
_ACTIVE_OPS: set[str] = set()

# Exact verified download manifests.
# Gender classifier uses v2 (excludes attentive-stats-pooling matmul from int8
# quantization to recover full FP32 accuracy while staying ~16.1 MB).
MODEL_MANIFEST: List[Dict[str, Any]] = [
    {
        "id": "segmentation",
        "label": "Pyannote Segmentation 3.0",
        "filename": "sherpa-onnx-pyannote-segmentation-3-0/model.onnx",
        "fallbackFilenames": ["sherpa-onnx-pyannote-segmentation-3-0/model.int8.onnx"],
        "archiveUrl": (
            "https://github.com/k2-fsa/sherpa-onnx/releases/download/"
            "speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2"
        ),
        "archiveName": "sherpa-onnx-pyannote-segmentation-3-0.tar.bz2",
        "expectedSizeBytes": 6_958_444,
        "kind": "tar_bz2",
    },
    {
        "id": "embedding",
        "label": "3D-Speaker ERes2Net Base (16kHz)",
        "filename": "3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx",
        "url": (
            "https://github.com/k2-fsa/sherpa-onnx/releases/download/"
            "speaker-recongition-models/3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx"
        ),
        "expectedSizeBytes": 39_593_762,
        "kind": "file",
    },
    {
        "id": "gender",
        "label": "ECAPA-TDNN Gender Classifier (q8 v2)",
        "filename": "voice-gender-classifier-q8-v2.onnx",
        "url": (
            "https://huggingface.co/Alice-Sabrina-Ivy/"
            "voice-gender-classifier-onnx-q8-v2/resolve/main/onnx/model_quantized.onnx"
        ),
        "expectedSizeBytes": 16_057_697,
        "kind": "file",
    },
]

_CHUNK_SIZE = 256 * 1024  # 256 KB
_USER_AGENT = "PaselSub/1.0 (ONNX model downloader)"


def get_models_root(settings: Optional[Dict[str, Any]] = None) -> str:
    """Return base directory for downloaded AI models."""
    raw = str((settings or {}).get("modelsDir") or "").strip()
    if raw:
        return os.path.abspath(os.path.expanduser(raw))
    if sys.platform == "win32":
        base = os.environ.get("LOCALAPPDATA") or os.path.expanduser("~")
        return os.path.join(base, "PaselSub", "models")
    return os.path.join(os.path.expanduser("~/.local/share"), "PaselSub", "models")


def get_diarization_models_dir(settings: Optional[Dict[str, Any]] = None) -> str:
    return os.path.join(get_models_root(settings), "diarization")


def _resolve_model_file(base_dir: str, entry: Dict[str, Any]) -> Optional[str]:
    candidates = [entry["filename"], *(entry.get("fallbackFilenames") or [])]
    for rel in candidates:
        p = os.path.normpath(os.path.join(base_dir, rel))
        if os.path.isfile(p) and os.path.getsize(p) > 1024:
            return p
    return None


def get_model_paths(settings: Optional[Dict[str, Any]] = None) -> Dict[str, Optional[str]]:
    base_dir = get_diarization_models_dir(settings)
    return {entry["id"]: _resolve_model_file(base_dir, entry) for entry in MODEL_MANIFEST}


def check_runtime_packages() -> Dict[str, bool]:
    """Check whether required Python runtime packages are importable."""
    status: Dict[str, bool] = {}
    for mod in ("numpy", "onnxruntime", "sherpa_onnx"):
        try:
            __import__(mod)
            status[mod] = True
        except Exception:
            status[mod] = False
    return status


def get_diarization_status(settings: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Return readiness of Python packages and each required ONNX model."""
    base_dir = get_diarization_models_dir(settings)
    packages = check_runtime_packages()
    runtime_ready = all(packages.values())

    models_info: List[Dict[str, Any]] = []
    total_size = 0
    expected_total = 0
    all_downloaded = True
    for entry in MODEL_MANIFEST:
        resolved = _resolve_model_file(base_dir, entry)
        size_bytes = os.path.getsize(resolved) if resolved else 0
        total_size += size_bytes
        expected_total += int(entry.get("expectedSizeBytes") or 0)
        present = resolved is not None
        if not present:
            all_downloaded = False
        models_info.append(
            {
                "id": entry["id"],
                "label": entry["label"],
                "downloaded": present,
                "path": resolved,
                "sizeBytes": size_bytes,
                "expectedSizeBytes": int(entry.get("expectedSizeBytes") or 0),
            }
        )

    gender_model_info = next((m for m in models_info if m["id"] == "gender"), None)
    gender_ready = bool(
        packages.get("numpy")
        and packages.get("onnxruntime")
        and gender_model_info
        and gender_model_info["downloaded"]
    )
    gender_expected = int(gender_model_info["expectedSizeBytes"]) if gender_model_info else 16_057_697
    diarize_ready = runtime_ready and all_downloaded

    return {
        "ready": diarize_ready,
        "diarizeReady": diarize_ready,
        "genderReady": gender_ready,
        "runtimeReady": runtime_ready,
        "modelsReady": all_downloaded,
        "packages": packages,
        "modelsDir": base_dir,
        "models": models_info,
        "totalSizeBytes": total_size,
        "expectedTotalBytes": expected_total,
        "genderExpectedBytes": gender_expected,
        "downloading": _DOWNLOAD_LOCK.locked(),
    }


def cancel_model_download(op_id: str) -> bool:
    if not op_id:
        return False
    _CANCELLED_OPS.add(op_id)
    return op_id in _ACTIVE_OPS


def _is_cancelled(op_id: str) -> bool:
    return bool(op_id) and op_id in _CANCELLED_OPS


def _safe_extract_tar_bz2(archive_path: str, dest_dir: str) -> None:
    """Safely extract `.tar.bz2` preventing path traversal."""
    real_dest = os.path.realpath(dest_dir)
    with tarfile.open(archive_path, "r:bz2") as tf:
        members = tf.getmembers()
        for member in members:
            target = os.path.realpath(os.path.join(real_dest, member.name))
            if not (target == real_dest or target.startswith(real_dest + os.sep)):
                raise RuntimeError(f"Đường dẫn không an toàn trong file nén: {member.name}")
        tf.extractall(real_dest, members=members)


def _stream_download(
    url: str,
    dest_path: str,
    expected_bytes: int,
    on_bytes: Callable[[int, int], None],
    cancel_check: Callable[[], bool],
) -> None:
    os.makedirs(os.path.dirname(dest_path), exist_ok=True)
    part_path = f"{dest_path}.part"
    headers = {"User-Agent": _USER_AGENT}

    try:
        with requests.get(url, stream=True, timeout=(15, 60), headers=headers, allow_redirects=True) as resp:
            resp.raise_for_status()
            total = int(resp.headers.get("content-length") or 0) or expected_bytes
            downloaded = 0
            last_report = 0.0
            with open(part_path, "wb") as f:
                for chunk in resp.iter_content(chunk_size=_CHUNK_SIZE):
                    if cancel_check():
                        raise RuntimeError("Đã hủy tải model theo yêu cầu.")
                    if not chunk:
                        continue
                    f.write(chunk)
                    downloaded += len(chunk)
                    now = time.monotonic()
                    if now - last_report >= 0.12:
                        on_bytes(downloaded, total)
                        last_report = now
            on_bytes(downloaded, max(downloaded, total))
        os.replace(part_path, dest_path)
    except Exception:
        try:
            if os.path.exists(part_path):
                os.unlink(part_path)
        except OSError:
            pass
        raise


def download_diarization_models(
    settings: Optional[Dict[str, Any]] = None,
    op_id: str = "",
    force: bool = False,
    on_progress: Optional[Callable[[Dict[str, Any]], None]] = None,
    on_log: Optional[Callable[[str], None]] = None,
    scope: str = "all",
) -> Dict[str, Any]:
    """Download missing ONNX models atomically (`scope="gender"` for Step 1 or `"all"` for Step 1+2)."""
    if not _DOWNLOAD_LOCK.acquire(blocking=False):
        raise RuntimeError("Đang có tác vụ tải model khác đang chạy.")

    if op_id:
        _ACTIVE_OPS.add(op_id)
        _CANCELLED_OPS.discard(op_id)

    base_dir = get_diarization_models_dir(settings)
    os.makedirs(base_dir, exist_ok=True)
    clean_scope = str(scope or "all").strip().lower()
    target_manifest = (
        [e for e in MODEL_MANIFEST if e["id"] == "gender"]
        if clean_scope == "gender"
        else list(MODEL_MANIFEST)
    )

    def log(msg: str) -> None:
        logger.info(msg)
        if on_log:
            on_log(msg)

    def emit(payload: Dict[str, Any]) -> None:
        if on_progress:
            on_progress(payload)

    try:
        to_fetch = [
            entry
            for entry in target_manifest
            if force or _resolve_model_file(base_dir, entry) is None
        ]
        if not to_fetch:
            log("[Diarization] Các model ONNX cần thiết đã sẵn sàng.")
            return get_diarization_status(settings)

        grand_total = sum(int(e.get("expectedSizeBytes") or 1) for e in to_fetch)
        completed_bytes = 0

        for idx, entry in enumerate(to_fetch):
            if _is_cancelled(op_id):
                raise RuntimeError("Đã hủy tải model theo yêu cầu.")

            entry_expected = int(entry.get("expectedSizeBytes") or 1)
            label = entry["label"]
            url = entry.get("archiveUrl") if entry["kind"] == "tar_bz2" else entry.get("url")
            assert url, f"Missing URL for model {entry['id']}"

            log(f"[Diarization] Đang tải ({idx + 1}/{len(to_fetch)}): {label}...")

            def _report(done_b: int, total_b: int, _label: str = label, _base: int = completed_bytes, _idx: int = idx) -> None:
                denom = max(grand_total, _base + max(done_b, total_b), 1)
                pct = min(99.0, round(((_base + done_b) / denom) * 100.0, 1))
                emit(
                    {
                        "type": "progress",
                        "op": "diarization-download",
                        "opId": op_id,
                        "stage": "download",
                        "modelId": entry["id"],
                        "modelLabel": _label,
                        "modelIndex": _idx + 1,
                        "modelCount": len(to_fetch),
                        "done": _base + done_b,
                        "total": denom,
                        "pct": pct,
                        "percent": pct,
                        "message": f"Đang tải {_label} ({done_b / (1024 * 1024):.1f}/{max(done_b, total_b) / (1024 * 1024):.1f} MB)...",
                    }
                )

            if entry["kind"] == "tar_bz2":
                archive_path = os.path.join(base_dir, entry["archiveName"])
                try:
                    _stream_download(
                        url=url,
                        dest_path=archive_path,
                        expected_bytes=entry_expected,
                        on_bytes=_report,
                        cancel_check=lambda: _is_cancelled(op_id),
                    )
                    log(f"[Diarization] Đang giải nén {label}...")
                    emit(
                        {
                            "type": "progress",
                            "op": "diarization-download",
                            "opId": op_id,
                            "stage": "extract",
                            "modelId": entry["id"],
                            "modelLabel": label,
                            "message": f"Đang giải nén {label}...",
                        }
                    )
                    _safe_extract_tar_bz2(archive_path, base_dir)
                finally:
                    try:
                        if os.path.exists(archive_path):
                            os.unlink(archive_path)
                    except OSError:
                        pass
            else:
                dest_path = os.path.join(base_dir, entry["filename"])
                _stream_download(
                    url=url,
                    dest_path=dest_path,
                    expected_bytes=entry_expected,
                    on_bytes=_report,
                    cancel_check=lambda: _is_cancelled(op_id),
                )

            completed_bytes += entry_expected
            if _resolve_model_file(base_dir, entry) is None:
                raise RuntimeError(f"Không tìm thấy file model hợp lệ sau khi tải: {label}")
            log(f"[Diarization] ✓ Hoàn tất: {label}")

        status = get_diarization_status(settings)
        emit(
            {
                "type": "progress",
                "op": "diarization-download",
                "opId": op_id,
                "stage": "done",
                "pct": 100.0,
                "percent": 100.0,
                "message": "Đã tải xong toàn bộ model nhận diện giọng nói & giới tính.",
            }
        )
        return status
    finally:
        if op_id:
            _ACTIVE_OPS.discard(op_id)
            _CANCELLED_OPS.discard(op_id)
        _DOWNLOAD_LOCK.release()


def delete_diarization_models(settings: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Delete downloaded diarization models and report freed bytes."""
    base_dir = get_diarization_models_dir(settings)
    if _DOWNLOAD_LOCK.locked():
        raise RuntimeError("Không thể xóa model khi đang tải.")

    freed = 0
    if os.path.isdir(base_dir):
        for root, _, files in os.walk(base_dir):
            for fname in files:
                fp = os.path.join(root, fname)
                try:
                    freed += os.path.getsize(fp)
                except OSError:
                    pass
        shutil.rmtree(base_dir, ignore_errors=True)

    return {"freedBytes": freed, "status": get_diarization_status(settings)}
