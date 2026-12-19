"""Video geometry & canvas coordinate mapper (converted from module `Nn`)."""

from __future__ import annotations

import math
import re
from typing import Any

MIN_DIM: int = 2
MAX_DIM: int = 16384


def _js_round(val: float) -> int:
    return math.floor(val + 0.5)


def _pos_num(val: Any) -> float:
    if isinstance(val, bool):
        return 0.0
    if isinstance(val, (int, float)):
        v = float(val)
    else:
        try:
            m = re.match(r"^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)", str(val))
            v = float(m.group(1)) if m else 0.0
        except (TypeError, ValueError):
            return 0.0
    return v if math.isfinite(v) and v > 0 else 0.0


def _is_finite(val: Any) -> bool:
    return isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(val)


def even_dim(val: Any) -> int:
    ev = _js_round(_pos_num(val) / 2.0) * 2
    return max(MIN_DIM, min(MAX_DIM, ev))


def parse_aspect(ratio_str: Any, source_w: Any, source_h: Any) -> float:
    sw = _pos_num(source_w)
    sh = _pos_num(source_h)
    default_ratio = sw / sh if (sw and sh) else (16.0 / 9.0)
    s = str("" if ratio_str is None else ratio_str).strip()
    if not s or s == "original":
        return default_ratio
    m = re.match(r"^(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)$", s)
    if not m:
        return default_ratio
    w_part = float(m.group(1))
    h_part = float(m.group(2))
    return (w_part / h_part) if (w_part > 0 and h_part > 0) else default_ratio


def frame_from_short_side(short_side: Any, aspect: Any) -> dict[str, int]:
    ss = max(MIN_DIM, _pos_num(short_side) or MIN_DIM)
    asp = _pos_num(aspect) or (16.0 / 9.0)
    w = ss * asp if asp >= 1 else ss
    h = ss if asp >= 1 else ss / asp
    return {"width": even_dim(w), "height": even_dim(h)}


def compute_output_frame(spec: dict[str, Any] | None) -> dict[str, Any]:
    d = spec or {}
    sw = _pos_num(d.get("sourceWidth"))
    sh = _pos_num(d.get("sourceHeight"))
    aspect = parse_aspect(d.get("previewRatio"), sw, sh)
    res_h = _pos_num(d.get("resolutionH"))
    if res_h:
        out = frame_from_short_side(res_h, aspect)
        out["aspect"] = aspect
        return out
    if not sw or not sh:
        return {"width": 0, "height": 0, "aspect": aspect}
    src_aspect = sw / sh
    if abs(src_aspect - aspect) <= max(1.0, aspect) * 1e-6:
        return {"width": even_dim(sw), "height": even_dim(sh), "aspect": aspect}
    out = frame_from_short_side(min(sw, sh), aspect)
    out["aspect"] = aspect
    return out


def contain_rect(src_w: Any, src_h: Any, box: dict[str, Any] | None) -> dict[str, float]:
    bx = float(box["x"]) if box and _is_finite(box.get("x")) else 0.0
    by = float(box["y"]) if box and _is_finite(box.get("y")) else 0.0
    bw = _pos_num(box.get("width") if box else None)
    bh = _pos_num(box.get("height") if box else None)
    sw = _pos_num(src_w)
    sh = _pos_num(src_h)
    if not bw or not bh:
        return {"x": bx, "y": by, "width": 0.0, "height": 0.0}
    if not sw or not sh:
        return {"x": bx, "y": by, "width": bw, "height": bh}
    src_asp = sw / sh
    box_asp = bw / bh
    if src_asp > box_asp:
        rw = bw
        rh = bw / src_asp
    else:
        rh = bh
        rw = bh * src_asp
    return {
        "x": bx + (bw - rw) / 2.0,
        "y": by + (bh - rh) / 2.0,
        "width": rw,
        "height": rh,
    }


def overlay_is_box_only(overlay: Any) -> bool:
    is_obj = isinstance(overlay, dict)
    ov_type = overlay.get("type") if is_obj else overlay
    return (
        ov_type not in ("filter", "audio", "video")
        and (ov_type != "blur" or not is_obj or not overlay.get("syncSubtitles"))
    )


def composition_scale(
    ref_w: Any, ref_h: Any, out_w: Any, out_h: Any
) -> dict[str, float]:
    rw, rh = _pos_num(ref_w), _pos_num(ref_h)
    ow, oh = _pos_num(out_w), _pos_num(out_h)
    if not rw or not rh or not ow or not oh:
        return {"x": 1.0, "y": 1.0}
    return {"x": ow / rw, "y": oh / rh}


def sanitize_composition(
    comp: dict[str, Any] | None, source_info: dict[str, Any] | None
) -> dict[str, Any] | None:
    if not isinstance(comp, dict):
        return None
    info = source_info or {}
    ref_w = _js_round(_pos_num(comp.get("refCanvasWidth")))
    ref_h = _js_round(_pos_num(comp.get("refCanvasHeight")))
    if not ref_w or not ref_h or ref_w > MAX_DIM or ref_h > MAX_DIM:
        return None
    raw_ratio = str("" if comp.get("previewRatio") is None else comp.get("previewRatio")).strip()
    ratio = (
        raw_ratio
        if re.match(r"^(original|\d{1,4}(?:\.\d+)?:\d{1,4}(?:\.\d+)?)$", raw_ratio)
        else "original"
    )
    sw = _pos_num(info.get("sourceWidth"))
    sh = _pos_num(info.get("sourceHeight"))
    out = compute_output_frame(
        {
            "sourceWidth": sw,
            "sourceHeight": sh,
            "previewRatio": ratio,
            "resolutionH": info.get("resolutionH"),
        }
    )
    if not out["width"] or not out["height"]:
        return None
    return {
        "previewRatio": ratio,
        "refCanvasWidth": ref_w,
        "refCanvasHeight": ref_h,
        "outputWidth": out["width"],
        "outputHeight": out["height"],
        "sourceWidth": _js_round(sw) or 0,
        "sourceHeight": _js_round(sh) or 0,
        "claimedWidth": _js_round(_pos_num(comp.get("outputWidth"))) or 0,
        "claimedHeight": _js_round(_pos_num(comp.get("outputHeight"))) or 0,
    }


def create_geometry_mapper(spec: dict[str, Any] | None) -> dict[str, Any]:
    d = spec or {}
    comp = d.get("composition") or None
    legacy = comp is None
    src_w = _pos_num(d.get("sourceWidth"))
    src_h = _pos_num(d.get("sourceHeight"))
    raw_fr = d.get("frameRect")
    frame_rect = (
        raw_fr
        if raw_fr and _pos_num(raw_fr.get("width")) and _pos_num(raw_fr.get("height"))
        else {"x": 0.0, "y": 0.0, "width": src_w, "height": src_h}
    )

    out_w = _js_round(src_w) if legacy else comp["outputWidth"]
    out_h = _js_round(src_h) if legacy else comp["outputHeight"]
    sx = (src_w / frame_rect["width"] if frame_rect["width"] else 1.0) if legacy else (comp["outputWidth"] / comp["refCanvasWidth"])
    sy = (src_h / frame_rect["height"] if frame_rect["height"] else 1.0) if legacy else (comp["outputHeight"] / comp["refCanvasHeight"])

    def to_x(x: float) -> float:
        return (x - frame_rect["x"]) * sx if legacy else x * sx

    def to_y(y: float) -> float:
        return (y - frame_rect["y"]) * sy if legacy else y * sy

    font_scale = (
        1.0
        if (legacy or not frame_rect["width"] or not src_w)
        else (frame_rect["width"] / src_w * sx)
    )
    src_scale_y = (
        1.0
        if (legacy or not frame_rect["height"] or not src_h)
        else (frame_rect["height"] / src_h * sy)
    )
    hidden = {"x": 0, "y": 0, "width": 0, "height": 0, "visible": False}

    def floor_even(v: float) -> int:
        return max(0, math.floor(v / 2.0) * 2)

    def ceil_even(v: float) -> int:
        return max(2, math.ceil(v / 2.0) * 2)

    def clip_even(x0: float, y0: float, x1: float, y1: float) -> dict[str, Any]:
        cx0 = max(0.0, x0)
        cy0 = max(0.0, y0)
        cx1 = min(float(out_w), x1)
        cy1 = min(float(out_h), y1)
        if not (cx1 > cx0) or not (cy1 > cy0):
            return dict(hidden)
        x = floor_even(_js_round(cx0))
        y = floor_even(_js_round(cy0))
        w = min(ceil_even(_js_round(cx1) - x), out_w - x)
        h = min(ceil_even(_js_round(cy1) - y), out_h - y)
        if w < 2 or h < 2:
            return dict(hidden)
        return {"x": x, "y": y, "width": w, "height": h, "visible": True}

    def map_box(box: dict[str, Any] | None) -> dict[str, Any]:
        bx = float(box.get("x") or 0) if box else 0.0
        by = float(box.get("y") or 0) if box else 0.0
        bw = float(box.get("width") or 0) if box else 0.0
        bh = float(box.get("height") or 0) if box else 0.0
        if legacy:
            rx = _js_round(to_x(bx))
            ry = _js_round(to_y(by))
            rw = max(2, _js_round(bw * sx))
            rh = max(2, _js_round(bh * sy))
            rx = max(0, min(out_w - 2, rx))
            ry = max(0, min(out_h - 2, ry))
            if rx + rw > out_w:
                rw = out_w - rx
            if ry + rh > out_h:
                rh = out_h - ry
            if rw % 2 != 0:
                rw = max(2, rw - 1)
            if rh % 2 != 0:
                rh = max(2, rh - 1)
            if rx % 2 != 0:
                rx = max(0, rx - 1)
            if ry % 2 != 0:
                ry = max(0, ry - 1)
            return {"x": rx, "y": ry, "width": rw, "height": rh, "visible": True}
        mx = to_x(bx)
        my = to_y(by)
        return clip_even(mx, my, mx + bw * sx, my + bh * sy)

    def map_source_norm_box(
        norm_box: list[Any] | None, target_rect: dict[str, Any] | None = None
    ) -> dict[str, Any]:
        x0 = float(norm_box[0]) if norm_box and len(norm_box) > 0 and norm_box[0] else 0.0
        y0 = float(norm_box[1]) if norm_box and len(norm_box) > 1 and norm_box[1] else 0.0
        x1 = float(norm_box[2]) if norm_box and len(norm_box) > 2 and norm_box[2] else 0.0
        y1 = float(norm_box[3]) if norm_box and len(norm_box) > 3 and norm_box[3] else 0.0
        if legacy:
            return {
                "x": max(0, _js_round(x0 * src_w)),
                "y": max(0, _js_round(y0 * src_h)),
                "width": max(2, _js_round((x1 - x0) * src_w)),
                "height": max(2, _js_round((y1 - y0) * src_h)),
                "visible": True,
            }
        rect = target_rect or {"x": 0.0, "y": 0.0, "width": 0.0, "height": 0.0}
        px = (rect["x"] + x0 * rect["width"]) * sx
        py = (rect["y"] + y0 * rect["height"]) * sy
        return clip_even(
            px,
            py,
            px + (x1 - x0) * rect["width"] * sx,
            py + (y1 - y0) * rect["height"] * sy,
        )

    return {
        "legacy": legacy,
        "outWidth": out_w,
        "outHeight": out_h,
        "sx": sx,
        "sy": sy,
        "toX": to_x,
        "toY": to_y,
        "sizeScale": sx,
        "fontScale": font_scale,
        "srcScaleY": src_scale_y,
        "mapBox": map_box,
        "mapSourceNormBox": map_source_norm_box,
    }


def ocr_box_fields_for_export(
    seg: dict[str, Any] | None,
    mapper: dict[str, Any],
    placement_rect: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    if not seg or not isinstance(seg.get("ocrBox"), list) or len(seg["ocrBox"]) < 4:
        return None
    mapped = mapper["mapSourceNormBox"](seg["ocrBox"], placement_rect)
    if mapped["visible"]:
        return {
            "realOcrVisible": True,
            "realOcrBoxX": mapped["x"],
            "realOcrBoxY": mapped["y"],
            "realOcrBoxWidth": mapped["width"],
            "realOcrBoxHeight": mapped["height"],
        }
    return {"realOcrVisible": False}


def map_overlay_for_export(
    overlay: dict[str, Any] | None, mapper: dict[str, Any]
) -> dict[str, Any] | None:
    if not overlay:
        return overlay
    box = mapper["mapBox"](overlay)
    if not box["visible"] and overlay_is_box_only(overlay):
        return None

    real_font_size = None
    if overlay.get("type") == "text" and overlay.get("fontSize"):
        raw_scale = overlay.get("scale")
        scale = max(1.0, float(raw_scale)) if raw_scale is not None else 100.0
        real_font_size = max(1, _js_round(float(overlay["fontSize"]) * scale * mapper["fontScale"] / 100.0))

    real_blur_radius = None
    real_pixel_size = None
    real_delogo_band = None
    extra: dict[str, Any] = {}
    if overlay.get("type") == "blur":
        real_blur_radius = max(1, _js_round(float(overlay.get("blurRadius") or 25) * mapper["sizeScale"]))
        if overlay.get("pixelSize") is not None:
            real_pixel_size = max(2, _js_round(float(overlay["pixelSize"]) * mapper["sizeScale"]))
        if overlay.get("delogoBand") is not None:
            real_delogo_band = max(1, _js_round(float(overlay["delogoBand"]) * mapper["sizeScale"]))
        extra = {
            "realOffsetLeft": float(overlay.get("offsetLeft") or 0) * mapper["fontScale"],
            "realOffsetRight": float(overlay.get("offsetRight") or 0) * mapper["fontScale"],
            "realOffsetTop": float(overlay.get("offsetTop") or 0) * mapper["srcScaleY"],
            "realOffsetBottom": float(overlay.get("offsetBottom") or 0) * mapper["srcScaleY"],
        }

    out = dict(overlay)
    out.update(
        {
            "realX": box["x"],
            "realY": box["y"],
            "realWidth": box["width"],
            "realHeight": box["height"],
            "realVisible": box["visible"],
            "realFontSize": real_font_size,
            "realBlurRadius": real_blur_radius,
            "realPixelSize": real_pixel_size,
            "realDelogoBand": real_delogo_band,
        }
    )
    out.update(extra)
    return out
