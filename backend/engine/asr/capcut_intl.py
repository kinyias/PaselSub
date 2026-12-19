"""CapCut International ASR wrapper (editor-api-sg.capcutapi.com)."""

from __future__ import annotations

from typing import Any, Callable, Optional

from ..capcut_intl_client import CapCutIntlClient


class CapCutIntlASR:
    """Speech-to-Text engine using CapCut International common-task v3 API."""

    def __init__(self, tdid: Optional[str] = None, timeout: float = 180.0) -> None:
        self.client = CapCutIntlClient(tdid=tdid, timeout=timeout)

    def transcribe(
        self,
        audio_path: str,
        source_lang: Optional[str] = "auto",
        on_status: Optional[Callable[[str], None]] = None,
    ) -> list[dict[str, Any]]:
        return self.client.transcribe(audio_path, source_lang=source_lang, on_status=on_status)
