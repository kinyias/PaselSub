"""VieNeu-TTS (v3 Turbo) local GPU batch synthesis service."""

from __future__ import annotations

import logging
import os
import shutil
import subprocess
import tempfile
import threading
import time
from typing import Any, Dict, List, Optional, Set, Tuple

from core.ws_manager import ws_manager
from engine.helpers import get_temp_dir
from service.setting import load_transcript_settings
from service.vieneu_worker_manager import is_venv_installed, send_worker_command

logger = logging.getLogger("service_vieneu")

_vieneu_instance = None
_vieneu_lock = threading.Lock()
_cancelled_ops: Set[str] = set()
_cancelled_ops_lock = threading.Lock()

SAMPLE_RATE = 48000

KNOWN_PRESET_VOICES = [
    "Minh Đức", "Phạm Tuyên", "Thái Sơn", "Xuân Vĩnh", "Thanh Bình",
    "Trúc Ly", "Ngọc Linh", "Đoan Trang", "Mai Anh", "Thục Đoan",
    "Minh Triết", "Thùy Dung", "Quang Sơn", "Ngọc Trân", "Mỹ Duyên",
    "Quỳnh Anh", "Đức Trí", "Kim Thanh", "Ngọc Huyền", "Adam",
    "Mạnh Dũng", "Minh Quân", "Anh Khôi",
]


def get_vieneu_engine():
    """Lazy-initialize singleton VieNeu engine from `settings.json` (`localTts.vieneu`)."""
    global _vieneu_instance
    if _vieneu_instance is not None:
        return _vieneu_instance

    with _vieneu_lock:
        if _vieneu_instance is not None:
            return _vieneu_instance

        try:
            from vieneu import Vieneu
        except ImportError as exc:
            raise RuntimeError(
                "Chưa cài đặt VieNeu-TTS & PyTorch. Vui lòng mở Cài đặt → Hiệu năng máy để bấm cài đặt."
            ) from exc

        settings = load_transcript_settings()
        local_tts = settings.get("localTts", {})
        vieneu_cfg = local_tts.get("vieneu", {}) if isinstance(local_tts, dict) else {}

        max_batch_size = int(vieneu_cfg.get("maxBatchSize", 8) or 8)
        threads = int(vieneu_cfg.get("threads", 0) or 0)
        gpu_slot = str(vieneu_cfg.get("gpuSlot", "on")).lower()

        kwargs: Dict[str, Any] = {"max_batch_size": max_batch_size}
        if threads > 0:
            kwargs["threads"] = threads
        if gpu_slot == "off":
            kwargs["backend"] = "onnx"

        logger.info("[VieNeu] Loading model (maxBatchSize=%d, threads=%d, gpuSlot=%s)...", max_batch_size, threads, gpu_slot)
        _vieneu_instance = Vieneu(**kwargs)
        logger.info("[VieNeu] Model ready.")
        return _vieneu_instance


def list_preset_voices() -> List[Tuple[str, str]]:
    if _vieneu_instance is not None:
        try:
            return _vieneu_instance.list_preset_voices()
        except Exception:
            pass
    return [(v, v) for v in KNOWN_PRESET_VOICES]


def normalize_voice_id(voice_id: Optional[str], default_voice: str = "Ngọc Huyền") -> str:
    if not voice_id:
        voice_id = default_voice
    clean_id = voice_id.strip()
    if clean_id.lower().startswith(("vieneu:", "vieneu_")):
        clean_id = clean_id[7:].strip()
    for v in KNOWN_PRESET_VOICES:
        if clean_id.lower() == v.lower():
            return v
    return clean_id or default_voice


def cancel_tts_op(op_id: str) -> None:
    if not op_id:
        return
    with _cancelled_ops_lock:
        if len(_cancelled_ops) > 200:
            _cancelled_ops.clear()
        _cancelled_ops.add(op_id)
    logger.info("[VieNeu] Cancelled opId=%s", op_id)


def is_tts_cancelled(op_id: Optional[str]) -> bool:
    if not op_id:
        return False
    with _cancelled_ops_lock:
        return op_id in _cancelled_ops


def cleanup_tts_op(op_id: Optional[str]) -> None:
    if not op_id:
        return
    with _cancelled_ops_lock:
        _cancelled_ops.discard(op_id)


def _adjust_audio_speed(input_path: str, speed: float, ffmpeg_path: str = "ffmpeg") -> bool:
    if abs(speed - 1.0) < 0.01 or speed <= 0:
        return True
    temp_fd, temp_output = tempfile.mkstemp(suffix=".wav", dir=get_temp_dir(load_transcript_settings()))
    os.close(temp_fd)
    try:
        if speed > 2.0:
            filter_str = f"atempo=2.0,atempo={speed / 2.0:.3f}"
        elif speed < 0.5:
            filter_str = f"atempo=0.5,atempo={speed / 0.5:.3f}"
        else:
            filter_str = f"atempo={speed:.3f}"
        subprocess.run(
            [ffmpeg_path, "-y", "-i", input_path, "-filter:a", filter_str, "-vn", temp_output],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=True,
        )
        if os.path.exists(temp_output) and os.path.getsize(temp_output) > 44:
            shutil.move(temp_output, input_path)
            return True
    except Exception as exc:
        logger.warning("[VieNeu] ffmpeg atempo failed (%s), keeping original audio.", exc)
    finally:
        if os.path.exists(temp_output):
            try:
                os.unlink(temp_output)
            except OSError:
                pass
    return False


def generate_tts_batch_sync(
    items: List[Dict[str, Any]],
    op_id: Optional[str] = None,
    language: Optional[str] = "vi",
) -> Dict[str, Any]:
    """Synthesize a batch of TTS items synchronously using VieNeu-TTS."""
    settings = load_transcript_settings()
    local_tts = settings.get("localTts", {})
    vieneu_cfg = local_tts.get("vieneu", {}) if isinstance(local_tts, dict) else {}
    max_batch_size = int(vieneu_cfg.get("maxBatchSize", 8) or 8)
    temperature = float(vieneu_cfg.get("temperature", 0.5) if vieneu_cfg.get("temperature") is not None else 0.5)
    default_voice = normalize_voice_id(
        settings.get("defaultTtsVoice") or settings.get("ttsVoice") or "vieneu:Ngọc Huyền",
        "Ngọc Huyền",
    )
    ffmpeg_path = settings.get("ffmpegPath") or "ffmpeg"

    engine = None
    use_worker = is_venv_installed()
    worker_cfg = {
        "max_batch_size": max_batch_size,
        "threads": int(vieneu_cfg.get("threads", 0) or 0),
        "gpu_slot": str(vieneu_cfg.get("gpuSlot", "on")).lower(),
    }
    if not use_worker:
        engine = get_vieneu_engine()
    results: List[Optional[Dict[str, Any]]] = [None] * len(items)
    failed_count = 0
    cancelled = False
    cancelled_count = 0

    groups: Dict[str, List[Tuple[int, Dict[str, Any]]]] = {}
    for idx, item in enumerate(items):
        raw_voice = item.get("voiceId") or item.get("voice") or default_voice
        voice = normalize_voice_id(raw_voice, default_voice)
        groups.setdefault(voice, []).append((idx, item))

    try:
        for voice, grouped_items in groups.items():
            if cancelled:
                break
            for i in range(0, len(grouped_items), max_batch_size):
                if op_id and is_tts_cancelled(op_id):
                    cancelled = True
                    break
                chunk = grouped_items[i : i + max_batch_size]
                chunk_indices = [c[0] for c in chunk]
                chunk_items = [c[1] for c in chunk]
                texts = [str(it.get("text") or "").strip() or "." for it in chunk_items]

                batch_error = None
                worker_results: Optional[List[Dict[str, Any]]] = None
                audios = []
                if use_worker:
                    dest_paths = [
                        os.path.normpath(
                            it.get("destPath")
                            or it.get("outputPath")
                            or os.path.join(get_temp_dir(settings), f"tts_{str(it.get('id') or f'item_{orig_idx}')}.wav")
                        )
                        for orig_idx, it in chunk
                    ]
                    try:
                        t0 = time.time()
                        resp = send_worker_command({
                            "cmd": "infer_batch",
                            "cfg": worker_cfg,
                            "texts": texts,
                            "voice": voice,
                            "dest_paths": dest_paths,
                            "batch_size": max_batch_size,
                            "temperature": temperature,
                        })
                        if resp.get("ok"):
                            worker_results = list(resp.get("results") or [])
                            logger.info("[VieNeu Worker] Batch %d items (voice='%s') done in %.2fs", len(texts), voice, time.time() - t0)
                        else:
                            batch_error = resp.get("error") or "Worker error"
                            logger.warning("[VieNeu Worker] Batch failed: %s", batch_error)
                    except Exception as exc:
                        batch_error = str(exc)
                        logger.error("[VieNeu Worker] IPC failed: %s", exc)
                else:
                    try:
                        t0 = time.time()
                        audios = engine.infer_batch(texts, voice=voice, batch_size=max_batch_size, temperature=temperature)
                        logger.info("[VieNeu] Batch %d items (voice='%s') done in %.2fs", len(texts), voice, time.time() - t0)
                    except Exception as exc:
                        batch_error = str(exc)
                        logger.warning("[VieNeu] infer_batch failed (%s), falling back to single infer.", exc)
                        audios = []
                        for t in texts:
                            try:
                                audios.append(engine.infer(t, voice=voice, temperature=temperature))
                            except Exception as e_ind:
                                logger.error("[VieNeu] single infer failed: %s", e_ind)
                                audios.append(None)

                for idx_in_chunk, (orig_idx, it) in enumerate(zip(chunk_indices, chunk_items)):
                    item_id = str(it.get("id") or f"item_{orig_idx}")
                    dest_path = it.get("destPath") or it.get("outputPath") or os.path.join(get_temp_dir(settings), f"tts_{item_id}.wav")
                    norm_path = os.path.normpath(dest_path)
                    os.makedirs(os.path.dirname(os.path.abspath(norm_path)), exist_ok=True)

                    if use_worker:
                        wres = worker_results[idx_in_chunk] if (worker_results and idx_in_chunk < len(worker_results)) else None
                        if not wres or not wres.get("ok"):
                            failed_count += 1
                            results[orig_idx] = {
                                "success": False, "outputPath": norm_path, "engine": "vieneu",
                                "durationSeconds": 0.0, "durationFit": False, "validAudio": False,
                                "id": item_id, "sizeBytes": 0, "error": (wres.get("error") if wres else None) or batch_error or "Generation failed",
                            }
                            continue
                        try:
                            item_speed = float(it.get("speed") or 1.0)
                            if abs(item_speed - 1.0) >= 0.02:
                                _adjust_audio_speed(norm_path, item_speed, ffmpeg_path)
                            size_bytes = os.path.getsize(norm_path) if os.path.exists(norm_path) else 0
                            duration_sec = float(wres.get("duration") or 0.0)
                            if abs(item_speed - 1.0) >= 0.02 and item_speed > 0:
                                duration_sec /= item_speed
                            target_dur = it.get("targetDuration")
                            duration_fit = bool(target_dur is not None and float(target_dur) > 0 and duration_sec <= float(target_dur) * 1.05)
                            results[orig_idx] = {
                                "success": True, "outputPath": norm_path, "engine": "vieneu",
                                "durationSeconds": duration_sec, "durationFit": duration_fit,
                                "validAudio": bool(os.path.exists(norm_path) and size_bytes > 44),
                                "id": item_id, "sizeBytes": size_bytes,
                            }
                        except Exception as save_err:
                            failed_count += 1
                            results[orig_idx] = {
                                "success": False, "outputPath": norm_path, "engine": "vieneu",
                                "durationSeconds": 0.0, "durationFit": False, "validAudio": False,
                                "id": item_id, "sizeBytes": 0, "error": str(save_err),
                            }
                        continue

                    audio_arr = audios[idx_in_chunk] if idx_in_chunk < len(audios) else None

                    if audio_arr is None or len(audio_arr) == 0:
                        failed_count += 1
                        results[orig_idx] = {
                            "success": False, "outputPath": norm_path, "engine": "vieneu",
                            "durationSeconds": 0.0, "durationFit": False, "validAudio": False,
                            "id": item_id, "sizeBytes": 0, "error": batch_error or "Generation failed",
                        }
                        continue

                    try:
                        engine.save(audio_arr, norm_path)
                        item_speed = float(it.get("speed") or 1.0)
                        if abs(item_speed - 1.0) >= 0.02:
                            _adjust_audio_speed(norm_path, item_speed, ffmpeg_path)
                        size_bytes = os.path.getsize(norm_path) if os.path.exists(norm_path) else 0
                        duration_sec = float(len(audio_arr) / SAMPLE_RATE)
                        if abs(item_speed - 1.0) >= 0.02 and item_speed > 0:
                            duration_sec /= item_speed
                        target_dur = it.get("targetDuration")
                        duration_fit = bool(target_dur is not None and float(target_dur) > 0 and duration_sec <= float(target_dur) * 1.05)
                        results[orig_idx] = {
                            "success": True, "outputPath": norm_path, "engine": "vieneu",
                            "durationSeconds": duration_sec, "durationFit": duration_fit,
                            "validAudio": bool(os.path.exists(norm_path) and size_bytes > 44),
                            "id": item_id, "sizeBytes": size_bytes,
                        }
                    except Exception as save_err:
                        failed_count += 1
                        results[orig_idx] = {
                            "success": False, "outputPath": norm_path, "engine": "vieneu",
                            "durationSeconds": 0.0, "durationFit": False, "validAudio": False,
                            "id": item_id, "sizeBytes": 0, "error": str(save_err),
                        }

                chunk_res = [results[idx] for idx in chunk_indices if results[idx] is not None]
                done_so_far = sum(1 for r in results if r is not None)
                total_items = len(items)
                pct_val = round(done_so_far / total_items * 100, 1) if total_items > 0 else 100.0
                if op_id:
                    ws_manager.broadcast_op_progress_sync(
                        op="tts-batch",
                        op_id=op_id,
                        ids=[str(r.get("id")) for r in chunk_res if r],
                        results=chunk_res,
                        done=done_so_far,
                        total=total_items,
                        pct=pct_val,
                    )
                    ws_manager.broadcast_log_sync(
                        op_id, f"[TTS] Đã tạo giọng nói {done_so_far}/{total_items} câu ({pct_val:.0f}%)"
                    )
    finally:
        if op_id:
            cleanup_tts_op(op_id)

    final_results: List[Dict[str, Any]] = []
    for idx, r in enumerate(results):
        if r is not None:
            final_results.append(r)
        else:
            cancelled_count += 1
            it = items[idx]
            final_results.append({
                "success": False,
                "outputPath": it.get("destPath") or it.get("outputPath") or "",
                "engine": "vieneu", "durationSeconds": 0.0, "durationFit": False,
                "validAudio": False, "id": str(it.get("id") or f"item_{idx}"),
                "sizeBytes": 0, "error": "Cancelled",
            })

    return {
        "success": (failed_count == 0),
        "results": final_results,
        "failed": failed_count,
        "cancelled": cancelled,
        "cancelledCount": cancelled_count,
    }
