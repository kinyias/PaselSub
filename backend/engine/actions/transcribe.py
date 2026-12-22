"""Video transcription action handler (converted from `em` in `node_helper.js`)."""

from __future__ import annotations

import os
import tempfile
import uuid
from typing import Any, Callable

from ..asr.audio import denoise_audio
from ..asr.bcut import BCutASR, bcut_on_cooldown
from ..asr.capcut import is_on_cooldown
from ..asr.capcut_chunked import transcribe_capcut_chunked, transcribe_capcut_intl_chunked
from ..asr.groq import GroqSTT
from ..asr.selector import choose_asr_engines
from ..helpers import emit_event, get_temp_dir, log_message, unique_temp_token


def transcribe_video(
    data: dict[str, Any],
    settings: dict[str, Any] | None = None,
    log_fn: Callable[[str], None] | None = None,
    event_fn: Callable[[dict[str, Any]], None] | None = None,
) -> list[dict[str, Any]]:
    settings = settings or {}
    video_path = data.get("videoPath")
    source_lang = data.get("sourceLang")
    transcribe_engine = data.get("transcribeEngine") or "auto"
    video_segments = data.get("videoSegments")
    op_id = data.get("opId")
    raw_mode = str(data.get("analysisMode") or "").strip().lower()
    if raw_mode in ("off", "gender", "diarize"):
        analysis_mode = raw_mode
    else:
        analysis_mode = "diarize" if bool(data.get("enableDiarization")) else "off"
    return_meta = bool(data.get("returnMeta") or data.get("includeSpeakers"))

    if not video_path or not os.path.isfile(str(video_path)):
        raise RuntimeError(f"Không tìm thấy file video: {video_path}")

    temp_dir = get_temp_dir(settings)
    denoised_path = os.path.join(temp_dir, f"denoised_{unique_temp_token()}.mp3")
    send_log = log_fn or log_message
    send_event = event_fn or emit_event

    def emit_progress(stage: str, extra: dict[str, Any] | None = None) -> None:
        if op_id:
            payload: dict[str, Any] = {
                "type": "progress",
                "op": "transcribe",
                "opId": op_id,
                "stage": stage,
            }
            if extra:
                payload.update(extra)
            send_event(payload)

    choice = choose_asr_engines(
        transcribe_engine,
        source_lang,
        {"groqApiKey": settings.get("groqApiKey")},
    )
    if choice.get("skipNote"):
        send_log(f"[Transcribe] {choice['skipNote']}")
    if choice.get("autoHint"):
        send_log(f"[Transcribe] {choice['autoHint']}")
    if choice.get("missingGroqKey"):
        raise RuntimeError(
            f'Ngôn ngữ gốc "{source_lang or "auto"}" cần Groq Whisper '
            "(BCut/CapCut chỉ nhận tiếng Trung + tiếng Anh). "
            "Hãy nhập Groq API key ở mục Nhận dạng giọng nói rồi thử lại."
        )

    ffmpeg_bin = settings.get("ffmpegPath") or "ffmpeg"
    engines: list[str] = choice.get("engines") or []
    if engines:
        emit_progress("denoise")
        try:
            denoise_audio(ffmpeg_bin, str(video_path), denoised_path, video_segments)
            send_log("[Transcribe] Audio denoised successfully")
        except Exception as exc:
            send_log(f"[Transcribe] {exc}")
            raise RuntimeError(
                f"Không tạo được file audio cho nhận dạng: {exc}. "
                "Kiểm tra file video còn nguyên và ffmpeg hoạt động, rồi thử lại."
            ) from exc

    segments: list[dict[str, Any]] | None = None
    speakers: list[dict[str, Any]] = []
    engine_errors: list[str] = []
    try:
        if "bcut" in engines and os.path.exists(denoised_path):
            try:
                on_cd, rem = bcut_on_cooldown()
                if on_cd:
                    msg = f"BCut đang cooldown ({rem}s)"
                    send_log(f"[Transcribe] BCut ASR is on cooldown (remaining: {rem}s), skipping...")
                    engine_errors.append(msg)
                else:
                    emit_progress("asr", {"engine": "bcut"})
                    send_log("[Transcribe] Trying BCut ASR...")
                    segments = BCutASR().transcribe(
                        denoised_path,
                        on_status=lambda msg: send_log(f"  {msg}"),
                    )
                    if not segments:
                        engine_errors.append("BCut: không phát hiện lời nói")
                    send_log(f"[Transcribe] BCut ASR success: {len(segments)} segments")
            except Exception as exc:
                send_log(f"[Transcribe] BCut ASR failed: {exc}")
                engine_errors.append(f"BCut: {exc}")

        if not segments and "capcut" in engines and os.path.exists(denoised_path):
            try:
                if is_on_cooldown():
                    msg = "CapCut đang cooldown"
                    send_log("[Transcribe] CapCut ASR is on cooldown, skipping...")
                    engine_errors.append(msg)
                else:
                    emit_progress("asr", {"engine": "capcut"})
                    send_log("[Transcribe] Trying CapCut ASR...")
                    tdid = settings.get("capcutTdid") or str(uuid.uuid4())
                    segments = transcribe_capcut_chunked(
                        denoised_path,
                        ffmpeg_path=ffmpeg_bin,
                        tdid=tdid,
                        on_status=lambda msg: send_log(f"  {msg}"),
                        on_progress=lambda info: emit_progress(
                            "asr",
                            {
                                "engine": "capcut",
                                "done": info.get("done"),
                                "total": info.get("total"),
                            },
                        ),
                        temp_dir=temp_dir,
                    )
                    if not segments:
                        engine_errors.append("CapCut: không phát hiện lời nói")
                    send_log(f"[Transcribe] CapCut ASR success: {len(segments)} segments")
            except Exception as exc:
                send_log(f"[Transcribe] CapCut ASR failed: {exc}")
                engine_errors.append(f"CapCut: {exc}")

        if not segments and "capcut_intl" in engines and os.path.exists(denoised_path):
            try:
                emit_progress("asr", {"engine": "capcut_intl"})
                send_log("[Transcribe] Trying CapCut International ASR...")
                tdid = settings.get("capcutTdid") or ""
                segments = transcribe_capcut_intl_chunked(
                    denoised_path,
                    ffmpeg_path=ffmpeg_bin,
                    tdid=tdid,
                    source_lang=source_lang,
                    on_status=lambda msg: send_log(f"  {msg}"),
                    on_progress=lambda info: emit_progress(
                        "asr",
                        {
                            "engine": "capcut_intl",
                            "done": info.get("done"),
                            "total": info.get("total"),
                        },
                    ),
                    temp_dir=temp_dir,
                )
                if not segments:
                    engine_errors.append("CapCut Quốc tế: không phát hiện lời nói")
                else:
                    send_log(f"[Transcribe] CapCut International ASR success: {len(segments)} segments")
            except Exception as exc:
                send_log(f"[Transcribe] CapCut International ASR failed: {exc}")
                engine_errors.append(f"CapCut Quốc tế: {exc}")

        if not segments and "groq" in engines and os.path.exists(denoised_path):
            if not settings.get("groqApiKey"):
                engine_errors.append("Groq: chưa cấu hình Groq API Key")
            else:
                try:
                    emit_progress("asr", {"engine": "groq"})
                    send_log("[Transcribe] Trying Groq Whisper STT...")
                    lang = source_lang if (source_lang and source_lang != "auto") else None
                    segments = GroqSTT(settings.get("groqApiKey")).transcribe(denoised_path, lang)
                    if not segments:
                        engine_errors.append("Groq: không phát hiện lời nói")
                    send_log(f"[Transcribe] Groq STT success: {len(segments)} segments")
                except Exception as exc:
                    send_log(f"[Transcribe] Groq STT failed: {exc}")
                    engine_errors.append(f"Groq: {exc}")

        if not segments and "whisper_turbo" in engines and os.path.exists(denoised_path):
            try:
                from ..asr.whisper_local import WhisperLocalASR

                emit_progress("asr", {"engine": "whisper_turbo"})
                send_log("[Transcribe] Trying offline Whisper Turbo (sherpa-onnx)...")
                segments = WhisperLocalASR(settings).transcribe(
                    denoised_path,
                    ffmpeg_path=ffmpeg_bin,
                    source_lang=source_lang,
                    on_status=lambda msg: send_log(f"  {msg}"),
                    on_progress=lambda info: emit_progress(
                        "asr",
                        {
                            "engine": "whisper_turbo",
                            "done": info.get("done"),
                            "total": info.get("total"),
                        },
                    ),
                )
                if not segments:
                    engine_errors.append("Whisper Turbo: không phát hiện lời nói")
                else:
                    send_log(f"[Transcribe] Whisper Turbo success: {len(segments)} segments")
            except Exception as exc:
                send_log(f"[Transcribe] Whisper Turbo failed: {exc}")
                engine_errors.append(f"Whisper Turbo: {exc}")

        if segments and len(segments) > 0:
            out_segments: list[dict[str, Any]] = [
                {
                    "id": str(idx + 1),
                    "startTime": seg["startTime"],
                    "endTime": seg["endTime"],
                    "text": seg["text"],
                    "translation": "",
                }
                for idx, seg in enumerate(segments)
            ]
            if analysis_mode in ("gender", "diarize"):
                try:
                    from .diarize import diarize_video

                    emit_progress("diarize", {"engine": "ecapa-tdnn" if analysis_mode == "gender" else "sherpa-onnx"})
                    step_msg = (
                        "[Transcribe] Đang phân biệt Nam / Nữ..."
                        if analysis_mode == "gender"
                        else "[Transcribe] Đang tách nhân vật & phân biệt Nam / Nữ..."
                    )
                    send_log(step_msg)
                    diar_res = diarize_video(
                        {
                            "videoPath": str(video_path),
                            "mode": analysis_mode,
                            "segments": out_segments,
                            "numSpeakers": data.get("numSpeakers"),
                            "threshold": data.get("threshold"),
                            "videoSegments": video_segments,
                            "opId": op_id,
                        },
                        settings=settings,
                        log_fn=send_log,
                        event_fn=send_event,
                    )
                    if isinstance(diar_res, dict):
                        out_segments = diar_res.get("segments") or out_segments
                        speakers = diar_res.get("speakers") or []
                except Exception as exc:
                    send_log(f"[Transcribe] ⚠ Bỏ qua phân tích giọng (không ảnh hưởng phụ đề): {exc}")
            segments = out_segments
    finally:
        try:
            if os.path.exists(denoised_path):
                os.unlink(denoised_path)
        except OSError:
            pass

    if segments and len(segments) > 0:
        emit_progress("done", {"segments": len(segments), "speakers": len(speakers)})
        if return_meta:
            return {"segments": segments, "speakers": speakers}
        return segments

    detail = " | ".join(engine_errors) if engine_errors else f"engines={engines}"
    raise RuntimeError(f"Không có engine ASR nào thành công. Chi tiết: {detail}")
