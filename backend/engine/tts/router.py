"""TTS router & audio integrity validator (converted from module `Qo`)."""

from __future__ import annotations

import email.utils
import math
import os
import random
import re
import struct
import sys
import time
from typing import Any, Callable

from .audio_trim import apply_atempo, trim_edge_silence
from .capcut import CapcutTTS
from .capcut_intl import CapCutIntlTTS
from .edge import EdgeTTS
from .elevenlabs import ElevenLabsTTS
from .fpt import FptTTS
from .minimax import MiniMaxTTS
from .siliconflow import SiliconFlowTTS
from .vbee import VbeeTTS
from .voice_registry import get_all_voices, get_default_voice
from .zalo import ZaloTTS

_NET_ERROR_CODES = frozenset(
    {"ENOTFOUND", "EAI_AGAIN", "ECONNRESET", "ECONNREFUSED", "ECONNABORTED", "ETIMEDOUT", "ENETUNREACH", "EPIPE"}
)
_NON_RETRYABLE_RE = re.compile(
    r"invalid\s*text|text\s*is\s*required|unknown\s*tts|unknown\s*voice|\bnot\s+found\b|"
    r"unauthor|forbidden|permission|api\s*key|vip\s*required|payment|required\s*tier|\b40[01234]\b",
    re.I,
)


def has_speakable_text(text: Any) -> bool:
    if not text or not isinstance(text, str):
        return False
    cleaned = re.sub(r"[\(\[\{].*?[\)\]\}]", "", text).strip()
    cleaned = "".join(ch for ch in cleaned if ch.isalnum())
    return len(cleaned) > 0


def write_silent_wav(out_path: str) -> None:
    data_size = 12000 * 1 * 2
    total_size = 44 + data_size
    header = struct.pack(
        "<4sI4s4sIHHIIHH4sI",
        b"RIFF",
        total_size - 8,
        b"WAVE",
        b"fmt ",
        16,
        1,
        1,
        24000,
        48000,
        2,
        16,
        b"data",
        data_size,
    )
    parent = os.path.dirname(out_path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    with open(out_path, "wb") as f:
        f.write(header)
        f.write(b"\x00" * data_size)


def _check_header(buf: bytes) -> str | None:
    if (
        (len(buf) >= 12 and buf[0:4] == b"RIFF" and buf[8:12] == b"WAVE")
        or buf[0:3] == b"ID3"
        or (len(buf) >= 2 and buf[0] == 0xFF and (buf[1] & 0xE0) == 0xE0)
        or buf[0:4] == b"OggS"
        or buf[0:4] == b"fLaC"
        or (len(buf) >= 12 and buf[4:8] == b"ftyp")
    ):
        return None
    return "Unsupported or invalid audio header"


def validate_audio_file(audio_path: str | None, min_bytes: int = 128) -> dict[str, Any]:
    info: dict[str, Any] = {
        "path": audio_path,
        "exists": False,
        "validAudio": False,
        "sizeBytes": 0,
        "reason": None,
    }
    if not audio_path:
        info["reason"] = "Missing audio path"
        return info
    try:
        if not os.path.exists(audio_path):
            info["reason"] = "Audio file does not exist"
            return info
        info["exists"] = True
        if not os.path.isfile(audio_path):
            info["reason"] = "Audio path is not a file"
            return info
        size = os.path.getsize(audio_path)
        info["sizeBytes"] = size
        if size < min_bytes:
            info["reason"] = f"Audio file is too small ({size} bytes)"
            return info
        with open(audio_path, "rb") as f:
            head = f.read(16)
        err = _check_header(head)
        if err:
            info["reason"] = err
            return info
        info["validAudio"] = True
        return info
    except Exception as exc:
        info["reason"] = str(exc)
        return info


def assert_valid_audio_file(audio_path: str | None, min_bytes: int = 128) -> dict[str, Any]:
    info = validate_audio_file(audio_path, min_bytes)
    if not info["validAudio"]:
        raise RuntimeError(info["reason"] or "Invalid audio file")
    return info


def _safe_unlink(path: str | None) -> None:
    if path and os.path.exists(path):
        try:
            os.unlink(path)
        except OSError:
            pass


def is_retryable_tts_error(err: Exception | str | None) -> bool:
    code = getattr(err, "code", None) or getattr(getattr(err, "__cause__", None), "code", None)
    if code and str(code) in _NET_ERROR_CODES:
        return True
    msg = str(err or "").lower()
    return not bool(_NON_RETRYABLE_RE.search(msg))


def retry_after_ms(err: Any) -> int:
    resp = getattr(err, "response", None)
    headers = getattr(resp, "headers", None) if resp is not None else {}
    headers = headers or {}
    val = getattr(err, "retry_after", None)
    if val is None:
        val = headers.get("retry-after") or headers.get("Retry-After")
    if val is None:
        return 0
    try:
        secs = float(val)
        if math.isfinite(secs) and secs >= 0:
            return int(min(secs * 1000, 30_000))
    except (TypeError, ValueError):
        pass
    try:
        dt = email.utils.parsedate_to_datetime(str(val))
        return int(min(max(0.0, (dt.timestamp() - time.time()) * 1000), 30_000))
    except Exception:
        return 0


def retry_delay_ms(err: Any, attempt: int, rng: Callable[[], float] = random.random) -> int:
    base = (2 ** (attempt - 1)) * 500
    ceiling = max(base, retry_after_ms(err))
    return math.floor(ceiling / 2 + rng() * (ceiling / 2) + 0.5)


class TtsRouter:
    def __init__(self, settings: dict[str, Any] | None = None) -> None:
        self.settings = settings or {}

    def _get_engine(self, engine_name: str | None = None) -> Any:
        s = self.settings
        eng = engine_name or s.get("ttsEngine") or "capcut"
        if eng == "capcut":
            return CapcutTTS()
        if eng == "capcut_intl":
            return CapCutIntlTTS(s.get("capcutTdid") or "")
        if eng == "edge":
            return EdgeTTS()
        if eng == "fpt":
            return FptTTS(s.get("fptApiKey") or "")
        if eng == "vbee":
            return VbeeTTS(s.get("vbeeApiKey") or "")
        if eng == "zalo":
            return ZaloTTS(s.get("zaloApiKey") or "")
        if eng == "elevenlabs":
            return ElevenLabsTTS(s.get("elevenLabsApiKey") or "")
        if eng == "minimax":
            return MiniMaxTTS(s.get("minimaxApiKey") or "")
        if eng == "siliconflow":
            return SiliconFlowTTS(s.get("siliconflowApiKey") or "")
        raise ValueError(f"Unknown TTS engine: {eng}")

    def synthesize(self, text: str, out_path: str, opts: dict[str, Any] | None = None) -> str:
        options = opts or {}
        if not has_speakable_text(text):
            print(f'[TTS Skip] Text "{(text or "")[:30]}" has no speakable words. Writing silent audio.', file=sys.stderr)
            write_silent_wav(out_path)
            assert_valid_audio_file(out_path)
            return out_path

        voice_id = options.get("voiceId") or self.settings.get("ttsVoice") or get_default_voice()["voiceId"]
        speed = float(options.get("speed") or self.settings.get("defaultTtsSpeed") or 1)
        voice = next((v for v in get_all_voices() if v["voiceId"] == voice_id), None)
        if not voice:
            raise ValueError(f"Unknown TTS voice: {voice_id}")
        engine_name = voice["engine"]
        engine = self._get_engine(engine_name)
        ffmpeg_bin = self.settings.get("ffmpegPath") or "ffmpeg"

        max_attempts = 3
        last_err: Exception | None = None
        for attempt in range(1, max_attempts + 1):
            try:
                _safe_unlink(out_path)
                engine.synthesize(text, voice_id, speed, out_path)
                assert_valid_audio_file(out_path)
                trim_edge_silence(out_path, ffmpeg_bin)
                if engine_name in ("capcut", "capcut_intl") and abs(speed - 1) > 0.01:
                    apply_atempo(out_path, speed, ffmpeg_bin)
                assert_valid_audio_file(out_path)
                return out_path
            except Exception as err:
                last_err = err
                print(
                    f'[TTS Retry] Attempt {attempt}/{max_attempts} failed for text "{(text or "")[:30]}...": {err}',
                    file=sys.stderr,
                )
                if not is_retryable_tts_error(err):
                    raise
                if attempt < max_attempts:
                    time.sleep(retry_delay_ms(err, attempt) / 1000.0)
        assert last_err is not None
        raise last_err
