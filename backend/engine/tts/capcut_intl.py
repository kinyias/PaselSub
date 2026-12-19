"""CapCut International TTS engine (editor-api-sg.capcutapi.com)."""

from __future__ import annotations

from ..capcut_intl_client import CapCutIntlClient
from .voice_registry import get_capcut_intl_voice_meta


class CapCutIntlTTS:
    """TTS engine calling CapCut International `sami_text_to_speech` task API."""

    def __init__(self, tdid: str | None = None) -> None:
        self.tdid = tdid or ""

    def synthesize(self, text: str, voice_id: str, speed: float, out_path: str) -> str:
        meta = get_capcut_intl_voice_meta(voice_id)
        if not meta:
            raise ValueError(f"Unknown CapCut International voice: {voice_id}")
        voice_type = meta["voiceType"]
        resource_id = meta["resourceId"]
        client = CapCutIntlClient(tdid=self.tdid or None)
        return client.synthesize_tts(
            text=text,
            voice_type=voice_type,
            resource_id=resource_id,
            out_path=out_path,
        )
