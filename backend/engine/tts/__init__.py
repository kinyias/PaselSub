"""TTS engines, voice registry & audio utilities."""

from .audio_trim import TTS_TRIM_VER, apply_atempo, detect_edges, trim_edge_silence
from .capcut import CapcutTTS
from .edge import EdgeTTS, edge_command
from .elevenlabs import ElevenLabsTTS, decorate_error
from .fpt import FptTTS
from .minimax import MiniMaxTTS
from .router import (
    TtsRouter,
    assert_valid_audio_file,
    has_speakable_text,
    is_retryable_tts_error,
    retry_after_ms,
    retry_delay_ms,
    validate_audio_file,
    write_silent_wav,
)
from .siliconflow import SiliconFlowTTS
from .vbee import VbeeTTS
from .voice_registry import (
    EDGE_VOICES,
    ELEVENLABS_PREVIEWS,
    ELEVENLABS_STANDARD_VOICES,
    ELEVENLABS_VI_VOICES,
    ICL_RESOURCE_IDS,
    VN_HASH_SPEAKERS,
    get_all_voices,
    get_default_voice,
    get_voices_by_engine,
    get_voices_by_region,
)
from .zalo import ZaloTTS

__all__ = [
    "EDGE_VOICES",
    "ELEVENLABS_PREVIEWS",
    "ELEVENLABS_STANDARD_VOICES",
    "ELEVENLABS_VI_VOICES",
    "ICL_RESOURCE_IDS",
    "TTS_TRIM_VER",
    "VN_HASH_SPEAKERS",
    "CapcutTTS",
    "EdgeTTS",
    "ElevenLabsTTS",
    "FptTTS",
    "MiniMaxTTS",
    "SiliconFlowTTS",
    "TtsRouter",
    "VbeeTTS",
    "ZaloTTS",
    "apply_atempo",
    "assert_valid_audio_file",
    "decorate_error",
    "detect_edges",
    "edge_command",
    "get_all_voices",
    "get_default_voice",
    "get_voices_by_engine",
    "get_voices_by_region",
    "has_speakable_text",
    "is_retryable_tts_error",
    "retry_after_ms",
    "retry_delay_ms",
    "trim_edge_silence",
    "validate_audio_file",
    "write_silent_wav",
]
