"""Offline Whisper Turbo model management router."""

from __future__ import annotations

import asyncio
import uuid
from typing import Any, Dict, Optional, Union

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel

from core.ws_manager import ws_manager
from service.setting import load_transcript_settings
from service.whisper_models import (
    cancel_whisper_download,
    delete_whisper_models,
    download_whisper_models,
    get_whisper_status,
)

router = APIRouter(prefix="/api/whisper", tags=["whisper"])


@router.get("/status")
async def api_whisper_status():
    return get_whisper_status(load_transcript_settings())


@router.post("/download-models")
async def api_whisper_download(payload: Optional[Union[Dict[str, Any], BaseModel]] = None):
    req = payload.model_dump() if hasattr(payload, "model_dump") else (dict(payload) if isinstance(payload, dict) else {})
    op_id = str(req.get("opId") or f"whisper_dl_{uuid.uuid4().hex[:8]}")
    force = bool(req.get("force", False))
    settings = load_transcript_settings()

    def _on_prog(ev: Dict[str, Any]) -> None:
        ws_manager.broadcast_json_sync(ev)

    def _on_log(msg: str) -> None:
        ws_manager.broadcast_log_sync(op_id, msg)

    try:
        st = await asyncio.to_thread(download_whisper_models, settings, op_id, force, _on_prog, _on_log)
        return {"success": True, "opId": op_id, "status": st}
    except Exception as exc:
        msg = str(exc) or "Tải model Whisper Turbo thất bại."
        await ws_manager.broadcast_error(op_id, msg)
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=msg)


@router.post("/delete-models")
async def api_whisper_delete():
    try:
        return delete_whisper_models(load_transcript_settings())
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc))


@router.post("/cancel")
async def api_whisper_cancel(body: Dict[str, Any]):
    op_id = str(body.get("opId") or body.get("op_id") or "")
    cancelled = cancel_whisper_download(op_id)
    return {"cancelled": cancelled, "opId": op_id}
