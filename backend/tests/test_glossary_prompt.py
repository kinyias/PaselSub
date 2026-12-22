"""Tests for glossary merging, Lore Bible seeding, and custom prompt templates."""

from __future__ import annotations

import os
import sys

BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from engine.translation.lore_bible import empty_bible, seed_from_glossary
from engine.translation.preset_registry import get_preset_template
from engine.translation.prompt_utils import build_glossary_block
from router.translate_segments import merge_glossary_lists


def test_merge_glossary_project_overrides_global():
    global_g = [
        {"source": "天尊", "target": "Thiên Tôn"},
        {"source": "林凡", "target": "Lâm Phàm"},
    ]
    project_g = [
        {"source": "林凡", "target": "Lâm Phi Phàm", "note": "Tên đầy đủ"},
        {"source": "宗主", "target": "Tông Chủ"},
        {"source": "", "target": "skip"},
    ]
    merged = merge_glossary_lists(global_g, project_g)
    by_src = {m["source"]: m for m in merged}
    assert len(by_src) == 3
    assert by_src["天尊"]["target"] == "Thiên Tôn"
    assert by_src["林凡"]["target"] == "Lâm Phi Phàm"
    assert by_src["林凡"]["note"] == "Tên đầy đủ"
    assert by_src["宗主"]["target"] == "Tông Chủ"


def test_build_glossary_block_and_seed_bible():
    gloss = [
        {"source": "Naruto", "target": "Naruto"},
        {"source": "Hokage", "target": "Hỏa Ảnh"},
    ]
    block = build_glossary_block(gloss)
    assert "GLOSSARY" in block
    assert '"Hokage" → "Hỏa Ảnh"' in block

    bible = seed_from_glossary(empty_bible(), gloss)
    assert len(bible["entities"]) == 2
    hokage = next(e for e in bible["entities"] if e["src"] == "Hokage")
    assert hokage["tgt"] == "Hỏa Ảnh"
    assert hokage["locked"] is True


def test_custom_prompt_override():
    custom = {
        "my_comedy": {
            "label": "Hài hước TikTok",
            "content": "Dịch thật hài hước, ngắn gọn, bắt trend.",
        }
    }
    tpl = get_preset_template("my_comedy", custom_prompts=custom, lang="vi")
    assert tpl == "Dịch thật hài hước, ngắn gọn, bắt trend."

    builtin = get_preset_template("review_phim_co_trang", custom_prompts=custom, lang="vi")
    assert "CỔ TRANG" in builtin
