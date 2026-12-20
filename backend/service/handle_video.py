"""Video & audio processing service for PaselSub backend (pure-Python pipeline, no Node bridge)."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import shutil
import subprocess
import tempfile
import time
from collections import Counter
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

from service.media_service import get_ffmpeg_path, get_ffprobe_path
from service.storage_service import upload_file_to_storage_to

logger = logging.getLogger("service_handle_video")

_DETECTED_GPU_ENCODER: Optional[str] = None
_GPU_CHECK_DONE = False


def detect_best_video_encoder(ffmpeg_bin: Optional[str] = None) -> Tuple[str, List[str]]:
    """Detect best available hardware encoder (NVENC -> QSV -> AMF -> CPU libx264)."""
    global _DETECTED_GPU_ENCODER, _GPU_CHECK_DONE
    if _GPU_CHECK_DONE and _DETECTED_GPU_ENCODER is not None:
        if _DETECTED_GPU_ENCODER == "h264_nvenc":
            return "h264_nvenc", ["-preset", "p4", "-tune", "hq"]
        if _DETECTED_GPU_ENCODER == "h264_qsv":
            return "h264_qsv", ["-preset", "medium"]
        if _DETECTED_GPU_ENCODER == "h264_amf":
            return "h264_amf", ["-quality", "speed"]
        return "libx264", ["-preset", "fast", "-crf", "20"]

    ffmpeg = get_ffmpeg_path(ffmpeg_bin)
    candidates = [
        ("h264_nvenc", ["-preset", "p4", "-tune", "hq"]),
        ("h264_qsv", ["-preset", "medium"]),
        ("h264_amf", ["-quality", "speed"]),
    ]
    for enc, flags in candidates:
        try:
            res = subprocess.run(
                [ffmpeg, "-y", "-f", "lavfi", "-i", "testsrc=size=128x128:rate=1:duration=0.1", "-c:v", enc, *flags, "-f", "null", "-"],
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace", timeout=5,
            )
            if res.returncode == 0:
                _DETECTED_GPU_ENCODER = enc
                _GPU_CHECK_DONE = True
                return enc, flags
        except Exception:
            pass

    _DETECTED_GPU_ENCODER = "libx264"
    _GPU_CHECK_DONE = True
    return "libx264", ["-preset", "fast", "-crf", "20"]


def probe_video_detail(file_path: str, ffmpeg_bin: Optional[str] = None) -> Dict[str, Any]:
    if not os.path.exists(file_path):
        raise FileNotFoundError(f"Không tìm thấy file: {file_path}")
    ffprobe = get_ffprobe_path(ffmpeg_bin)
    res = subprocess.run(
        [ffprobe, "-v", "error", "-show_format", "-show_streams", "-of", "json", file_path],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace", check=True,
    )
    data = json.loads(res.stdout)
    fmt = data.get("format", {})
    streams = data.get("streams", [])
    v_stream = next((s for s in streams if s.get("codec_type") == "video"), None)
    a_stream = next((s for s in streams if s.get("codec_type") == "audio"), None)

    width = height = 0
    fps = 30.0
    v_codec = pix_fmt = ""
    if v_stream:
        width = int(v_stream.get("width", 0) or 0)
        height = int(v_stream.get("height", 0) or 0)
        v_codec = str(v_stream.get("codec_name", "")).lower()
        pix_fmt = str(v_stream.get("pix_fmt", "")).lower()
        r_fps = str(v_stream.get("r_frame_rate", "30/1"))
        if "/" in r_fps:
            num, den = r_fps.split("/", 1)
            try:
                if float(den) > 0:
                    fps = float(num) / float(den)
            except Exception:
                pass
        else:
            try:
                fps = float(r_fps)
            except Exception:
                pass

    return {
        "filePath": file_path,
        "duration": float(fmt.get("duration", 0.0) or 0.0),
        "hasVideo": v_stream is not None,
        "hasAudio": a_stream is not None,
        "width": width,
        "height": height,
        "fps": round(fps, 3),
        "videoCodec": v_codec,
        "pixFmt": pix_fmt,
        "audioCodec": str(a_stream.get("codec_name", "")).lower() if a_stream else "",
        "sampleRate": int(a_stream.get("sample_rate", 44100) or 44100) if a_stream else 44100,
        "channels": int(a_stream.get("channels", 2) or 2) if a_stream else 2,
    }


def normalize_video_format(
    input_video: str,
    output_video: str,
    target_spec: Dict[str, Any],
    ffmpeg_bin: Optional[str] = None,
) -> str:
    ffmpeg = get_ffmpeg_path(ffmpeg_bin)
    enc, flags = detect_best_video_encoder(ffmpeg_bin)
    tw = target_spec.get("width", 1080)
    th = target_spec.get("height", 1920)
    tfps = target_spec.get("fps", 30.0)
    tsr = target_spec.get("sampleRate", 48000)
    vf = f"scale={tw}:{th}:force_original_aspect_ratio=decrease,pad={tw}:{th}:(ow-iw)/2:(oh-ih)/2,fps={tfps},format=yuv420p"

    cmd = [ffmpeg, "-y", "-i", input_video, "-vf", vf, "-c:v", enc, *flags, "-c:a", "aac", "-ar", str(tsr), "-ac", "2", "-b:a", "192k", "-movflags", "+faststart", output_video]
    res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace")
    if res.returncode != 0:
        if enc != "libx264":
            fb = [ffmpeg, "-y", "-i", input_video, "-vf", vf, "-c:v", "libx264", "-preset", "fast", "-crf", "20", "-c:a", "aac", "-ar", str(tsr), "-ac", "2", "-b:a", "192k", "-movflags", "+faststart", output_video]
            res_cpu = subprocess.run(fb, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace")
            if res_cpu.returncode != 0:
                raise RuntimeError(f"Lỗi chuẩn hóa video với CPU: {res_cpu.stderr}")
        else:
            raise RuntimeError(f"Lỗi chuẩn hóa video: {res.stderr}")
    return output_video


def ensure_homogeneous_videos(
    video_paths: List[str],
    temp_dir: str,
    ffmpeg_bin: Optional[str] = None,
    log_callback: Optional[Callable[[str], None]] = None,
) -> List[str]:
    if len(video_paths) <= 1:
        return list(video_paths)
    specs = [probe_video_detail(p, ffmpeg_bin) for p in video_paths]
    dom_res = Counter((s["width"], s["height"]) for s in specs).most_common(1)[0][0]
    dom_fps = Counter(s["fps"] for s in specs).most_common(1)[0][0]
    dom_vcodec = Counter(s["videoCodec"] for s in specs).most_common(1)[0][0]
    dom_acodec = Counter(s["audioCodec"] for s in specs).most_common(1)[0][0]
    majority = {"width": dom_res[0], "height": dom_res[1], "fps": dom_fps, "videoCodec": dom_vcodec, "audioCodec": dom_acodec, "sampleRate": 48000}

    result: List[str] = []
    for idx, (p, spec) in enumerate(zip(video_paths, specs)):
        is_diff = (spec["width"], spec["height"]) != dom_res or abs(spec["fps"] - dom_fps) > 0.5 or spec["videoCodec"] != dom_vcodec or not spec["hasAudio"]
        if is_diff:
            if log_callback:
                log_callback(f"[Đồng bộ format] Video {idx + 1} khác chuẩn, đang render lại...")
            out_path = os.path.join(temp_dir, f"normalized_{idx + 1}_{Path(p).stem}.mp4")
            normalize_video_format(p, out_path, majority, ffmpeg_bin)
            result.append(out_path)
        else:
            result.append(p)
    return result


def concat_videos_stream_copy(video_paths: List[str], output_path: str, ffmpeg_bin: Optional[str] = None) -> str:
    if not video_paths:
        raise ValueError("Danh sách video ghép không được để trống")
    if len(video_paths) == 1:
        shutil.copy2(video_paths[0], output_path)
        return output_path
    ffmpeg = get_ffmpeg_path(ffmpeg_bin)
    os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
    concat_file = os.path.join(os.path.dirname(output_path), f"concat_{time.time_ns()}.txt")
    with open(concat_file, "w", encoding="utf-8") as f:
        for vp in video_paths:
            safe_p = os.path.abspath(vp).replace("'", "'\\''")
            f.write(f"file '{safe_p}'\n")
    try:
        res = subprocess.run(
            [ffmpeg, "-y", "-f", "concat", "-safe", "0", "-i", concat_file, "-c", "copy", "-movflags", "+faststart", output_path],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace",
        )
        if res.returncode != 0:
            raise RuntimeError(f"FFmpeg concat stream copy thất bại: {res.stderr}")
    finally:
        if os.path.exists(concat_file):
            try:
                os.remove(concat_file)
            except OSError:
                pass
    return output_path


def extract_and_concat_clean_audio(
    video_paths: List[str],
    output_audio_path: str,
    target_sample_rate: int = 48000,
    ffmpeg_bin: Optional[str] = None,
) -> str:
    ffmpeg = get_ffmpeg_path(ffmpeg_bin)
    os.makedirs(os.path.dirname(os.path.abspath(output_audio_path)), exist_ok=True)
    inputs: List[str] = []
    parts: List[str] = []
    for i, vp in enumerate(video_paths):
        inputs.extend(["-i", vp])
        parts.append(f"[{i}:a]aresample={target_sample_rate}:async=1000,aformat=sample_fmts=fltp:channel_layouts=stereo[a{i}];")
    fc = "".join(parts) + "".join(f"[a{i}]" for i in range(len(video_paths))) + f"concat=n={len(video_paths)}:v=0:a=1[aout]"
    res = subprocess.run(
        [ffmpeg, "-y", *inputs, "-filter_complex", fc, "-map", "[aout]", "-c:a", "aac", "-b:a", "192k", "-ar", str(target_sample_rate), output_audio_path],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace",
    )
    if res.returncode != 0:
        raise RuntimeError(f"Trích xuất & nối audio thất bại: {res.stderr}")
    return output_audio_path


def create_tts_audio_track(
    segments: List[Dict[str, Any]],
    total_duration: float,
    output_tts_wav: str,
    sample_rate: int = 48000,
    ffmpeg_bin: Optional[str] = None,
) -> str:
    ffmpeg = get_ffmpeg_path(ffmpeg_bin)
    os.makedirs(os.path.dirname(os.path.abspath(output_tts_wav)), exist_ok=True)

    valid_items = []
    for s in segments:
        a_path = s.get("audioPath")
        if a_path and os.path.exists(a_path) and os.path.getsize(a_path) > 44:
            st = float(s.get("plannedStart", s.get("startTime", 0.0)) or 0.0)
            et = float(s.get("plannedEnd", s.get("endTime", 0.0)) or 0.0)
            orig_dur = float(s.get("audioDuration") or 0.0)
            tempo = 1.0
            slot_dur = et - st
            if slot_dur > 0.1 and orig_dur > 0.1 and orig_dur / slot_dur > 1.05:
                tempo = orig_dur / slot_dur
            if s.get("audioTempo"):
                try:
                    tempo = float(s["audioTempo"])
                except (ValueError, TypeError):
                    pass
            valid_items.append((a_path, max(0.0, st), max(0.5, tempo)))

    dur = max(1.0, total_duration)
    if not valid_items:
        subprocess.run(
            [ffmpeg, "-y", "-f", "lavfi", "-i", f"anullsrc=channel_layout=stereo:sample_rate={sample_rate}", "-t", str(dur), "-c:a", "pcm_s16le", output_tts_wav],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True,
        )
        return output_tts_wav

    CHUNK_SIZE = 50
    chunk_wavs: List[str] = []
    temp_dir = os.path.dirname(os.path.abspath(output_tts_wav))
    try:
        for chunk_idx, i in enumerate(range(0, len(valid_items), CHUNK_SIZE)):
            chunk = valid_items[i : i + CHUNK_SIZE]
            chunk_wav = os.path.join(temp_dir, f"_temp_tts_chunk_{chunk_idx}.wav")
            script_path = os.path.join(temp_dir, f"_temp_tts_script_{chunk_idx}.txt")
            cmd = [ffmpeg, "-y"]
            chains = []
            mix_in = []
            for idx, (wav_p, start_t, tempo) in enumerate(chunk):
                cmd.extend(["-i", wav_p])
                delay_ms = int(round(start_t * 1000))
                if abs(tempo - 1.0) >= 0.02:
                    if tempo > 2.0:
                        tf = f"atempo=2.0,atempo={tempo / 2.0:.3f},"
                    elif tempo < 0.5:
                        tf = f"atempo=0.5,atempo={tempo / 0.5:.3f},"
                    else:
                        tf = f"atempo={tempo:.3f},"
                else:
                    tf = ""
                chains.append(f"[{idx}:a]{tf}aresample={sample_rate},adelay={delay_ms}|{delay_ms},volume=1.50[tts{idx}]")
                mix_in.append(f"[tts{idx}]")
            mix = f"{mix_in[0]}anull[aout]" if len(mix_in) == 1 else "".join(mix_in) + f"amix=inputs={len(mix_in)}:duration=longest:dropout_transition=0:normalize=0[aout]"
            with open(script_path, "w", encoding="utf-8") as f:
                f.write(";\n".join(chains) + ";\n" + mix)
            cmd.extend(["-t", str(dur), "-filter_complex_script", script_path, "-map", "[aout]", "-c:a", "pcm_s16le", chunk_wav])
            res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace")
            if os.path.exists(script_path):
                try:
                    os.unlink(script_path)
                except OSError:
                    pass
            if res.returncode != 0:
                raise RuntimeError(f"Lỗi tạo chunk TTS audio: {res.stderr}")
            chunk_wavs.append(chunk_wav)

        if len(chunk_wavs) == 1:
            os.replace(chunk_wavs[0], output_tts_wav)
        else:
            cmd_mix = [ffmpeg, "-y"]
            for cw in chunk_wavs:
                cmd_mix.extend(["-i", cw])
            mf = "".join(f"[{idx}:a]" for idx in range(len(chunk_wavs))) + f"amix=inputs={len(chunk_wavs)}:duration=longest:dropout_transition=0:normalize=0[aout]"
            cmd_mix.extend(["-t", str(dur), "-filter_complex", mf, "-map", "[aout]", "-c:a", "pcm_s16le", output_tts_wav])
            res_final = subprocess.run(cmd_mix, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace")
            if res_final.returncode != 0:
                raise RuntimeError(f"Lỗi ghép các chunks TTS: {res_final.stderr}")
    finally:
        for cw in chunk_wavs:
            if os.path.exists(cw):
                try:
                    os.unlink(cw)
                except OSError:
                    pass
    return output_tts_wav


def mux_video_with_ducked_background_and_tts(
    video_file: str,
    original_audio_file: str,
    tts_audio_file: str,
    output_video_file: str,
    ffmpeg_bin: Optional[str] = None,
) -> str:
    ffmpeg = get_ffmpeg_path(ffmpeg_bin)
    os.makedirs(os.path.dirname(os.path.abspath(output_video_file)), exist_ok=True)
    bg_filter = "volume=eval=frame:volume=if(gte(mod(t\\,1.0)\\,0.9)\\,0\\,0.1)"
    fc = f"[1:a]{bg_filter}[bg];[bg][2:a]amix=inputs=2:duration=first:dropout_transition=2:normalize=0[aout]"
    res = subprocess.run(
        [
            ffmpeg, "-y", "-i", video_file, "-i", original_audio_file, "-i", tts_audio_file,
            "-filter_complex", fc, "-map", "0:v:0", "-map", "[aout]",
            "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
            "-movflags", "+faststart", output_video_file,
        ],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace",
    )
    if res.returncode != 0:
        raise RuntimeError(f"Lỗi khi ghép audio và video stream copy: {res.stderr}")
    return output_video_file


def export_segments_to_srt(segments: List[Dict[str, Any]], field: str = "text") -> str:
    def _fmt(seconds: float) -> str:
        ms = int(round(seconds * 1000))
        hrs, ms = divmod(ms, 3_600_000)
        mins, ms = divmod(ms, 60_000)
        secs, ms = divmod(ms, 1_000)
        return f"{hrs:02d}:{mins:02d}:{secs:02d},{ms:03d}"

    lines = []
    idx = 1
    for seg in segments:
        text = str(seg.get(field) or seg.get("translation") or seg.get("text") or "").strip()
        if not text:
            continue
        st = float(seg.get("plannedStart", seg.get("startTime", 0.0)))
        et = float(seg.get("plannedEnd", seg.get("endTime", 0.0)))
        lines.extend([str(idx), f"{_fmt(st)} --> {_fmt(et)}", text, ""])
        idx += 1
    return "\n".join(lines)


async def execute_dubbing_pipeline_for_stream_copy(
    stream_copy_video_path: str,
    original_audio_path: str,
    output_dubbed_video_path: str,
    op_id: str,
    transcribe_engine: str = "capcut",
    source_lang: str = "auto",
    target_lang: str = "vi",
    preset: str = "default",
    provider: str = "custom",
    model: Optional[str] = None,
    voice_id: str = "Ngọc Huyền",
    tts_speed: float = 1.0,
    voice_rate: float = 1.0,
    fit_mode: str = "natural_flow",
    parallel_jobs: int = 6,
    temp_dir: Optional[str] = None,
    log_callback: Optional[Callable[[str], None]] = None,
    progress_callback: Optional[Callable[[str, int, str], None]] = None,
    upload_to_storage: bool = False,
) -> Dict[str, Any]:
    """Run full dubbing pipeline on a stream-copied video using pure-Python PaselSub actions."""
    from core.action_runner import run_action
    from service.setting import load_transcript_settings
    from service.vieneu_tts import generate_tts_batch_sync, normalize_voice_id

    from engine.helpers import get_temp_dir

    settings = load_transcript_settings()
    ffmpeg_bin = settings.get("ffmpegPath") or "ffmpeg"
    work_dir = temp_dir or tempfile.mkdtemp(prefix=f"pipeline_{op_id}_", dir=get_temp_dir(settings))
    tts_dir = os.path.join(work_dir, "tts")
    os.makedirs(tts_dir, exist_ok=True)

    v_info = probe_video_detail(stream_copy_video_path, ffmpeg_bin)
    media_duration = v_info.get("duration", 0.0)

    if progress_callback:
        progress_callback("transcribe", 10, f"Đang nhận diện giọng nói ({transcribe_engine})...")
    transcribe_input = original_audio_path if (original_audio_path and os.path.exists(original_audio_path)) else stream_copy_video_path
    raw_transcribe = await run_action(
        action="transcribe-video",
        data={
            "videoPath": transcribe_input,
            "targetLang": target_lang,
            "sourceLang": source_lang,
            "transcribeEngine": transcribe_engine,
            "videoSegments": [],
            "opId": op_id,
        },
        settings=settings,
    )
    segments = [
        {
            "id": str(item.get("id") or (idx + 1)),
            "startTime": float(item.get("startTime", 0.0)),
            "endTime": float(item.get("endTime", 0.0)),
            "text": str(item.get("text", "")).strip(),
            "translation": str(item.get("translation", "")).strip(),
        }
        for idx, item in enumerate(raw_transcribe or [])
        if isinstance(item, dict)
    ]
    if not segments:
        raise RuntimeError("Không nhận diện được lời thoại nào trong video.")

    storage_urls = {"originalSrtUrl": "", "translatedSrtUrl": "", "dubbedVideoUrl": ""}
    if upload_to_storage:
        orig_srt = os.path.join(work_dir, "srt_original.srt")
        with open(orig_srt, "w", encoding="utf-8") as f:
            f.write(export_segments_to_srt(segments, field="text"))
        try:
            up = upload_file_to_storage_to(orig_srt)
            storage_urls["originalSrtUrl"] = up.get("url", "")
        except Exception as exc:
            logger.warning("Upload srt_original failed: %s", exc)

    if progress_callback:
        progress_callback("translate", 35, f"Đang dịch {len(segments)} câu sang '{target_lang}'...")
    actual_model = model or (settings.get("customModel") if provider == "custom" else settings.get("deepseekModel")) or "deepseek-v4-flash"
    translate_res = await run_action(
        action="translate-segments",
        data={
            "segments": segments,
            "targetLang": target_lang,
            "source": source_lang,
            "sourceLang": source_lang,
            "preset": preset,
            "model": actual_model,
            "provider": provider,
            "parallelJobs": parallel_jobs,
            "glossary": [],
            "bible": None,
            "speakers": [],
            "opId": op_id,
        },
        settings=settings,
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

    norm_voice = normalize_voice_id(voice_id, "Ngọc Huyền")
    if progress_callback:
        progress_callback("tts", 55, f"Đang tạo TTS {len(segments)} câu ({norm_voice})...")
    tts_items = [
        {
            "id": str(seg.get("id") or (idx + 1)),
            "text": str(seg.get("dubbingText") or seg.get("translation") or seg.get("text") or ".").strip() or ".",
            "voiceId": norm_voice,
            "destPath": os.path.normpath(os.path.join(tts_dir, f"tts_{seg.get('id') or (idx + 1)}.wav")),
            "speed": tts_speed,
            "startTime": float(seg.get("startTime", 0.0)),
            "endTime": float(seg.get("endTime", 0.0)),
        }
        for idx, seg in enumerate(segments)
    ]
    tts_res = await asyncio.to_thread(generate_tts_batch_sync, items=tts_items, op_id=op_id, language=target_lang)
    res_map = {str(r.get("id")): r for r in (tts_res.get("results") or []) if isinstance(r, dict)}
    for seg in segments:
        sid = str(seg.get("id"))
        r = res_map.get(sid)
        if r and r.get("success"):
            seg["audioPath"] = r.get("outputPath")
            seg["audioDuration"] = float(r.get("durationSeconds") or 0.0)

    if progress_callback:
        progress_callback("timing_plan", 75, "Đang tính toán đồng bộ nhịp điệu...")
    try:
        timing_plan = await run_action(
            action="compute-timing-plan",
            data={
                "segments": segments,
                "totalDuration": media_duration if media_duration > 0 else None,
                "mediaDuration": media_duration if media_duration > 0 else None,
                "globalVoiceRate": voice_rate,
                "videoSegments": [],
                "voiceId": norm_voice,
            },
            settings=settings,
        )
        if isinstance(timing_plan, dict) and "units" in timing_plan:
            units_map = {str(u.get("unitId") or u.get("id")): u for u in timing_plan["units"] if isinstance(u, dict)}
            for seg in segments:
                u = units_map.get(str(seg.get("id")))
                if u:
                    seg["plannedStart"] = u.get("plannedStart", seg.get("startTime"))
                    seg["plannedEnd"] = u.get("plannedEnd", seg.get("endTime"))
                    seg["audioTempo"] = u.get("audioTempo", 1.0)
    except Exception as exc:
        logger.warning("Timing plan warning: %s", exc)

    if progress_callback:
        progress_callback("export", 90, "Đang ghép audio và video...")
    tts_track_wav = os.path.join(work_dir, "full_tts_track.wav")
    create_tts_audio_track(segments, media_duration, tts_track_wav, sample_rate=48000, ffmpeg_bin=ffmpeg_bin)
    mux_video_with_ducked_background_and_tts(stream_copy_video_path, original_audio_path, tts_track_wav, output_dubbed_video_path, ffmpeg_bin)

    if upload_to_storage and os.path.exists(output_dubbed_video_path):
        try:
            up_vid = upload_file_to_storage_to(output_dubbed_video_path)
            storage_urls["dubbedVideoUrl"] = up_vid.get("url", "")
        except Exception as exc:
            logger.warning("Upload dubbed video failed: %s", exc)

    if progress_callback:
        progress_callback("completed", 100, "Hoàn tất lồng tiếng!")
    if log_callback:
        log_callback(f"[Dubbing Pipeline] Hoàn tất: {output_dubbed_video_path}")

    return {
        "success": True,
        "outputFilePath": output_dubbed_video_path,
        "segmentsCount": len(segments),
        "duration": media_duration,
        "segments": segments,
        "storageTo": storage_urls,
    }
