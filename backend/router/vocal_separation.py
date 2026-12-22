"""Vocal separation API router."""

from __future__ import annotations

import asyncio
import logging
import os
import uuid
from typing import Any, Dict, Optional, Union

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel

from core.ws_manager import ws_manager
from service.project_store import get_video_data_dir
from service.setting import load_transcript_settings
from service.vocal_separation import (
    cancel_vocal_sep,
    delete_vocal_sep_model,
    download_vocal_sep_model,
    get_vocal_sep_status,
    separate_vocals,
)

logger = logging.getLogger("router_vocal_sep")

router = APIRouter(prefix="/api/vocal-separation", tags=["vocal-separation"])


class SeparateRequest(BaseModel):
    videoPath: str
    mode: Optional[str] = "mdx_onnx"  # "mdx_onnx" | "ffmpeg_fast"
    opId: Optional[str] = None

    class Config:
        extra = "allow"


@router.get("/status")
async def api_vocal_sep_status():
    return get_vocal_sep_status(load_transcript_settings())


@router.post("/download-model")
async def api_vocal_sep_download(payload: Optional[Union[Dict[str, Any], BaseModel]] = None):
    req = payload.model_dump() if hasattr(payload, "model_dump") else (dict(payload) if isinstance(payload, dict) else {})
    op_id = str(req.get("opId") or f"vsep_dl_{uuid.uuid4().hex[:8]}")
    force = bool(req.get("force", False))
    settings = load_transcript_settings()

    def _on_prog(ev: Dict[str, Any]) -> None:
        ws_manager.broadcast_json_sync(ev)

    def _on_log(msg: str) -> None:
        ws_manager.broadcast_log_sync(op_id, msg)

    try:
        st = await asyncio.to_thread(download_vocal_sep_model, settings, op_id, force, _on_prog, _on_log)
        return {"success": True, "opId": op_id, "status": st}
    except Exception as exc:
        msg = str(exc) or "Tải model tách giọng thất bại."
        await ws_manager.broadcast_error(op_id, msg)
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=msg)


@router.post("/delete-model")
async def api_vocal_sep_delete():
    try:
        return delete_vocal_sep_model(load_transcript_settings())
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc))


@router.post("/separate")
async def api_vocal_sep_run(req_payload: Union[SeparateRequest, Dict[str, Any]]):
    req = req_payload.model_dump() if hasattr(req_payload, "model_dump") else dict(req_payload)
    video_path = str(req.get("videoPath") or "").strip()
    if not video_path or not os.path.isfile(video_path):
        raise HTTPException(status_code=400, detail="Không tìm thấy file video nguồn.")
    mode = str(req.get("mode") or "mdx_onnx").strip().lower()
    if mode not in ("mdx_onnx", "ffmpeg_fast"):
        mode = "mdx_onnx"
    op_id = str(req.get("opId") or f"vsep_{uuid.uuid4().hex[:8]}")
    settings = load_transcript_settings()
    out_dir = os.path.join(get_video_data_dir(video_path), "vocal_sep")

    def _on_prog(ev: Dict[str, Any]) -> None:
        ws_manager.broadcast_json_sync(ev)

    def _on_log(msg: str) -> None:
        ws_manager.broadcast_log_sync(op_id, msg)

    try:
        result = await asyncio.to_thread(
            separate_vocals,
            video_path,
            out_dir,
            mode,
            settings,
            op_id,
            _on_prog,
            _on_log,
        )
        return {"success": True, "opId": op_id, **result}
    except Exception as exc:
        msg = str(exc) or "Tách giọng thất bại."
        await ws_manager.broadcast_error(op_id, msg)
        raise HTTPException(status_code=500, detail=msg)


@router.post("/cancel")
async def api_vocal_sep_cancel(body: Dict[str, Any]):
    op_id = str(body.get("opId") or body.get("op_id") or "")
    cancelled = cancel_vocal_sep(op_id)
    return {"cancelled": cancelled, "opId": op_id}
