"""Zalo AI TTS client (converted from module `To`)."""

from __future__ import annotations

from typing import Any

import requests

_TIMEOUT_SEC = 60


class ZaloTTS:
    MAX_INPUT_CHARS = 2000

    def __init__(self, api_key: str | None) -> None:
        self.api_key = api_key

    def clamp_speed(self, speed: float) -> float:
        return min(1.2, max(0.8, speed))

    def assert_length_ok(self, text: str | None) -> str:
        s = str(text or "")
        if len(s) > self.MAX_INPUT_CHARS:
            raise ValueError(
                f"Zalo AI chỉ đọc tối đa {self.MAX_INPUT_CHARS} ký tự mỗi lần (đoạn này {len(s)}). "
                "Hãy tách đoạn ngắn hơn hoặc chọn engine khác — trước đây phần vượt quá bị cắt âm thầm."
            )
        return s

    def synthesize(
        self,
        text: str,
        voice_id: str,
        speed: float,
        out_path: str,
        http: Any = None,
    ) -> None:
        if not self.api_key:
            raise ValueError("No Zalo API key")
        client = http or requests
        resp = client.post(
            "https://api.zalo.ai/v1/tts/synthesize",
            data={
                "input": self.assert_length_ok(text),
                "speaker_id": str(voice_id),
                "speed": str(self.clamp_speed(speed)),
                "encode_type": "1",
                "quality": "0",
            },
            headers={
                "apikey": self.api_key,
                "Content-Type": "application/x-www-form-urlencoded",
            },
            timeout=_TIMEOUT_SEC,
        )
        audio_url = ((resp.json() or {}).get("data") or {}).get("url")
        if not audio_url:
            raise RuntimeError("Zalo TTS: no audio URL")
        audio = client.get(audio_url, timeout=_TIMEOUT_SEC)
        with open(out_path, "wb") as f:
            f.write(audio.content)
