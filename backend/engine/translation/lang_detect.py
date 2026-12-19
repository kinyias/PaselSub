"""Source language detection via Unicode script blocks (converted from module `Nr`)."""

from __future__ import annotations

import re
from typing import Any

_LATIN_RE = re.compile(r"[A-Za-z\u00c0-\u024f]")


def _is_hangul(ch: str) -> bool:
    return (
        ("\uac00" <= ch <= "\ud7a3")
        or ("\u1100" <= ch <= "\u11ff")
        or ("\u3130" <= ch <= "\u318f")
    )


def _is_kana(ch: str) -> bool:
    return "\u3040" <= ch <= "\u30ff"


def _is_han(ch: str) -> bool:
    return ("\u4e00" <= ch <= "\u9fff") or ("\u3400" <= ch <= "\u4dbf")


def _is_thai(ch: str) -> bool:
    return "\u0e00" <= ch <= "\u0e7f"


def detect_source_lang(segments: list[dict[str, Any]] | None) -> dict[str, Any]:
    han = 0
    kana = 0
    hangul = 0
    thai = 0
    latin = 0

    for seg in segments or []:
        text = (seg.get("text") if seg else "") or ""
        for ch in text:
            if _is_hangul(ch):
                hangul += 1
            elif _is_kana(ch):
                kana += 1
            elif _is_han(ch):
                han += 1
            elif _is_thai(ch):
                thai += 1
            elif _LATIN_RE.match(ch):
                latin += 1

    total = han + kana + hangul + thai + latin
    if total == 0:
        return {"lang": "auto", "confidence": 0}
    if kana > 0 and kana / (kana + han) >= 0.15:
        return {"lang": "ja", "confidence": (kana + han) / total}
    if hangul > 0 and hangul >= han and hangul >= latin and hangul >= thai:
        return {"lang": "ko", "confidence": hangul / total}
    if thai > 0 and thai >= han and thai >= latin:
        return {"lang": "th", "confidence": thai / total}
    if han > 0 and han >= latin:
        return {"lang": "zh", "confidence": han / total}
    if latin > 0:
        return {"lang": "en", "confidence": latin / total}
    return {"lang": "auto", "confidence": 0}
