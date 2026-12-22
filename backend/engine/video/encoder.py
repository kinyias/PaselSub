"""FFmpeg/FFprobe probing, hardware encoder detection, progress runner & TTS premixing."""

from __future__ import annotations

import json
import math
import os
import re
import shutil
import struct
import subprocess
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable

from .exporter import build_atempo_chain, build_trim_fade_out, compute_tts_clip_placement

_ENCODER_CACHE_FILE = os.path.join(tempfile.gettempdir(), "paselsub_video_encoder.json")
_HW_CACHE_TTL_MS = 86_400_000
_CPU_CACHE_TTL_MS = 1_800_000
_alimiter_cache: dict[str, dict[str, bool]] = {}
_alimiter_lock = threading.Lock()
_temp_seq = 0


def _unique_id() -> str:
    global _temp_seq
    _temp_seq += 1
    return f"p{os.getpid()}_{int(time.time() * 1000)}_{_temp_seq}"


def _no_window_kwargs() -> dict[str, Any]:
    if hasattr(subprocess, "CREATE_NO_WINDOW"):
        return {"creationflags": subprocess.CREATE_NO_WINDOW}
    return {}


def ffprobe_bin_from_ffmpeg(ffmpeg_bin: str | None) -> str:
    if not ffmpeg_bin or ffmpeg_bin == "ffmpeg":
        return "ffprobe"
    dirname = os.path.dirname(ffmpeg_bin)
    base = os.path.basename(ffmpeg_bin).lower()
    if base in ("ffmpeg.exe", "ffmpeg"):
        probe_name = "ffprobe.exe" if base.endswith(".exe") else "ffprobe"
        return os.path.join(dirname, probe_name)
    return "ffprobe"


def _exec_capture(binary: str, args: list[str]) -> str:
    proc = subprocess.run(
        [binary, *args],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        **_no_window_kwargs(),
    )
    if proc.returncode != 0:
        err = RuntimeError(proc.stderr or f"{binary} exited with {proc.returncode}")
        err.stderr = proc.stderr  # type: ignore[attr-defined]
        raise err
    return proc.stdout or ""


def is_ffmpeg_resource_exhaustion(err: Exception | None) -> bool:
    combined = f"{getattr(err, 'stderr', '') or ''}\n{err or ''}"
    return bool(
        re.search(
            r"pthread_create|Resource temporarily unavailable|Cannot allocate memory|Error creating thread",
            combined,
            re.I,
        )
    )


def probe_alimiter_caps(
    ffmpeg_bin: str | None, log_fn: Callable[[str], None] | None = None
) -> dict[str, bool]:
    key = ffmpeg_bin or "ffmpeg"
    with _alimiter_lock:
        if key in _alimiter_cache:
            return _alimiter_cache[key]
    try:
        out = _exec_capture(key, ["-hide_banner", "-h", "filter=alimiter"])
        if re.search(r"unknown filter|no such filter", out, re.I):
            caps = {"hasAlimiter": False, "hasLatency": False}
        else:
            caps = {
                "hasAlimiter": True,
                "hasLatency": bool(re.search(r"(^|\n)\s*latency\s+<", out)),
            }
    except Exception as exc:
        caps = {"hasAlimiter": False, "hasLatency": False}
        if log_fn:
            log_fn(f'[export] alimiter probe failed for "{key}": {exc}')
    if log_fn:
        if caps["hasAlimiter"] and not caps["hasLatency"]:
            log_fn("[export] ffmpeg alimiter has no 'latency' option (pre-5.0) — omitting latency compensation")
        elif not caps["hasAlimiter"]:
            log_fn("[export] ffmpeg lacks the alimiter filter — exporting without the output peak limiter")
    with _alimiter_lock:
        _alimiter_cache[key] = caps
    return caps


def probe_duration(file_path: str, ffprobe_bin: str) -> float:
    try:
        out = _exec_capture(
            ffprobe_bin,
            ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", file_path],
        )
        return float(out.strip())
    except Exception:
        return math.nan


def probe_media_info(
    file_path: str, ffprobe_bin: str, log_fn: Callable[[str], None] | None = None
) -> dict[str, Any]:
    try:
        raw = _exec_capture(
            ffprobe_bin,
            ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", file_path],
        )
        data = json.loads(raw or "{}")
        streams = data.get("streams") if isinstance(data.get("streams"), list) else []
        vstream = next((s for s in streams if s.get("codec_type") == "video"), {})
        astream = next((s for s in streams if s.get("codec_type") == "audio"), None)
        try:
            dur = float((data.get("format") or {}).get("duration"))
        except (TypeError, ValueError):
            dur = math.nan
        fps = 0.0
        rate = vstream.get("avg_frame_rate") or vstream.get("r_frame_rate") or ""
        if "/" in rate:
            parts = rate.split("/")
            try:
                num, den = float(parts[0]), float(parts[1])
                if math.isfinite(num) and math.isfinite(den) and den != 0:
                    fps = num / den
            except ValueError:
                pass
        else:
            try:
                fps = float(rate)
            except ValueError:
                fps = 0.0
        w = vstream.get("width")
        h = vstream.get("height")
        return {
            "duration": dur if math.isfinite(dur) else math.nan,
            "width": w if isinstance(w, (int, float)) and math.isfinite(w) else 1920,
            "height": h if isinstance(h, (int, float)) and math.isfinite(h) else 1080,
            "fps": fps if math.isfinite(fps) else 0.0,
            "hasAudio": astream is not None,
        }
    except Exception as exc:
        if log_fn:
            log_fn(f"[Export] ffprobe media probe failed: {exc}")
        raise RuntimeError(
            f"Không đọc được thông tin video nguồn ({os.path.basename(str(file_path))}) "
            "— file có thể hỏng hoặc định dạng không được hỗ trợ. Thử mở lại video hoặc chuyển mã sang MP4 rồi xuất lại."
        ) from exc


def _probe_encoder(ffmpeg_bin: str, enc_name: str) -> None:
    _exec_capture(
        ffmpeg_bin,
        [
            "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", "color=black:s=256x256:d=0.3:r=30",
            "-frames:v", "8", "-c:v", enc_name, "-f", "null", "-",
        ],
    )


def detect_video_encoder(ffmpeg_bin: str, codec: str = "h264") -> dict[str, str]:
    c = "hevc" if codec == "hevc" else "h264"
    if c == "hevc":
        candidates = [
            {"name": "hevc_nvenc", "label": "NVIDIA GPU (NVENC, HEVC)"},
            {"name": "hevc_qsv", "label": "Intel GPU (QuickSync, HEVC)"},
            {"name": "hevc_amf", "label": "AMD GPU (AMF, HEVC)"},
        ]
        fallback = {"name": "libx265", "label": "CPU (libx265, all cores)"}
    else:
        candidates = [
            {"name": "h264_nvenc", "label": "NVIDIA GPU (NVENC)"},
            {"name": "h264_qsv", "label": "Intel GPU (QuickSync)"},
            {"name": "h264_amf", "label": "AMD GPU (AMF)"},
        ]
        fallback = {"name": "libx264", "label": "CPU (libx264, all cores)"}

    try:
        with open(_ENCODER_CACHE_FILE, "r", encoding="utf-8") as f:
            cached = json.load(f)
        is_cpu = cached and cached.get("encoder", {}).get("name") == fallback["name"]
        ttl = _CPU_CACHE_TTL_MS if is_cpu else _HW_CACHE_TTL_MS
        if (
            cached
            and cached.get("ffmpegBin") == ffmpeg_bin
            and (cached.get("codec") or "h264") == c
            and cached.get("encoder")
            and (time.time() * 1000 - cached.get("ts", 0)) < ttl
        ):
            if is_cpu:
                return cached["encoder"]
            try:
                _probe_encoder(ffmpeg_bin, cached["encoder"]["name"])
                return cached["encoder"]
            except Exception:
                pass
    except Exception:
        pass

    chosen = fallback
    for cand in candidates:
        try:
            _probe_encoder(ffmpeg_bin, cand["name"])
            chosen = cand
            break
        except Exception:
            pass

    try:
        with open(_ENCODER_CACHE_FILE, "w", encoding="utf-8") as f:
            json.dump({"ffmpegBin": ffmpeg_bin, "codec": c, "encoder": chosen, "ts": time.time() * 1000}, f)
    except Exception:
        pass
    return chosen


_ENC_LIST_CACHE: dict[tuple[str, str], tuple[float, list[dict[str, Any]]]] = {}


def list_available_encoders(ffmpeg_bin: str, codec: str = "h264") -> list[dict[str, Any]]:
    """Probe and return available hardware/CPU encoders for the given codec."""
    c = "hevc" if codec == "hevc" else "h264"
    key = (ffmpeg_bin or "ffmpeg", c)
    now = time.time()
    cached = _ENC_LIST_CACHE.get(key)
    if cached and (now - cached[0]) < 3600:
        return cached[1]

    if c == "hevc":
        candidates = [
            {"id": "nvenc", "name": "hevc_nvenc", "label": "NVIDIA GPU (NVENC HEVC)", "isGpu": True},
            {"id": "qsv", "name": "hevc_qsv", "label": "Intel GPU (QuickSync HEVC)", "isGpu": True},
            {"id": "amf", "name": "hevc_amf", "label": "AMD GPU (AMF HEVC)", "isGpu": True},
            {"id": "cpu", "name": "libx265", "label": "CPU (libx265)", "isGpu": False},
        ]
    else:
        candidates = [
            {"id": "nvenc", "name": "h264_nvenc", "label": "NVIDIA GPU (NVENC H.264)", "isGpu": True},
            {"id": "qsv", "name": "h264_qsv", "label": "Intel GPU (QuickSync H.264)", "isGpu": True},
            {"id": "amf", "name": "h264_amf", "label": "AMD GPU (AMF H.264)", "isGpu": True},
            {"id": "cpu", "name": "libx264", "label": "CPU (libx264)", "isGpu": False},
        ]

    out: list[dict[str, Any]] = []
    for cand in candidates:
        avail = not cand["isGpu"]
        if cand["isGpu"]:
            try:
                _probe_encoder(ffmpeg_bin, cand["name"])
                avail = True
            except Exception:
                avail = False
        out.append({**cand, "available": avail})

    _ENC_LIST_CACHE[key] = (now, out)
    return out


def resolve_video_encoder(
    ffmpeg_bin: str,
    codec: str = "h264",
    encoder_pref: str = "auto",
) -> dict[str, str]:
    """Resolve explicit encoder preference (`auto | nvenc | qsv | amf | cpu`)."""
    c = "hevc" if codec == "hevc" else "h264"
    pref = str(encoder_pref or "auto").strip().lower()
    if pref == "auto":
        return detect_video_encoder(ffmpeg_bin, c)
    if pref == "cpu":
        sw = "libx265" if c == "hevc" else "libx264"
        return {"name": sw, "label": f"CPU ({sw}, all cores)"}
    enc_map = {
        "nvenc": ("hevc_nvenc" if c == "hevc" else "h264_nvenc", f"NVIDIA GPU (NVENC, {c.upper()})"),
        "qsv": ("hevc_qsv" if c == "hevc" else "h264_qsv", f"Intel GPU (QuickSync, {c.upper()})"),
        "amf": ("hevc_amf" if c == "hevc" else "h264_amf", f"AMD GPU (AMF, {c.upper()})"),
    }
    if pref not in enc_map:
        return detect_video_encoder(ffmpeg_bin, c)
    name, label = enc_map[pref]
    try:
        _probe_encoder(ffmpeg_bin, name)
        return {"name": name, "label": label}
    except Exception as exc:
        raise RuntimeError(
            f"Bộ mã hóa GPU {label} không khả dụng trên máy này. Hãy chọn Tự động hoặc CPU."
        ) from exc


def build_video_encoder_args(
    encoder_name: str,
    crf: int,
    preset: str,
    bitrate_kbps: int | None = None,
) -> list[str]:
    br = round(bitrate_kbps) if (isinstance(bitrate_kbps, (int, float)) and math.isfinite(bitrate_kbps) and bitrate_kbps > 0) else None
    br_args = (f"{br}k", f"{br}k", f"{br * 2}k") if br else None

    if encoder_name in ("h264_nvenc", "hevc_nvenc"):
        pmap = {
            "ultrafast": "p1", "superfast": "p2", "veryfast": "p2",
            "faster": "p3", "fast": "p3", "medium": "p4",
            "slow": "p6", "slower": "p7", "veryslow": "p7",
        }
        base = ["-c:v", encoder_name, "-preset", pmap.get(preset, "p4"), "-rc", "vbr"]
        if br_args:
            return [*base, "-b:v", br_args[0], "-maxrate", br_args[1]]
        return [*base, "-cq", str(crf), "-b:v", "0"]

    if encoder_name in ("h264_qsv", "hevc_qsv"):
        base = ["-c:v", encoder_name, "-preset", preset]
        if br_args:
            return [*base, "-b:v", br_args[0], "-maxrate", br_args[1]]
        return [*base, "-global_quality", str(crf)]

    if encoder_name in ("h264_amf", "hevc_amf"):
        base = ["-c:v", encoder_name, "-quality", "balanced"]
        if br_args:
            return [*base, "-rc", "vbr_peak", "-b:v", br_args[0], "-maxrate", br_args[1]]
        return [*base, "-rc", "cqp", "-qp_i", str(crf), "-qp_p", str(crf)]

    sw = "libx265" if encoder_name == "libx265" else "libx264"
    if br_args:
        return ["-c:v", sw, "-preset", preset, "-b:v", br_args[0], "-maxrate", br_args[1], "-bufsize", br_args[2], "-threads", "0"]
    return ["-c:v", sw, "-preset", preset, "-crf", str(crf), "-threads", "0"]


def _parse_out_time(kv: dict[str, str]) -> float:
    raw = kv.get("out_time_ms") or kv.get("out_time_us") or ""
    try:
        v = float(raw)
        if math.isfinite(v) and v > 0:
            return v / 1_000_000.0
    except ValueError:
        pass
    m = re.match(r"^(\d+):(\d+):(\d+(?:\.\d+)?)$", str(kv.get("out_time") or ""))
    if m:
        return int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
    return 0.0


def run_ffmpeg_with_progress(
    ffmpeg_bin: str,
    args: list[str],
    op_id: str,
    output_file_path: str,
    filter_script_path: str | None = None,
    expected_duration: float = 0,
    extra_cleanup_paths: list[str] | None = None,
    keep_temp_on_fail: bool = False,
    encoder_label: str = "",
    log_fn: Callable[[str], None] | None = None,
    event_fn: Callable[[dict[str, Any]], None] | None = None,
) -> None:
    def cleanup_temps() -> None:
        for p in [filter_script_path, *(extra_cleanup_paths or [])]:
            if p and os.path.exists(p):
                try:
                    os.unlink(p)
                except OSError:
                    pass

    proc = subprocess.Popen(
        [ffmpeg_bin, *args],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
        **_no_window_kwargs(),
    )
    kv: dict[str, str] = {}
    stderr_tail: list[str] = []
    last_prog = [0.0]
    last_log = [0.0]

    def emit_progress(force: bool = False) -> None:
        now = time.monotonic()
        if not force and now - last_prog[0] < 0.5:
            return
        last_prog[0] = now
        ot = _parse_out_time(kv)
        pct = max(0.0, min(100.0, (ot / expected_duration) * 100.0)) if expected_duration > 0 else 0.0
        if event_fn:
            event_fn(
                {
                    "type": "progress",
                    "op": "export",
                    "opId": op_id,
                    "pct": pct,
                    "outTime": ot,
                    "fps": kv.get("fps") or "",
                    "speed": kv.get("speed") or "",
                    "encoder": encoder_label,
                }
            )

    def read_stderr() -> None:
        assert proc.stderr is not None
        batch: list[str] = []
        for line in proc.stderr:
            clean = line.rstrip("\r\n")
            stderr_tail.append(clean)
            if len(stderr_tail) > 200:
                del stderr_tail[0]
            if clean:
                batch.append(clean)
            now = time.monotonic()
            if batch and now - last_log[0] >= 0.5:
                last_log[0] = now
                for entry in batch[-8:]:
                    msg = f"[Export][ffmpeg] {entry}"
                    if log_fn:
                        log_fn(msg)
                    if event_fn:
                        event_fn({"type": "log", "op": "export", "opId": op_id, "message": msg + "\n"})
                batch.clear()
        for entry in batch[-8:]:
            msg = f"[Export][ffmpeg] {entry}"
            if log_fn:
                log_fn(msg)
            if event_fn:
                event_fn({"type": "log", "op": "export", "opId": op_id, "message": msg + "\n"})

    t_err = threading.Thread(target=read_stderr, daemon=True)
    t_err.start()
    try:
        assert proc.stdout is not None
        for line in proc.stdout:
            line = line.strip()
            if "=" not in line:
                continue
            k, v = line.split("=", 1)
            kv[k.strip()] = v.strip()
            if k.strip() == "progress":
                emit_progress(v.strip() == "end")
        rc = proc.wait()
        t_err.join(timeout=2.0)
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass
        if not keep_temp_on_fail:
            cleanup_temps()
        if output_file_path and os.path.exists(output_file_path):
            try:
                os.unlink(output_file_path)
            except OSError:
                pass
        raise

    if rc == 0:
        cleanup_temps()
        if event_fn:
            event_fn(
                {
                    "type": "progress",
                    "op": "export",
                    "opId": op_id,
                    "pct": 100,
                    "outTime": expected_duration or _parse_out_time(kv),
                    "fps": kv.get("fps") or "",
                    "speed": kv.get("speed") or "",
                    "encoder": encoder_label,
                }
            )
        return

    if not keep_temp_on_fail:
        cleanup_temps()
    if output_file_path and os.path.exists(output_file_path):
        try:
            os.unlink(output_file_path)
        except OSError:
            pass
    tail_txt = "\n".join(stderr_tail)[-12000:]
    raise RuntimeError(tail_txt or f"FFmpeg exited with code {rc}")


def _wav_data_duration(path: str, sample_rate: int, channels: int, bytes_per_sample: int) -> float | None:
    try:
        with open(path, "rb") as f:
            hdr = f.read(12)
            if len(hdr) != 12 or hdr[0:4] != b"RIFF" or hdr[8:12] != b"WAVE":
                return None
            file_size = os.fstat(f.fileno()).st_size
            pos = 12
            while pos + 8 <= file_size:
                f.seek(pos)
                ch = f.read(8)
                if len(ch) != 8:
                    return None
                tag = ch[0:4]
                sz = struct.unpack("<I", ch[4:8])[0]
                if tag == b"data":
                    if sz == 0xFFFFFFFF or pos + 8 + sz > file_size:
                        sz = file_size - pos - 8
                    return sz / (sample_rate * channels * bytes_per_sample)
                pos += 8 + sz + (sz % 2)
    except Exception:
        return None
    return None


def _write_silence_wav(path: str, frames: int, sr: int = 44100, frame_bytes: int = 4) -> None:
    data_size = frames * frame_bytes
    hdr = struct.pack(
        "<4sI4s4sIHHIIHH4sI",
        b"RIFF", 36 + data_size, b"WAVE", b"fmt ", 16, 1, 2,
        sr, sr * frame_bytes, frame_bytes, 16, b"data", data_size,
    )
    chunk = b"\x00" * min(data_size, 4_194_304)
    with open(path, "wb") as f:
        f.write(hdr)
        rem = data_size
        while rem > 0:
            n = min(rem, len(chunk))
            f.write(chunk[:n])
            rem -= n


def _slice_wav(src: str, dst: str, drop_head_frames: int = 0, drop_tail_frames: int = 0, frame_bytes: int = 4) -> str:
    with open(src, "rb") as f:
        buf = f.read()
    pos = 12
    while pos + 8 <= len(buf):
        tag = buf[pos : pos + 4]
        sz = struct.unpack_from("<I", buf, pos + 4)[0]
        if tag == b"data":
            raw = buf[pos + 8 : pos + 8 + sz]
            if drop_tail_frames > 0:
                cut = min(drop_tail_frames * frame_bytes, sz)
                new_data = raw[: sz - cut]
            elif drop_head_frames > 0:
                cut = min(drop_head_frames * frame_bytes, sz)
                new_data = raw[cut:]
            else:
                new_data = raw
            hdr = bytearray(buf[: pos + 8])
            struct.pack_into("<I", hdr, 4, 36 + len(new_data))
            struct.pack_into("<I", hdr, pos + 4, len(new_data))
            with open(dst, "wb") as out:
                out.write(hdr)
                out.write(new_data)
            return dst
        pos += 8 + sz + (sz % 2)
    return src


def premix_tts_clips(
    segments: list[dict[str, Any]],
    plan: dict[str, Any] | None,
    speed: float,
    fit_mode: str,
    ffmpeg_bin: str,
    log_fn: Callable[[str], None] | None = None,
    temp_dir: str | None = None,
) -> str | None:
    sr = 44100
    frame_bytes = 4
    piece_by_id = (
        {p["id"]: p for p in plan["pieces"] if p.get("id") is not None}
        if (plan and plan.get("pieces"))
        else None
    )
    pieces = plan["pieces"] if piece_by_id is not None else None

    clips: list[dict[str, Any]] = []
    for seg in segments:
        ap = seg.get("audioPath")
        if not ap or not os.path.exists(ap):
            continue
        pl = compute_tts_clip_placement(seg, {"pieceById": piece_by_id, "pieces": pieces, "speed": speed, "fitMode": fit_mode})
        ad = seg.get("audioDuration")
        exp = (ad / pl["tempo"]) if (isinstance(ad, (int, float)) and math.isfinite(ad) and ad > 0) else None
        if pl["trimDuration"] is not None and exp is not None:
            exp = min(exp, pl["trimDuration"])
        clips.append({"src": ap, "startSec": pl["delayMs"] / 1000.0, "tempo": pl["tempo"], "trimDuration": pl["trimDuration"], "expectedDur": exp})

    if not clips:
        return None
    clips.sort(key=lambda c: c["startSec"])
    base_tmp = temp_dir or tempfile.gettempdir()
    os.makedirs(base_tmp, exist_ok=True)
    tmp_dir = tempfile.mkdtemp(prefix="ag_ttsmix_", dir=base_tmp)
    try:
        single_thr = ["-threads", "1", "-filter_complex_threads", "1"]

        def norm_filter(c: dict[str, Any]) -> str:
            parts: list[str] = []
            if c["tempo"] != 1:
                parts.append(build_atempo_chain(c["tempo"]))
            if c["trimDuration"] is not None:
                parts.append(f"atrim=duration={c['trimDuration']:.3f}")
                parts.append(build_trim_fade_out(c["trimDuration"]))
            parts.extend([f"aresample={sr}", "aformat=sample_fmts=s16:channel_layouts=stereo"])
            return ",".join(parts)

        serial_mode = [False]
        mode_lock = threading.Lock()

        def norm_one(c: dict[str, Any]) -> None:
            for attempt in range(3):
                try:
                    _exec_capture(
                        ffmpeg_bin,
                        ["-y", "-hide_banner", "-loglevel", "error", *single_thr, "-i", c["src"], "-af", norm_filter(c), "-c:a", "pcm_s16le", c["normPath"]],
                    )
                    return
                except Exception as exc:
                    if not is_ffmpeg_resource_exhaustion(exc) or attempt >= 2:
                        raise
                    time.sleep((attempt + 1) * 1.5)

        batches = [clips[i : i + 15] for i in range(0, len(clips), 15)]

        def run_batch(pair: tuple[int, list[dict[str, Any]]]) -> None:
            bi, batch = pair
            for j, c in enumerate(batch):
                c["normPath"] = os.path.join(tmp_dir, f"clip_{bi}_{j}.wav")
            done = False
            if not serial_mode[0]:
                cmd = ["-y", "-hide_banner", "-loglevel", "error", *single_thr]
                fc_parts: list[str] = []
                for j, c in enumerate(batch):
                    cmd.extend(["-i", c["src"]])
                    fc_parts.append(f"[{j}:a]{norm_filter(c)}[o{j}]")
                script_p = os.path.join(tmp_dir, f"norm_{bi}.txt")
                with open(script_p, "w", encoding="utf-8") as f:
                    f.write("; ".join(fc_parts))
                cmd.extend(["-filter_complex_script", script_p])
                for j, c in enumerate(batch):
                    cmd.extend(["-map", f"[o{j}]", "-c:a", "pcm_s16le", c["normPath"]])
                try:
                    _exec_capture(ffmpeg_bin, cmd)
                    done = True
                except Exception as exc:
                    if not is_ffmpeg_resource_exhaustion(exc):
                        raise
                    with mode_lock:
                        if not serial_mode[0] and log_fn:
                            log_fn("[Export] ⚠️ Máy đang cạn tài nguyên hệ thống — chuyển sang chuẩn hoá từng clip TTS một...")
                        serial_mode[0] = True
            if not done:
                for c in batch:
                    norm_one(c)
            for c in batch:
                c["actualDur"] = _wav_data_duration(c["normPath"], sr, 2, 2)

        if log_fn:
            log_fn(f"[Export] Normalizing {len(clips)} TTS clips ({len(batches)} batches)...")
        with ThreadPoolExecutor(max_workers=min(4, len(batches))) as pool:
            list(pool.map(run_batch, enumerate(batches)))

        ffprobe_bin = ffprobe_bin_from_ffmpeg(ffmpeg_bin)
        for c in clips:
            if c.get("actualDur") is None or not math.isfinite(c["actualDur"]):
                d = probe_duration(c["normPath"], ffprobe_bin)
                c["actualDur"] = d if (math.isfinite(d) and d > 0) else (c["expectedDur"] if c["expectedDur"] is not None else 5.0)

        def qpath(p: str) -> str:
            return "'" + p.replace("\\", "/").replace("'", "'\\''") + "'"

        sixty_sec = sr * 60
        silence_60: str | None = None
        silence_cache: dict[int, str] = {}
        concat_lines = ["ffconcat version 1.0"]
        sil_idx = 0
        cursor = 0
        prev_entry: dict[str, Any] | None = None

        for c in clips:
            start_f = round(c["startSec"] * sr)
            dur_f = round(c["actualDur"] * sr)
            if start_f < cursor:
                ov_f = cursor - start_f
                if prev_entry and prev_entry["frames"] - ov_f >= sr * 0.2:
                    trimmed_p = os.path.join(tmp_dir, f"tail_{prev_entry['lineIdx']}_{os.path.basename(prev_entry['path'])}")
                    new_p = _slice_wav(prev_entry["path"], trimmed_p, drop_tail_frames=ov_f, frame_bytes=frame_bytes)
                    concat_lines[prev_entry["lineIdx"]] = f"file {qpath(new_p)}"
                    prev_entry["path"] = new_p
                    prev_entry["frames"] -= ov_f
                    cursor -= ov_f
                    if log_fn:
                        log_fn(f"[Export] ⚠️ Giọng chồng lấn tại ~{c['startSec']:.2f}s — cắt {ov_f / sr:.2f}s phần đuôi tràn của câu TRƯỚC.")

            gap_f = start_f - cursor
            while gap_f >= sixty_sec:
                if not silence_60:
                    silence_60 = os.path.join(tmp_dir, "silence_60s.wav")
                    _write_silence_wav(silence_60, sixty_sec, sr, frame_bytes)
                concat_lines.append(f"file {qpath(silence_60)}")
                cursor += sixty_sec
                gap_f -= sixty_sec
            if gap_f > 0:
                sp = silence_cache.get(gap_f)
                if not sp:
                    sp = os.path.join(tmp_dir, f"silence_{sil_idx}.wav")
                    sil_idx += 1
                    _write_silence_wav(sp, gap_f, sr, frame_bytes)
                    silence_cache[gap_f] = sp
                concat_lines.append(f"file {qpath(sp)}")
                cursor += gap_f

            clip_p = c["normPath"]
            clip_f = dur_f
            if start_f < cursor:
                drop_f = cursor - start_f
                if drop_f >= dur_f - sr * 0.01:
                    continue
                trimmed_p = os.path.join(tmp_dir, f"trim_{os.path.basename(c['normPath'])}")
                clip_p = _slice_wav(c["normPath"], trimmed_p, drop_head_frames=drop_f, frame_bytes=frame_bytes)
                clip_f = dur_f - drop_f
            concat_lines.append(f"file {qpath(clip_p)}")
            cursor += clip_f
            prev_entry = {"lineIdx": len(concat_lines) - 1, "path": clip_p, "frames": clip_f}

        total_sec = cursor / sr
        concat_file = os.path.join(tmp_dir, "concat.txt")
        with open(concat_file, "w", encoding="utf-8") as f:
            f.write("\n".join(concat_lines))
        out_flac = os.path.join(base_tmp, f"ag_tts_premixed_{_unique_id()}.flac")
        if log_fn:
            log_fn(f"[Export] Building combined TTS track ({len(clips)} clips over {total_sec / 60:.1f} min)...")
        _exec_capture(
            ffmpeg_bin,
            ["-y", "-hide_banner", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", concat_file, "-c:a", "flac", out_flac],
        )
        return out_flac
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)
