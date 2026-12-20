"""Batch processing session persistence, video status, relink & thumbnail router."""

from __future__ import annotations

import asyncio
import hashlib
import logging
import os
import subprocess
import time
from typing import Any, Dict, List

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import FileResponse

from core.storage import load_json_resilient, save_json_atomic
from service.media_service import get_ffmpeg_path, probe_media_file
from service.project_store import get_video_data_dir, projects_root
from service.setting import load_transcript_settings

logger = logging.getLogger("router_batch")

router = APIRouter(prefix="/api/transcript", tags=["batch"])


def _canon_path(path: str) -> str:
    try:
        return os.path.normcase(os.path.realpath(path))
    except Exception:
        return os.path.normcase(path)


def _batch_session_path() -> str:
    root = projects_root()
    os.makedirs(root, exist_ok=True)
    return os.path.join(root, "batch_session.json")


def _thumbs_dir() -> str:
    path = os.path.join(projects_root(), ".thumbs")
    os.makedirs(path, exist_ok=True)
    return path


def _inspect_video_status(video_path: str, probe_if_missing: bool = False) -> Dict[str, Any]:
    file_exists = bool(video_path) and os.path.isfile(video_path)
    norm_path = _canon_path(video_path) if video_path else ""
    data_dir = get_video_data_dir(norm_path) if norm_path else ""
    project_path = os.path.join(data_dir, "project.json") if data_dir else ""
    project_data, _ = load_json_resilient(project_path) if project_path and os.path.isfile(project_path) else (None, None)

    segments: List[Dict[str, Any]] = []
    duration_sec = None
    if isinstance(project_data, dict):
        raw_segs = project_data.get("segments")
        if isinstance(raw_segs, list):
            segments = [s for s in raw_segs if isinstance(s, dict)]
        if isinstance(project_data.get("duration"), (int, float)):
            duration_sec = float(project_data["duration"])

    translated_count = sum(
        1 for s in segments if str(s.get("translation") or "").strip()
    )
    tts_count = sum(
        1 for s in segments if str(s.get("audioPath") or "").strip() and os.path.isfile(str(s.get("audioPath")))
    )

    if duration_sec is None and file_exists and probe_if_missing:
        try:
            settings = load_transcript_settings()
            meta = probe_media_file(video_path, settings.get("ffmpegPath"))
            if meta.get("duration"):
                duration_sec = float(meta["duration"])
        except Exception:
            pass

    return {
        "fileExists": file_exists,
        "dataDir": data_dir,
        "projectExists": isinstance(project_data, dict),
        "segmentsCount": len(segments),
        "translatedCount": translated_count,
        "ttsCount": tts_count,
        "durationSec": duration_sec,
    }


def _default_session() -> Dict[str, Any]:
    return {
        "active": False,
        "mode": "independent",
        "samplePath": None,
        "videos": [],
        "sampleConfig": None,
        "exportDone": {},
        "syncState": {},
        "updatedAt": time.time(),
    }


@router.get("/batch")
async def get_batch_session() -> Dict[str, Any]:
    path = _batch_session_path()
    corrupt = False
    session = None
    if os.path.isfile(path):
        data, source = load_json_resilient(path)
        if isinstance(data, dict):
            session = data
        else:
            corrupt = True
            try:
                os.replace(path, f"{path}.corrupt")
            except Exception:
                pass
            session = None

    exists_map: Dict[str, Dict[str, Any]] = {}
    if session and isinstance(session.get("videos"), list):
        def _check_all():
            out = {}
            for entry in session["videos"]:
                v_path = entry.get("path") if isinstance(entry, dict) else (entry if isinstance(entry, str) else "")
                if v_path:
                    out[v_path] = _inspect_video_status(v_path, probe_if_missing=False)
            return out

        exists_map = await asyncio.to_thread(_check_all)

    return {
        "session": session,
        "exists": exists_map,
        "corrupt": corrupt,
    }


@router.post("/batch")
async def save_batch_session(body: Dict[str, Any]) -> Dict[str, Any]:
    if not isinstance(body, dict):
        raise HTTPException(status_code=400, detail="Invalid batch session payload")

    # Support both { session: {...} } and flat session dict
    session = body.get("session") if isinstance(body.get("session"), dict) else body
    if session is None:
        session = _default_session()

    payload = {
        "active": bool(session.get("active", False)),
        "mode": session.get("mode") if session.get("mode") in ("sample", "independent") else "independent",
        "samplePath": session.get("samplePath") or None,
        "videos": session.get("videos") if isinstance(session.get("videos"), list) else [],
        "sampleConfig": session.get("sampleConfig") if isinstance(session.get("sampleConfig"), dict) else None,
        "exportDone": session.get("exportDone") if isinstance(session.get("exportDone"), dict) else {},
        "syncState": session.get("syncState") if isinstance(session.get("syncState"), dict) else {},
        "updatedAt": time.time(),
    }
    await asyncio.to_thread(save_json_atomic, _batch_session_path(), payload)
    return {"success": True, "session": payload}


@router.post("/batch/video-status")
async def get_batch_video_status(body: Dict[str, Any]) -> Dict[str, Any]:
    paths = body.get("paths") or []
    if not isinstance(paths, list):
        raise HTTPException(status_code=400, detail="Missing 'paths' list")
    probe = bool(body.get("probe", True))

    def _run():
        statuses: Dict[str, Dict[str, Any]] = {}
        for p in paths:
            if not isinstance(p, str) or not p:
                continue
            statuses[p] = _inspect_video_status(p, probe_if_missing=probe)
        return statuses

    statuses = await asyncio.to_thread(_run)
    return {"statuses": statuses}


@router.post("/batch/relink")
async def relink_batch_video(body: Dict[str, Any]) -> Dict[str, Any]:
    old_path = body.get("oldPath") or ""
    new_path = body.get("newPath") or ""
    if not old_path or not new_path:
        raise HTTPException(status_code=400, detail="Missing oldPath or newPath")
    if not os.path.isfile(new_path):
        raise HTTPException(status_code=404, detail=f"File không tồn tại: {new_path}")

    norm_old = _canon_path(old_path)

    def _do_relink():
        path = _batch_session_path()
        data, _ = load_json_resilient(path) if os.path.isfile(path) else (None, None)
        session = data if isinstance(data, dict) else _default_session()

        videos = session.get("videos") if isinstance(session.get("videos"), list) else []
        updated_videos = []
        replaced = False
        for entry in videos:
            if not isinstance(entry, dict):
                continue
            ep = entry.get("path") or ""
            if _canon_path(ep) == norm_old:
                updated_videos.append({**entry, "path": new_path})
                replaced = True
            else:
                updated_videos.append(entry)
        if not replaced:
            updated_videos.append({"path": new_path, "addedAt": time.time()})

        session["videos"] = updated_videos
        if session.get("samplePath") and _canon_path(session["samplePath"]) == norm_old:
            session["samplePath"] = new_path

        export_done = session.get("exportDone") if isinstance(session.get("exportDone"), dict) else {}
        for k in list(export_done.keys()):
            if _canon_path(k) == norm_old:
                export_done[new_path] = export_done.pop(k)
        session["exportDone"] = export_done
        session["updatedAt"] = time.time()

        save_json_atomic(path, session)
        status = _inspect_video_status(new_path, probe_if_missing=True)
        return session, status

    session, video_status = await asyncio.to_thread(_do_relink)
    return {"success": True, "session": session, "status": video_status}


@router.get("/batch/thumb")
async def get_batch_thumb(path: str = Query(...)):
    if not path or not os.path.isfile(path):
        raise HTTPException(status_code=404, detail="Video not found")

    try:
        stat = os.stat(path)
        key_raw = f"{_canon_path(path)}|{int(stat.st_mtime)}|{stat.st_size}"
    except Exception:
        key_raw = _canon_path(path)
    digest = hashlib.md5(key_raw.encode("utf-8")).hexdigest()[:16]
    thumb_path = os.path.join(_thumbs_dir(), f"{digest}.jpg")

    if os.path.isfile(thumb_path) and os.path.getsize(thumb_path) > 0:
        return FileResponse(thumb_path, media_type="image/jpeg")

    def _generate_thumb() -> bool:
        settings = load_transcript_settings()
        ffmpeg_bin = get_ffmpeg_path(settings.get("ffmpegPath"))
        for seek_sec in ("1", "0"):
            cmd = [
                ffmpeg_bin,
                "-hide_banner",
                "-loglevel", "error",
                "-y",
                "-ss", seek_sec,
                "-i", path,
                "-frames:v", "1",
                "-vf", "scale=160:-1",
                "-q:v", "5",
                thumb_path,
            ]
            try:
                res = subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15)
                if res.returncode == 0 and os.path.isfile(thumb_path) and os.path.getsize(thumb_path) > 0:
                    return True
            except Exception:
                continue
        return False

    ok = await asyncio.to_thread(_generate_thumb)
    if not ok:
        raise HTTPException(status_code=404, detail="Could not generate thumbnail")
    return FileResponse(thumb_path, media_type="image/jpeg")
