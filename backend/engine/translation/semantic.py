"""Semantic anchor issue detection (converted from module `cr`)."""

from __future__ import annotations

import re
from typing import Any

_NUM_RE = re.compile(r"\d[\d.,]*")
_NEG_VI_RE = re.compile(r"(không|chẳng|chả|đừng|chưa|khỏi|đéo)", re.I)
_NEG_EN_RE = re.compile(r"\b(not|no|never|n't|none|nothing|without)\b", re.I)


def _extract_numbers(text: str) -> list[str]:
    return [m.rstrip(".,") for m in _NUM_RE.findall(str(text or ""))]


def _negation_count(text: str, target: str) -> int:
    pat = _NEG_VI_RE if target == "vi" else _NEG_EN_RE
    return len(pat.findall(str(text or "")))


def semantic_anchor_issues(
    canonical: str | None,
    adapted: str | None,
    opts: dict[str, Any] | None = None,
) -> list[dict[str, str]]:
    options = opts or {}
    target = options.get("target") or "vi"
    entities = options.get("entities") or []
    issues: list[dict[str, str]] = []
    src = str(canonical or "")
    dst = str(adapted or "")
    if dst and src and dst != src:
        src_nums = _extract_numbers(src)
        dst_num_set = set(_extract_numbers(dst))
        dropped = [n for n in src_nums if n not in dst_num_set]
        if dropped:
            issues.append(
                {
                    "type": "number_dropped",
                    "severity": "major",
                    "message": f"Thiếu số so với bản chuẩn: {', '.join(dropped)}",
                }
            )
        src_neg = _negation_count(src, target)
        dst_neg = _negation_count(dst, target)
        if src_neg > 0 and dst_neg < src_neg:
            issues.append(
                {
                    "type": "negation_lost",
                    "severity": "critical",
                    "message": "Có thể mất phủ định so với bản chuẩn",
                }
            )
        for ent in entities:
            name = str((ent or {}).get("tgt") or "").strip()
            if name and name in src and name not in dst:
                issues.append(
                    {
                        "type": "entity_dropped",
                        "severity": "major",
                        "message": f"Thiếu tên riêng: {name}",
                    }
                )
    return issues
