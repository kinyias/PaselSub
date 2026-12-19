"""FPT.AI TTS client (converted from module `bo`)."""

from __future__ import annotations

import time
from typing import Any

import requests

_ENDPOINT = "https://api.fpt.ai/hmi/tts/v5"
_POLL_INTERVAL_SEC = 2.0
_MAX_WAIT_SEC = 90.0
_TIMEOUT_SEC = 60


class FptTTS:
    def __init__(self, api_key: str | None) -> None:
        self.api_key = api_key

    def map_speed(self, speed: float) -> str:
        if speed <= 0.4:
            return "-3"
        if speed <= 0.6:
            return "-2"
        if speed <= 0.8:
            return "-1"
        if speed <= 1.2:
            return "0"
        if speed <= 1.5:
            return "1"
        if speed <= 1.8:
            return "2"
        return "3"

    def synthesize(
        self,
        text: str,
        voice_id: str,
        speed: float,
        out_path: str,
        http: Any = None,
    ) -> None:
        if not self.api_key:
            raise ValueError("No FPT API key configured")
        client = http or requests
        resp = client.post(
            _ENDPOINT,
            data=text.encode("utf-8"),
            headers={
                "api-key": self.api_key,
                "voice": voice_id,
                "speed": self.map_speed(speed),
                "format": "mp3",
                "Content-Type": "text/plain",
            },
            timeout=_TIMEOUT_SEC,
        )
        async_url = (resp.json() or {}).get("async")
        if not async_url:
            raise RuntimeError("FPT TTS: no async URL returned")
        start = time.monotonic()
        while time.monotonic() - start < _MAX_WAIT_SEC:
            audio = client.get(async_url, timeout=_TIMEOUT_SEC)
            if audio.status_code == 200 and len(audio.content) > 500:
                with open(out_path, "wb") as f:
                    f.write(audio.content)
                return
            time.sleep(_POLL_INTERVAL_SEC)
        raise TimeoutError("FPT TTS timeout")
