"""High-level action handlers matching the `node_helper.js` stdin/stdout CLI actions."""

from .diarize import diarize_video
from .export import export_video
from .timing import compute_timing_plan, verify_dubbing_fit_action
from .transcribe import transcribe_video
from .translate import condense_lines, fetch_translate_models, translate_segments
from .tts import generate_tts

__all__ = [
    "compute_timing_plan",
    "condense_lines",
    "diarize_video",
    "export_video",
    "fetch_translate_models",
    "generate_tts",
    "transcribe_video",
    "translate_segments",
    "verify_dubbing_fit_action",
]
