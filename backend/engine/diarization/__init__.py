"""Speaker diarization (sherpa-onnx) and ECAPA-TDNN v2 gender classification engine."""

from .aligner import SPEAKER_PALETTE, align_segments_with_spans, pick_sample_window
from .diarizer import run_diarization, unload_diarizer
from .gender_classifier import (
    DEFAULT_GENDER_THRESHOLD,
    FALLBACK_GENDER_THRESHOLD,
    aggregate_cluster_gender_from_segments,
    aggregate_gender_votes,
    classify_all_segments_gender,
    classify_segment_gender,
    classify_speaker_clusters,
    classify_unassigned_segments,
    unload_gender_model,
)

__all__ = [
    "DEFAULT_GENDER_THRESHOLD",
    "FALLBACK_GENDER_THRESHOLD",
    "SPEAKER_PALETTE",
    "aggregate_cluster_gender_from_segments",
    "aggregate_gender_votes",
    "align_segments_with_spans",
    "classify_all_segments_gender",
    "classify_segment_gender",
    "classify_speaker_clusters",
    "classify_unassigned_segments",
    "pick_sample_window",
    "run_diarization",
    "unload_diarizer",
    "unload_gender_model",
]
