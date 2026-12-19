"""Cast analysis & speaker profiler (converted from module `Br`)."""

from __future__ import annotations

import json
import math
import re
from typing import Any

from .languages import lang_name

CAST_MIN_LINES: int = 12
_MAX_CHARS = 14_000
_MAX_LINES = 400


def _linspace_indices(lo: int, hi: int, count: int) -> list[int]:
    if count <= 0 or hi <= lo:
        return []
    span = hi - lo
    out = [lo + min(span - 1, math.floor(i * span / count + 0.5)) for i in range(count)]
    return list(dict.fromkeys(out))


def sample_transcript(segments: list[dict[str, Any]] | None) -> dict[str, Any]:
    lines: list[dict[str, Any]] = []
    for i, s in enumerate(segments or []):
        text = re.sub(r"\s+", " ", str((s or {}).get("text") or "")).strip()
        if not text:
            continue
        lines.append(
            {
                "n": i + 1,
                "text": text,
                "label": ((s or {}).get("speakerLabel") or (s or {}).get("speakerId")) or None,
            }
        )
    total_chars = sum(len(x["text"]) for x in lines)
    if len(lines) <= _MAX_LINES and total_chars <= _MAX_CHARS:
        return {"lines": lines, "sampled": False}

    avg_len = max(1.0, total_chars / len(lines))
    budget = max(60, min(_MAX_LINES, math.floor(_MAX_CHARS / avg_len)))
    head_n = math.floor(budget * 0.5)
    tail_n = math.floor(budget * 0.2)
    mid_n = budget - head_n - tail_n
    picked: set[int] = set()
    for i in range(min(head_n, len(lines))):
        picked.add(i)
    for i in _linspace_indices(head_n, max(head_n, len(lines) - tail_n), mid_n):
        picked.add(i)
    for i in range(max(0, len(lines) - tail_n), len(lines)):
        picked.add(i)
    return {"lines": [lines[i] for i in sorted(picked)], "sampled": True}


def build_cast_prompt(
    segments: list[dict[str, Any]],
    target_lang: str = "vi",
    source: str | None = None,
    speakers: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    is_vi = target_lang == "vi"
    tname = lang_name(target_lang)
    sample = sample_transcript(segments)
    lines = sample["lines"]
    sampled = sample["sampled"]
    has_labels = any(x["label"] for x in lines)

    spk_str = "; ".join(
        f"{s['id']}={s.get('name') or '?'}" + (f"({s['gender']})" if s.get("gender") else "")
        for s in (speakers or [])
        if s and s.get("id")
    )

    if is_vi:
        spk_rule = (
            "- Dòng có nhãn [spk_N→...] : dùng CHÍNH id spk_N làm speaker/listener trong relationships.\n"
            if has_labels
            else "- speaker/listener phải trùng đúng src hoặc tgt của một entity đã liệt kê.\n"
        )
        system = (
            f"Bạn là trợ lý phân tích phim cho dịch giả phụ đề. Đọc phụ đề bên dưới và lập HỒ SƠ PHIM để giữ nhất quán tên + xưng hô khi dịch sang {tname}.\n"
            'Trả về DUY NHẤT một dòng: [CAST] {"setting":"hiện đại|cổ trang|kiếm hiệp|đời thường|...","summary":"1-2 câu: bối cảnh + ai là ai với ai",'
            f'"entities":[{{"src":"tên/vai trong ngôn ngữ gốc","tgt":"tên/vai theo tiếng {tname}","gender":"nam|nữ|?","aliases":["cách gọi khác"]}}],'
            '"relationships":[{"speaker":"...","listener":"...","selfPronoun":"...","addressTerm":"...","relation":"vợ-chồng|mẹ-con|chủ quán-khách|...","confidence":0.9,"evidence":[3,15]}]}\n'
            "KHÔNG markdown, KHÔNG giải thích.\nQUY TẮC:\n"
            "- Liệt kê CẢ nhân vật KHÔNG CÓ TÊN theo vai (ví dụ 'chủ quán', 'khách nữ', 'người kể chuyện') — vai cũng là một entity.\n"
            '- gender: SUY TỪ BẰNG CHỨNG (cách tự xưng, được người khác gọi là gì, nội dung nói); không đủ bằng chứng → "?" , TUYỆT ĐỐI KHÔNG đoán bừa.\n'
            f"{spk_rule}"
            "- selfPronoun = từ người nói TỰ XƯNG về mình; addressTerm = từ người nói GỌI người nghe. TUYỆT ĐỐI KHÔNG đảo 2 trường. Mỗi CHIỀU nói→nghe một mục riêng.\n"
            "- Xưng hô phải ĐÚNG GIỚI TÍNH và ĐÚNG QUAN HỆ: nhân vật nữ không bao giờ bị gọi 'anh/ông/chú', nhân vật nam không bao giờ bị gọi 'chị/cô/bà'. Hai người lạ ngang tuổi → 'tôi/chị/em', không tự động 'chú-cháu'.\n"
            "- evidence = số dòng trong phụ đề làm bằng chứng. Chỉ ghi những gì CÓ bằng chứng."
        )
        header = (
            "Phụ đề"
            + (" (đã lấy mẫu, số dòng là vị trí thật trong phim)" if sampled else "")
            + (f" — ngôn ngữ gốc: {lang_name(source)}" if source and source != "auto" else "")
            + ":"
        )
        spk_prefix = f"Nhân vật đã nhận diện giọng: {spk_str}\n" if spk_str else ""
    else:
        spk_rule = (
            "- Lines tagged [spk_N→...]: use that exact spk_N id as speaker/listener.\n"
            if has_labels
            else "- speaker/listener must match the src or tgt of a listed entity.\n"
        )
        system = (
            f"You analyze a film transcript for a subtitle translator. Read the subtitles below and build a PROJECT BIBLE for consistent names + forms of address in {tname}.\n"
            'Return EXACTLY one line: [CAST] {"setting":"modern|period|wuxia|slice-of-life|...","summary":"1-2 sentences: setting + who is who to whom",'
            f'"entities":[{{"src":"name/role in the source language","tgt":"name/role in {tname}","gender":"nam|nữ|?","aliases":[...]}}],'
            '"relationships":[{"speaker":"...","listener":"...","selfPronoun":"...","addressTerm":"...","relation":"...","confidence":0.9,"evidence":[3,15]}]}\n'
            "No markdown, no explanation.\nRULES:\n"
            "- List UNNAMED characters too, by role ('shop owner', 'female customer', 'narrator') — a role is an entity.\n"
            '- gender: infer from EVIDENCE only (self-reference, how others address them); not enough evidence → "?", never guess.\n'
            f"{spk_rule}"
            "- selfPronoun = what the SPEAKER calls THEMSELF; addressTerm = what the speaker CALLS THE LISTENER. Never swap them. One entry per speaking DIRECTION.\n"
            "- Address forms must match GENDER and RELATION. evidence = subtitle line numbers. Only record what the lines support."
        )
        header = (
            "Subtitles"
            + (" (sampled; numbers are real film positions)" if sampled else "")
            + (f" — source language: {lang_name(source)}" if source and source != "auto" else "")
            + ":"
        )
        spk_prefix = f"Diarized speakers: {spk_str}\n" if spk_str else ""

    body = "\n".join(
        f"{ln['n']}|" + (f"[{ln['label']}] " if ln["label"] else "") + ln["text"]
        for ln in lines
    )
    return {"system": system, "user": f"{spk_prefix}{header}\n{body}", "sampled": sampled, "lineCount": len(lines)}


def parse_cast_analysis(raw: str | None) -> dict[str, Any] | None:
    if not raw:
        return None
    idx = raw.find("[CAST]")
    if idx == -1:
        return None
    tail = raw[idx + 6 :]
    start = tail.find("{")
    if start == -1:
        return None
    depth = 0
    end = -1
    for i in range(start, len(tail)):
        if tail[i] == "{":
            depth += 1
        elif tail[i] == "}":
            depth -= 1
            if depth == 0:
                end = i
                break
    if end == -1:
        return None
    try:
        parsed = json.loads(tail[start : end + 1])
    except Exception:
        return None

    def norm_g(val: Any) -> str | None:
        s = str(val or "").strip().lower()
        if s in ("nam", "male", "m"):
            return "nam"
        if s in ("nữ", "nu", "female", "f"):
            return "nữ"
        return None

    entities = [
        {
            "src": str(e["src"]),
            "tgt": str(e["tgt"]),
            "aliases": [str(a) for a in e["aliases"]] if isinstance(e.get("aliases"), list) else [],
            "type": "character",
            "gender": norm_g(e.get("gender")),
            "confidence": 0.7,
            "evidence": [],
        }
        for e in (parsed["entities"] if isinstance(parsed.get("entities"), list) else [])
        if e and e.get("src") and e.get("tgt")
    ]
    relationships = [
        {
            "speaker": str(r.get("speaker") or r.get("speakerId")),
            "listener": str(r.get("listener") or r.get("listenerId")),
            "selfPronoun": str(r["selfPronoun"]) if r.get("selfPronoun") is not None else None,
            "addressTerm": str(r["addressTerm"]) if r.get("addressTerm") is not None else None,
            "relation": str(r["relation"]) if r.get("relation") is not None else None,
            "confidence": float(r["confidence"]) if isinstance(r.get("confidence"), (int, float)) and not isinstance(r.get("confidence"), bool) else 0.7,
            "evidence": list(r["evidence"]) if isinstance(r.get("evidence"), list) else [],
        }
        for r in (parsed["relationships"] if isinstance(parsed.get("relationships"), list) else [])
        if r and (r.get("speaker") or r.get("speakerId")) and (r.get("listener") or r.get("listenerId"))
    ]
    if not entities and not relationships:
        return None
    return {
        "entities": entities,
        "relationships": relationships,
        "setting": str(parsed["setting"]) if parsed.get("setting") is not None else None,
        "summary": str(parsed["summary"]) if parsed.get("summary") is not None else None,
    }
