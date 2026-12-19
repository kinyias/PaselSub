"""Vbee AIVoice TTS client (converted from module `yo`)."""

from __future__ import annotations

import time
from typing import Any

import requests

_TIMEOUT_SEC = 60


class VbeeTTS:
    def __init__(self, api_key: str | None) -> None:
        self.api_key = api_key

    def parse_key(self) -> tuple[str, str]:
        parts = (self.api_key or "").split("|")
        if len(parts) < 2:
            raise ValueError("Invalid Vbee API key format (expected APP_ID|TOKEN)")
        return parts[0], "|".join(parts[1:])

    def synthesize(
        self,
        text: str,
        voice_id: str,
        speed: float,
        out_path: str,
        http: Any = None,
    ) -> None:
        app_id, token = self.parse_key()
        client = http or requests
        headers = {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {token}",
        }
        resp = client.post(
            "https://vbee.vn/api/v1/tts",
            json={
                "app_id": app_id,
                "input_text": text,
                "voice_code": voice_id,
                "audio_type": "mp3",
                "speed_rate": str(speed),
                "bitrate": 128,
                "response_type": "indirect",
                "callback_url": "https://vbee.vn/callback",
            },
            headers=headers,
            timeout=_TIMEOUT_SEC,
        )
        req_id = (resp.json() or {}).get("request_id")
        if not req_id:
            raise RuntimeError("Vbee TTS: no request_id")
        start = time.monotonic()
        while time.monotonic() - start < 90.0:
            poll = client.get(
                f"https://vbee.vn/api/v1/tts/{req_id}",
                headers={"Authorization": f"Bearer {token}"},
                timeout=_TIMEOUT_SEC,
            )
            data = poll.json() or {}
            audio_url = data.get("audio_link") or data.get("audio_url")
            if audio_url:
                audio = client.get(audio_url, timeout=_TIMEOUT_SEC)
                with open(out_path, "wb") as f:
                    f.write(audio.content)
                return
            if data.get("status") in ("FAILED", "ERROR"):
                raise RuntimeError("Vbee TTS failed")
            time.sleep(2.0)
        raise TimeoutError("Vbee TTS timeout")
