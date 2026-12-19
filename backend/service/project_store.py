"""Per-video project storage helpers — data-dir naming, legacy migration, cache & SRT."""

from __future__ import annotations

import hashlib
import os
import re
import shutil
from typing import Any, Dict, List, Optional

from core.storage import load_json_resilient, save_json_atomic

DATA_DIR = os.path.join(
    os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
    "projects",
)
PROJECT_DIR_RE = re.compile(r"^.+_[0-9a-f]{8}$")


def _real_path(path: str) -> str:
    try:
        return os.path.realpath(path)
    except Exception:
        return path


def projects_root() -> str:
    return os.path.join(DATA_DIR, "projects")


def get_video_data_dir(video_path: str) -> str:
    filename = os.path.basename(video_path)
    name, _ = os.path.splitext(filename)
    clean_name = re.sub(r"[^a-zA-Z0-9_-]", "_", name)
    path_hash = hashlib.md5(video_path.encode("utf-8")).hexdigest()[:8]
    folder_name = f"{clean_name}_{path_hash}"

    new_dir = os.path.join(projects_root(), folder_name)
    old_dir = os.path.join(DATA_DIR, folder_name)
    if os.path.isdir(old_dir) and not os.path.exists(new_dir):
        _move_project_dir_into_subdir(old_dir, new_dir)
    return new_dir


def _move_project_dir_into_subdir(old_dir: str, new_dir: str) -> None:
    os.makedirs(os.path.dirname(new_dir), exist_ok=True)
    try:
        os.rename(old_dir, new_dir)
    except Exception:
        try:
            shutil.move(old_dir, new_dir)
        except Exception:
            return
    project_file = os.path.join(new_dir, "project.json")
    data, _ = load_json_resilient(project_file)
    canon_video = data.get("videoPath") if isinstance(data, dict) else None
    _rewrite_project_prefixes(new_dir, old_dir, canon_video)


def migrate_projects_into_subdir() -> int:
    root = projects_root()
    os.makedirs(root, exist_ok=True)
    moved = 0
    try:
        entries = os.listdir(DATA_DIR)
    except Exception:
        return 0
    for name in entries:
        if name == "projects":
            continue
        if PROJECT_DIR_RE.match(name):
            old_dir = os.path.join(DATA_DIR, name)
            if os.path.isdir(old_dir):
                new_dir = os.path.join(root, name)
                if not os.path.exists(new_dir):
                    _move_project_dir_into_subdir(old_dir, new_dir)
                    moved += 1
    return moved


def _rewrite_project_prefixes(
    data_dir: str,
    old_prefix: str,
    canon_video: Optional[str] = None,
) -> None:
    project_path = os.path.join(data_dir, "project.json")
    data, _ = load_json_resilient(project_path)
    if not data or not isinstance(data, dict):
        return
    if canon_video:
        data["videoPath"] = canon_video

    old_cmp = os.path.normcase(_real_path(old_prefix))

    def swap(p: Any) -> Any:
        if not isinstance(p, str) or not p:
            return p
        p_real = os.path.normcase(_real_path(p))
        if p_real.startswith(old_cmp):
            rel = os.path.relpath(p, old_prefix)
            return os.path.join(data_dir, rel)
        return p

    for seg in data.get("segments") or []:
        if isinstance(seg, dict) and "audioPath" in seg:
            seg["audioPath"] = swap(seg["audioPath"])
    for ov in data.get("overlays") or []:
        if isinstance(ov, dict) and "src" in ov:
            ov["src"] = swap(ov["src"])
    for vs in data.get("videoSegments") or []:
        if isinstance(vs, dict):
            if "src" in vs:
                vs["src"] = swap(vs["src"])
            if "path" in vs:
                vs["path"] = swap(vs["path"])
    vs_obj = data.get("vocalSeparation")
    if isinstance(vs_obj, dict) and "backgroundPath" in vs_obj:
        vs_obj["backgroundPath"] = swap(vs_obj["backgroundPath"])

    save_json_atomic(project_path, data)


def _migrate_legacy_video_data_dir(raw_path: str, canon: str) -> None:
    new_dir = get_video_data_dir(canon)
    if os.path.exists(new_dir):
        return
    seen: set[str] = set()
    for cand in (raw_path, os.path.normpath(raw_path), _real_path(raw_path), canon):
        if not cand or cand in seen:
            continue
        seen.add(cand)
        legacy = get_video_data_dir(cand)
        if legacy != new_dir and os.path.isdir(legacy):
            try:
                os.rename(legacy, new_dir)
            except Exception:
                try:
                    shutil.move(legacy, new_dir)
                except Exception:
                    continue
            _rewrite_project_prefixes(new_dir, legacy, canon)
            break


def get_translate_cache_file(video_path: str) -> str:
    data_dir = get_video_data_dir(video_path)
    os.makedirs(data_dir, exist_ok=True)
    return os.path.join(data_dir, "translate_cache.json")


def clear_translate_cache(video_path: str) -> bool:
    path = os.path.join(get_video_data_dir(video_path), "translate_cache.json")
    if os.path.exists(path):
        try:
            os.remove(path)
            return True
        except Exception:
            return False
    return False


def format_seconds_to_srt_time(seconds: float) -> str:
    secs = float(seconds)
    h = int(secs // 3600)
    m = int((secs % 3600) // 60)
    s = int(secs % 60)
    ms = int(round((secs % 1) * 1000))
    if ms == 1000:
        ms = 999
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def _subtitle_text_of(seg: Dict[str, Any]) -> str:
    parts = (seg.get("dubbingText"), seg.get("subtitleText"), seg.get("translation"), seg.get("text"))
    return next((p.strip() for p in parts if isinstance(p, str) and p.strip()), "")


def generate_srt_content(segments: List[Dict[str, Any]], use_translation: bool = False) -> str:
    if not segments:
        return ""
    lines = []
    for idx, seg in enumerate(segments, start=1):
        start = format_seconds_to_srt_time(seg.get("startTime", 0))
        end = format_seconds_to_srt_time(seg.get("endTime", 0))
        text = _subtitle_text_of(seg) if use_translation else (seg.get("text") or "").strip()
        lines.append(f"{idx}\n{start} --> {end}\n{text}\n")
    return "\n".join(lines)


__all__ = [
    "DATA_DIR",
    "PROJECT_DIR_RE",
    "_real_path",
    "projects_root",
    "get_video_data_dir",
    "_move_project_dir_into_subdir",
    "migrate_projects_into_subdir",
    "_rewrite_project_prefixes",
    "_migrate_legacy_video_data_dir",
    "get_translate_cache_file",
    "clear_translate_cache",
    "format_seconds_to_srt_time",
    "_subtitle_text_of",
    "generate_srt_content",
    "load_json_resilient",
    "save_json_atomic",
]
