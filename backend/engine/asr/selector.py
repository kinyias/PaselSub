"""ASR engine selector (converted from module `sa`)."""

from __future__ import annotations

from typing import Any

_VALID_ENGINES = ("bcut", "capcut", "capcut_intl", "groq", "whisper_turbo")


def _supports_bcut_capcut(source_lang: str | None) -> bool:
    lang = str(source_lang or "auto").lower()
    if lang in ("auto", ""):
        return True
    return lang == "zh" or lang.startswith("zh-") or lang == "en" or lang.startswith("en-")


def choose_asr_engines(
    engine_pref: str | None,
    source_lang: str | None,
    opts: dict[str, Any] | None = None,
) -> dict[str, Any]:
    groq_api_key = (opts or {}).get("groqApiKey")
    skip_note: str | None = None
    auto_hint: str | None = None

    if engine_pref in _VALID_ENGINES:
        engines = [engine_pref]
    elif engine_pref != "auto":
        engines = []
    elif _supports_bcut_capcut(source_lang):
        engines = ["bcut", "capcut", "capcut_intl", "groq"]
        lang = str(source_lang or "auto").lower()
        if lang in ("auto", ""):
            auto_hint = (
                "Ngôn ngữ gốc để Tự động: thử BCut/CapCut CN trước, sau đó CapCut Quốc tế / Groq Whisper."
            )
    else:
        engines = ["capcut_intl", "groq"] if not groq_api_key else ["groq", "capcut_intl"]
        skip_note = (
            f'Bỏ qua BCut/CapCut CN: ngôn ngữ gốc là "{source_lang}" '
            "(ưu tiên CapCut Quốc tế / Groq Whisper)"
        )

    groq_only = len(engines) == 1 and engines[0] == "groq"
    return {
        "engines": engines,
        "skipNote": skip_note,
        "autoHint": auto_hint,
        "missingGroqKey": groq_only and not groq_api_key,
    }
