"""Groq Cloud STT client (converted from module `La`)."""

from __future__ import annotations

import os
import time
from typing import Any

import requests

_ENDPOINT = "https://api.groq.com/openai/v1/audio/transcriptions"
_MAX_RETRIES = 3
_TIMEOUT_SEC = 120


class GroqSTT:
    def __init__(self, api_key: str | None) -> None:
        self.api_key = api_key

    def transcribe(
        self,
        file_path: str,
        language: str | None = None,
    ) -> list[dict[str, Any]]:
        if not self.api_key:
            raise ValueError("No Groq API key configured")

        last_err: Exception | None = None
        for attempt in range(_MAX_RETRIES):
            try:
                data: dict[str, str] = {
                    "model": "whisper-large-v3-turbo",
                    "response_format": "verbose_json",
                }
                if language and language != "auto":
                    data["language"] = language
                with open(file_path, "rb") as f:
                    files = {"file": (os.path.basename(file_path), f)}
                    resp = requests.post(
                        _ENDPOINT,
                        data=data,
                        files=files,
                        headers={"Authorization": f"Bearer {self.api_key}"},
                        timeout=_TIMEOUT_SEC,
                    )
                resp.raise_for_status()
                segments = resp.json().get("segments") or []
                return [
                    {
                        "startTime": s["start"],
                        "endTime": s["end"],
                        "text": (s.get("text") or "").strip(),
                    }
                    for s in segments
                ]
            except Exception as err:
                last_err = err
                if attempt < _MAX_RETRIES - 1:
                    time.sleep(attempt + 1)
        assert last_err is not None
        raise last_err
