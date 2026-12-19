"""SiliconFlow TTS client (converted from module `Ao`)."""

from __future__ import annotations

from typing import Any

import requests

_MODELS = {
    "fish": "fishaudio/fish-speech-1.5",
    "cosy": "FunAudioLLM/CosyVoice2-0.5B",
}
_TIMEOUT_SEC = 60


class SiliconFlowTTS:
    def __init__(self, api_key: str | None) -> None:
        self.api_key = api_key

    def resolve_voice(self, voice_id: str) -> tuple[str, str]:
        idx = voice_id.find(":")
        prefix = voice_id[:idx] if idx >= 0 else "fish"
        name = voice_id[idx + 1 :] if idx >= 0 else voice_id
        model = _MODELS.get(prefix, _MODELS["fish"])
        return model, f"{model}:{name}"

    def synthesize(
        self,
        text: str,
        voice_id: str,
        speed: float,
        out_path: str,
        http: Any = None,
    ) -> None:
        if not self.api_key:
            raise ValueError("No SiliconFlow API key")
        client = http or requests
        model, full_voice = self.resolve_voice(voice_id)
        resp = client.post(
            "https://api.siliconflow.com/v1/audio/speech",
            json={
                "model": model,
                "input": text,
                "voice": full_voice,
                "response_format": "mp3",
                "stream": False,
                "speed": speed,
            },
            headers={"Authorization": f"Bearer {self.api_key}", "Content-Type": "application/json"},
            timeout=_TIMEOUT_SEC,
        )
        if hasattr(resp, "raise_for_status"):
            resp.raise_for_status()
        with open(out_path, "wb") as f:
            f.write(resp.content)
