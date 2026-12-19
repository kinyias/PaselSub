"""Timing plan & dubbing fit verification router (pure-Python via `core.action_runner`)."""

from __future__ import annotations

import logging
from typing import Any, Dict, List, Optional, Union

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field

from core.action_runner import ActionCancelledError, ActionError, run_action
from service.setting import load_transcript_settings

logger = logging.getLogger("router_compute_timing")

router = APIRouter(prefix="/api/transcript", tags=["transcript"])


class ComputeTimingPlanRequest(BaseModel):
    segments: Optional[List[Dict[str, Any]]] = Field(default_factory=list)
    totalDuration: Optional[float] = None
    mediaDuration: Optional[float] = None
    globalVoiceRate: Optional[float] = 1.0
    videoSegments: Optional[List[Dict[str, Any]]] = Field(default_factory=list)
    policy: Optional[Dict[str, Any]] = None
    suggestRate: Optional[bool] = None
    voiceId: Optional[str] = None

    class Config:
        extra = "allow"


class VerifyDubbingFitRequest(BaseModel):
    segments: Optional[List[Dict[str, Any]]] = Field(default_factory=list)
    totalDuration: Optional[float] = None
    globalVoiceRate: Optional[float] = 1.0
    policy: Optional[Dict[str, Any]] = None

    class Config:
        extra = "allow"


@router.post("/compute-timing-plan")
async def api_compute_timing_plan(req_payload: Union[ComputeTimingPlanRequest, Dict[str, Any]]):
    req = req_payload.model_dump() if hasattr(req_payload, "model_dump") else dict(req_payload)
    settings = load_transcript_settings()
    data: Dict[str, Any] = {
        "segments": req.get("segments"),
        "totalDuration": req.get("totalDuration"),
        "globalVoiceRate": req.get("globalVoiceRate"),
        "mediaDuration": req.get("mediaDuration"),
        "videoSegments": req.get("videoSegments"),
        "policy": req.get("policy"),
        "suggestRate": req.get("suggestRate"),
        "voiceId": req.get("voiceId"),
    }
    try:
        return await run_action(action="compute-timing-plan", data=data, settings=settings)
    except ActionCancelledError as exc:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=str(exc))
    except ActionError as exc:
        logger.error("[ComputeTiming] ActionError: %s - %s", exc.code, exc.message)
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=str(exc.message or exc))
    except Exception as exc:
        logger.error("[ComputeTiming] Failed: %s", exc, exc_info=True)
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=str(exc))


@router.post("/verify-dubbing-fit")
async def api_verify_dubbing_fit(req_payload: Union[VerifyDubbingFitRequest, Dict[str, Any]]):
    req = req_payload.model_dump() if hasattr(req_payload, "model_dump") else dict(req_payload)
    settings = load_transcript_settings()
    data: Dict[str, Any] = {
        "segments": req.get("segments"),
        "totalDuration": req.get("totalDuration"),
        "globalVoiceRate": req.get("globalVoiceRate"),
        "policy": req.get("policy"),
    }
    try:
        return await run_action(action="verify-dubbing-fit", data=data, settings=settings)
    except Exception as exc:
        logger.error("[VerifyDubbingFit] Failed: %s", exc, exc_info=True)
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=str(exc))
