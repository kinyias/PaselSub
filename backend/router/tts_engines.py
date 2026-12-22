"""TTS router supporting VieNeu-TTS (local GPU) and PaselSub built-in Python TTS engines."""

from __future__ import annotations

import asyncio
import logging
import os
import re
import shutil
import subprocess
import tempfile
import time
import uuid
from typing import Any, Dict, List, Optional, Union

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field

from core.action_runner import generate_tts as runner_generate_tts
from core.ws_manager import ws_manager
from engine.helpers import get_temp_dir
from engine.video.encoder import _write_silence_wav, probe_duration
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


_PAUSE_TAG_RE = re.compile(r"\[\s*(?:pause|ngh[ỉi])\s+([\d]+(?:[.,]\d+)?)\s*s?\s*\]", re.IGNORECASE)


def parse_pause_segments(text: str) -> List[Dict[str, Any]]:
    """Split text containing `[pause 0.5s]` / `[nghi 1s]` tags into speech & pause chunks."""
    if not text or not text.strip():
        return []
    out: List[Dict[str, Any]] = []
    pos = 0
    for m in _PAUSE_TAG_RE.finditer(text):
        before = text[pos : m.start()].strip()
        if before:
            out.append({"kind": "speech", "text": before})
        raw_sec = m.group(1).replace(",", ".")
        try:
            sec = max(0.05, min(10.0, float(raw_sec)))
            out.append({"kind": "pause", "sec": round(sec, 3)})
        except ValueError:
            pass
        pos = m.end()
    tail = text[pos:].strip()
    if tail:
        out.append({"kind": "speech", "text": tail})
    return out


class TtsScriptItem(BaseModel):
    id: Optional[str] = None
    text: str
    voiceId: str
    speed: Optional[float] = 1.0
    pauseAfterSec: Optional[float] = 0.0
    speakerName: Optional[str] = None


class TtsScriptRequest(BaseModel):
    items: List[TtsScriptItem] = Field(default_factory=list)
    outputDir: Optional[str] = None
    outputFilename: Optional[str] = None
    format: Optional[str] = "mp3"  # "mp3" | "wav"
    merge: Optional[bool] = True
    opId: Optional[str] = None

    class Config:
        extra = "allow"


async def _synth_clip_to_wav(
    text: str,
    voice_id: str,
    speed: float,
    tmp_dir: str,
    idx: int,
    ffmpeg_bin: str,
    op_id: Optional[str],
) -> str:
    raw_ext = ".wav" if is_vieneu_voice(voice_id) else ".mp3"
    raw_path = os.path.join(tmp_dir, f"raw_{idx}{raw_ext}")
    norm_wav = os.path.join(tmp_dir, f"norm_{idx}.wav")

    if is_vieneu_voice(voice_id):
        res = await asyncio.to_thread(
            generate_tts_batch_sync,
            items=[{"id": f"scr_{idx}", "text": text, "voiceId": voice_id, "destPath": raw_path, "speed": speed}],
            op_id=op_id,
        )
        results = res.get("results") or []
        if not (results and results[0].get("success")):
            err = results[0].get("error") if results else "Unknown error"
            raise RuntimeError(f"Lỗi tạo giọng VieNeu câu {idx + 1}: {err}")
    else:
        clean_vid = normalize_capcut_voice_id(voice_id)
        await runner_generate_tts(text=text, voice_id=clean_vid, dest_path=raw_path, speed=speed, op_id=op_id)

    kwargs: Dict[str, Any] = {"capture_output": True, "text": True, "encoding": "utf-8", "errors": "replace"}
    if hasattr(subprocess, "CREATE_NO_WINDOW"):
        kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW
    proc = subprocess.run(
        [
            ffmpeg_bin,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            raw_path,
            "-ar",
            "44100",
            "-ac",
            "2",
            "-c:a",
            "pcm_s16le",
            norm_wav,
        ],
        **kwargs,
    )
    if proc.returncode != 0 or not os.path.isfile(norm_wav):
        raise RuntimeError(f"Không chuẩn hóa được clip câu {idx + 1}: {proc.stderr[-300:]}")
    return norm_wav


@router.post("/generate-tts-script")
async def api_generate_tts_script(req_payload: Union[TtsScriptRequest, Dict[str, Any]]):
    req = req_payload.model_dump() if hasattr(req_payload, "model_dump") else dict(req_payload)
    items = req.get("items") or []
    if not items:
        raise HTTPException(status_code=400, detail="Danh sách nội dung trống.")

    settings = load_transcript_settings()
    ffmpeg_bin = settings.get("ffmpegPath") or "ffmpeg"
    base_dir = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    default_out = os.path.join(base_dir, "generated_voices")
    out_dir = str(req.get("outputDir") or settings.get("voiceGenOutputDir") or default_out).strip() or default_out
    os.makedirs(out_dir, exist_ok=True)
    fmt = "wav" if str(req.get("format") or "mp3").lower() == "wav" else "mp3"
    merge = req.get("merge") is not False
    op_id = str(req.get("opId") or f"tts_scr_{uuid.uuid4().hex[:8]}")

    tmp_dir = tempfile.mkdtemp(prefix="ps_tts_script_", dir=get_temp_dir(settings))
    try:
        total_items = len(items)
        kwargs: Dict[str, Any] = {"capture_output": True, "text": True, "encoding": "utf-8", "errors": "replace"}
        if hasattr(subprocess, "CREATE_NO_WINDOW"):
            kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW

        if not merge:
            batch_dir = os.path.join(out_dir, f"batch_{time.strftime('%Y%m%d_%H%M%S')}")
            os.makedirs(batch_dir, exist_ok=True)
            outputs: List[Dict[str, Any]] = []
            for idx, item in enumerate(items):
                txt = str(item.get("text") or "").strip()
                if not txt:
                    continue
                vid = str(item.get("voiceId") or "bv:vi_female_huong")
                spd = float(item.get("speed") or 1.0)
                segs = parse_pause_segments(txt)
                parts: List[str] = []
                for si, seg in enumerate(segs):
                    if seg["kind"] == "pause":
                        sp = os.path.join(tmp_dir, f"sil_{idx}_{si}.wav")
                        _write_silence_wav(sp, max(1, round(seg["sec"] * 44100)), sr=44100, frame_bytes=4)
                        parts.append(sp)
                    else:
                        wp = await _synth_clip_to_wav(seg["text"], vid, spd, tmp_dir, idx * 100 + si, ffmpeg_bin, op_id)
                        parts.append(wp)
                if not parts:
                    continue
                list_file = os.path.join(tmp_dir, f"list_{idx}.txt")
                with open(list_file, "w", encoding="utf-8") as f:
                    for p in parts:
                        qp = p.replace("\\", "/").replace("'", "'\\''")
                        f.write(f"file '{qp}'\n")
                out_file = os.path.join(batch_dir, f"line_{idx + 1:03d}.{fmt}")
                enc = ["-c:a", "pcm_s16le"] if fmt == "wav" else ["-c:a", "libmp3lame", "-b:a", "192k"]
                proc = subprocess.run(
                    [ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", list_file, *enc, out_file],
                    **kwargs,
                )
                if proc.returncode != 0:
                    raise RuntimeError(f"Ghép audio dòng {idx + 1} lỗi: {proc.stderr[-300:]}")
                dur, size = probe_audio_info(out_file)
                outputs.append({"id": item.get("id") or str(idx + 1), "text": txt, "outputPath": out_file, "dur": dur, "size": size})
                await ws_manager.broadcast_json(
                    {"type": "progress", "op": "tts_script", "opId": op_id, "done": idx + 1, "total": total_items, "pct": round(((idx + 1) / total_items) * 100, 1)}
                )
            return {"success": True, "merge": False, "outputDir": batch_dir, "outputs": outputs, "clipCount": len(outputs)}

        concat_paths: List[str] = []
        clip_idx = 0
        for idx, item in enumerate(items):
            txt = str(item.get("text") or "").strip()
            vid = str(item.get("voiceId") or "bv:vi_female_huong")
            spd = float(item.get("speed") or 1.0)
            pause_after = max(0.0, min(10.0, float(item.get("pauseAfterSec") or 0.0)))
            segs = parse_pause_segments(txt)
            for seg in segs:
                if seg["kind"] == "pause":
                    sp = os.path.join(tmp_dir, f"sil_{clip_idx}.wav")
                    _write_silence_wav(sp, max(1, round(seg["sec"] * 44100)), sr=44100, frame_bytes=4)
                    concat_paths.append(sp)
                else:
                    wp = await _synth_clip_to_wav(seg["text"], vid, spd, tmp_dir, clip_idx, ffmpeg_bin, op_id)
                    concat_paths.append(wp)
                clip_idx += 1
            if pause_after >= 0.05:
                sp = os.path.join(tmp_dir, f"sil_after_{idx}.wav")
                _write_silence_wav(sp, max(1, round(pause_after * 44100)), sr=44100, frame_bytes=4)
                concat_paths.append(sp)
            await ws_manager.broadcast_json(
                {"type": "progress", "op": "tts_script", "opId": op_id, "done": idx + 1, "total": total_items, "pct": round(((idx + 1) / total_items) * 95, 1)}
            )

        if not concat_paths:
            raise HTTPException(status_code=400, detail="Không có nội dung thoại hợp lệ để tạo giọng.")

        concat_txt = os.path.join(tmp_dir, "script_concat.txt")
        with open(concat_txt, "w", encoding="utf-8") as f:
            for p in concat_paths:
                qp = p.replace("\\", "/").replace("'", "'\\''")
                f.write(f"file '{qp}'\n")

        stem = re.sub(r"[^a-zA-Z0-9_-]+", "_", str(req.get("outputFilename") or f"script_{time.strftime('%Y%m%d_%H%M%S')}")).strip("_") or "script"
        out_path = os.path.join(out_dir, f"{stem}.{fmt}")
        enc = ["-c:a", "pcm_s16le"] if fmt == "wav" else ["-c:a", "libmp3lame", "-b:a", "192k"]
        proc = subprocess.run(
            [ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", concat_txt, *enc, out_path],
            **kwargs,
        )
        if proc.returncode != 0:
            raise RuntimeError(f"Ghép audio kịch bản thất bại: {proc.stderr[-400:]}")
        dur, size = probe_audio_info(out_path)
        await ws_manager.broadcast_json(
            {"type": "progress", "op": "tts_script", "opId": op_id, "done": total_items, "total": total_items, "pct": 100.0}
        )
        return {
            "success": True,
            "merge": True,
            "outputPath": out_path,
            "durationSeconds": dur,
            "sizeBytes": size,
            "clipCount": clip_idx,
        }
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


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
