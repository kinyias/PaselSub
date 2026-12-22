"""Dialogs, media probing, file streaming, WebSocket & direct Python voice catalog router."""

from __future__ import annotations

import json
import logging
import os
import subprocess
import sys
from typing import Any, Dict

from fastapi import APIRouter, HTTPException, Query, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse

from core.ws_manager import ws_manager
from engine.tts.voice_registry import get_all_voices
from engine.video.ass_generator import generate_ass
from engine.video.color_presets import COLOR_FILTER_PRESETS_DATA
from service.dialog_service import (
    open_folder_dialog,
    open_media_dialog,
    open_video_dialog,
    save_file_dialog,
)
from service.media_service import probe_media_file, resolve_non_conflicting_path

logger = logging.getLogger("router_transcript")

router = APIRouter(prefix="/api/transcript", tags=["transcript"])


@router.api_route("/dialog/open-video", methods=["GET", "POST"])
def dialog_open_video(multiple: bool = Query(False)):
    res = open_video_dialog(multiple=multiple)
    if multiple:
        return {"filePaths": res if isinstance(res, list) else ([res] if res else [])}
    return {"filePath": res if isinstance(res, str) else None}


@router.api_route("/dialog/open-folder", methods=["GET", "POST"])
def dialog_open_folder():
    return {"dirPath": open_folder_dialog()}


@router.api_route("/dialog/open-media", methods=["GET", "POST"])
def dialog_open_media():
    return {"filePath": open_media_dialog()}


@router.api_route("/dialog/save-project", methods=["GET", "POST"])
def dialog_save_project():
    res = save_file_dialog(
        title="Lưu Dự Án",
        default_ext=".paselsub",
        filetypes=[("PaselSub Project", "*.paselsub *.json"), ("All Files", "*.*")],
    )
    return {"filePath": res}


@router.api_route("/dialog/load-project", methods=["GET", "POST"])
def dialog_load_project():
    return {"filePath": open_media_dialog(), "projectData": None}


@router.api_route("/dialog/save-subtitles", methods=["GET", "POST"])
def dialog_save_subtitles():
    res = save_file_dialog(
        title="Lưu Phụ Đề",
        default_ext=".srt",
        filetypes=[("Subtitles", "*.srt *.vtt *.ass"), ("All Files", "*.*")],
    )
    return {"filePath": res}


@router.post("/save-subtitles")
async def save_subtitles_endpoint(body: Dict[str, Any]):
    file_path = body.get("filePath") or body.get("path")
    content = body.get("content", "")
    if not file_path:
        raise HTTPException(status_code=400, detail="Missing 'filePath' parameter")
    try:
        abs_path = os.path.abspath(file_path)
        dir_name = os.path.dirname(abs_path)
        if dir_name:
            os.makedirs(dir_name, exist_ok=True)
        with open(abs_path, "w", encoding="utf-8") as f:
            f.write(content)
        return {"success": True, "filePath": abs_path}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@router.post("/reveal-in-explorer")
async def reveal_in_explorer_endpoint(body: Dict[str, Any]):
    path = body.get("path") or body.get("filePath")
    if not path:
        raise HTTPException(status_code=400, detail="Missing 'path' parameter")
    abs_path = os.path.abspath(path)
    try:
        if sys.platform == "win32":
            if os.path.isdir(abs_path):
                subprocess.Popen(["explorer.exe", abs_path])
            elif os.path.exists(abs_path):
                subprocess.Popen(["explorer.exe", "/select,", abs_path])
            elif os.path.exists(os.path.dirname(abs_path)):
                subprocess.Popen(["explorer.exe", os.path.dirname(abs_path)])
            else:
                subprocess.Popen(["explorer.exe"])
        elif sys.platform == "darwin":
            if os.path.isdir(abs_path):
                subprocess.Popen(["open", abs_path])
            else:
                subprocess.Popen(["open", "-R", abs_path])
        else:
            dir_path = os.path.dirname(abs_path) if os.path.isfile(abs_path) else abs_path
            subprocess.Popen(["xdg-open", dir_path])
        return {"success": True, "path": abs_path}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@router.post("/resolve-output-path")
async def resolve_output_path_endpoint(body: Dict[str, Any]):
    candidate = body.get("candidatePath") or body.get("path")
    if not candidate:
        raise HTTPException(status_code=400, detail="Missing candidatePath")
    return {"outputPath": resolve_non_conflicting_path(candidate)}


@router.post("/probe-media")
async def probe_media_endpoint(body: Dict[str, Any]):
    file_path = body.get("filePath") or body.get("sourceVideo") or body.get("path")
    if not file_path:
        raise HTTPException(status_code=400, detail="Missing filePath parameter")
    return probe_media_file(file_path, body.get("ffmpegBinPath"))


@router.get("/stream-file")
async def stream_file_endpoint(path: str = Query(...)):
    if not os.path.exists(path):
        raise HTTPException(status_code=404, detail="File not found")
    return FileResponse(path)


@router.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket):
    echo = None
    for proto in websocket.scope.get("subprotocols") or []:
        if proto.startswith("paselsub-session."):
            echo = proto
            break
    await websocket.accept(subprotocol=echo)
    if websocket not in ws_manager.active_connections:
        ws_manager.active_connections.append(websocket)
    try:
        while True:
            data = await websocket.receive_text()
            if data == "ping":
                await websocket.send_text("pong")
    except WebSocketDisconnect:
        ws_manager.disconnect(websocket)
    except Exception as exc:
        logger.error("WebSocket error: %s", exc)
        ws_manager.disconnect(websocket)


@router.post("/generate-ass")
async def generate_ass_endpoint(body: Dict[str, Any]):
    segments = body.get("segments") or []
    width = int(body.get("width") or 1920)
    height = int(body.get("height") or 1080)
    lang = str(body.get("lang") or "translation").lower()
    prepared = []
    for s in segments:
        if not isinstance(s, dict):
            continue
        if lang == "original":
            orig = str(s.get("text") or "").strip()
            prepared.append({**s, "translation": orig, "subtitleText": orig, "dubbingText": orig})
        else:
            prepared.append(s)
    base_dir = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    fonts_dir = None
    for cand in (
        os.path.join(base_dir, "frontend", "public", "fonts"),
        os.path.join(base_dir, "frontend", "dist", "fonts"),
    ):
        if os.path.isdir(cand):
            fonts_dir = cand
            break
    content = generate_ass(prepared, width, height, fonts_dir=fonts_dir)
    return {"content": content}


@router.get("/color-presets")
async def get_color_presets():
    """Return built-in color filter presets matrix for live preview & FFmpeg export."""
    return {"presets": COLOR_FILTER_PRESETS_DATA.get("presets", [])}


@router.get("/voices")
async def get_transcript_voices():
    """Return merged voice catalog directly from Python (no Node.js required)."""
    all_voices: list[dict[str, Any]] = []

    # 1. Built-in 775 voices from engine.tts.voice_registry
    for sv in get_all_voices():
        if isinstance(sv, dict):
            v_id = sv.get("voiceId") or sv.get("id")
            all_voices.append({
                **sv,
                "voiceId": v_id,
                "id": v_id,
                "label": sv.get("label") or v_id,
            })

    # 2. VieNeu local preset voices
    try:
        from service.vieneu_tts import list_preset_voices

        for vp in list_preset_voices() or []:
            if isinstance(vp, (tuple, list)):
                name = str(vp[0])
                v_id = str(vp[1] if len(vp) > 1 else vp[0])
            elif isinstance(vp, dict):
                v_id = str(vp.get("voiceId") or vp.get("id") or "")
                name = str(vp.get("label") or vp.get("name") or v_id)
            else:
                v_id = name = str(vp)
            if not v_id:
                continue
            full_id = v_id if v_id.startswith("vieneu:") else f"vieneu:{v_id}"
            gender = "female" if any(w in name.lower() for w in ("thục", "mai", "linh", "trang", "huyền", "dung", "ly", "trân", "duyên", "quỳnh", "thanh")) else "male"
            all_voices.append({
                "voiceId": full_id,
                "id": full_id,
                "label": f"{name} (VieNeu)" if not name.endswith("(VieNeu)") else name,
                "name": name,
                "engine": "vieneu",
                "gender": gender,
                "region": "VN",
                "lang": "vi",
                "language": "vi",
                "userCreated": False,
            })
    except Exception as exc:
        logger.warning("Failed to list VieNeu preset voices: %s", exc)

    # 3. User-cloned voices from user_voices.json
    try:
        base_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        uv_file = os.path.join(base_dir, "user_voices.json")
        if os.path.isfile(uv_file):
            with open(uv_file, "r", encoding="utf-8") as f:
                user_voices = json.load(f)
            if isinstance(user_voices, list):
                for uv in user_voices:
                    if isinstance(uv, dict):
                        uv_id = uv.get("voiceId") or uv.get("id")
                        all_voices.append({
                            **uv,
                            "voiceId": uv_id,
                            "id": uv_id,
                            "label": uv.get("label") or uv.get("name") or uv_id,
                            "engine": uv.get("engine") or "vieneu",
                            "userCreated": True,
                        })
    except Exception as exc:
        logger.warning("Failed to read user voices: %s", exc)

    return all_voices
