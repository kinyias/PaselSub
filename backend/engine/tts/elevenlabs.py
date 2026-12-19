"""ElevenLabs TTS client (converted from module `vo`)."""

from __future__ import annotations

import json
from typing import Any

import requests

_BASE_URL = "https://api.elevenlabs.io/v1/text-to-speech"
_TIMEOUT_SEC = 60


def decorate_error(err: Exception) -> Exception:
    resp = getattr(err, "response", None)
    if resp is None:
        return err
    detail = None
    try:
        raw = getattr(resp, "content", None)
        if isinstance(raw, (bytes, bytearray)):
            text = raw.decode("utf-8", errors="ignore")
        elif isinstance(raw, str):
            text = raw
        else:
            text = getattr(resp, "text", None)
        if text:
            detail = json.loads(text).get("detail")
    except Exception:
        pass
    if not isinstance(detail, dict):
        return err
    code = detail.get("code") or detail.get("status") or ""
    status = getattr(resp, "status_code", "")
    paid_codes = {"paid_plan_required", "free_users_not_allowed", "payment_required"}
    hint = (
        " (giọng thư viện ElevenLabs cần gói trả phí — Free không dùng được, có giọng cần Creator trở lên)"
        if (detail.get("code") in paid_codes or detail.get("status") in paid_codes)
        else ""
    )
    msg = f"ElevenLabs {status} {code}: {detail.get('message') or str(err)}{hint}".strip()
    decorated = RuntimeError(msg)
    decorated.response = resp  # type: ignore[attr-defined]
    return decorated


class ElevenLabsTTS:
    def __init__(self, api_key: str | None) -> None:
        self.api_key = api_key

    def build_payload(self, text: str, speed: float) -> dict[str, Any]:
        return {
            "text": text,
            "model_id": "eleven_multilingual_v2",
            "voice_settings": {
                "stability": 0.5,
                "similarity_boost": 0.75,
                "style": 0,
                "use_speaker_boost": True,
                "speed": speed,
            },
        }

    def synthesize(
        self,
        text: str,
        voice_id: str,
        speed: float,
        out_path: str,
        http: Any = None,
    ) -> None:
        if not self.api_key:
            raise ValueError("No ElevenLabs API key")
        client = http or requests
        url = f"{_BASE_URL}/{voice_id}?output_format=mp3_44100_128"
        try:
            resp = client.post(
                url,
                json=self.build_payload(text, speed),
                headers={"xi-api-key": self.api_key, "Content-Type": "application/json"},
                timeout=_TIMEOUT_SEC,
            )
            if hasattr(resp, "raise_for_status"):
                resp.raise_for_status()
        except Exception as err:
            raise decorate_error(err) from err
        with open(out_path, "wb") as f:
            f.write(resp.content)
