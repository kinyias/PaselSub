"""MiniMax TTS client (converted from module `xo`)."""

from __future__ import annotations

from typing import Any

import requests

_TIMEOUT_SEC = 60


class MiniMaxTTS:
    def __init__(self, api_key: str | None) -> None:
        self.api_key = api_key

    def build_payload(self, text: str, voice_id: str, speed: float) -> dict[str, Any]:
        return {
            "model": "speech-2.8-hd",
            "text": text,
            "stream": False,
            "voice_setting": {
                "voice_id": voice_id,
                "speed": speed,
                "vol": 1,
                "pitch": 0,
            },
            "audio_setting": {
                "sample_rate": 32000,
                "bitrate": 128000,
                "format": "mp3",
                "channel": 1,
            },
            "output_format": "hex",
            "language_boost": "Vietnamese",
        }

    def decode_hex_audio(self, hex_str: str) -> bytes:
        return bytes.fromhex(hex_str)

    def synthesize(
        self,
        text: str,
        voice_id: str,
        speed: float,
        out_path: str,
        http: Any = None,
    ) -> None:
        if not self.api_key:
            raise ValueError("No MiniMax API key")
        client = http or requests
        resp = client.post(
            "https://api.minimaxi.com/v1/t2a_v2",
            json=self.build_payload(text, voice_id, speed),
            headers={"Authorization": f"Bearer {self.api_key}", "Content-Type": "application/json"},
            timeout=_TIMEOUT_SEC,
        )
        data = resp.json() or {}
        base_resp = data.get("base_resp")
        if base_resp and base_resp.get("status_code") != 0:
            raise RuntimeError(f"MiniMax TTS: {base_resp.get('status_msg') or ('status ' + str(base_resp.get('status_code')))}")
        hex_audio = (data.get("data") or {}).get("audio")
        if not hex_audio:
            raise RuntimeError("MiniMax TTS: no audio hex in response")
        with open(out_path, "wb") as f:
            f.write(self.decode_hex_audio(hex_audio))
