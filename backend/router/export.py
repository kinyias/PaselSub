"""Video export router (pure-Python via `core.action_runner`, no license/exportPolicy/ezmax)."""

from __future__ import annotations

import logging
import os
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional, Union

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field

from core.action_runner import ActionCancelledError, ActionError, cancel_action, run_action
from core.ws_manager import ws_manager
from engine.video.encoder import list_available_encoders
from service.setting import load_transcript_settings

logger = logging.getLogger("router_export")

router = APIRouter(prefix="/api/transcript", tags=["transcript"])

BACKEND_DIR = Path(__file__).resolve().parent.parent
ROOT_DIR = BACKEND_DIR.parent
FRONTEND_DIR = ROOT_DIR / "frontend"

_EXPORT_ERROR_STATUS: Dict[str, int] = {
    "EXPORT_DURATION_UNKNOWN": 422,
    "TIMING_INFEASIBLE": 422,
    "EXPORT_PIPELINE_FAILED": 500,
}


def canon_path(path: Optional[str]) -> str:
    if not path:
        return ""
    return os.path.normcase(os.path.abspath(path))


def _part_output_path(output_path: str) -> str:
    if not output_path:
        return ""
    root, ext = os.path.splitext(output_path)
    return f"{root}.part{ext}" if ext else f"{output_path}.part"


def _remove_partial_output(output_path: str) -> None:
    part = _part_output_path(output_path)
    if part and os.path.exists(part):
        try:
            os.remove(part)
        except OSError:
            pass


def _export_error_body(
    code: str,
    message: str,
    details: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    body: Dict[str, Any] = {"code": code, "message": message}
    if code == "TIMING_INFEASIBLE":
        body.update({"segment_ids": None, "units": None, "min_video_speed": None, "suggested_actions": None})
    if details and isinstance(details, dict):
        body.update(details)
    return body


class ExportRequest(BaseModel):
    opId: Optional[str] = None
    sourceVideo: str = Field(..., description="Đường dẫn file video nguồn")
    outputFilePath: str = Field(..., description="Đường dẫn file video xuất ra")
    segments: Optional[List[Dict[str, Any]]] = Field(default_factory=list)
    overlays: Optional[List[Dict[str, Any]]] = Field(default_factory=list)
    speed: Optional[float] = 1.0
    fitMode: Optional[str] = "natural_flow"
    voiceRate: Optional[float] = 1.0
    crf: Optional[int] = 18
    preset: Optional[str] = "medium"
    composition: Optional[Dict[str, Any]] = None
    resolutionH: Optional[int] = None
    fps: Optional[float] = None
    bitrateKbps: Optional[int] = None
    codec: Optional[str] = "h264"
    container: Optional[str] = "mp4"
    videoVolume: Optional[float] = 0.2
    ttsVolume: Optional[float] = 2.5
    burnSubtitles: Optional[bool] = True
    subtitleMode: Optional[str] = None  # "burn" | "soft" | "both" | "none"
    exportMode: Optional[str] = "video"  # "video" | "audio_only"
    audioFormat: Optional[str] = "mp3"  # "mp3" | "wav" | "flac" | "m4a"
    audioScope: Optional[str] = "mix"  # "mix" | "tts_only"
    encoderPref: Optional[str] = "auto"  # "auto" | "nvenc" | "qsv" | "amf" | "cpu"
    burnOverlays: Optional[bool] = True
    allowInfeasible: Optional[bool] = False
    ffmpegBinPath: Optional[str] = "ffmpeg"
    videoSegments: Optional[List[Dict[str, Any]]] = Field(default_factory=list)
    background: Optional[Any] = None
    backgroundAudioPath: Optional[str] = None
    bgmPath: Optional[str] = None
    bgmVolume: Optional[float] = 0.25
    bgmLoop: Optional[bool] = True
    autoDucking: Optional[bool] = False
    duckingStrength: Optional[str] = "medium"
    videoTransform: Optional[Dict[str, Any]] = None
    fontsDir: Optional[str] = None

    class Config:
        extra = "allow"


class ExportResponse(BaseModel):
    success: bool
    opId: str
    outputFilePath: str
    message: Optional[str] = "Export completed successfully"
    cancelled: Optional[bool] = False


@router.get("/export-encoders")
async def api_export_encoders(codec: str = "h264"):
    settings = load_transcript_settings()
    ffmpeg_bin = settings.get("ffmpegPath") or "ffmpeg"
    return {"codec": codec, "encoders": list_available_encoders(ffmpeg_bin, codec)}


@router.post("/export-video", response_model=ExportResponse)
async def api_export_video(req_payload: Union[ExportRequest, Dict[str, Any]]):
    req = req_payload.model_dump() if hasattr(req_payload, "model_dump") else dict(req_payload)

    src = canon_path(req.get("sourceVideo"))
    out = canon_path(req.get("outputFilePath"))
    if src and out and src == out:
        raise HTTPException(
            status_code=422,
            detail={
                "code": "OUTPUT_EQUALS_SOURCE",
                "message": "Tên file xuất trùng với video nguồn — đổi tên file xuất để không ghi đè/mất video gốc.",
            },
        )

    op_id = req.get("opId") or f"export_{uuid.uuid4().hex}"
    output_path = req.get("outputFilePath") or ""
    if output_path:
        out_dir = os.path.dirname(os.path.abspath(output_path))
        if out_dir and not os.path.exists(out_dir):
            os.makedirs(out_dir, exist_ok=True)

    settings = load_transcript_settings()
    fonts_dir = req.get("fontsDir")
    if not fonts_dir:
        for cand in (
            FRONTEND_DIR / "public" / "fonts",
            FRONTEND_DIR / "dist" / "fonts",
            FRONTEND_DIR / "fonts",
        ):
            if cand.is_dir():
                fonts_dir = str(cand)
                break

    bg_audio = req.get("backgroundAudioPath")
    if bg_audio and not os.path.exists(bg_audio):
        logger.warning("[Export] backgroundAudioPath '%s' does not exist, ignoring.", bg_audio)
        bg_audio = None

    bgm_path = req.get("bgmPath")
    if bgm_path and not os.path.exists(bgm_path):
        logger.warning("[Export] bgmPath '%s' does not exist, ignoring.", bgm_path)
        bgm_path = None

    data: Dict[str, Any] = {
        "opId": op_id,
        "sourceVideo": req.get("sourceVideo"),
        "segments": req.get("segments") or [],
        "overlays": req.get("overlays") or [],
        "speed": req.get("speed", 1.0),
        "fitMode": req.get("fitMode") or "natural_flow",
        "voiceRate": req.get("voiceRate", 1.0),
        "crf": req.get("crf", 18),
        "preset": req.get("preset") or "medium",
        "resolutionH": req.get("resolutionH"),
        "composition": req.get("composition"),
        "fps": req.get("fps"),
        "bitrateKbps": req.get("bitrateKbps"),
        "codec": req.get("codec") or "h264",
        "container": req.get("container") or "mp4",
        "videoVolume": req.get("videoVolume", 0.2),
        "ttsVolume": req.get("ttsVolume", 2.5),
        "backgroundAudioPath": bg_audio,
        "bgmPath": bgm_path,
        "bgmVolume": req.get("bgmVolume", 0.25),
        "bgmLoop": req.get("bgmLoop", True),
        "autoDucking": req.get("autoDucking", False),
        "duckingStrength": req.get("duckingStrength") or "medium",
        "burnSubtitles": req.get("burnSubtitles", True),
        "subtitleMode": req.get("subtitleMode"),
        "exportMode": req.get("exportMode") or "video",
        "audioFormat": req.get("audioFormat") or "mp3",
        "audioScope": req.get("audioScope") or "mix",
        "encoderPref": req.get("encoderPref") or "auto",
        "burnOverlays": req.get("burnOverlays", True),
        "allowInfeasible": req.get("allowInfeasible", False),
        "outputFilePath": output_path,
        "ffmpegBinPath": req.get("ffmpegBinPath") or "ffmpeg",
        "fontsDir": fonts_dir,
        "videoSegments": req.get("videoSegments") or [],
        "background": req.get("background"),
        "videoTransform": req.get("videoTransform"),
    }
    for k, v in req.items():
        if k not in data:
            data[k] = v

    logger.info("[Export] Starting opId=%s, src='%s', out='%s'", op_id, req.get("sourceVideo"), output_path)
    await ws_manager.broadcast_stage(op_id, "start")
    await ws_manager.broadcast_log(op_id, "[Export] Đang chuẩn bị xuất video...")

    async def _on_event(event: dict):
        if not isinstance(event, dict):
            return
        event.setdefault("opId", op_id)
        if event.get("type") == "progress" and event.get("op") == "export":
            await ws_manager.broadcast_progress(
                op_id=op_id,
                pct=float(event.get("pct") or 0.0),
                out_time=float(event.get("outTime") or 0.0),
                fps=str(event.get("fps") or ""),
                speed=str(event.get("speed") or ""),
                encoder=str(event.get("encoder") or ""),
                stage=str(event.get("stage") or ""),
            )
        else:
            await ws_manager.broadcast_json(event)

    async def _on_log(message: str):
        await ws_manager.broadcast_log(op_id, message)

    try:
        res = await run_action(
            action="export-video",
            data=data,
            settings=settings,
            on_event=_on_event,
            on_log=_on_log,
        )
        final_output = (res.get("outputFilePath") if isinstance(res, dict) else None) or output_path
        await ws_manager.broadcast_finished(op_id, final_output)
        await ws_manager.broadcast_log(op_id, f"[Export] ✓ Xuất video thành công: {final_output}")
        return {
            "success": True,
            "opId": op_id,
            "outputFilePath": final_output,
            "message": "Export completed successfully",
            "cancelled": False,
        }
    except ActionCancelledError:
        _remove_partial_output(output_path)
        await ws_manager.broadcast_log(op_id, "[Export] Đã hủy xuất video theo yêu cầu.")
        return {"success": False, "cancelled": True, "opId": op_id, "outputFilePath": output_path}
    except ActionError as exc:
        _remove_partial_output(output_path)
        await ws_manager.broadcast_error(op_id, exc.message)
        await ws_manager.broadcast_log(op_id, f"[Export] ✗ Lỗi xuất video: {exc.message}")
        code_status = _EXPORT_ERROR_STATUS.get(exc.code, status.HTTP_500_INTERNAL_SERVER_ERROR)
        raise HTTPException(status_code=code_status, detail=_export_error_body(exc.code, exc.message, exc.details))
    except HTTPException:
        _remove_partial_output(output_path)
        raise
    except Exception as exc:
        _remove_partial_output(output_path)
        await ws_manager.broadcast_error(op_id, str(exc))
        await ws_manager.broadcast_log(op_id, f"[Export] ✗ Lỗi xuất video: {exc}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=_export_error_body("EXPORT_PIPELINE_FAILED", str(exc)),
        )


@router.post("/cancel-export")
async def api_cancel_export(body: Dict[str, Any]):
    op_id = body.get("opId") or body.get("op_id") or ""
    if op_id:
        cancel_action(op_id)
    return {"status": "cancelled", "opId": op_id}
