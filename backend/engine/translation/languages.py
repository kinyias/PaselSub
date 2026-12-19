"""Language constants & character budget (converted from module `Yt`)."""

from __future__ import annotations

import math

TARGET_LANGS: dict[str, str] = {
    "vi": "Vietnamese",
    "en": "English",
    "zh": "Chinese",
    "ja": "Japanese",
    "ko": "Korean",
    "th": "Thai",
    "id": "Indonesian",
    "fr": "French",
    "de": "German",
    "es": "Spanish",
    "pt": "Portuguese",
    "ru": "Russian",
    "ms": "Malay",
    "hi": "Hindi",
    "ar": "Arabic",
    "tl": "Filipino",
    "it": "Italian",
    "tr": "Turkish",
    "pl": "Polish",
    "uk": "Ukrainian",
    "nl": "Dutch",
    "sv": "Swedish",
}

CHAR_PER_SEC: dict[str, int] = {
    "vi": 15,
    "en": 11,
    "ja": 9,
    "ko": 11,
    "zh": 9,
    "fr": 16,
    "es": 16,
    "de": 13,
    "th": 13,
    "id": 14,
    "ms": 14,
    "hi": 10,
    "ar": 10,
    "tl": 14,
    "it": 16,
    "tr": 14,
    "pl": 15,
    "uk": 15,
    "nl": 15,
    "sv": 15,
}

CJK_EXPANSION: dict[str, float] = {
    "vi": 3,
    "en": 2.9,
    "ja": 2.2,
    "ko": 3,
    "zh": 1.3,
    "fr": 3.7,
    "es": 3.7,
    "de": 3.5,
    "th": 3.5,
    "id": 3.5,
    "ms": 3.5,
    "hi": 2.5,
    "ar": 2.8,
    "tl": 3.5,
    "it": 3.7,
    "tr": 3.5,
    "pl": 3.5,
    "uk": 3,
    "nl": 3.5,
    "sv": 3.5,
}

WORD_LIMITS: dict[str, list[int]] = {
    "en": [13, 20],
    "zh": [15, 24],
    "ja": [18, 26],
    "ko": [18, 26],
    "fr": [22, 32],
    "de": [20, 30],
    "es": [22, 32],
    "pt": [22, 32],
    "ru": [20, 30],
    "th": [22, 32],
    "id": [22, 32],
    "ms": [22, 32],
    "hi": [20, 30],
    "ar": [20, 30],
    "tl": [22, 32],
    "it": [22, 32],
    "tr": [20, 30],
    "pl": [20, 30],
    "uk": [20, 30],
    "nl": [20, 30],
    "sv": [20, 30],
}

CJK_LANGS: frozenset[str] = frozenset({"zh", "ja", "ko"})

_NAME_TO_CODE: dict[str, str] = {name.lower(): code for code, name in TARGET_LANGS.items()}
_NAME_TO_CODE.update(
    {
        "tiếng việt": "vi",
        "tieng viet": "vi",
        "vn": "vi",
        "tagalog": "tl",
        "mandarin": "zh",
        "chinese (simplified)": "zh",
        "chinese (traditional)": "zh",
    }
)


def lang_code_of(value: str | None) -> str:
    raw = str("" if value is None else value).strip()
    if not raw:
        return raw
    low = raw.lower()
    if low in TARGET_LANGS:
        return low
    return _NAME_TO_CODE.get(low, raw)


def lang_name(code: str) -> str:
    return TARGET_LANGS.get(code, code)


def char_per_sec(code: str) -> int:
    return CHAR_PER_SEC.get(code, 14)


def cjk_expansion(code: str) -> float:
    return CJK_EXPANSION.get(code, 3)


def max_words(code: str, long_form: bool = False) -> int:
    limits = WORD_LIMITS.get(code, [19, 29])
    return limits[1] if long_form else limits[0]


def is_cjk_lang(code: str) -> bool:
    return code in CJK_LANGS


def cjk_char_count(text: str) -> int:
    count = 0
    for ch in text:
        if ("\u4e00" <= ch <= "\u9fff") or ("\u3040" <= ch <= "\u30ff") or ("\uac00" <= ch <= "\ud7af"):
            count += 1
    return count


def char_limit(
    text: str | None,
    duration: float | None,
    target_lang: str,
    override_exp: float | None = None,
) -> int:
    s = text or ""
    cjk_n = cjk_char_count(s)
    mostly_cjk = (cjk_n > len(s) * 0.3) if s else False
    if mostly_cjk:
        if override_exp is not None and override_exp > 0:
            exp = override_exp
        else:
            exp = CJK_EXPANSION.get(target_lang, 3)
    else:
        exp = 1.35
    limit = max(12, math.floor(len(s) * exp))
    if duration is not None and duration > 0:
        cps = CHAR_PER_SEC.get(target_lang, 14)
        limit = min(limit, max(10, math.floor(duration * cps)))
    return limit
