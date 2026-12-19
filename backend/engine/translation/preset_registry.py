"""Translation prompt preset registry (converted from module `mr`)."""

from __future__ import annotations

from typing import Any

from .genre_prompts import GENRE_PROMPTS

ALIASES: dict[str, str] = {
    "ai_tong_hop": "ai_tong_hop_thong_minh",
    "drama": "review_phim_hien_dai",
    "historical": "review_phim_co_trang",
    "xianxia": "review_phim_kiem_hiep",
    "isekai": "review_phim_xuyen_khong",
    "anime": "review_anime_nhat_ban",
    "action": "review_phim_hien_dai",
    "comedy": "review_phim_hien_dai",
    "survival": "review_phim_hien_dai",
    "horror": "review_phim_kinh_di",
    "korean": "review_phim_han_quoc",
    "western": "review_phim_au_my_chuan",
    "review_phim_hanh_dong": "review_phim_hien_dai",
    "review_phim_hai": "review_phim_hien_dai",
    "review_phim_sinh_ton": "review_phim_hien_dai",
    "review_phim_kinh_di_trung": "review_phim_kinh_di",
    "review_phim_linh_di": "review_phim_kinh_di",
    "review_phim_kinh_di_au_my": "review_phim_kinh_di",
}


def list_presets() -> list[str]:
    return list(GENRE_PROMPTS.keys())


def get_preset_template(
    name: str | None,
    custom_prompts: dict[str, Any] | None = None,
    lang: str = "vi",
) -> str:
    if not name:
        return ""
    if isinstance(custom_prompts, dict):
        entry = custom_prompts.get(name)
        if entry and isinstance(entry.get("content"), str):
            return entry["content"]
    if name == "default":
        return ""
    key = ALIASES.get(name, name)
    tpl = GENRE_PROMPTS.get(key)
    if not tpl:
        return ""
    if isinstance(tpl, str):
        return tpl
    return (tpl.get("vi") or "") if lang == "vi" else (tpl.get("en") or "")
