"""Offline speaker diarization wrapper using sherpa-onnx (Pyannote 3.0 + 3D-Speaker)."""

from __future__ import annotations

import os
import threading
from typing import Any

import numpy as np

_CACHE_LOCK = threading.Lock()
_CACHED_KEY: tuple[Any, ...] | None = None
_CACHED_DIARIZER: Any = None


def _default_num_threads() -> int:
    return max(1, min(4, os.cpu_count() or 2))


def unload_diarizer() -> None:
    """Release cached sherpa-onnx diarizer instance to free RAM."""
    global _CACHED_KEY, _CACHED_DIARIZER
    with _CACHE_LOCK:
        _CACHED_KEY = None
        _CACHED_DIARIZER = None


def _get_diarizer(
    segmentation_model: str,
    embedding_model: str,
    num_clusters: int = -1,
    threshold: float = 0.5,
    min_duration_on: float = 0.3,
    min_duration_off: float = 0.5,
    num_threads: int | None = None,
) -> Any:
    import sherpa_onnx  # imported lazily so backend starts even before install

    threads = int(num_threads or _default_num_threads())
    nc = int(num_clusters) if num_clusters is not None and int(num_clusters) > 0 else -1
    thr = round(float(threshold if threshold is not None else 0.5), 3)
    min_on = round(float(min_duration_on if min_duration_on is not None else 0.3), 3)
    min_off = round(float(min_duration_off if min_duration_off is not None else 0.5), 3)

    key = (segmentation_model, embedding_model, nc, thr, min_on, min_off, threads)
    with _CACHE_LOCK:
        global _CACHED_KEY, _CACHED_DIARIZER
        if _CACHED_DIARIZER is not None and _CACHED_KEY == key:
            return _CACHED_DIARIZER

        config = sherpa_onnx.OfflineSpeakerDiarizationConfig(
            segmentation=sherpa_onnx.OfflineSpeakerSegmentationModelConfig(
                pyannote=sherpa_onnx.OfflineSpeakerSegmentationPyannoteModelConfig(
                    model=segmentation_model,
                ),
                num_threads=threads,
            ),
            embedding=sherpa_onnx.SpeakerEmbeddingExtractorConfig(
                model=embedding_model,
                num_threads=threads,
            ),
            clustering=sherpa_onnx.FastClusteringConfig(
                num_clusters=nc,
                threshold=thr,
            ),
            min_duration_on=min_on,
            min_duration_off=min_off,
        )
        if not config.validate():
            raise RuntimeError("Cấu hình sherpa-onnx OfflineSpeakerDiarization không hợp lệ.")

        _CACHED_DIARIZER = sherpa_onnx.OfflineSpeakerDiarization(config)
        _CACHED_KEY = key
        return _CACHED_DIARIZER


def run_diarization(
    audio_16k: np.ndarray,
    segmentation_model: str,
    embedding_model: str,
    num_clusters: int = -1,
    threshold: float = 0.5,
    min_duration_on: float = 0.3,
    min_duration_off: float = 0.5,
    num_threads: int | None = None,
) -> list[dict[str, Any]]:
    """Run offline speaker diarization on 16kHz mono float32 waveform.

    Returns chronologically sorted spans: `[{"start": float, "end": float, "cluster": int}, ...]`.
    """
    if audio_16k is None or audio_16k.size == 0:
        return []
    samples = np.ascontiguousarray(audio_16k, dtype=np.float32)

    diarizer = _get_diarizer(
        segmentation_model=segmentation_model,
        embedding_model=embedding_model,
        num_clusters=num_clusters,
        threshold=threshold,
        min_duration_on=min_duration_on,
        min_duration_off=min_duration_off,
        num_threads=num_threads,
    )
    result = diarizer.process(samples)
    sorted_segs = result.sort_by_start_time()
    spans: list[dict[str, Any]] = []
    for seg in sorted_segs:
        start = float(seg.start)
        end = float(seg.end)
        if end <= start:
            continue
        spans.append(
            {
                "start": round(start, 3),
                "end": round(end, 3),
                "cluster": int(seg.speaker),
            }
        )
    return spans
