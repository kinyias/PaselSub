"""FFmpeg filtergraph generator (converted from module `ra`).

Watermark / ezmaxsoft branding stage is excluded since license/ezmaxsub features
are omitted per user request.
"""

from __future__ import annotations

import math
import os
import re
import uuid
from typing import Any, Callable

from ..timing.legacy_planner import map_original_to_new
from .ass_generator import generate_text_overlay_ass_file
from .color_filters import build_color_filter_chain
from .fonts import drawtext_font_arg, load_font_catalog
from .geometry import contain_rect

TTS_TEMPO_MAX_HARD: float = 2.5
_DURATION_FIT_TEMPO_CAP: float = 1.3


def _js_round(val: float) -> int:
    return math.floor(val + 0.5)


def _is_finite(val: Any) -> bool:
    return isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(val)


def _sum_tree(terms: list[str]) -> str:
    if not terms:
        return "0"
    if len(terms) == 1:
        return terms[0]
    if len(terms) == 2:
        return f"{terms[0]}+{terms[1]}"
    mid = len(terms) >> 1
    return f"({_sum_tree(terms[:mid])})+({_sum_tree(terms[mid:])})"


def build_sync_slices(
    group_windows: list[list[list[float]]],
    max_slices: int = 200,
    min_slice_sec: float = 0.15,
) -> list[dict[str, Any]]:
    def norm(t: float) -> float:
        return max(0.0, _js_round(t * 1000.0) / 1000.0)

    pts: set[float] = set()
    for wins in group_windows:
        for w in wins:
            t0, t1 = norm(w[0]), norm(w[1])
            if t1 > t0:
                pts.add(t0)
                pts.add(t1)

    boundaries: list[float] = []
    last = 0.0
    for p in sorted(pts):
        if p - last >= min_slice_sec:
            boundaries.append(p)
            last = p

    raw: list[dict[str, Any]] = []
    prev = 0.0
    for b in boundaries:
        raw.append({"t0": prev, "t1": b, "active": []})
        prev = b
    raw.append({"t0": prev, "t1": None, "active": []})

    for sl in raw:
        for gi, wins in enumerate(group_windows):
            if any(
                norm(w[1]) > sl["t0"] and (sl["t1"] is None or norm(w[0]) < sl["t1"])
                for w in wins
            ):
                sl["active"].append(gi)

    merged: list[dict[str, Any]] = []
    for sl in raw:
        if merged and merged[-1]["active"] == sl["active"]:
            merged[-1]["t1"] = sl["t1"]
        else:
            merged.append(sl)

    while len(merged) > max_slices:
        best_i = -1
        best_dur = math.inf
        for i, sl in enumerate(merged):
            dur = math.inf if sl["t1"] is None else (sl["t1"] - sl["t0"])
            if dur < best_dur:
                best_dur = dur
                best_i = i
        neighbor = best_i - 1 if best_i > 0 else best_i + 1
        lo, hi = min(best_i, neighbor), max(best_i, neighbor)
        merged[lo]["t1"] = merged[hi]["t1"]
        merged[lo]["active"] = sorted(set(merged[lo]["active"]) | set(merged[hi]["active"]))
        merged.pop(hi)

    return merged


class ExportPolicyError(Exception):
    def __init__(self, code: str, message: str | None = None, details: dict[str, Any] | None = None):
        super().__init__(message or code)
        self.name = "ExportPolicyError"
        self.code = code
        self.details = details if isinstance(details, dict) else {}


def _is_duration_fit_voice(seg: dict[str, Any] | None) -> bool:
    if seg and isinstance(seg.get("ttsDurationFit"), bool):
        return seg["ttsDurationFit"]
    vid = seg.get("voiceId") if seg else None
    return isinstance(vid, str) and vid.startswith("voice_")


def build_atempo_chain(tempo: float) -> str:
    parts: list[str] = []
    t = float(tempo) if _is_finite(tempo) and tempo > 0 else 1.0
    while t > 2.0:
        parts.append("atempo=2.0")
        t /= 2.0
    while t < 0.5:
        parts.append("atempo=0.5")
        t /= 0.5
    parts.append(f"atempo={t:.4f}")
    return ",".join(parts)


def build_alimiter_filter(caps: dict[str, Any] | None = None) -> str | None:
    if caps and caps.get("hasAlimiter") is False:
        return None
    base = "alimiter=limit=0.95:attack=5:release=50:level=0"
    if caps and caps.get("hasLatency") is False:
        return base
    return f"{base}:latency=1"


def build_trim_fade_out(duration: float, fade_ms: float = 12) -> str:
    d = max(0.0, float(duration or 0))
    fade_s = min(fade_ms / 1000.0, d)
    return f"afade=t=out:st={max(0.0, d - fade_s):.3f}:d={fade_s:.3f}"


def compute_tts_clip_placement(
    seg: dict[str, Any],
    opts: dict[str, Any] | None = None,
) -> dict[str, Any]:
    opts = opts or {}
    piece_by_id = opts.get("pieceById")
    pieces = opts.get("pieces")
    speed = opts.get("speed", 1)
    fit_mode = opts.get("fitMode")

    if piece_by_id is not None:
        if fit_mode == "natural_flow":
            new_start = map_original_to_new(pieces, seg["startTime"])
            tempo = (
                seg["audioTempo"]
                if _is_finite(seg.get("audioTempo")) and seg["audioTempo"] > 0
                else 1
            )
            return {"delayMs": _js_round(new_start * 1000), "tempo": tempo, "trimDuration": None}
        piece = piece_by_id.get(seg.get("id"))
        tempo = piece["audioTempo"] if (piece and piece.get("audioTempo")) else 1
        new_start = piece["newStart"] if piece else map_original_to_new(pieces, seg["startTime"])
        trim_dur = (
            piece["audioTrimSec"]
            if (piece and _is_finite(piece.get("audioTrimSec")) and piece["audioTrimSec"] > 0)
            else None
        )
        return {"delayMs": _js_round(new_start * 1000), "tempo": tempo, "trimDuration": trim_dur}

    spd = speed if _is_finite(speed) and speed > 0 else 1.0
    delay_ms = _js_round(seg["startTime"] / spd * 1000)
    has_win = seg.get("ttsWindowSec") is not None and seg["ttsWindowSec"] > 0
    raw_win = (
        seg["ttsWindowSec"]
        if has_win
        else max(0.05, (seg.get("endTime") or seg["startTime"]) - seg["startTime"])
    )
    window = raw_win / spd
    tempo = 1.0
    req_tempo = 1.0
    cap = TTS_TEMPO_MAX_HARD
    audio_dur = seg.get("audioDuration")
    if (
        fit_mode == "speed_up_tts"
        and _is_finite(audio_dur)
        and audio_dur > 0
        and _is_finite(window)
        and window > 0
    ):
        cap = _DURATION_FIT_TEMPO_CAP if _is_duration_fit_voice(seg) else TTS_TEMPO_MAX_HARD
        req_tempo = audio_dur / window
        tempo = max(1.0, min(cap, req_tempo))

    trim_dur: float | None = None
    if fit_mode == "speed_up_tts":
        if has_win:
            if (
                _is_finite(window)
                and _is_finite(audio_dur)
                and audio_dur > 0
                and audio_dur / tempo > window + 0.001
            ):
                trim_dur = window
        else:
            trim_dur = window

    cut_risk = trim_dur is not None and has_win and req_tempo > cap + 0.001
    return {
        "delayMs": delay_ms,
        "tempo": tempo,
        "trimDuration": trim_dur,
        "requiredTempo": req_tempo,
        "cap": cap,
        "cutRisk": cut_risk,
    }


_DUCKING_PRESETS: dict[str, str] = {
    "light": "threshold=0.03:ratio=3:attack=40:release=300:makeup=1",
    "medium": "threshold=0.02:ratio=6:attack=25:release=350:makeup=1",
    "strong": "threshold=0.015:ratio=12:attack=15:release=450:makeup=1",
}


class FfmpegExporter:
    def __init__(self, alimiter_caps: dict[str, Any] | None = None) -> None:
        self._alimiter_caps = alimiter_caps
        self._fonts_dir: str | None = None
        self._font_catalog: dict[str, str] | None = None
        self._bg: dict[str, Any] | None = None
        self._bg_fps: int = 30
        self._comp: dict[str, Any] | None = None
        self._video_transform: dict[str, Any] | None = None
        self._bgm_audio_idx: int = -1
        self._bgm_volume: float = 0.25
        self._auto_ducking: bool = False
        self._ducking_strength: str = "medium"
        self._expected_dur: float | None = None
        self._src_w: int = 0
        self._src_h: int = 0
        self._temp_dir: str | None = None
        self._extra_temp_files: list[str] = []

    def _font_arg(self, family: str | None) -> str:
        if self._font_catalog is None:
            self._font_catalog = load_font_catalog(self._fonts_dir)
        return drawtext_font_arg(family, self._font_catalog)

    def _limit_audio_output(self, graph: list[str]) -> bool:
        lim = build_alimiter_filter(self._alimiter_caps)
        if not lim:
            return False
        idx = -1
        for i in range(len(graph) - 1, -1, -1):
            if graph[i].endswith("[aout]"):
                idx = i
                break
        if idx < 0:
            return False
        graph[idx] = graph[idx][:-6] + "[aout_prelimit]"
        graph.append(f"[aout_prelimit]{lim}[aout]")
        return True

    def parse_color_to_ffmpeg(self, color: str | None, opacity: Any = None) -> str:
        if not color:
            return "0x000000FF"
        if color.startswith("#"):
            h = color[1:]
            r, g, b, a = "00", "00", "00", "ff"
            if len(h) >= 6:
                r, g, b = h[0:2], h[2:4], h[4:6]
            if len(h) >= 8:
                a = h[6:8]
            if opacity is not None:
                a_val = max(0.0, min(1.0, float(opacity)))
                a = f"{_js_round(a_val * 255):02x}"
            return f"0x{r}{g}{b}{a}"
        m = re.match(r"rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)", color, re.I)
        if m:
            r = f"{int(m.group(1)):02x}"
            g = f"{int(m.group(2)):02x}"
            b = f"{int(m.group(3)):02x}"
            raw_a = float(opacity) if opacity is not None else (float(m.group(4)) if m.group(4) is not None else 1.0)
            a = f"{_js_round(max(0.0, min(1.0, raw_a)) * 255):02x}"
            return f"0x{r}{g}{b}{a}"
        return "0x000000FF"

    def build_box_color(self, color: str | None, default_opacity: float = 0.6) -> str:
        if not color:
            return self.parse_color_to_ffmpeg("#000000", default_opacity)
        if color.startswith("rgba") or color.startswith("rgb("):
            m = re.match(r"rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)", color, re.I)
            if m:
                a = float(m.group(4)) if m.group(4) is not None else 1.0
                return self.parse_color_to_ffmpeg(color, a)
        if color.startswith("#") and len(color) == 9:
            return self.parse_color_to_ffmpeg(color)
        return self.parse_color_to_ffmpeg(color, default_opacity)

    def escape_drawtext(self, text: str | None) -> str:
        return (
            (text or "")
            .replace("\\", "\\\\")
            .replace("'", "\u2019")
            .replace(":", "\\:")
            .replace("[", "\\[")
            .replace("]", "\\]")
        )

    def _build_a_tempo(self, tempo: float) -> str:
        return build_atempo_chain(tempo)

    def _bg_fill_color(self) -> str:
        if self._bg and self._bg.get("mode") == "solid":
            return self.parse_color_to_ffmpeg(self._bg.get("color"), 1)
        return "black"

    def _bg_gradient_source(self, w: int, h: int, dur: float) -> str:
        bg = self._bg or {}
        c0 = self.parse_color_to_ffmpeg(bg.get("color"), 1)
        c1 = self.parse_color_to_ffmpeg(bg.get("color2"), 1)
        angle_map = {
            45: (0, h, w, 0),
            90: (0, _js_round(h / 2), w, _js_round(h / 2)),
            135: (0, 0, w, h),
            180: (_js_round(w / 2), 0, _js_round(w / 2), h),
        }
        x0, y0, x1, y1 = angle_map.get(bg.get("angle"), (_js_round(w / 2), 0, _js_round(w / 2), h))
        return (
            f"gradients=s={w}x{h}:c0={c0}:c1={c1}:x0={x0}:y0={y0}:x1={x1}:y1={y1}"
            f":nb_colors=2:speed=0.00001:rate={self._bg_fps or 30}:duration={float(dur):.4f}"
        )

    def _bg_blur_cover_chain(self, w: int, h: int) -> str:
        bh = max(2, _js_round(h * 320 / w / 2) * 2)
        sigma = max(0.5, float((self._bg or {}).get("blur") or 24) * 320 / w)
        return (
            f"scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h},"
            f"scale=320:{bh},gblur=sigma={sigma:.2f},scale={w}:{h},setsar=1"
        )

    def _placement_rect(self, seg: dict[str, Any] | None, w: int, h: int) -> dict[str, float] | None:
        coords = [seg.get("xN") if seg else None, seg.get("yN") if seg else None, seg.get("wN") if seg else None, seg.get("hN") if seg else None]
        valid = all(_is_finite(c) for c in coords)
        has_size = valid and coords[2] > 0 and coords[3] > 0
        if not self._comp:
            if seg and seg.get("hasBeenTransformed") and valid:
                return {"x": coords[0] * w, "y": coords[1] * h, "width": coords[2] * w, "height": coords[3] * h}
            return None
        target = (
            {"x": coords[0] * w, "y": coords[1] * h, "width": coords[2] * w, "height": coords[3] * h}
            if has_size
            else {"x": 0.0, "y": 0.0, "width": float(w), "height": float(h)}
        )
        return contain_rect(self._src_w, self._src_h, target)

    def _is_transformed_seg(self, seg: dict[str, Any] | None) -> bool:
        if not seg or not seg.get("hasBeenTransformed"):
            return False
        return all(_is_finite(seg.get(k)) for k in ("xN", "yN", "wN", "hN"))

    def _needs_compose(self, seg: dict[str, Any] | None, w: int, h: int) -> bool:
        if not self._comp:
            return self._is_transformed_seg(seg)
        rect = self._placement_rect(seg, w, h)
        if not rect:
            return False

        def ev(v: float) -> int:
            return max(2, _js_round(v / 2) * 2)

        return (
            _js_round(rect["x"]) != 0
            or _js_round(rect["y"]) != 0
            or ev(rect["width"]) != w
            or ev(rect["height"]) != h
            or self._src_w != w
            or self._src_h != h
        )

    def _compose_video_transform(
        self,
        graph: list[str],
        in_pad: str,
        seg: dict[str, Any],
        out_w: int,
        out_h: int,
        out_pad: str,
        dur: float | None = None,
    ) -> str:
        rect = self._placement_rect(seg, out_w, out_h)
        if not rect:
            graph.append(f"{in_pad}null{out_pad}")
            return out_pad

        def ev(v: float) -> int:
            return max(2, _js_round(v / 2) * 2)

        def fev(v: float) -> int:
            return max(0, math.floor(v / 2) * 2)

        rw, rh = ev(rect["width"]), ev(rect["height"])
        rx, ry = _js_round(rect["x"]), _js_round(rect["y"])
        if self._comp and rx == 0 and ry == 0 and rw == out_w and rh == out_h:
            if self._src_w == out_w and self._src_h == out_h:
                graph.append(f"{in_pad}null{out_pad}")
            else:
                graph.append(f"{in_pad}scale={out_w}:{out_h},setsar=1{out_pad}")
            return out_pad

        vx0, vy0 = max(0, rx), max(0, ry)
        vx1, vy1 = min(out_w, rx + rw), min(out_h, ry + rh)
        bg_mode = self._bg.get("mode") if self._bg else None
        pfx = "bgx" + re.sub(r"[^a-zA-Z0-9]", "", out_pad)
        if vx1 - vx0 < 2 or vy1 - vy0 < 2:
            if bg_mode == "blur":
                graph.append(f"{in_pad}{self._bg_blur_cover_chain(out_w, out_h)}{out_pad}")
            elif bg_mode == "gradient" and dur is not None:
                graph.append(f"{in_pad}scale={out_w}:{out_h},setsar=1[{pfx}b]")
                graph.append(f"{self._bg_gradient_source(out_w, out_h, dur)}[{pfx}g]")
                graph.append(f"[{pfx}b][{pfx}g]overlay=0:0:shortest=1,setsar=1{out_pad}")
            else:
                graph.append(f"{in_pad}scale={out_w}:{out_h},drawbox=0:0:{out_w}:{out_h}:{self._bg_fill_color()}:t=fill,setsar=1{out_pad}")
            return out_pad

        cx, cy = fev(vx0 - rx), fev(vy0 - ry)
        cw, ch = ev(vx1 - vx0), ev(vy1 - vy0)
        if cx + cw > rw:
            cw = max(2, fev(rw - cx))
        if cy + ch > rh:
            ch = max(2, fev(rh - cy))
        px, py = fev(vx0), fev(vy0)
        if px + cw > out_w:
            px = fev(out_w - cw)
        if py + ch > out_h:
            py = fev(out_h - ch)

        scale_crop = (
            f"scale={rw}:{rh}"
            if (cx == 0 and cy == 0 and cw == rw and ch == rh)
            else f"scale={rw}:{rh},crop={cw}:{ch}:{cx}:{cy}"
        )
        if bg_mode == "blur":
            graph.append(f"{in_pad}split=2[{pfx}bs][{pfx}fs]")
            graph.append(f"[{pfx}bs]{self._bg_blur_cover_chain(out_w, out_h)}[{pfx}bg]")
            graph.append(f"[{pfx}fs]{scale_crop}[{pfx}fg]")
            graph.append(f"[{pfx}bg][{pfx}fg]overlay={px}:{py},setsar=1{out_pad}")
        elif bg_mode == "gradient" and dur is not None:
            graph.append(f"{self._bg_gradient_source(out_w, out_h, dur)}[{pfx}bg]")
            graph.append(f"{in_pad}{scale_crop}[{pfx}fg]")
            graph.append(f"[{pfx}bg][{pfx}fg]overlay={px}:{py}:shortest=1,setsar=1{out_pad}")
        else:
            graph.append(f"{in_pad}{scale_crop},pad={out_w}:{out_h}:{px}:{py}:{self._bg_fill_color()},setsar=1{out_pad}")
        return out_pad

    def _emit_time_sliced_sync(
        self,
        graph: list[str],
        in_pad: str,
        out_pad: str,
        groups: list[dict[str, Any]],
        ov_idx: int,
        draw_fn: Callable[..., None],
    ) -> None:
        def merge_wins(wins: list[list[float]]) -> list[list[float]]:
            s = sorted(wins, key=lambda x: x[0])
            out: list[list[float]] = []
            for w in s:
                if out and w[0] <= out[-1][1]:
                    out[-1][1] = max(out[-1][1], w[1])
                else:
                    out.append([w[0], w[1]])
            return out

        merged_wins = [merge_wins(g["wins"]) for g in groups]
        slices = build_sync_slices(merged_wins)

        def apply_slice(s_in: str, s_out: str, sl: dict[str, Any], tag: str) -> None:
            t0, t1 = sl["t0"], sl["t1"]
            cur = s_in
            for pos, gi in enumerate(sl["active"]):
                grp = groups[gi]
                rel = [w for w in merged_wins[gi] if w[1] > t0 and (t1 is None or w[0] < t1)]
                if len(rel) == 1 and rel[0][0] <= t0 and t1 is not None and rel[0][1] >= t1:
                    enable_expr = None
                else:
                    enable_expr = "(" + _sum_tree([f"between(t,{w[0]-t0:.3f},{w[1]-t0:.3f})" for w in rel]) + ")"
                nxt = s_out if pos == len(sl["active"]) - 1 else f"[v_tsg{ov_idx}{tag}_{pos}]"
                draw_fn(grp["x"], grp["y"], grp["w"], grp["h"], enable_expr, cur, nxt, f"{tag}g{gi}")
                cur = nxt

        if len(slices) == 1:
            if slices[0]["active"]:
                apply_slice(in_pad, out_pad, slices[0], "_w")
            else:
                graph.append(f"{in_pad}null{out_pad}")
            return

        n = len(slices)
        graph.append(f"{in_pad}split={n}" + "".join(f"[v_tsp{ov_idx}_{i}]" for i in range(n)))
        concat_ins: list[str] = []
        for i, sl in enumerate(slices):
            trim_arg = (
                f"start={sl['t0']:.3f}"
                if sl["t1"] is None
                else f"start={sl['t0']:.3f}:end={sl['t1']:.3f}"
            )
            p_out = f"[v_tso{ov_idx}_{i}]"
            if sl["active"]:
                p_trim = f"[v_tst{ov_idx}_{i}]"
                graph.append(f"[v_tsp{ov_idx}_{i}]trim={trim_arg},setpts=PTS-STARTPTS{p_trim}")
                apply_slice(p_trim, p_out, sl, f"_s{i}")
            else:
                graph.append(f"[v_tsp{ov_idx}_{i}]trim={trim_arg},setpts=PTS-STARTPTS{p_out}")
            concat_ins.append(p_out)
        graph.append(f"{''.join(concat_ins)}concat=n={n}:v=1:a=0{out_pad}")

    def _apply_video_transform(
        self,
        graph: list[str],
        in_pad: str,
        out_pad: str,
        out_w: int,
        out_h: int,
    ) -> str:
        vt = self._video_transform
        if not vt or not isinstance(vt, dict):
            if in_pad != out_pad:
                graph.append(f"{in_pad}null{out_pad}")
            return out_pad

        parts: list[str] = []
        ct = max(0.0, min(45.0, float(vt.get("cropTop") or 0.0))) / 100.0
        cb = max(0.0, min(45.0, float(vt.get("cropBottom") or 0.0))) / 100.0
        cl = max(0.0, min(45.0, float(vt.get("cropLeft") or 0.0))) / 100.0
        cr = max(0.0, min(45.0, float(vt.get("cropRight") or 0.0))) / 100.0
        if ct > 0.001 or cb > 0.001 or cl > 0.001 or cr > 0.001:
            keep_w = max(0.2, 1.0 - cl - cr)
            keep_h = max(0.2, 1.0 - ct - cb)
            parts.append(
                f"crop=w=max(2\\,trunc(iw*{keep_w:.4f}/2)*2):"
                f"h=max(2\\,trunc(ih*{keep_h:.4f}/2)*2):"
                f"x=trunc(iw*{cl:.4f}/2)*2:"
                f"y=trunc(ih*{ct:.4f}/2)*2"
            )
        if vt.get("flipH"):
            parts.append("hflip")
        if vt.get("flipV"):
            parts.append("vflip")
        preset_id = vt.get("colorPreset")
        if preset_id:
            intensity = vt.get("colorIntensity", 1.0)
            color_chain = build_color_filter_chain(str(preset_id), intensity, None, out_w, out_h)
            if color_chain:
                parts.append(color_chain)

        if not parts:
            if in_pad != out_pad:
                graph.append(f"{in_pad}null{out_pad}")
            return out_pad

        graph.append(f"{in_pad}{','.join(parts)}{out_pad}")
        return out_pad

    def _build_base_tracks(
        self,
        video_segs: list[dict[str, Any]],
        has_audio: bool,
        out_w: int,
        out_h: int,
        graph: list[str],
        src_dur: float | None = None,
        bg_audio_idx: int = 0,
    ) -> None:
        a_in = f"[{bg_audio_idx}:a]"
        has_vt = bool(self._video_transform)
        if not video_segs:
            dummy = {"hasBeenTransformed": False}
            v_src = "[0:v]"
            if has_vt:
                v_src = self._apply_video_transform(graph, "[0:v]", "[vt_src]", out_w, out_h)
            if self._needs_compose(dummy, out_w, out_h):
                self._compose_video_transform(graph, v_src, dummy, out_w, out_h, "[vbase]", src_dur)
            else:
                graph.append(f"{v_src}null[vbase]")
            if has_audio:
                graph.append(f"{a_in}anull[abase]")
            return

        sorted_segs = sorted(video_segs, key=lambda s: s["startTime"])
        n = len(sorted_segs)
        if n == 1 and sorted_segs[0]["startTime"] == 0:
            s0 = sorted_segs[0]
            ts = float(s0.get("trimStart") or 0)
            dur = s0["endTime"] - s0["startTime"]
            st_s, en_s = f"{ts:.4f}", f"{ts + dur:.4f}"
            v_trim_pad = "[vt_trim0]" if has_vt else ("[vt0]" if self._needs_compose(s0, out_w, out_h) else "[vbase]")
            graph.append(f"[0:v]trim=start={st_s}:end={en_s},setpts=PTS-STARTPTS{v_trim_pad}")
            v_cur = v_trim_pad
            if has_vt:
                v_next = "[vt0]" if self._needs_compose(s0, out_w, out_h) else "[vbase]"
                v_cur = self._apply_video_transform(graph, v_cur, v_next, out_w, out_h)
            if self._needs_compose(s0, out_w, out_h):
                self._compose_video_transform(graph, v_cur, s0, out_w, out_h, "[vbase]", dur)
            if has_audio:
                graph.append(f"{a_in}atrim=start={st_s}:end={en_s},asetpts=PTS-STARTPTS[abase]")
            return

        multi = n > 1
        if multi:
            graph.append(f"[0:v]split={n}" + "".join(f"[vsrc{i}]" for i in range(n)))
            if has_audio:
                graph.append(f"{a_in}asplit={n}" + "".join(f"[asrc{i}]" for i in range(n)))

        cursor = 0.0
        v_outs: list[str] = []
        a_outs: list[str] = []
        for i, seg in enumerate(sorted_segs):
            if seg["startTime"] > cursor + 0.01:
                gap = seg["startTime"] - cursor
                vg = f"[vgap{i}]"
                ag = f"[agap{i}]"
                if self._bg and self._bg.get("mode") == "gradient":
                    graph.append(f"{self._bg_gradient_source(out_w, out_h, gap)}{vg}")
                else:
                    graph.append(f"color=c={self._bg_fill_color()}:s={out_w}x{out_h}:d={gap}{vg}")
                if has_audio:
                    graph.append(f"anullsrc=cl=stereo:d={gap}{ag}")
                v_outs.append(vg)
                a_outs.append(ag)

            ts = float(seg.get("trimStart") or 0)
            dur = seg["endTime"] - seg["startTime"]
            st_s, en_s = f"{ts:.4f}", f"{ts + dur:.4f}"
            vp, ap = f"[vseg{i}]", f"[aseg{i}]"
            vin = f"[vsrc{i}]" if multi else "[0:v]"
            ain = f"[asrc{i}]" if multi else a_in
            graph.append(f"{vin}trim=start={st_s}:end={en_s},setpts=PTS-STARTPTS{vp}")
            if has_vt:
                vpt_fx = f"[vsegFX{i}]"
                vp = self._apply_video_transform(graph, vp, vpt_fx, out_w, out_h)
            if has_audio:
                graph.append(f"{ain}atrim=start={st_s}:end={en_s},asetpts=PTS-STARTPTS{ap}")
                a_outs.append(ap)
            if self._needs_compose(seg, out_w, out_h):
                vpt = f"[vsegT{i}]"
                self._compose_video_transform(graph, vp, seg, out_w, out_h, vpt, dur)
                v_outs.append(vpt)
            else:
                v_outs.append(vp)
            cursor = seg["endTime"]

        graph.append(f"{''.join(v_outs)}concat=n={len(v_outs)}:v=1:a=0[vbase]")
        if has_audio:
            graph.append(f"{''.join(a_outs)}concat=n={len(a_outs)}:v=0:a=1[abase]")

    def _render_visual_layers(
        self,
        graph: list[str],
        in_pad: str,
        overlays: list[dict[str, Any]],
        subtitles: list[dict[str, Any]],
        video_w: int,
        video_h: int,
        sync_segments: list[dict[str, Any]] | None = None,
        time_map: Callable[[float], float] | None = None,
    ) -> str:
        cur = in_pad
        sync_segs = sync_segments if sync_segments is not None else subtitles

        def by_layer(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
            return sorted(items, key=lambda x: (x.get("layer") or 1) if x else 1)

        ordered = by_layer([o for o in overlays if o and o.get("type") == "filter"]) + by_layer(
            [o for o in overlays if not o or o.get("type") != "filter"]
        )

        for idx, ov in enumerate(ordered):
            out_pad = f"[v_ov{idx}]"
            ox = ov["realX"] if ov.get("realX") is not None else (ov.get("x") or 0)
            oy = ov["realY"] if ov.get("realY") is not None else (ov.get("y") or 0)
            ow = ov["realWidth"] if ov.get("realWidth") is not None else (ov.get("width") or 10)
            oh = ov["realHeight"] if ov.get("realHeight") is not None else (ov.get("height") or 10)
            cw, ch = max(2, ow), max(2, oh)
            st_s = f"{ov['startTime']:.3f}"
            en_s = f"{ov['endTime']:.3f}"
            enable = f"between(t,{st_s},{en_s})"
            ov_type = ov.get("type")
            is_sync_blur = ov_type == "blur" and bool(ov.get("syncSubtitles")) and isinstance(sync_segs, list) and len(sync_segs) > 0

            if ov_type not in ("filter", "audio") and not is_sync_blur and (ov.get("realVisible") is False or ow < 2 or oh < 2):
                graph.append(f"{cur}null{out_pad}")
                cur = out_pad
                continue

            if ov_type == "blur":
                valid_styles = ("gaussian", "pixelate", "blurStrip", "frostedGlass", "removeLogo", "removeSubtitle")
                style = ov.get("blurStyle") if ov.get("blurStyle") in valid_styles else "gaussian"
                bw = max(2, math.floor(cw / 2) * 2)
                bh = max(2, math.floor(ch / 2) * 2)
                bx = math.floor(ox / 2) * 2
                by = math.floor(oy / 2) * 2
                vw = video_w or 1920
                vh = video_h or 1080
                min_dim = min(vw, vh)
                softness = min(1.0, max(0.0, float(ov["softness"]))) if _is_finite(ov.get("softness")) else 0.5
                delogo_band = (
                    ov["realDelogoBand"]
                    if _is_finite(ov.get("realDelogoBand"))
                    else max(2, _js_round((ov.get("delogoBand") or 4) * (vw / 1280.0)))
                )

                def feather(w: int, h: int) -> int:
                    max_f = math.floor((min(w, h) - 2) / 2)
                    return max(0, min(max_f, _js_round(softness * min(w, h) * 0.12)))

                def hard_overlay(flt: str, x: int, y: int, pin: str, pout: str, en: str | None, tag: str) -> None:
                    en_arg = f":enable='{en}'" if en else ""
                    graph.append(f"{pin}split[v_bsA{idx}{tag}][v_bsB{idx}{tag}]")
                    graph.append(f"[v_bsB{idx}{tag}]{flt}[v_bl{idx}{tag}]")
                    graph.append(f"[v_bsA{idx}{tag}][v_bl{idx}{tag}]overlay={x}:{y}{en_arg}{pout}")

                def soft_overlay(flt: str, w: int, h: int, x: int, y: int, pin: str, pout: str, en: str | None, tag: str, alpha_mult: float = 1.0) -> None:
                    fr = feather(w, h)
                    if fr < 1:
                        eff_flt = f"{flt},format=yuva420p,colorchannelmixer=aa={alpha_mult:.3f}" if alpha_mult < 0.999 else flt
                        hard_overlay(eff_flt, x, y, pin, pout, en, tag)
                        return
                    iw, ih = max(2, w - fr * 2), max(2, h - fr * 2)
                    en_arg = f":enable='{en}'" if en else ""
                    graph.append(f"{pin}split[v_bsA{idx}{tag}][v_bsB{idx}{tag}]")
                    graph.append(f"[v_bsB{idx}{tag}]{flt},format=yuva420p,split[v_pr{idx}{tag}][v_pm{idx}{tag}]")
                    graph.append(
                        f"[v_pm{idx}{tag}]drawbox=x=0:y=0:w={w}:h={h}:color=black:t=fill,"
                        f"drawbox=x={fr}:y={fr}:w={iw}:h={ih}:color=white:t=fill,boxblur={fr}:1,format=gray[v_msk{idx}{tag}]"
                    )
                    alpha_flt = f",colorchannelmixer=aa={alpha_mult:.3f}" if alpha_mult < 0.999 else ""
                    graph.append(f"[v_pr{idx}{tag}][v_msk{idx}{tag}]alphamerge{alpha_flt}[v_bl{idx}{tag}]")
                    graph.append(f"[v_bsA{idx}{tag}][v_bl{idx}{tag}]overlay={x}:{y}{en_arg}{pout}")

                def draw_blur(x: float, y: float, w: float, h: float, en: str | None, pin: str, pout: str, tag: str) -> None:
                    ew = max(2, math.floor(w / 2) * 2)
                    eh = max(2, math.floor(h / 2) * 2)
                    ex = math.floor(x / 2) * 2
                    ey = math.floor(y / 2) * 2
                    if style == "pixelate":
                        raw_ps = (
                            ov["realPixelSize"]
                            if _is_finite(ov.get("realPixelSize"))
                            else max(6, _js_round((ov.get("pixelSize") or 16) * (vw / 1280.0)))
                        )
                        ps = max(2, min(int(raw_ps), math.floor(min(ew, eh) / 2) or 2))
                        sw = max(1, math.floor(ew / ps))
                        sh = max(1, math.floor(eh / ps))
                        flt = f"crop={ew}:{eh}:{ex}:{ey},scale={sw}:{sh}:flags=area,scale={ew}:{eh}:flags=neighbor"
                        soft_overlay(flt, ew, eh, ex, ey, pin, pout, en, tag)
                    elif style in ("removeLogo", "removeSubtitle"):
                        pad = max(int(delogo_band) + 2, _js_round(min(ew, eh) * 0.2))
                        cx0 = math.floor(max(0, ex - pad) / 2) * 2
                        cy0 = math.floor(max(0, ey - pad) / 2) * 2
                        cx1 = math.floor(min(vw, ex + ew + pad) / 2) * 2
                        cy1 = math.floor(min(vh, ey + eh + pad) / 2) * 2
                        cw2, ch2 = max(4, cx1 - cx0), max(4, cy1 - cy0)
                        dx, dy = max(1, ex - cx0), max(1, ey - cy0)
                        dw, dh = ew, eh
                        if dx + dw > cw2 - 1:
                            dw = cw2 - 1 - dx
                        if dy + dh > ch2 - 1:
                            dh = ch2 - 1 - dy
                        dw, dh = max(1, dw), max(1, dh)
                        fx = max(0, min(ex - cx0, cw2 - 2))
                        fy = max(0, min(ey - cy0, ch2 - 2))
                        fw = min(ew, cw2 - fx)
                        fh = min(eh, ch2 - fy)
                        fw = max(2, fw - fw % 2)
                        fh = max(2, fh - fh % 2)
                        flt = f"crop={cw2}:{ch2}:{cx0}:{cy0},delogo=x={dx}:y={dy}:w={dw}:h={dh},crop={fw}:{fh}:{fx}:{fy}"
                        soft_overlay(flt, fw, fh, ex, ey, pin, pout, en, tag)
                    else:
                        opacity_pct = ov["blurOpacity"] if ov.get("blurOpacity") is not None else 100
                        alpha = min(1.0, max(0.0, opacity_pct / 100.0))
                        rad_mult = min(5.0, max(1.0, opacity_pct / 100.0))
                        base_r = (
                            ov["realBlurRadius"]
                            if _is_finite(ov.get("realBlurRadius"))
                            else max(20, _js_round(min_dim / 25.0))
                        )
                        target_r = _js_round(base_r * rad_mult)
                        md = min(ew, eh)
                        luma_r = max(0, min(target_r, math.floor((md - 1) / 2)))
                        chroma_r = max(0, min(luma_r, math.floor((md - 1) / 4)))
                        flt = (
                            f"crop={ew}:{eh}:{ex}:{ey},"
                            f"boxblur=luma_radius={luma_r}:luma_power=2:chroma_radius={chroma_r}:chroma_power=2"
                        )
                        if style == "blurStrip":
                            dark = min(1.0, max(0.0, (ov.get("stripDarkness", 35) if ov.get("stripDarkness") is not None else 35) / 100.0))
                            mult = f"{1 - min(1.0, dark * alpha):.3f}"
                            flt += f",colorchannelmixer=rr={mult}:gg={mult}:bb={mult}"
                        elif style == "frostedGlass":
                            grain = min(1.0, max(0.0, (ov.get("frostGrain", 30) if ov.get("frostGrain") is not None else 30) / 100.0))
                            noise_s = max(1, _js_round(grain * 40 * alpha))
                            flt += f",noise=alls={noise_s}:allf=t+u"
                        if style == "gaussian":
                            soft_overlay(flt, ew, eh, ex, ey, pin, pout, en, tag, alpha_mult=alpha)
                        else:
                            soft_overlay(flt, ew, eh, ex, ey, pin, pout, en, tag)

                if is_sync_blur:
                    tmap = time_map if callable(time_map) else (lambda t: t)
                    pad_st = max(0.0, float(ov["padStart"])) if _is_finite(ov.get("padStart")) else 0.1
                    pad_en = max(0.0, float(ov["padEnd"])) if _is_finite(ov.get("padEnd")) else 0.1
                    off_l = float(ov["realOffsetLeft"] if _is_finite(ov.get("realOffsetLeft")) else (ov.get("offsetLeft") or 0))
                    off_t = float(ov["realOffsetTop"] if _is_finite(ov.get("realOffsetTop")) else (ov.get("offsetTop") or 0))
                    off_r = float(ov["realOffsetRight"] if _is_finite(ov.get("realOffsetRight")) else (ov.get("offsetRight") or 0))
                    off_b = float(ov["realOffsetBottom"] if _is_finite(ov.get("realOffsetBottom")) else (ov.get("offsetBottom") or 0))
                    boxes: list[dict[str, float]] = []
                    for seg in sync_segs:
                        if seg["endTime"] <= seg["startTime"] or seg.get("realOcrVisible") is False:
                            continue
                        use_ocr = seg.get("realOcrVisible") is True or (
                            seg.get("realOcrVisible") is None
                            and _is_finite(seg.get("realOcrBoxX"))
                            and _is_finite(seg.get("realOcrBoxWidth"))
                        )
                        if use_ocr and (not _is_finite(seg.get("realOcrBoxX")) or not _is_finite(seg.get("realOcrBoxWidth"))):
                            continue
                        use_box = _is_finite(seg.get("realBoxX")) and _is_finite(seg.get("realBoxWidth"))
                        sx0 = seg["realOcrBoxX"] if use_ocr else (seg["realBoxX"] if use_box else bx)
                        sy0 = seg["realOcrBoxY"] if use_ocr else (seg["realBoxY"] if use_box else by)
                        sw0 = seg["realOcrBoxWidth"] if use_ocr else (seg["realBoxWidth"] if use_box else bw)
                        sh0 = seg["realOcrBoxHeight"] if use_ocr else (seg["realBoxHeight"] if use_box else bh)
                        boxes.append(
                            {
                                "x0": sx0,
                                "y0": sy0,
                                "x1": sx0 + sw0,
                                "y1": sy0 + sh0,
                                "w0": max(0.0, seg["startTime"] - pad_st),
                                "w1": seg["endTime"] + pad_en,
                            }
                        )
                    cuts = sorted({b["w0"] for b in boxes} | {b["w1"] for b in boxes})
                    grp_map: dict[str, dict[str, Any]] = {}
                    for i in range(len(cuts) - 1):
                        t0, t1 = cuts[i], cuts[i + 1]
                        if t1 <= t0:
                            continue
                        active = [b for b in boxes if b["w0"] < t1 and b["w1"] > t0]
                        if not active:
                            continue
                        ux0 = min(b["x0"] for b in active)
                        uy0 = min(b["y0"] for b in active)
                        ux1 = max(b["x1"] for b in active)
                        uy1 = max(b["y1"] for b in active)
                        gx = math.floor(max(0.0, ux0 - off_l) / 2) * 2
                        gy = math.floor(max(0.0, uy0 - off_t) / 2) * 2
                        gw = max(2, math.floor((ux1 - ux0 + off_l + off_r) / 2) * 2)
                        gh = max(2, math.floor((uy1 - uy0 + off_t + off_b) / 2) * 2)
                        if gx + gw > vw:
                            gw = max(2, math.floor((vw - gx) / 2) * 2)
                        if gy + gh > vh:
                            gh = max(2, math.floor((vh - gy) / 2) * 2)
                        key = f"{gx}_{gy}_{gw}_{gh}"
                        if key not in grp_map:
                            grp_map[key] = {"x": gx, "y": gy, "w": gw, "h": gh, "wins": []}
                        grp_map[key]["wins"].append([max(0.0, tmap(t0)), tmap(t1)])

                    groups = [g for g in grp_map.values() if g["w"] >= 4 and g["h"] >= 4]
                    while len(groups) > 40:
                        best_a, best_b, best_cost = 0, 1, math.inf
                        for a in range(len(groups)):
                            ga = groups[a]
                            area_a = ga["w"] * ga["h"]
                            for b in range(a + 1, len(groups)):
                                gb = groups[b]
                                mx = min(ga["x"], gb["x"])
                                my = min(ga["y"], gb["y"])
                                mw = max(ga["x"] + ga["w"], gb["x"] + gb["w"]) - mx
                                mh = max(ga["y"] + ga["h"], gb["y"] + gb["h"]) - my
                                cost = mw * mh - area_a - gb["w"] * gb["h"]
                                if cost < best_cost:
                                    best_cost, best_a, best_b = cost, a, b
                        ga, gb = groups[best_a], groups[best_b]
                        mx, my = min(ga["x"], gb["x"]), min(ga["y"], gb["y"])
                        groups[best_a] = {
                            "x": mx,
                            "y": my,
                            "w": max(ga["x"] + ga["w"], gb["x"] + gb["w"]) - mx,
                            "h": max(ga["y"] + ga["h"], gb["y"] + gb["h"]) - my,
                            "wins": ga["wins"] + gb["wins"],
                        }
                        groups.pop(best_b)

                    if groups:
                        self._emit_time_sliced_sync(graph, cur, out_pad, groups, idx, draw_blur)
                    else:
                        graph.append(f"{cur}null{out_pad}")
                else:
                    draw_blur(bx, by, bw, bh, enable, cur, out_pad, "")

            elif ov_type == "rect":
                fill = self.parse_color_to_ffmpeg(ov.get("color") or "#10b981", ov["opacity"] if ov.get("opacity") is not None else 1)
                bw = (
                    max(0, _js_round(ov["realBorderWidth"]))
                    if ov.get("realBorderWidth") is not None
                    else max(0, _js_round(ov["borderWidth"] if ov.get("borderWidth") is not None else 2))
                )
                bcolor = self.parse_color_to_ffmpeg(ov.get("borderColor") or ov.get("color") or "#10b981", 1)
                fill_pad = f"[v_rectfill{idx}]"
                graph.append(f"{cur}drawbox=x={ox}:y={oy}:w={cw}:h={ch}:color={fill}:t=fill:enable='{enable}'{fill_pad}")
                if bw > 0:
                    graph.append(f"{fill_pad}drawbox=x={ox}:y={oy}:w={cw}:h={ch}:color={bcolor}:t={bw}:enable='{enable}'{out_pad}")
                else:
                    graph.append(f"{fill_pad}null{out_pad}")

            elif ov_type == "text":
                if self._temp_dir and os.path.isdir(self._temp_dir):
                    ov_ass_path = os.path.join(self._temp_dir, f"ag_ovtext_{idx}_{uuid.uuid4().hex[:8]}.ass")
                    generate_text_overlay_ass_file(ov, video_w, video_h, ov_ass_path, fonts_dir=self._fonts_dir)
                    self._extra_temp_files.append(ov_ass_path)
                    graph.append(f"{cur}{self._subtitles_filter(ov_ass_path)}{out_pad}")
                else:
                    raw_op = ov.get("opacity")
                    op = 1.0 if raw_op is None else max(0.0, min(1.0, float(raw_op) if float(raw_op) <= 1 else float(raw_op) / 100.0))
                    font_color = self.parse_color_to_ffmpeg(ov.get("fontColor") or "#ffffff", op)
                    fs = _js_round(ov.get("realFontSize") or ov.get("fontSize") or 24)
                    ff = str(ov.get("fontFamily") or "Arial").replace("'", "")
                    bg_en = bool(ov["bgEnabled"]) if ov.get("bgEnabled") is not None else (ov.get("captionStyle") == "box" if ov.get("captionStyle") else True)
                    raw_bgo = ov.get("bgOpacity")
                    bgo = 0.5 if raw_bgo is None else (float(raw_bgo) if float(raw_bgo) <= 1 else float(raw_bgo) / 100.0)
                    t_in = cur
                    if bg_en:
                        bc = self.build_box_color(ov.get("backgroundColor") or "#000000", bgo * op)
                        t_bg = f"[v_txtbg{idx}]"
                        graph.append(f"{cur}drawbox=x={ox}:y={oy}:w={cw}:h={ch}:color={bc}:t=fill:enable='{enable}'{t_bg}")
                        t_in = t_bg
                    stroke_en = bool(ov["strokeEnabled"]) if ov.get("strokeEnabled") is not None else ((ov.get("captionStyle") or "") == "outline")
                    stroke_arg = ""
                    if stroke_en:
                        sw_pct = ov["strokeWidth"] if _is_finite(ov.get("strokeWidth")) else 15
                        bw_px = max(1, _js_round(fs * sw_pct / 100.0 / 2.0))
                        sc = self.parse_color_to_ffmpeg(ov.get("strokeColor") or "#000000", op)
                        stroke_arg = f":borderw={bw_px}:bordercolor={sc}"
                    txt = self.escape_drawtext(ov.get("text") or "")
                    graph.append(
                        f"{t_in}drawtext=expansion=none:{self._font_arg(ff)}:text='{txt}':"
                        f"x={ox}+({cw}-text_w)/2:y={oy}+({ch}-text_h)/2:fontsize={fs}:fontcolor={font_color}{stroke_arg}:enable='{enable}'{out_pad}"
                    )

            elif ov_type == "image" and ov.get("_mediaInputIdx") is not None:
                raw_op = ov.get("opacity")
                op = 1.0 if raw_op is None else max(0.0, min(1.0, float(raw_op) if float(raw_op) <= 1 else float(raw_op) / 100.0))
                if op <= 0.001:
                    graph.append(f"{cur}null{out_pad}")
                else:
                    med = f"[v_med{idx}]"
                    alpha_flt = f",format=rgba,colorchannelmixer=aa={op:.3f}" if op < 0.999 else ""
                    graph.append(f"[{ov['_mediaInputIdx']}:v]scale={cw}:{ch}{alpha_flt}{med}")
                    graph.append(f"{cur}{med}overlay={ox}:{oy}:enable='{enable}'{out_pad}")

            elif ov_type == "video" and ov.get("_mediaInputIdx") is not None:
                med = f"[v_med{idx}]"
                graph.append(f"[{ov['_mediaInputIdx']}:v]scale={cw}:{ch},setpts=PTS-STARTPTS+{st_s}/TB{med}")
                graph.append(f"{cur}{med}overlay={ox}:{oy}:eof_action=pass:enable='{enable}'{out_pad}")

            elif ov_type == "filter":
                flt = build_color_filter_chain(ov.get("filterPreset"), ov.get("intensity"), enable, video_w, video_h)
                graph.append(f"{cur}{flt}{out_pad}" if flt else f"{cur}null{out_pad}")

            else:
                graph.append(f"{cur}null{out_pad}")

            cur = out_pad

        for sidx, seg in enumerate(subtitles):
            raw_text = (
                seg["subtitleRenderText"]
                if isinstance(seg.get("subtitleRenderText"), str) and seg["subtitleRenderText"]
                else (seg["translation"] if seg.get("translation") is not None else (seg.get("text") or ""))
            )
            wpl = max(1, int(seg.get("wordsPerLine") or 12))
            lps = max(1, int(seg.get("linesPerSegment") or 2))
            words = [w for w in re.sub(r"\r?\n", " ", raw_text).strip().split() if w]
            if isinstance(seg.get("realLines"), list) and seg["realLines"]:
                pages = [list(seg["realLines"])]
            else:
                all_lines = [" ".join(words[k : k + wpl]) for k in range(0, len(words), wpl)]
                pages = [all_lines[k : k + lps] for k in range(0, len(all_lines), lps)]
            if not pages or not pages[0]:
                continue

            seg_start = float(seg["startTime"])
            seg_end = float(seg["endTime"])
            dur = max(0.001, seg_end - seg_start)
            weights = [max(1, sum(len(ln.split()) for ln in page)) for page in pages]
            total_weight = sum(weights)
            page_spans = []
            cursor = seg_start
            for pi, page in enumerate(pages):
                p_end = seg_end if pi == len(pages) - 1 else cursor + dur * (weights[pi] / total_weight)
                page_spans.append((cursor, p_end, page))
                cursor = p_end

            fs = _js_round(seg.get("realFontSize") or seg.get("fontSize") or 35)
            ff = str(seg.get("fontFamily") or "Arial").replace("'", "")
            fc = self.parse_color_to_ffmpeg(seg.get("fontColor") or "#ffffff", 1)
            oc = self.parse_color_to_ffmpeg(seg.get("outlineColor") or "#000000", 1)
            cstyle = seg.get("captionStyle") or "box"
            lh = _js_round(seg.get("realLineHeight") or fs * 1.25)
            py = _js_round(seg.get("realPaddingY") or 12)
            bx = _js_round(seg["realBoxX"]) if _is_finite(seg.get("realBoxX")) else None
            by = _js_round(seg["realBoxY"]) if _is_finite(seg.get("realBoxY")) else None
            bw = _js_round(seg.get("realBoxWidth") or 0)
            bh = _js_round(seg.get("realBoxHeight") or 0)
            has_box = bx is not None and by is not None and bw > 0 and bh > 0
            for pi, (p_start, p_end, lines) in enumerate(page_spans):
                enable = f"between(t,{p_start:.3f},{p_end:.3f})"
                nlines = len(lines)
                if cstyle == "box" and has_box:
                    bc = self.build_box_color(seg.get("backgroundColor") or "#000000", 0.6)
                    bp = f"[v_subbox{sidx}_{pi}]"
                    graph.append(f"{cur}drawbox=x={bx}:y={by}:w={bw}:h={bh}:color={bc}:t=fill:enable='{enable}'{bp}")
                    cur = bp
                for li, line in enumerate(lines):
                    opad = f"[v_sub{sidx}_{pi}_{li}]"
                    esc = self.escape_drawtext(line)
                    if has_box:
                        x_expr = f"{bx}+({bw}-text_w)/2"
                        y_expr = str(by + py + li * lh)
                    elif seg.get("realX") is not None:
                        rx = _js_round(seg["realX"])
                        ry = _js_round(seg["realY"])
                        x_expr = str(rx)
                        y_expr = str(ry + py + li * lh)
                    else:
                        x_expr = "(w-text_w)/2"
                        y_expr = f"h-{80 + (nlines - li) * lh}"
                    dt = f"drawtext=expansion=none:{self._font_arg(ff)}:text='{esc}':x={x_expr}:y={y_expr}:fontsize={fs}:fontcolor={fc}"
                    if cstyle == "box" and not has_box:
                        bc = self.build_box_color(seg.get("backgroundColor") or "#000000", 0.6)
                        dt += f":box=1:boxcolor={bc}:boxborderw={py}"
                    elif cstyle == "outline":
                        bw_px = max(1, _js_round(fs * 0.15 / 2.0))
                        dt += f":borderw={bw_px}:bordercolor={oc}"
                    dt += f":enable='{enable}'"
                    graph.append(f"{cur}{dt}{opad}")
                    cur = opad

        return cur

    def _mix_in_media_audio(self, a_graph: list[str], media_items: list[dict[str, Any]]) -> bool:
        if not media_items:
            return False
        pads: list[str] = []
        for i, item in enumerate(media_items):
            delay_ms = max(0, _js_round(item["startTime"] * 1000))
            dur = max(0.05, item["endTime"] - item["startTime"])
            vol = item["volume"] if item.get("volume") is not None else 1
            pad = f"[mau{i}]"
            a_graph.append(
                f"[{item['_mediaInputIdx']}:a]atrim=duration={dur:.3f},asetpts=PTS-STARTPTS,"
                f"adelay={delay_ms}|{delay_ms},volume={vol}{pad}"
            )
            pads.append(pad)
        out_idx = -1
        for i in range(len(a_graph) - 1, -1, -1):
            if a_graph[i].endswith("[aout]"):
                out_idx = i
                break
        if out_idx >= 0:
            a_graph[out_idx] = a_graph[out_idx][:-6] + "[amain]"
            a_graph.append(f"[amain]{''.join(pads)}amix=inputs={1 + len(pads)}:duration=longest:dropout_transition=0:normalize=0[aout]")
        elif len(pads) == 1:
            a_graph.append(f"{pads[0]}anull[aout]")
        else:
            a_graph.append(f"{''.join(pads)}amix=inputs={len(pads)}:duration=longest:dropout_transition=0:normalize=0[aout]")
        return True

    def _subtitles_filter(self, ass_path: str) -> str:
        def esc(p: Any) -> str:
            return str(p).replace("\\", "/").replace(":", "\\:").replace("'", "\\'")

        fdir = f":fontsdir='{esc(self._fonts_dir)}'" if (self._fonts_dir and os.path.exists(self._fonts_dir)) else ""
        return f"subtitles=filename='{esc(ass_path)}'{fdir}"

    def _append_encode_scale_stage(
        self, result: dict[str, Any], target_w: int | None, target_h: int | None, fps: float | None
    ) -> bool:
        def ev(v: float) -> int:
            return max(2, _js_round(float(v) / 2) * 2)

        has_dim = _is_finite(target_w) and target_w > 0 and _is_finite(target_h) and target_h > 0
        has_fps = _is_finite(fps) and fps > 0
        if (not has_dim and not has_fps) or not result.get("filterComplex") or "[vout]" not in result["filterComplex"]:
            return False
        result["filterComplex"] = result["filterComplex"].replace("[vout]", "[vscale_in]")
        parts: list[str] = []
        if has_dim:
            tw, th = ev(target_w), ev(target_h)
            parts.extend(
                [
                    f"scale={tw}:{th}:force_original_aspect_ratio=decrease",
                    f"pad={tw}:{th}:(ow-iw)/2:(oh-ih)/2:{self._bg_fill_color()}",
                    "setsar=1",
                ]
            )
        if has_fps:
            parts.append(f"fps={_js_round(fps)}")
        result["filterComplex"] += f"; [vscale_in]{','.join(parts)}[vout]"
        return True

    def _finalize_audio_bus(
        self,
        a_graph: list[str],
        bed_pad: str | None,
        tts_pads: list[str],
        duration_sec: float | None = None,
    ) -> bool:
        """Mix base bed + optional BGM track + TTS clips with optional sidechain auto-ducking."""
        active_bed: str | None = bed_pad
        if self._bgm_audio_idx >= 0 and self._bgm_volume > 0.001:
            trim_part = (
                f"atrim=duration={duration_sec:.3f},asetpts=PTS-STARTPTS,"
                if (duration_sec is not None and _is_finite(duration_sec) and duration_sec > 0)
                else ""
            )
            a_graph.append(
                f"[{self._bgm_audio_idx}:a]{trim_part}volume={self._bgm_volume:.4f},"
                "aresample=44100,aformat=channel_layouts=stereo[abgm]"
            )
            if active_bed is not None:
                a_graph.append(f"{active_bed}aresample=44100,aformat=channel_layouts=stereo[abed_n]")
                a_graph.append(
                    "[abed_n][abgm]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[abed_total]"
                )
                active_bed = "[abed_total]"
            else:
                active_bed = "[abgm]"

        if not tts_pads:
            if active_bed is not None:
                a_graph.append(f"{active_bed}anull[aout]")
                return True
            return False

        if active_bed is None:
            if len(tts_pads) == 1:
                a_graph.append(f"{tts_pads[0]}anull[aout]")
            else:
                a_graph.append(
                    f"{''.join(tts_pads)}amix=inputs={len(tts_pads)}:duration=longest:dropout_transition=0:normalize=0[aout]"
                )
            return True

        if self._auto_ducking:
            if len(tts_pads) == 1:
                a_graph.append(f"{tts_pads[0]}aresample=44100,aformat=channel_layouts=stereo[tts_bus]")
            else:
                a_graph.append(
                    f"{''.join(tts_pads)}amix=inputs={len(tts_pads)}:duration=longest:dropout_transition=0:normalize=0,"
                    "aresample=44100,aformat=channel_layouts=stereo[tts_bus]"
                )
            a_graph.append("[tts_bus]asplit=2[tts_for_mix][tts_sc]")
            a_graph.append(f"{active_bed}aresample=44100,aformat=channel_layouts=stereo[abed_duck_in]")
            sc_params = _DUCKING_PRESETS.get(self._ducking_strength, _DUCKING_PRESETS["medium"])
            a_graph.append(f"[abed_duck_in][tts_sc]sidechaincompress={sc_params}[abed_ducked]")
            a_graph.append(
                "[abed_ducked][tts_for_mix]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0[aout]"
            )
            return True

        a_graph.append(
            f"{active_bed}{''.join(tts_pads)}amix=inputs={1 + len(tts_pads)}:duration=longest:dropout_transition=0:normalize=0[aout]"
        )
        return True

    def _build_legacy_graph(
        self,
        segments: list[dict[str, Any]],
        overlays: list[dict[str, Any]],
        speed: float,
        video_w: int,
        video_h: int,
        opts: dict[str, Any],
    ) -> dict[str, Any]:
        spd = float(speed) if _is_finite(speed) and speed > 0 else 1.0
        v_graph = [f"[vbase]setpts={1.0 / spd:.6f}*PTS[v_speed]"]

        def scale_times(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
            if spd == 1.0:
                return items
            return [{**x, "startTime": x["startTime"] / spd, "endTime": x["endTime"] / spd} for x in items]

        subs = [] if opts.get("subtitlesAssPath") else scale_times(segments)
        ovs = scale_times(overlays)
        sync_segs = opts.get("syncSegments") or segments
        tmap = lambda t: t if spd == 1.0 else t / spd

        last_v = self._render_visual_layers(v_graph, "[v_speed]", ovs, subs, video_w, video_h, sync_segs, tmap)
        if opts.get("subtitlesAssPath"):
            v_graph.append(f"{last_v}{self._subtitles_filter(opts['subtitlesAssPath'])}[vout]")
        else:
            v_graph.append(f"{last_v}null[vout]")

        tts_segs = [s for s in (opts.get("audioSegments") or segments) if s and s.get("audioPath")]
        a_graph: list[str] = []
        v_vol = opts["videoVolume"] if opts.get("videoVolume") is not None else 1
        tts_vol = opts["ttsVolume"] if opts.get("ttsVolume") is not None else 1.5
        has_audio = opts.get("hasAudio") is not False
        fit_mode = opts.get("fitMode") or "speed_up_tts"

        def emit_tts(seg: dict[str, Any], inp_idx: int, pad: str) -> None:
            pl = compute_tts_clip_placement(seg, {"speed": speed, "fitMode": fit_mode})
            parts: list[str] = []
            if pl["tempo"] != 1:
                parts.append(self._build_a_tempo(pl["tempo"]))
            if pl["trimDuration"] is not None:
                parts.append(f"atrim=duration={pl['trimDuration']:.3f}")
                parts.append(build_trim_fade_out(pl["trimDuration"]))
            parts.append(f"adelay={pl['delayMs']}|{pl['delayMs']}")
            parts.append(f"volume={tts_vol}")
            a_graph.append(f"[{inp_idx}:a]{','.join(parts)}{pad}")

        bed_pad: str | None = None
        if has_audio:
            if spd != 1:
                a_graph.append(f"[abase]{self._build_a_tempo(spd)},volume={v_vol}[orig_audio]")
                bed_pad = "[orig_audio]"
            elif v_vol != 1:
                a_graph.append(f"[abase]volume={v_vol}[orig_audio]")
                bed_pad = "[orig_audio]"
            else:
                bed_pad = "[abase]"

        tts_pads = []
        for i, s in enumerate(tts_segs):
            p = f"[tts{i}]"
            emit_tts(s, i + 1, p)
            tts_pads.append(p)

        has_base_out = self._finalize_audio_bus(a_graph, bed_pad, tts_pads, self._expected_dur)

        has_media_audio = self._mix_in_media_audio(
            a_graph,
            [o for o in ovs if o and o.get("_mediaInputIdx") is not None and (o.get("type") == "audio" or (o.get("type") == "video" and o.get("mediaHasAudio") is True))],
        )
        self._limit_audio_output(a_graph)
        return {
            "filterComplex": "; ".join(v_graph),
            "audioFilterComplex": "; ".join(a_graph),
            "hasTtsAudio": len(tts_segs) > 0,
            "ttsAudioPaths": [s["audioPath"] for s in tts_segs],
            "needsAudioSpeedFilter": has_audio,
            "producesAudioOut": has_base_out or has_media_audio,
            "hasMediaAudio": has_media_audio,
            "newTotalDuration": None,
        }

    def _build_planned_graph(
        self,
        segments: list[dict[str, Any]],
        overlays: list[dict[str, Any]],
        speed: float,
        video_w: int,
        video_h: int,
        plan: dict[str, Any],
        opts: dict[str, Any],
    ) -> dict[str, Any]:
        pieces = plan["pieces"]
        v_graph: list[str] = []
        has_audio = opts.get("hasAudio") is not False
        n = len(pieces)
        v_graph.append(f"[vbase]split={n}" + "".join(f"[srcv{i}]" for i in range(n)))
        if has_audio:
            v_graph.append(f"[abase]asplit={n}" + "".join(f"[srca{i}]" for i in range(n)))

        vpads: list[str] = []
        apads: list[str] = []
        for i, p in enumerate(pieces):
            st_s, en_s = f"{p['origStart']:.4f}", f"{p['origEnd']:.4f}"
            pts = f"{1.0 / p['videoSpeed']:.6f}"
            vp, ap = f"[pv{i}]", f"[pa{i}]"
            v_graph.append(f"[srcv{i}]trim=start={st_s}:end={en_s},setpts={pts}*(PTS-STARTPTS){vp}")
            if has_audio:
                v_graph.append(f"[srca{i}]atrim=start={st_s}:end={en_s},asetpts=PTS-STARTPTS,{self._build_a_tempo(p['bedTempo'])}{ap}")
                apads.append(ap)
            vpads.append(vp)

        v_graph.append(f"{''.join(vpads)}concat=n={n}:v=1:a=0[vplanned]")
        if has_audio:
            v_graph.append(f"{''.join(apads)}concat=n={n}:v=0:a=1[abed]")

        mapped_ovs = [{**o, "startTime": map_original_to_new(pieces, o["startTime"]), "endTime": map_original_to_new(pieces, o["endTime"])} for o in overlays]
        mapped_subs = [] if opts.get("subtitlesAssPath") else [
            {**s, "startTime": map_original_to_new(pieces, s["startTime"]), "endTime": map_original_to_new(pieces, s["endTime"])}
            for s in segments
        ]
        sync_segs = opts.get("syncSegments") or segments
        last_v = self._render_visual_layers(
            v_graph, "[vplanned]", mapped_ovs, mapped_subs, video_w, video_h, sync_segs, lambda t: map_original_to_new(pieces, t)
        )
        if opts.get("subtitlesAssPath"):
            v_graph.append(f"{last_v}{self._subtitles_filter(opts['subtitlesAssPath'])}[vout]")
        else:
            v_graph.append(f"{last_v}null[vout]")

        tts_segs = [s for s in (opts.get("audioSegments") or segments) if s and s.get("audioPath")]
        a_graph: list[str] = []
        piece_by_id = {p["id"]: p for p in pieces if p.get("id") is not None}
        v_vol = opts["videoVolume"] if opts.get("videoVolume") is not None else 1
        tts_vol = opts["ttsVolume"] if opts.get("ttsVolume") is not None else 1.5
        bed_pad: str | None = "[abed]" if has_audio else None
        if has_audio and v_vol != 1:
            a_graph.append(f"[abed]volume={v_vol}[abed_volumed]")
            bed_pad = "[abed_volumed]"

        tts_pads: list[str] = []
        for i, seg in enumerate(tts_segs):
            pl = compute_tts_clip_placement(seg, {"pieceById": piece_by_id, "pieces": pieces, "fitMode": opts.get("fitMode")})
            p = f"[tts{i}]"
            tempo_s = f"{self._build_a_tempo(pl['tempo'])}," if pl["tempo"] != 1 else ""
            trim_s = f"atrim=duration={pl['trimDuration']:.3f},{build_trim_fade_out(pl['trimDuration'])}," if pl["trimDuration"] is not None else ""
            a_graph.append(f"[{i + 1}:a]{tempo_s}{trim_s}adelay={pl['delayMs']}|{pl['delayMs']},volume={tts_vol}{p}")
            tts_pads.append(p)

        planned_dur = plan.get("newTotalDuration") or self._expected_dur
        has_base_out = self._finalize_audio_bus(a_graph, bed_pad, tts_pads, planned_dur)

        has_media_audio = self._mix_in_media_audio(
            a_graph,
            [o for o in mapped_ovs if o and o.get("_mediaInputIdx") is not None and (o.get("type") == "audio" or (o.get("type") == "video" and o.get("mediaHasAudio") is True))],
        )
        self._limit_audio_output(a_graph)
        return {
            "filterComplex": "; ".join(v_graph),
            "audioFilterComplex": "; ".join(a_graph),
            "hasTtsAudio": len(tts_segs) > 0,
            "ttsAudioPaths": [s["audioPath"] for s in tts_segs],
            "needsAudioSpeedFilter": False,
            "producesAudioOut": has_base_out or has_media_audio,
            "hasMediaAudio": has_media_audio,
            "newTotalDuration": plan.get("newTotalDuration"),
        }

    def build_filter_graph(
        self,
        segments: list[dict[str, Any]],
        overlays: list[dict[str, Any]] | None,
        speed: float = 1,
        video_w: int = 1920,
        video_h: int = 1080,
        plan: dict[str, Any] | None = None,
        opts: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        opts = opts or {}
        tts_count = sum(1 for s in (opts.get("audioSegments") or segments or []) if s and s.get("audioPath"))
        media_inputs: list[dict[str, Any]] = []
        tagged_ovs: list[dict[str, Any]] = []
        for ov in overlays or []:
            if ov and ov.get("type") in ("image", "video", "audio") and ov.get("src"):
                copy = {**ov, "_mediaInputIdx": 1 + tts_count + len(media_inputs)}
                media_inputs.append(
                    {
                        "path": ov["src"],
                        "kind": ov["type"],
                        "gif": bool(re.search(r"\.gif$", str(ov["src"]), re.I)),
                    }
                )
                tagged_ovs.append(copy)
            else:
                tagged_ovs.append(ov)

        video_segs = opts.get("videoSegments") or []
        bg_audio_path = opts.get("backgroundAudioPath") if isinstance(opts.get("backgroundAudioPath"), str) and opts.get("backgroundAudioPath") else None
        bg_audio_idx = (1 + tts_count + len(media_inputs)) if bg_audio_path else 0
        bgm_path = opts.get("bgmPath") if isinstance(opts.get("bgmPath"), str) and opts.get("bgmPath") else None
        bgm_audio_idx = (1 + tts_count + len(media_inputs) + (1 if bg_audio_path else 0)) if bgm_path else -1
        bgm_loop = opts.get("bgmLoop") is not False
        has_audio = True if bg_audio_path else (opts.get("hasAudio") is not False)

        self._bg = opts.get("background") or None
        self._fonts_dir = opts.get("fontsDir") or None
        self._font_catalog = None
        self._temp_dir = opts.get("tempDir") or None
        self._extra_temp_files = []
        self._bg_fps = _js_round(float(opts["sourceFps"])) if _is_finite(opts.get("sourceFps")) and opts["sourceFps"] else 30
        self._comp = opts.get("composition") or None
        self._video_transform = opts.get("videoTransform") or None
        self._bgm_audio_idx = bgm_audio_idx
        self._bgm_volume = max(0.0, min(3.0, float(opts.get("bgmVolume") if opts.get("bgmVolume") is not None else 0.25)))
        self._auto_ducking = bool(opts.get("autoDucking"))
        self._ducking_strength = str(opts.get("duckingStrength") or "medium").lower()
        exp_d = opts.get("expectedDuration")
        self._expected_dur = float(exp_d) if _is_finite(exp_d) and float(exp_d) > 0 else None
        self._src_w = _js_round(float(self._comp["sourceWidth"])) if (self._comp and _is_finite(self._comp.get("sourceWidth"))) else 0
        self._src_h = _js_round(float(self._comp["sourceHeight"])) if (self._comp and _is_finite(self._comp.get("sourceHeight"))) else 0

        base_graph: list[str] = []
        src_dur = float(opts["sourceDurationSec"]) if _is_finite(opts.get("sourceDurationSec")) else None
        self._build_base_tracks(video_segs, has_audio, video_w, video_h, base_graph, src_dur, bg_audio_idx)
        eff_opts = opts if has_audio == (opts.get("hasAudio") is not False) else {**opts, "hasAudio": has_audio}

        if not plan or not plan.get("pieces"):
            result = self._build_legacy_graph(segments, tagged_ovs, speed, video_w, video_h, eff_opts)
        else:
            result = self._build_planned_graph(segments, tagged_ovs, speed, video_w, video_h, plan, eff_opts)

        if base_graph:
            result["filterComplex"] = "; ".join(base_graph) + "; " + result["filterComplex"]
        result["mediaInputs"] = media_inputs
        self._append_encode_scale_stage(result, opts.get("targetWidth"), opts.get("targetHeight"), opts.get("targetFps"))
        result["watermarkInput"] = None
        result["backgroundAudioInput"] = {"index": bg_audio_idx, "path": bg_audio_path} if bg_audio_path else None
        result["bgmAudioInput"] = (
            {"index": bgm_audio_idx, "path": bgm_path, "loop": bgm_loop}
            if bgm_path
            else None
        )
        result["extraTempFiles"] = list(self._extra_temp_files)
        return result
