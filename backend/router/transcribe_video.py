"""ASR transcription router (pure-Python via `core.action_runner`)."""

from __future__ import annotations

import logging
import os
import re
import uuid
from typing import Any, Dict, List, Optional, Union

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field

from core.action_runner import ActionCancelledError, ActionError, cancel_action, run_action
from core.ws_manager import ws_manager

logger = logging.getLogger("router_transcribe")

router = APIRouter(prefix="/api/transcript", tags=["transcript"])

SRT_BLOCK_RE = re.compile(
    r"(\d+)\r?\n(\d{2}:\d{2}:\d{2}[,\.]\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2}[,\.]\d{3})\r?\n((?:(?!\r?\n\r?\n|\Z).)*)",
    re.DOTALL,
)


class TranscribeRequest(BaseModel):
    videoPath: Optional[str] = None
    video_path: Optional[str] = None
    targetLang: Optional[str] = "vi"
    sourceLang: Optional[str] = "auto"
    transcribeEngine: Optional[str] = "auto"
    videoSegments: Optional[List[Dict[str, Any]]] = Field(default_factory=list)
    opId: Optional[str] = None
    analysisMode: Optional[str] = None  # "off" | "gender" | "diarize"
    enableDiarization: Optional[bool] = False
    numSpeakers: Optional[int] = None
    threshold: Optional[float] = None
    returnMeta: Optional[bool] = False

    class Config:
        extra = "allow"


def parse_srt_time_to_seconds(ts: str) -> float:
    ts = ts.strip().replace(",", ".")
    parts = ts.split(":")
    if len(parts) == 3:
        return int(parts[0]) * 3600 + int(parts[1]) * 60 + float(parts[2])
    if len(parts) == 2:
        return int(parts[0]) * 60 + float(parts[1])
    return 0.0


def parse_srt_file(srt_path: str) -> List[Dict[str, Any]]:
    if not os.path.exists(srt_path):
        return []
    with open(srt_path, "r", encoding="utf-8", errors="replace") as f:
        content = f.read()
    segments = []
    for match in SRT_BLOCK_RE.finditer(content):
        _, start_ts, end_ts, text = match.groups()
        clean_text = text.strip()
        if not clean_text:
            continue
        segments.append({
            "id": f"seg_{uuid.uuid4().hex}",
            "startTime": f"{parse_srt_time_to_seconds(start_ts):.3f}",
            "endTime": f"{parse_srt_time_to_seconds(end_ts):.3f}",
            "text": clean_text,
            "translation": "",
        })
    return segments


@router.post("/transcribe-video")
async def api_transcribe_video(req_payload: Union[TranscribeRequest, Dict[str, Any]]):
    req = req_payload.model_dump() if hasattr(req_payload, "model_dump") else dict(req_payload)
    video_path = req.get("videoPath") or req.get("video_path")
    if not video_path:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Missing 'videoPath' parameter.")

    engine = (req.get("transcribeEngine") or "capcut").lower().strip()
    op_id = req.get("opId") or f"transcribe_{uuid.uuid4().hex[:12]}"
    raw_mode = str(req.get("analysisMode") or "").strip().lower()
    analysis_mode = raw_mode if raw_mode in ("off", "gender", "diarize") else ("diarize" if bool(req.get("enableDiarization")) else "off")
    return_meta = bool(req.get("returnMeta"))
    data = {
        "videoPath": video_path,
        "targetLang": req.get("targetLang", "vi"),
        "sourceLang": req.get("sourceLang", "auto"),
        "transcribeEngine": engine,
        "videoSegments": req.get("videoSegments") or [],
        "analysisMode": analysis_mode,
        "enableDiarization": analysis_mode == "diarize",
        "numSpeakers": req.get("numSpeakers"),
        "threshold": req.get("threshold"),
        "returnMeta": return_meta or analysis_mode != "off",
        "opId": op_id,
    }

    await ws_manager.broadcast_log(op_id, f"[Transcribe] Bắt đầu nhận dạng video ({engine})...")
    await ws_manager.broadcast_op_progress(
        op="transcribe", op_id=op_id, stage="init", engine=engine, message=f"Bắt đầu nhận dạng ({engine})..."
    )

    async def _on_event(event: dict):
        if not isinstance(event, dict):
            return
        event.setdefault("opId", op_id)
        await ws_manager.broadcast_json(event)
        stage = event.get("stage")
        if stage == "denoise":
            await ws_manager.broadcast_log(op_id, "[Transcribe] Đang lọc tạp âm âm thanh (denoise)...")
        elif stage == "asr":
            asr_engine = event.get("engine") or engine
            done, total = event.get("done"), event.get("total")
            if done is not None and total is not None and int(total) > 0:
                pct = round(int(done) / int(total) * 100, 1)
                await ws_manager.broadcast_log(op_id, f"[Transcribe] ASR ({asr_engine}): {done}/{total} phần ({pct:.0f}%)")
            else:
                await ws_manager.broadcast_log(op_id, f"[Transcribe] Đang nhận dạng giọng nói ({asr_engine})...")

    async def _on_log(message: str):
        await ws_manager.broadcast_log(op_id, message)

    try:
        raw_result = await run_action(
            action="transcribe-video",
            data=data,
            on_event=_on_event,
            on_log=_on_log,
        )
        speakers: List[Dict[str, Any]] = []
        if isinstance(raw_result, dict):
            raw_items = raw_result.get("segments") or []
            speakers = raw_result.get("speakers") or []
        else:
            raw_items = raw_result or []

        res_segments = []
        for idx, item in enumerate(raw_items):
            if not isinstance(item, dict):
                continue
            seg_out: Dict[str, Any] = {
                "id": str(item.get("id") or (idx + 1)),
                "startTime": item.get("startTime", 0.0),
                "endTime": item.get("endTime", 0.0),
                "text": item.get("text", "") or "",
                "translation": item.get("translation", "") or "",
            }
            if item.get("speakerId") is not None:
                seg_out["speakerId"] = item.get("speakerId")
            if item.get("speakerMixed") is not None:
                seg_out["speakerMixed"] = bool(item.get("speakerMixed"))
            if item.get("gender") is not None:
                seg_out["gender"] = item.get("gender")
            if item.get("genderConfidence") is not None:
                seg_out["genderConfidence"] = item.get("genderConfidence")
            if item.get("pMale") is not None:
                seg_out["pMale"] = item.get("pMale")
            if item.get("pFemale") is not None:
                seg_out["pFemale"] = item.get("pFemale")
            res_segments.append(seg_out)

        await ws_manager.broadcast_log(op_id, f"[Transcribe] Hoàn tất nhận dạng: {len(res_segments)} câu phụ đề.")
        await ws_manager.broadcast_op_progress(
            op="transcribe", op_id=op_id, stage="done", done=len(res_segments), total=len(res_segments), pct=100.0
        )
        if return_meta:
            return {"segments": res_segments, "speakers": speakers}
        return res_segments
    except ActionCancelledError:
        await ws_manager.broadcast_log(op_id, "[Transcribe] Đã hủy nhận dạng theo yêu cầu.")
        raise HTTPException(status_code=499, detail="Transcription was cancelled.")
    except ActionError as exc:
        await ws_manager.broadcast_error(op_id, exc.message)
        await ws_manager.broadcast_log(op_id, f"[Transcribe] ✗ Lỗi nhận dạng: {exc.message}")
        code_status = status.HTTP_422_UNPROCESSABLE_ENTITY if exc.code == "TIMING_INFEASIBLE" else status.HTTP_500_INTERNAL_SERVER_ERROR
        raise HTTPException(status_code=code_status, detail=exc.message)
    except Exception as exc:
        await ws_manager.broadcast_error(op_id, str(exc))
        await ws_manager.broadcast_log(op_id, f"[Transcribe] ✗ Lỗi nhận dạng: {exc}")
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=str(exc))


@router.post("/cancel-transcribe")
async def api_cancel_transcribe(body: Dict[str, Any]):
    op_id = body.get("opId") or body.get("op_id") or ""
    cancelled = cancel_action(op_id) if op_id else False
    return {"status": "ok", "opId": op_id, "cancelled": cancelled}
