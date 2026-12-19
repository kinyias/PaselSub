"""Project persistence router (import, auto-save, save project, save subtitles)."""

from __future__ import annotations

import asyncio
import logging
import os
from typing import Any, Dict

from fastapi import APIRouter, HTTPException

from core.storage import save_text_atomic
from service.project_store import (
    _migrate_legacy_video_data_dir,
    generate_srt_content,
    get_video_data_dir,
    load_json_resilient,
    save_json_atomic,
)

logger = logging.getLogger("router_project")

router = APIRouter(tags=["project"])


def canon_path(path: str) -> str:
    try:
        return os.path.normcase(os.path.realpath(path))
    except Exception:
        return os.path.normcase(path)


def reject_executable_extension(path: str) -> None:
    _, ext = os.path.splitext(path)
    if ext.lower() in {".exe", ".dll", ".bat", ".cmd", ".ps1", ".vbs", ".js", ".py", ".sh"}:
        raise HTTPException(status_code=403, detail="Executable extension not allowed")


def validate_local_file_path(path: str) -> str:
    if not path:
        raise HTTPException(status_code=403, detail="Path is not allowed")
    return os.path.realpath(path)


@router.post("/api/transcript/import-video")
async def api_import_video(req: dict) -> Dict[str, Any]:
    if not isinstance(req, dict):
        raise HTTPException(status_code=400, detail="Missing videoPath")
    raw_path = req.get("videoPath") or req.get("filePath") or req.get("path")
    if not raw_path:
        raise HTTPException(status_code=400, detail="Missing videoPath")
    video_path = canon_path(raw_path)

    def _open_project():
        data_dir = get_video_data_dir(video_path)
        os.makedirs(data_dir, exist_ok=True)
        try:
            _migrate_legacy_video_data_dir(raw_path, video_path)
        except Exception as exc:
            logger.warning("[Migrate] skipped (non-fatal): %s", exc)
        project_path = os.path.join(data_dir, "project.json")
        project_data, source = load_json_resilient(project_path)
        return data_dir, project_data, source, (project_data is not None)

    data_dir, project_data, source, project_exists = await asyncio.to_thread(_open_project)
    return {
        "success": True,
        "videoPath": video_path,
        "dataDir": data_dir,
        "projectExists": project_exists,
        "projectData": project_data,
        "restoredFromBackup": (source == "bak"),
    }


@router.post("/api/transcript/auto-save-project")
async def api_auto_save_project(req: dict) -> Dict[str, Any]:
    if not isinstance(req, dict):
        raise HTTPException(status_code=400, detail="Missing videoPath")
    raw_video_path = req.get("videoPath") or req.get("filePath") or req.get("path")
    if not raw_video_path:
        raise HTTPException(status_code=400, detail="Missing videoPath")
    project_data = req.get("projectData")
    if not project_data or not isinstance(project_data, dict):
        raise HTTPException(status_code=400, detail="Missing projectData")

    video_path = canon_path(raw_video_path)
    data_dir = get_video_data_dir(video_path)

    def _write_autosave():
        os.makedirs(data_dir, exist_ok=True)
        save_json_atomic(os.path.join(data_dir, "project.json"), project_data)
        segments = project_data.get("segments") or []
        if segments:
            save_text_atomic(os.path.join(data_dir, "subtitles_original.srt"), generate_srt_content(segments, False))
            if any(s.get("translation") for s in segments):
                save_text_atomic(os.path.join(data_dir, "subtitles_translated.srt"), generate_srt_content(segments, True))

    await asyncio.to_thread(_write_autosave)
    return {"success": True, "dataDir": data_dir}


@router.post("/api/transcript/save-project")
async def api_save_project(req: dict) -> Dict[str, Any]:
    if not isinstance(req, dict):
        raise HTTPException(status_code=400, detail="Missing filePath")
    file_path = req.get("filePath")
    if not file_path:
        raise HTTPException(status_code=400, detail="Missing filePath")
    project_data = req.get("projectData")
    if not project_data:
        raise HTTPException(status_code=400, detail="Missing projectData")

    validate_local_file_path(file_path)
    reject_executable_extension(file_path)
    parent = os.path.dirname(file_path)
    if parent and not os.path.exists(parent):
        os.makedirs(parent, exist_ok=True)
    await asyncio.to_thread(save_json_atomic, file_path, project_data)
    return {"success": True, "filePath": file_path}


@router.post("/api/transcript/save-subtitles")
async def api_save_subtitles(req: dict) -> Dict[str, Any]:
    if not isinstance(req, dict):
        raise HTTPException(status_code=400, detail="Missing filePath")
    file_path = req.get("filePath")
    if not file_path:
        raise HTTPException(status_code=400, detail="Missing filePath")
    content = req.get("content")
    if content is None:
        raise HTTPException(status_code=400, detail="Missing content")

    validate_local_file_path(file_path)
    reject_executable_extension(file_path)
    parent = os.path.dirname(file_path)
    if parent and not os.path.exists(parent):
        os.makedirs(parent, exist_ok=True)
    await asyncio.to_thread(save_text_atomic, file_path, content)
    return {"success": True, "filePath": file_path}
