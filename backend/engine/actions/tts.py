"""TTS synthesis action handler (converted from `im` in `node_helper.js`)."""

from __future__ import annotations

from typing import Any

from ..tts.router import TtsRouter


def generate_tts(
    data: dict[str, Any],
    settings: dict[str, Any] | None = None,
) -> dict[str, Any]:
    settings = settings or {}
    out_path = data.get("outputPath") or data.get("destPath")
    router = TtsRouter(settings)
    router.synthesize(
        data.get("text") or "",
        str(out_path or ""),
        {
            "voiceId": data.get("voiceId"),
            "speed": data.get("speed"),
        },
    )
    return {
        "success": True,
        "outputPath": out_path,
        "validAudio": True,
    }
