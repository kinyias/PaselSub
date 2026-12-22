"""TTS router supporting VieNeu-TTS (local GPU) and PaselSub built-in Python TTS engines."""

from __future__ import annotations

import asyncio
import logging
import os
import tempfile
import time
import uuid
from typing import Any, Dict, List, Optional, Union

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field

from core.action_runner import generate_tts as runner_generate_tts
from core.ws_manager import ws_manager
from engine.helpers import get_temp_dir
from engine.video.encoder import probe_duration
from service.setting import load_transcript_settings
from service.vieneu_tts import cancel_tts_op, generate_tts_batch_sync, list_preset_voices

logger = logging.getLogger("router_tts_engines")

router = APIRouter(prefix="/api/transcript", tags=["tts"])


def is_vieneu_voice(voice_id: Optional[str]) -> bool:
    return bool(voice_id) and str(voice_id).strip().lower().startswith("vieneu:")


def normalize_capcut_voice_id(voice_id: Optional[str]) -> str:
    if not voice_id:
        return "bv:vi_female_huong"
    v = str(voice_id).strip()
    if v.lower().startswith("capcut:"):
        v = v[7:].strip()
    return v or "bv:vi_female_huong"


def probe_audio_info(file_path: str) -> tuple[float, int]:
    if not file_path or not os.path.exists(file_path):
        return 0.0, 0
    size_bytes = os.path.getsize(file_path)
    try:
        dur = probe_duration(file_path, "ffprobe")
        if dur and dur > 0:
            return float(dur), size_bytes
    except Exception:
        pass
    try:
        import soundfile as sf

        return float(sf.info(file_path).duration), size_bytes
    except Exception:
        pass
    return 0.0, size_bytes


class TtsBatchItem(BaseModel):
    id: str
    text: str
    voiceId: Optional[str] = None
    speakerId: Optional[Any] = None
    destPath: Optional[str] = None
    outputPath: Optional[str] = None
    startTime: Optional[float] = None
    endTime: Optional[float] = None
    speed: Optional[float] = 1.0
    targetDuration: Optional[float] = None

    class Config:
        extra = "allow"


class TtsBatchRequest(BaseModel):
    opId: Optional[str] = None
    language: Optional[str] = "vi"
    items: List[TtsBatchItem] = Field(default_factory=list)

    class Config:
        extra = "allow"


class TtsSingleRequest(BaseModel):
    text: str
    voiceId: Optional[str] = None
    engine: Optional[str] = None
    destPath: Optional[str] = None
    outputPath: Optional[str] = None
    speed: Optional[float] = 1.0
    opId: Optional[str] = None

    class Config:
        extra = "allow"


class CancelTtsRequest(BaseModel):
    opId: Optional[str] = None
    op_id: Optional[str] = None

    class Config:
        extra = "allow"


@router.post("/generate-tts-batch")
async def api_generate_tts_batch(req_payload: Union[TtsBatchRequest, Dict[str, Any]]):
    req = req_payload.model_dump() if hasattr(req_payload, "model_dump") else dict(req_payload)
    op_id = req.get("opId") or ""
    language = req.get("language") or "vi"
    items = req.get("items") or []
    if not items:
        return {"success": True, "results": [], "failed": 0, "cancelled": False, "cancelledCount": 0}

    if op_id:
        await ws_manager.broadcast_log(op_id, f"[TTS] Bắt đầu tạo giọng đọc batch ({len(items)} câu)...")
        await ws_manager.broadcast_op_progress("tts-batch", op_id, done=0, total=len(items), pct=0.0, stage="start")
    try:
        response = await asyncio.to_thread(generate_tts_batch_sync, items=items, op_id=op_id, language=language)
        if op_id:
            await ws_manager.broadcast_op_progress("tts-batch", op_id, done=len(items), total=len(items), pct=100.0, stage="done")
            await ws_manager.broadcast_log(op_id, f"[TTS] Hoàn tất tạo giọng đọc batch ({len(items)} câu).")
        return response
    except Exception as exc:
        if op_id:
            await ws_manager.broadcast_error(op_id, f"Lỗi tổng hợp giọng nói batch: {exc}")
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=f"Lỗi tổng hợp giọng nói batch: {exc}")


@router.post("/cancel-tts-batch")
@router.post("/cancel-tts")
async def api_cancel_tts_batch(body: Union[CancelTtsRequest, Dict[str, Any]]):
    data = body.model_dump() if hasattr(body, "model_dump") else dict(body)
    op_id = data.get("opId") or data.get("op_id") or ""
    if op_id:
        cancel_tts_op(op_id)
        await ws_manager.broadcast_log(op_id, f"[TTS] Đã tiếp nhận yêu cầu hủy batch opId={op_id}")
    return {"status": "cancelled", "opId": op_id}


@router.post("/generate-tts")
@router.post("/generate-capcut-tts")
async def api_generate_tts_single(req_payload: Union[TtsSingleRequest, Dict[str, Any]]):
    req = req_payload.model_dump() if hasattr(req_payload, "model_dump") else dict(req_payload)
    text = (req.get("text") or "").strip()
    voice_id = req.get("voiceId") or req.get("voice_id")
    dest_path = req.get("destPath") or req.get("outputPath")
    output_dir = (req.get("outputDir") or "").strip()
    speed = float(req.get("speed") or 1.0)
    op_id = req.get("opId") or req.get("op_id")
    explicit_engine = (req.get("engine") or "").lower().strip()

    if not text:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Nội dung văn bản (text) không được để trống")

    use_vieneu = explicit_engine == "vieneu" or (not explicit_engine and is_vieneu_voice(voice_id))
    if use_vieneu:
        target_voice_id = voice_id or "vieneu:Ngọc Huyền"
        if not dest_path:
            if output_dir:
                os.makedirs(output_dir, exist_ok=True)
                dest_path = os.path.join(output_dir, f"voice_{time.strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:6]}.wav")
            else:
                dest_path = os.path.join(get_temp_dir(load_transcript_settings()), f"tts_vieneu_{uuid.uuid4().hex}.wav")
        res = await asyncio.to_thread(
            generate_tts_batch_sync,
            items=[{"id": "single_0", "text": text, "voiceId": target_voice_id, "destPath": dest_path, "speed": speed}],
            op_id=op_id,
        )
        results = res.get("results") or []
        if results and results[0].get("success"):
            first = results[0]
            out_path = first.get("outputPath") or dest_path
            dur, size = probe_audio_info(out_path)
            return {
                "success": True,
                "outputPath": out_path,
                "validAudio": first.get("validAudio", True),
                "durationSeconds": dur if dur > 0 else float(first.get("durationSeconds", 0.0)),
                "sizeBytes": size if size > 0 else int(first.get("sizeBytes", 0)),
                "engine": "vieneu",
                "voiceId": target_voice_id,
            }
        err_msg = results[0].get("error") if results else "Unknown error"
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=f"Lỗi tổng hợp giọng nói VieNeu: {err_msg}")

    clean_voice_id = normalize_capcut_voice_id(voice_id)
    if not dest_path:
        if output_dir:
            os.makedirs(output_dir, exist_ok=True)
            dest_path = os.path.join(output_dir, f"voice_{time.strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:6]}.mp3")
        else:
            dest_path = os.path.join(get_temp_dir(load_transcript_settings()), f"tts_{uuid.uuid4().hex}.mp3")
    try:
        res = await runner_generate_tts(text=text, voice_id=clean_voice_id, dest_path=dest_path, speed=speed, op_id=op_id)
        out_path = res.get("outputPath") or dest_path
        dur, size = probe_audio_info(out_path)
        return {
            "success": True,
            "outputPath": out_path,
            "validAudio": bool(res.get("validAudio", True) and os.path.exists(out_path) and size > 44),
            "durationSeconds": dur,
            "sizeBytes": size,
            "engine": explicit_engine or "tts",
            "voiceId": clean_voice_id,
        }
    except Exception as exc:
        logger.error("[TTS Single] Failed: %s", exc, exc_info=True)
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=f"Lỗi tổng hợp giọng nói: {exc}")


@router.get("/vieneu-voices")
@router.get("/fetch-tts-voices")
async def api_get_vieneu_voices():
    voices = list_preset_voices()
    return {
        "success": True,
        "engine": "vieneu",
        "voices": [
            {"id": f"vieneu:{v_id}", "name": label, "engine": "vieneu", "lang": "vi"}
            for label, v_id in voices
        ],
    }
