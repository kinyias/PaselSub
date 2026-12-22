"""End-to-end automated video dubbing pipeline router (pure-Python via `core.action_runner`)."""

from __future__ import annotations

import asyncio
import logging
import os
import tempfile
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional, Union

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field

from core.action_runner import ActionCancelledError, ActionError, cancel_action, run_action
from core.ws_manager import ws_manager
from engine.helpers import get_temp_dir
from router.export import (
    FRONTEND_DIR,
    _EXPORT_ERROR_STATUS,
    _export_error_body,
    _remove_partial_output,
    canon_path,
)
from service.media_service import probe_media_file
from service.setting import load_transcript_settings
from service.vieneu_tts import cancel_tts_op, generate_tts_batch_sync, normalize_voice_id
from service.voice_resolve import is_vieneu_voice as _is_vieneu_voice, resolve_segment_voice

logger = logging.getLogger("router_pipeline")

router = APIRouter(prefix="/api/transcript", tags=["pipeline"])

ACTIVE_PIPELINES: Dict[str, Dict[str, Any]] = {}


class PipelineRequest(BaseModel):
    videoPath: Optional[str] = None
    video_path: Optional[str] = None
    sourceVideo: Optional[str] = None
    outputFilePath: Optional[str] = None
    output_file_path: Optional[str] = None
    output_path: Optional[str] = None
    opId: Optional[str] = None

    # 1. Transcribe
    transcribeEngine: Optional[str] = None
    sourceLang: Optional[str] = "auto"
    targetLang: Optional[str] = "vi"
    videoSegments: Optional[List[Dict[str, Any]]] = Field(default_factory=list)
    initialSegments: Optional[List[Dict[str, Any]]] = Field(default_factory=list)
    analysisMode: Optional[str] = None  # "off" | "gender" | "diarize"
    enableDiarization: Optional[bool] = None
    numSpeakers: Optional[int] = None

    # 2. Translate
    preset: Optional[str] = None
    model: Optional[str] = None
    provider: Optional[str] = None
    parallelJobs: Optional[int] = None
    glossary: Optional[List[Any]] = Field(default_factory=list)
    bible: Optional[Any] = None
    speakers: Optional[List[Any]] = Field(default_factory=list)
    polish: Optional[bool] = None

    # 3. TTS
    voiceId: Optional[str] = None
    voice: Optional[str] = None
    voiceAssignMode: Optional[str] = None
    defaultMaleVoice: Optional[str] = None
    defaultFemaleVoice: Optional[str] = None
    speakerVoiceMap: Optional[Dict[str, str]] = None
    ttsSpeed: Optional[float] = 1.0
    ttsDir: Optional[str] = None

    # 4. Timing
    fitMode: Optional[str] = "natural_flow"
    voiceRate: Optional[float] = 1.0
    globalVoiceRate: Optional[float] = None
    policy: Optional[Dict[str, Any]] = None
    suggestRate: Optional[bool] = None
    allowInfeasible: Optional[bool] = True

    # 5. Export
    skipExport: Optional[bool] = False
    burnSubtitles: Optional[bool] = True
    burnOverlays: Optional[bool] = True
    videoVolume: Optional[float] = 0.2
    ttsVolume: Optional[float] = 2.5
    speed: Optional[float] = 1.0
    crf: Optional[int] = 18
    exportPreset: Optional[str] = "medium"
    resolutionH: Optional[int] = None
    fps: Optional[float] = None
    bitrateKbps: Optional[int] = None
    codec: Optional[str] = "h264"
    container: Optional[str] = "mp4"
    ffmpegBinPath: Optional[str] = "ffmpeg"
    overlays: Optional[List[Dict[str, Any]]] = Field(default_factory=list)
    composition: Optional[Dict[str, Any]] = None
    background: Optional[Any] = None
    backgroundAudioPath: Optional[str] = None
    fontsDir: Optional[str] = None

    class Config:
        extra = "allow"


class CancelPipelineRequest(BaseModel):
    opId: Optional[str] = None
    op_id: Optional[str] = None

    class Config:
        extra = "allow"


def _update_pipeline_status(op_id: str, stage: str, message: str, percent: int) -> None:
    if op_id:
        ACTIVE_PIPELINES[op_id] = {
            "opId": op_id,
            "stage": stage,
            "message": message,
            "percent": percent,
            "updatedAt": time.time(),
        }
        try:
            ws_manager.broadcast_json_sync(
                {
                    "type": "progress",
                    "op": "pipeline",
                    "opId": op_id,
                    "stage": stage,
                    "message": message,
                    "pct": percent,
                    "percent": percent,
                }
            )
        except Exception:
            pass


def _is_vieneu_voice(voice_id: str) -> bool:
    return str(voice_id or "").strip().lower().startswith("vieneu:")


@router.post("/pipeline")
@router.post("/run-pipeline")
async def api_run_dubbing_pipeline(req_payload: Union[PipelineRequest, Dict[str, Any]]):
    req = req_payload.model_dump() if hasattr(req_payload, "model_dump") else dict(req_payload)

    video_path = req.get("videoPath") or req.get("video_path") or req.get("sourceVideo")
    if not video_path:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Thiếu tham số bắt buộc 'videoPath'.")

    norm_video_path = os.path.abspath(video_path)
    if not os.path.exists(norm_video_path):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Tệp video nguồn không tồn tại: {norm_video_path}")

    op_id = req.get("opId") or f"pipeline_{uuid.uuid4().hex[:12]}"
    settings = load_transcript_settings()
    ffmpeg_bin = req.get("ffmpegBinPath") or settings.get("ffmpegPath") or "ffmpeg"

    output_file_path = req.get("outputFilePath") or req.get("output_file_path") or req.get("output_path")
    if not output_file_path:
        output_file_path = str(Path(norm_video_path).parent / f"{Path(norm_video_path).stem}_dubbed.mp4")
    output_file_path = os.path.abspath(output_file_path)

    if canon_path(norm_video_path) == canon_path(output_file_path):
        output_file_path = str(Path(norm_video_path).parent / f"{Path(norm_video_path).stem}_dubbed_{uuid.uuid4().hex[:6]}.mp4")

    os.makedirs(os.path.dirname(output_file_path), exist_ok=True)
    tts_dir = req.get("ttsDir") or os.path.join(get_temp_dir(settings), f"dubbing_tts_{op_id}")
    os.makedirs(tts_dir, exist_ok=True)

    meta = probe_media_file(norm_video_path, ffmpeg_bin)
    media_duration = float(meta.get("duration") or 0.0)
    _update_pipeline_status(op_id, "init", "Khởi tạo tác vụ lồng tiếng...", 5)

    segments: List[Dict[str, Any]] = []
    speakers: List[Dict[str, Any]] = [
        dict(s) for s in (req.get("speakers") or []) if isinstance(s, dict) and s.get("id")
    ]
    used_vieneu = False

    def _pipe_log(msg: str) -> None:
        try:
            ws_manager.broadcast_log_sync(op_id, msg)
        except Exception:
            pass

    def _pipe_event(payload: Dict[str, Any]) -> None:
        try:
            ws_manager.broadcast_json_sync(payload)
        except Exception:
            pass

    try:
        # STAGE 1: Transcribe
        initial_segments = req.get("initialSegments") or []
        raw_mode = str(req.get("analysisMode") or settings.get("voiceAnalysisMode") or "").strip().lower()
        if raw_mode in ("off", "gender", "diarize"):
            analysis_mode = raw_mode
        else:
            enable_diar = req.get("enableDiarization")
            if enable_diar is None:
                enable_diar = bool(settings.get("diarizationEnabled"))
            analysis_mode = "diarize" if enable_diar else "off"
        num_speakers = req.get("numSpeakers")
        if num_speakers is None:
            num_speakers = settings.get("diarizationNumSpeakers")

        if initial_segments and isinstance(initial_segments, list):
            for idx, s in enumerate(initial_segments):
                seg_obj: Dict[str, Any] = {
                    "id": str(s.get("id") or (idx + 1)),
                    "startTime": float(s.get("startTime", 0.0)),
                    "endTime": float(s.get("endTime", 0.0)),
                    "text": str(s.get("text", "")).strip(),
                    "translation": str(s.get("translation", "")).strip(),
                }
                if s.get("speakerId") is not None:
                    seg_obj["speakerId"] = s.get("speakerId")
                if s.get("speakerMixed") is not None:
                    seg_obj["speakerMixed"] = bool(s.get("speakerMixed"))
                if s.get("gender") is not None:
                    seg_obj["gender"] = s.get("gender")
                if s.get("genderConfidence") is not None:
                    seg_obj["genderConfidence"] = s.get("genderConfidence")
                if s.get("voiceId"):
                    seg_obj["voiceId"] = s.get("voiceId")
                segments.append(seg_obj)
        else:
            transcribe_engine = (req.get("transcribeEngine") or settings.get("transcribeEngine") or "capcut").lower().strip()
            source_lang = req.get("sourceLang") or settings.get("translateSourceLang") or "auto"
            target_lang = req.get("targetLang") or settings.get("translateTargetLang") or "vi"
            _update_pipeline_status(op_id, "transcribe", f"Đang nhận diện giọng nói ({transcribe_engine})...", 15)
            raw_transcribe = await run_action(
                action="transcribe-video",
                data={
                    "videoPath": norm_video_path,
                    "targetLang": target_lang,
                    "sourceLang": source_lang,
                    "transcribeEngine": transcribe_engine,
                    "videoSegments": req.get("videoSegments") or [],
                    "analysisMode": analysis_mode,
                    "enableDiarization": analysis_mode == "diarize",
                    "numSpeakers": num_speakers,
                    "returnMeta": True,
                    "opId": op_id,
                },
                settings=settings,
                on_log=_pipe_log,
                on_event=_pipe_event,
            )
            if isinstance(raw_transcribe, dict):
                raw_items = raw_transcribe.get("segments") or []
                if not speakers and raw_transcribe.get("speakers"):
                    speakers = [dict(s) for s in raw_transcribe["speakers"] if isinstance(s, dict)]
            else:
                raw_items = raw_transcribe or []

            segments = []
            for idx, item in enumerate(raw_items):
                if not isinstance(item, dict):
                    continue
                seg_obj = {
                    "id": str(item.get("id") or (idx + 1)),
                    "startTime": float(item.get("startTime", 0.0)),
                    "endTime": float(item.get("endTime", 0.0)),
                    "text": str(item.get("text", "")).strip(),
                    "translation": str(item.get("translation", "")).strip(),
                }
                if item.get("speakerId") is not None:
                    seg_obj["speakerId"] = item.get("speakerId")
                if item.get("speakerMixed") is not None:
                    seg_obj["speakerMixed"] = bool(item.get("speakerMixed"))
                if item.get("gender") is not None:
                    seg_obj["gender"] = item.get("gender")
                if item.get("genderConfidence") is not None:
                    seg_obj["genderConfidence"] = item.get("genderConfidence")
                segments.append(seg_obj)
            if not segments:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail="Không nhận diện được phân đoạn giọng nói nào trong video nguồn.",
                )

        # STAGE 2: Translate
        target_lang = req.get("targetLang") or settings.get("translateTargetLang") or "vi"
        source_lang = req.get("sourceLang") or settings.get("translateSourceLang") or "auto"
        preset = req.get("preset") or settings.get("translatePromptPreset") or "default"
        provider = str(req.get("provider") or settings.get("translateProvider") or "custom").lower()
        model_key_map = {
            "custom": "customModel",
            "deepseek": "deepseekModel",
            "gemini": "geminiModel",
            "openai": "chatgptModel",
            "grok": "grokModel",
            "groq": "groqModel",
        }
        model_key = model_key_map.get(provider, "deepseekModel")
        model = req.get("model") or settings.get(model_key) or settings.get("deepseekModel") or "deepseek-v4-flash"
        parallel_jobs = int(req.get("parallelJobs") or settings.get("translateParallelJobs") or 1)

        _update_pipeline_status(op_id, "translate", f"Translating {len(segments)} segments...", 35)
        translate_data: Dict[str, Any] = {
            "segments": segments,
            "targetLang": target_lang,
            "source": source_lang,
            "sourceLang": source_lang,
            "preset": preset,
            "model": model,
            "provider": provider,
            "parallelJobs": parallel_jobs,
            "glossary": (
                list(settings.get("globalGlossary") or []) + list(req.get("glossary") or [])
                if isinstance(settings.get("globalGlossary"), list)
                else (req.get("glossary") or [])
            ),
            "bible": req.get("bible"),
            "speakers": speakers,
            "videoPath": norm_video_path,
            "opId": op_id,
        }
        if req.get("polish") is not None:
            translate_data["polish"] = req.get("polish")

        translate_res = await run_action(
            action="translate-segments",
            data=translate_data,
            settings=settings,
            on_log=_pipe_log,
            on_event=_pipe_event,
        )
        if isinstance(translate_res, dict):
            translations = translate_res.get("translations") or []
            ids = translate_res.get("ids") or []
            dubbing_map = translate_res.get("dubbing") or {}
            id_to_trans = {str(tid): str(translations[i]) for i, tid in enumerate(ids) if i < len(translations)}
            for idx, seg in enumerate(segments):
                sid = str(seg["id"])
                trans = id_to_trans.get(sid) or (translations[idx] if idx < len(translations) else "") or seg.get("translation", "")
                seg["translation"] = trans
                seg["subtitleText"] = trans
                seg["dubbingText"] = (dubbing_map.get(sid) if isinstance(dubbing_map, dict) else None) or trans

        # STAGE 3: TTS (VieNeu local GPU and/or PaselSub built-in TTS engines, per-speaker aware)
        raw_voice = req.get("voiceId") or req.get("voice") or settings.get("defaultTtsVoice") or settings.get("ttsVoice") or "bv:vi_female_huong"
        voice_assign_mode = str(req.get("voiceAssignMode") or settings.get("voiceAssignMode") or "single").lower()
        has_segment_gender = any(seg.get("gender") for seg in segments)
        use_speaker_mode = voice_assign_mode == "speaker" or bool(speakers) or has_segment_gender
        default_male_voice = req.get("defaultMaleVoice") or settings.get("defaultMaleVoice")
        default_female_voice = req.get("defaultFemaleVoice") or settings.get("defaultFemaleVoice")
        speaker_voice_map = req.get("speakerVoiceMap") or {}
        speakers_by_id = {str(s["id"]): s for s in speakers if isinstance(s, dict) and s.get("id")}
        tts_speed = float(req.get("ttsSpeed") or settings.get("defaultTtsSpeed") or 1.0)
        voice_id = raw_voice

        total_segs = len(segments)
        vieneu_items: List[Dict[str, Any]] = []
        builtin_items: List[tuple[Dict[str, Any], str]] = []
        for idx, seg in enumerate(segments):
            sid = str(seg.get("id") or (idx + 1))
            resolved_voice = resolve_segment_voice(
                seg,
                speakers_by_id,
                default_voice=raw_voice,
                default_male_voice=default_male_voice,
                default_female_voice=default_female_voice,
                speaker_voice_map=speaker_voice_map,
                use_speaker_mode=use_speaker_mode,
            )
            seg["resolvedVoiceId"] = resolved_voice
            spoken = str(seg.get("dubbingText") or seg.get("translation") or seg.get("text") or ".").strip() or "."
            if _is_vieneu_voice(resolved_voice):
                vieneu_items.append(
                    {
                        "id": sid,
                        "text": spoken,
                        "voiceId": normalize_voice_id(resolved_voice, "Ngọc Huyền"),
                        "destPath": os.path.normpath(os.path.join(tts_dir, f"tts_{sid}.wav")),
                        "speed": tts_speed,
                        "startTime": float(seg.get("startTime", 0.0)),
                        "endTime": float(seg.get("endTime", 0.0)),
                    }
                )
            else:
                builtin_items.append((seg, resolved_voice))

        distinct_voices = len({seg.get("resolvedVoiceId") for seg in segments if seg.get("resolvedVoiceId")})
        tts_label = f"{distinct_voices} giọng theo nhân vật" if distinct_voices > 1 else raw_voice
        _update_pipeline_status(op_id, "tts", f"Đang tổng hợp giọng nói ({tts_label})...", 55)

        done_tts = 0
        if vieneu_items:
            used_vieneu = True
            if op_id in ACTIVE_PIPELINES:
                ACTIVE_PIPELINES[op_id]["ttsEngine"] = "vieneu"
            tts_res = await asyncio.to_thread(generate_tts_batch_sync, items=vieneu_items, op_id=op_id, language=target_lang)
            res_map = {str(r.get("id")): r for r in (tts_res.get("results") or []) if isinstance(r, dict)}
            for seg in segments:
                r = res_map.get(str(seg.get("id")))
                if r and r.get("success"):
                    seg["audioPath"] = r.get("outputPath")
                    seg["audioDuration"] = float(r.get("durationSeconds") or 0.0)
            done_tts += len(vieneu_items)

        if builtin_items:
            if op_id in ACTIVE_PIPELINES and not used_vieneu:
                ACTIVE_PIPELINES[op_id]["ttsEngine"] = "builtin"
            for seg, seg_voice in builtin_items:
                sid = str(seg.get("id"))
                spoken = str(seg.get("dubbingText") or seg.get("translation") or seg.get("text") or ".").strip() or "."
                dest_mp3 = os.path.normpath(os.path.join(tts_dir, f"tts_{sid}.mp3"))
                try:
                    await run_action(
                        action="generate-tts",
                        data={"text": spoken, "voiceId": seg_voice, "outputPath": dest_mp3, "speed": tts_speed, "opId": op_id},
                        settings=settings,
                    )
                    if os.path.exists(dest_mp3) and os.path.getsize(dest_mp3) > 44:
                        seg["audioPath"] = dest_mp3
                except Exception as exc:
                    logger.warning("[Pipeline %s] TTS failed for segment %s (%s): %s", op_id, sid, seg_voice, exc)
                done_tts += 1
                if total_segs > 0:
                    try:
                        await ws_manager.broadcast_op_progress(
                            "tts-batch",
                            op_id,
                            done=done_tts,
                            total=total_segs,
                            pct=round((done_tts / total_segs) * 100.0, 1),
                            stage="tts",
                        )
                    except Exception:
                        pass

        # STAGE 4: Compute Timing Plan
        voice_rate = float(req.get("voiceRate") or req.get("globalVoiceRate") or 1.0)
        fit_mode = req.get("fitMode") or "natural_flow"
        video_segments = req.get("videoSegments") or []
        _update_pipeline_status(op_id, "timing_plan", "Đang tính toán kịch bản khớp thời gian...", 75)

        timing_plan = await run_action(
            action="compute-timing-plan",
            data={
                "segments": segments,
                "totalDuration": media_duration if media_duration > 0 else None,
                "mediaDuration": media_duration if media_duration > 0 else None,
                "globalVoiceRate": voice_rate,
                "videoSegments": video_segments,
                "policy": req.get("policy"),
                "suggestRate": req.get("suggestRate"),
                "voiceId": voice_id,
            },
            settings=settings,
        )

        if req.get("skipExport"):
            _update_pipeline_status(op_id, "done", "Đã hoàn tất nhận dạng, dịch và tạo giọng TTS!", 100)
            return {
                "success": True,
                "opId": op_id,
                "sourceVideo": norm_video_path,
                "outputFilePath": "",
                "sizeBytes": 0,
                "message": "Dubbing pipeline completed (export skipped)",
                "videoDuration": media_duration,
                "segmentsCount": len(segments),
                "timingPlan": timing_plan,
                "segments": segments,
                "speakers": speakers,
                "cancelled": False,
            }

        # STAGE 5: Export Video
        _update_pipeline_status(op_id, "export", f"Đang xuất video hoàn chỉnh ({output_file_path})...", 85)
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
            bg_audio = None

        export_res = await run_action(
            action="export-video",
            data={
                "opId": op_id,
                "sourceVideo": norm_video_path,
                "outputFilePath": output_file_path,
                "segments": segments,
                "videoSegments": video_segments,
                "overlays": req.get("overlays") or [],
                "speed": float(req.get("speed") or 1.0),
                "fitMode": fit_mode,
                "voiceRate": voice_rate,
                "crf": int(req.get("crf") or 18),
                "preset": req.get("exportPreset") or "medium",
                "resolutionH": req.get("resolutionH"),
                "fps": req.get("fps") or meta.get("fps"),
                "bitrateKbps": req.get("bitrateKbps"),
                "codec": req.get("codec") or "h264",
                "container": req.get("container") or "mp4",
                "videoVolume": float(req.get("videoVolume", 0.2)),
                "ttsVolume": float(req.get("ttsVolume", 2.5)),
                "backgroundAudioPath": bg_audio,
                "burnSubtitles": req.get("burnSubtitles", True),
                "burnOverlays": req.get("burnOverlays", True),
                "allowInfeasible": req.get("allowInfeasible", True),
                "ffmpegBinPath": ffmpeg_bin,
                "fontsDir": fonts_dir,
                "composition": req.get("composition"),
                "background": req.get("background"),
            },
            settings=settings,
            on_log=_pipe_log,
            on_event=_pipe_event,
        )

        final_output = (export_res.get("outputFilePath") if isinstance(export_res, dict) else None) or output_file_path
        out_size = os.path.getsize(final_output) if os.path.exists(final_output) else 0
        _update_pipeline_status(op_id, "done", "Quy trình lồng tiếng hoàn tất thành công!", 100)
        return {
            "success": True,
            "opId": op_id,
            "sourceVideo": norm_video_path,
            "outputFilePath": final_output,
            "sizeBytes": out_size,
            "message": "Dubbing pipeline completed successfully",
            "videoDuration": media_duration,
            "segmentsCount": len(segments),
            "timingPlan": timing_plan,
            "segments": segments,
            "speakers": speakers,
            "cancelled": False,
        }
    except ActionCancelledError:
        _remove_partial_output(output_file_path)
        if used_vieneu:
            cancel_tts_op(op_id)
        _update_pipeline_status(op_id, "cancelled", "Tác vụ đã bị hủy", 0)
        return {"success": False, "cancelled": True, "opId": op_id, "outputFilePath": output_file_path}
    except ActionError as exc:
        _remove_partial_output(output_file_path)
        if used_vieneu:
            cancel_tts_op(op_id)
        _update_pipeline_status(op_id, "error", f"Lỗi: {exc.message}", 0)
        code_status = _EXPORT_ERROR_STATUS.get(exc.code, status.HTTP_500_INTERNAL_SERVER_ERROR)
        raise HTTPException(status_code=code_status, detail=_export_error_body(exc.code, exc.message, exc.details))
    except HTTPException:
        _remove_partial_output(output_file_path)
        if used_vieneu:
            cancel_tts_op(op_id)
        raise
    except Exception as exc:
        _remove_partial_output(output_file_path)
        if used_vieneu:
            cancel_tts_op(op_id)
        _update_pipeline_status(op_id, "error", f"Lỗi không xác định: {exc}", 0)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=_export_error_body("PIPELINE_FAILED", f"Lỗi thực thi pipeline: {exc}"),
        )


@router.post("/cancel-pipeline")
async def api_cancel_pipeline(body: Union[CancelPipelineRequest, Dict[str, Any]]):
    data = body.model_dump() if hasattr(body, "model_dump") else dict(body)
    op_id = data.get("opId") or data.get("op_id") or ""
    cancelled = False
    if op_id:
        cancelled = cancel_action(op_id)
        if (ACTIVE_PIPELINES.get(op_id) or {}).get("ttsEngine") == "vieneu":
            cancel_tts_op(op_id)
        _update_pipeline_status(op_id, "cancelled", "Yêu cầu hủy đã được tiếp nhận.", 0)
    return {"status": "cancelled", "opId": op_id, "actionCancelled": cancelled}


@router.get("/pipeline-status/{op_id}")
async def api_pipeline_status(op_id: str):
    return ACTIVE_PIPELINES.get(op_id) or {
        "opId": op_id,
        "status": "unknown",
        "message": "Không tìm thấy thông tin tác vụ.",
    }
