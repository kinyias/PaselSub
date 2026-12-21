"""Speaker diarization & gender classification router."""

from __future__ import annotations

import asyncio
import logging
import uuid
from typing import Any, Dict, List, Optional, Union

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field

from core.action_runner import ActionCancelledError, ActionError, cancel_action, run_action
from core.ws_manager import ws_manager
from service.diarization_models import (
    cancel_model_download,
    delete_diarization_models,
    download_diarization_models,
    get_diarization_status,
)
from service.setting import load_transcript_settings

logger = logging.getLogger("router_diarization")

router = APIRouter(prefix="/api/diarization", tags=["diarization"])


class DownloadModelsRequest(BaseModel):
    opId: Optional[str] = None
    force: Optional[bool] = False
    scope: Optional[str] = "all"  # "gender" (Step 1) | "all" (Step 1 + Step 2)

    class Config:
        extra = "allow"


class AnalyzeRequest(BaseModel):
    videoPath: Optional[str] = None
    audioPath: Optional[str] = None
    mode: Optional[str] = "diarize"  # "gender" (Step 1) | "diarize" (Step 1 + Step 2)
    segments: List[Dict[str, Any]] = Field(default_factory=list)
    existingSpeakers: Optional[List[Dict[str, Any]]] = Field(default_factory=list)
    videoSegments: Optional[List[Dict[str, Any]]] = Field(default_factory=list)
    numSpeakers: Optional[int] = None
    threshold: Optional[float] = None
    minDurationOn: Optional[float] = None
    minDurationOff: Optional[float] = None
    opId: Optional[str] = None

    class Config:
        extra = "allow"


class CancelRequest(BaseModel):
    opId: Optional[str] = None
    op_id: Optional[str] = None

    class Config:
        extra = "allow"


@router.get("/status")
async def api_diarization_status():
    return get_diarization_status(load_transcript_settings())


@router.post("/download-models")
async def api_download_models(payload: Optional[Union[DownloadModelsRequest, Dict[str, Any]]] = None):
    req = (
        payload.model_dump()
        if hasattr(payload, "model_dump")
        else (dict(payload) if isinstance(payload, dict) else {})
    )
    op_id = str(req.get("opId") or f"diar_dl_{uuid.uuid4().hex[:10]}")
    force = bool(req.get("force", False))
    scope = str(req.get("scope") or "all").strip().lower()
    settings = load_transcript_settings()

    def _on_progress(event: Dict[str, Any]) -> None:
        ws_manager.broadcast_json_sync(event)

    def _on_log(msg: str) -> None:
        ws_manager.broadcast_log_sync(op_id, msg)

    try:
        st = await asyncio.to_thread(
            download_diarization_models,
            settings,
            op_id,
            force,
            _on_progress,
            _on_log,
            scope,
        )
        return {"success": True, "opId": op_id, "status": st}
    except Exception as exc:
        msg = str(exc) or "Tải model thất bại."
        await ws_manager.broadcast_error(op_id, msg)
        await ws_manager.broadcast_log(op_id, f"[Diarization] ✗ {msg}")
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=msg)


@router.post("/delete-models")
async def api_delete_models():
    try:
        return delete_diarization_models(load_transcript_settings())
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc))


@router.post("/analyze")
async def api_analyze_speakers(req_payload: Union[AnalyzeRequest, Dict[str, Any]]):
    req = req_payload.model_dump() if hasattr(req_payload, "model_dump") else dict(req_payload)
    video_path = req.get("videoPath") or req.get("audioPath")
    if not video_path:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Thiếu tham số 'videoPath'.")
    segments = req.get("segments") or []
    if not segments:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Chưa có phụ đề để phân tích người nói.")

    mode = str(req.get("mode") or "diarize").strip().lower()
    if mode not in ("gender", "diarize"):
        mode = "diarize"

    settings = load_transcript_settings()
    st = get_diarization_status(settings)
    if not st["packages"].get("numpy") or not st["packages"].get("onnxruntime"):
        missing = [k for k in ("numpy", "onnxruntime") if not st["packages"].get(k)]
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"Thiếu thư viện Python: {', '.join(missing)}.",
        )
    if not st.get("genderReady"):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Chưa tải model ECAPA-TDNN phân biệt Nam/Nữ (~16 MB). Mở Cài đặt để tải.",
        )
    if mode == "diarize" and not st.get("diarizeReady"):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Chưa tải đủ model phân vai (sherpa-onnx). Hãy tải gói đầy đủ trong Cài đặt hoặc dùng chế độ chỉ phân Nam/Nữ.",
        )

    op_id = str(req.get("opId") or f"diarize_{uuid.uuid4().hex[:10]}")

    async def _on_event(event: Dict[str, Any]) -> None:
        if isinstance(event, dict):
            event.setdefault("opId", op_id)
            await ws_manager.broadcast_json(event)

    async def _on_log(msg: str) -> None:
        await ws_manager.broadcast_log(op_id, msg)

    label = "phân biệt Nam/Nữ (Bước 1)" if mode == "gender" else "tách nhân vật & Nam/Nữ (Bước 2)"
    await ws_manager.broadcast_log(op_id, f"[Diarization] Bắt đầu {label} cho {len(segments)} câu...")
    try:
        result = await run_action(
            action="diarize-video",
            data={**req, "mode": mode, "opId": op_id},
            settings=settings,
            on_event=_on_event,
            on_log=_on_log,
        )
        return result
    except ActionCancelledError:
        await ws_manager.broadcast_log(op_id, "[Diarization] Đã hủy phân tích theo yêu cầu.")
        raise HTTPException(status_code=499, detail="Diarization was cancelled.")
    except ActionError as exc:
        await ws_manager.broadcast_error(op_id, exc.message)
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=exc.message)
    except Exception as exc:
        await ws_manager.broadcast_error(op_id, str(exc))
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=str(exc))


@router.post("/cancel")
async def api_cancel_diarization(body: Union[CancelRequest, Dict[str, Any]]):
    data = body.model_dump() if hasattr(body, "model_dump") else dict(body)
    op_id = str(data.get("opId") or data.get("op_id") or "")
    dl_cancelled = cancel_model_download(op_id) if op_id else False
    action_cancelled = cancel_action(op_id) if op_id else False
    return {"status": "ok", "opId": op_id, "cancelled": bool(dl_cancelled or action_cancelled)}
