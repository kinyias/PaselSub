"""ASS subtitle generator & segment text helpers (converted from top-level `node_helper.js`)."""

from __future__ import annotations

import math
import re
from typing import Any

from ..translation.prompt_utils import normalize_dual_speaker
from .fonts import ass_font_metrics, load_font_catalog


def _js_round(val: float) -> int:
    return math.floor(val + 0.5)


def _is_finite(val: Any) -> bool:
    return isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(val)


def hex_to_ass_color(color: Any, opacity: float | None = None) -> dict[str, str]:
    r, g, b, a = 255, 255, 255, 1.0
    if isinstance(color, str):
        if color.startswith("#"):
            h = color[1:]
            if len(h) >= 6:
                r = int(h[0:2], 16)
                g = int(h[2:4], 16)
                b = int(h[4:6], 16)
            if len(h) >= 8:
                a = int(h[6:8], 16) / 255.0
        else:
            m = re.match(r"rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)", color, re.I)
            if m:
                r, g, b = int(m.group(1)), int(m.group(2)), int(m.group(3))
                if m.group(4) is not None:
                    a = float(m.group(4))
    if opacity is not None:
        a = opacity

    def h2(v: float) -> str:
        return f"{max(0, min(255, _js_round(v))):02X}"

    return {
        "color": f"&H{h2(b)}{h2(g)}{h2(r)}&",
        "alpha": f"&H{h2((1.0 - a) * 255.0)}&",
    }


def format_ass_time(seconds: float) -> str:
    s = max(0.0, float(seconds))
    hh = math.floor(s / 3600)
    mm = math.floor((s % 3600) / 60)
    ss = math.floor(s % 60)
    cs = math.floor((s - math.floor(s)) * 100)
    return f"{hh}:{mm:02d}:{ss:02d}.{cs:02d}"


def escape_ass_text(text: Any) -> str:
    return (
        re.sub(r"\r?\n", " ", str(text or ""))
        .replace("\\", "/")
        .replace("{", "(")
        .replace("}", ")")
    )


def spoken_take_of_seg(seg: dict[str, Any] | None) -> str:
    if not seg:
        return ""
    dub = (seg.get("dubbingText") or "").strip()
    if dub:
        return dub
    tr = (seg.get("translation") or "").strip()
    return tr or (seg.get("text") or "")


def spoken_text_of_seg(seg: dict[str, Any] | None) -> str:
    norm = normalize_dual_speaker(str(spoken_take_of_seg(seg) or ""))
    return re.sub(r"\s*\|\|\s*", ". ", norm).strip()


def subtitle_text_of_seg(seg: dict[str, Any] | None) -> str:
    if not seg:
        return ""
    dub = (seg.get("dubbingText") or "").strip()
    if dub:
        return dub
    sub = (seg.get("subtitleText") or "").strip()
    if sub:
        return sub
    tr = (seg.get("translation") or "").strip()
    return tr or (seg.get("text") or "").strip()


def _split_dual_speaker_lines(text: str) -> list[str]:
    return [f"- {p.strip()}" for p in str(text or "").split("||") if p.strip()]


def _ass_rounded_rect_path(w: float, h: float, r: float) -> str:
    w = max(1.0, float(w))
    h = max(1.0, float(h))
    r = max(0.0, min(float(r), w / 2.0, h / 2.0))
    if r <= 0.5:
        return f"m 0 0 l {_js_round(w)} 0 l {_js_round(w)} {_js_round(h)} l 0 {_js_round(h)}"
    k = 0.55228475
    c = r * (1.0 - k)

    def f(v: float) -> str:
        return f"{v:.1f}"

    return (
        f"m {f(r)} 0 "
        f"l {f(w - r)} 0 "
        f"b {f(w - c)} 0 {f(w)} {f(c)} {f(w)} {f(r)} "
        f"l {f(w)} {f(h - r)} "
        f"b {f(w)} {f(h - c)} {f(w - c)} {f(h)} {f(w - r)} {f(h)} "
        f"l {f(r)} {f(h)} "
        f"b {f(c)} {f(h)} 0 {f(h - c)} 0 {f(h - r)} "
        f"l 0 {f(r)} "
        f"b 0 {f(c)} {f(c)} 0 {f(r)} 0"
    )


def generate_ass(
    segments: list[dict[str, Any]],
    video_w: int,
    video_h: int,
    fonts_dir: str | None = None,
) -> str:
    catalog = load_font_catalog(fonts_dir)
    matrix = "TV.709" if (video_h >= 720 or video_w >= 1280) else "TV.601"
    header = [
        "[Script Info]",
        "ScriptType: v4.00+",
        f"PlayResX: {video_w}",
        f"PlayResY: {video_h}",
        f"YCbCr Matrix: {matrix}",
        "WrapStyle: 2",
        "ScaledBorderAndShadow: yes",
        "",
        "[V4+ Styles]",
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
        "Style: Default,Arial,35,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,2,0,0,80,1",
        "Style: DefaultBox,Arial,35,&H00FFFFFF,&H00FFFFFF,&H80000000,&H80000000,0,0,0,0,100,100,0,0,3,8,0,5,0,0,0,1",
        "",
        "[Events]",
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ]
    events: list[str] = []
    for seg in segments:
        raw = subtitle_text_of_seg(seg)
        if "||" in raw:
            pages = [_split_dual_speaker_lines(raw)]
        elif isinstance(seg.get("realLines"), list) and seg["realLines"]:
            pages = [list(seg["realLines"])]
        else:
            words = re.sub(r"\r?\n", " ", str(raw)).strip().split()
            if not words:
                continue
            wpl = max(1, int(seg.get("wordsPerLine") or 12))
            lps = max(1, int(seg.get("linesPerSegment") or 2))
            all_lines = [" ".join(words[i : i + wpl]) for i in range(0, len(words), wpl)]
            pages = [all_lines[i : i + lps] for i in range(0, len(all_lines), lps)]
        if not pages or not pages[0]:
            continue

        seg_start = float(seg["startTime"])
        seg_end = float(seg["endTime"])
        dur = max(0.001, seg_end - seg_start)
        weights = [max(1, sum(len(ln.split()) for ln in page)) for page in pages]
        total_weight = sum(weights)
        page_spans: list[tuple[str, str, list[str]]] = []
        cursor = seg_start
        for pi, page in enumerate(pages):
            p_end = seg_end if pi == len(pages) - 1 else cursor + dur * (weights[pi] / total_weight)
            page_spans.append((format_ass_time(cursor), format_ass_time(p_end), page))
            cursor = p_end

        raw_fs = seg.get("realFontSize")
        if _is_finite(raw_fs):
            fs = _js_round(float(raw_fs))
        else:
            base_fs = float(seg.get("fontSize") or 35)
            # Scale relative to a 720p reference height so exported subtitles match preview proportions
            scale_h = max(0.5, float(video_h) / 720.0) if video_h > 0 else 1.0
            fs = _js_round(base_fs * scale_h)
        ff = re.sub(r"[(),]", "", escape_ass_text(seg.get("fontFamily") or "Arial"))
        metrics = ass_font_metrics(seg.get("fontFamily"), catalog)
        ass_fs = max(1, _js_round(fs * metrics["fsScale"]))
        top_shift = fs * metrics["topShiftPerEm"]

        cstyle = seg.get("captionStyle") or "box"
        bg_en = bool(seg["bgEnabled"]) if seg.get("bgEnabled") is not None else (cstyle == "box")
        stroke_en = bool(seg["strokeEnabled"]) if seg.get("strokeEnabled") is not None else (cstyle == "outline")
        raw_bgo = seg.get("bgOpacity")
        bgo = 0.68 if raw_bgo is None else (float(raw_bgo) if float(raw_bgo) <= 1 else float(raw_bgo) / 100.0)
        sw_pct = float(seg["strokeWidth"]) if _is_finite(seg.get("strokeWidth")) else 15.0
        raw_to = seg.get("textOpacity")
        text_op = 1.0 if raw_to is None else (float(raw_to) if float(raw_to) <= 1 else float(raw_to) / 100.0)
        prim = hex_to_ass_color(seg.get("fontColor") or "#ffffff", text_op)
        lh = _js_round(seg.get("realLineHeight") or fs * 1.25)
        py = _js_round(seg["realPaddingY"] if seg.get("realPaddingY") is not None else 12)
        raw_radius = seg.get("bgRadius")
        scale_h = max(0.5, float(video_h) / 720.0) if video_h > 0 else 1.0
        bg_radius = max(0.0, float(6 if raw_radius is None else raw_radius) * scale_h)

        bx = _js_round(seg["realBoxX"]) if _is_finite(seg.get("realBoxX")) else None
        by = _js_round(seg["realBoxY"]) if _is_finite(seg.get("realBoxY")) else None
        bw = _js_round(seg.get("realBoxWidth") or 0)
        bh = _js_round(seg.get("realBoxHeight") or 0)
        has_box = bx is not None and by is not None and bw > 0 and bh > 0

        # Normalized center coordinates from drag-and-drop in PreviewCanvas (0..1)
        raw_sub_x = seg.get("subX")
        raw_sub_y = seg.get("subY")
        has_norm_pos = _is_finite(raw_sub_x) or _is_finite(raw_sub_y)
        norm_x = max(0.02, min(0.98, float(raw_sub_x))) if _is_finite(raw_sub_x) else 0.5
        norm_y = max(0.02, min(0.98, float(raw_sub_y))) if _is_finite(raw_sub_y) else 0.86

        if stroke_en:
            sc = hex_to_ass_color(seg.get("strokeColor") or seg.get("outlineColor") or "#000000")
            sa = hex_to_ass_color("#000000", text_op)["alpha"]
            bord = f"\\3c{sc['color']}\\3a{sa}\\bord{max(1, _js_round(fs * (sw_pct / 100.0) / 2.0))}"
        else:
            bord = "\\bord0"

        if seg.get("shadowEnabled"):
            shc = hex_to_ass_color(seg.get("shadowColor") or "#000000", text_op)
            sh_blur = float(seg.get("shadowBlur") or 20)
            shad_tag = f"\\4c{shc['color']}\\4a{shc['alpha']}\\shad{max(1, _js_round(fs * 0.06))}\\blur{max(0.5, round(sh_blur / 20.0, 2))}"
        else:
            shad_tag = "\\shad0"

        for start, end, lines in page_spans:
            if bg_en and has_box:
                bgc = hex_to_ass_color(seg.get("backgroundColor") or "#000000", bgo * text_op)
                rect_path = _ass_rounded_rect_path(bw, bh, bg_radius)
                events.append(
                    f"Dialogue: 0,{start},{end},Default,,0,0,0,,"
                    f"{{\\an7\\pos({bx},{by})\\1c{bgc['color']}\\1a{bgc['alpha']}\\bord0\\shad0\\p1}}"
                    f"{rect_path}{{\\p0}}"
                )

            if has_box:
                cx = _js_round(bx + bw / 2.0)
                for li, line in enumerate(lines):
                    cy = _js_round(by + py + li * lh + top_shift)
                    events.append(
                        f"Dialogue: 1,{start},{end},Default,,0,0,0,,"
                        f"{{\\an8\\pos({cx},{cy})\\fn{ff}\\fs{ass_fs}\\1c{prim['color']}\\1a{prim['alpha']}{bord}{shad_tag}}}"
                        f"{escape_ass_text(line)}"
                    )
            else:
                joined = "\\N".join(escape_ass_text(ln) for ln in lines)
                pos_tag = (
                    f"\\an5\\pos({_js_round(norm_x * video_w)},{_js_round(norm_y * video_h)})"
                    if has_norm_pos
                    else "\\an2"
                )
                margin_v = 0 if has_norm_pos else max(24, _js_round(video_h * 0.08))
                if bg_en and not stroke_en:
                    bgc = hex_to_ass_color(seg.get("backgroundColor") or "#000000", bgo * text_op)
                    if bg_radius > 0.5:
                        pad_x = max(8, _js_round(fs * 0.45))
                        pad_y = max(4, _js_round(fs * 0.25))
                        max_chars = max((len(ln) for ln in lines), default=1)
                        est_w = max(fs, _js_round(max_chars * fs * 0.56)) + pad_x * 2
                        est_h = _js_round(len(lines) * lh) + pad_y * 2
                        cx = _js_round(norm_x * video_w) if has_norm_pos else _js_round(video_w / 2.0)
                        cy = (
                            _js_round(norm_y * video_h)
                            if has_norm_pos
                            else _js_round(video_h - margin_v - est_h / 2.0)
                        )
                        bx0 = _js_round(cx - est_w / 2.0)
                        by0 = _js_round(cy - est_h / 2.0)
                        rect_path = _ass_rounded_rect_path(est_w, est_h, bg_radius)
                        events.append(
                            f"Dialogue: 0,{start},{end},Default,,0,0,0,,"
                            f"{{\\an7\\pos({bx0},{by0})\\1c{bgc['color']}\\1a{bgc['alpha']}\\bord0\\shad0\\p1}}"
                            f"{rect_path}{{\\p0}}"
                        )
                        events.append(
                            f"Dialogue: 1,{start},{end},Default,,0,0,0,,"
                            f"{{\\an5\\pos({cx},{cy})\\fn{ff}\\fs{ass_fs}\\1c{prim['color']}\\1a{prim['alpha']}{bord}{shad_tag}}}"
                            f"{joined}"
                        )
                    else:
                        pad_bord = max(4, _js_round(fs * 0.28))
                        events.append(
                            f"Dialogue: 1,{start},{end},DefaultBox,,0,0,{margin_v},,"
                            f"{{{pos_tag}\\fn{ff}\\fs{ass_fs}\\1c{prim['color']}\\1a{prim['alpha']}"
                            f"\\3c{bgc['color']}\\3a{bgc['alpha']}\\4c{bgc['color']}\\4a{bgc['alpha']}\\bord{pad_bord}\\shad0}}"
                            f"{joined}"
                        )
                else:
                    events.append(
                        f"Dialogue: 1,{start},{end},Default,,0,0,{margin_v},,"
                        f"{{{pos_tag}\\fn{ff}\\fs{ass_fs}\\1c{prim['color']}\\1a{prim['alpha']}{bord}{shad_tag}}}"
                        f"{joined}"
                    )

    return "\ufeff" + "\n".join(header + events) + "\n"


def generate_ass_file(
    segments: list[dict[str, Any]],
    video_w: int,
    video_h: int,
    out_path: str,
    fonts_dir: str | None = None,
) -> str:
    content = generate_ass(segments, video_w, video_h, fonts_dir)
    with open(out_path, "w", encoding="utf-8") as f:
        f.write(content)
    return out_path
