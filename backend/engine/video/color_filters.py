"""FFmpeg color filter chain builder (converted from module `Yi`)."""

from __future__ import annotations

import math
from typing import Any

from .color_presets import COLOR_FILTER_PRESETS_DATA

COLOR_FILTER_PRESETS: list[dict[str, Any]] = COLOR_FILTER_PRESETS_DATA["presets"]
_PRESET_MAP: dict[str, dict[str, Any]] = {p["id"]: p for p in COLOR_FILTER_PRESETS}


def _fmt(val: float) -> str:
    rounded = round(val, 4)
    if rounded == 0:
        return "0"
    if float(rounded).is_integer():
        return str(int(rounded))
    return f"{rounded:.4f}".rstrip("0").rstrip(".")


def _clamp_intensity(intensity: Any) -> float:
    try:
        v = float(1 if intensity is None else intensity)
    except (TypeError, ValueError):
        return 1.0
    if not math.isfinite(v):
        return 1.0
    return min(1.0, max(0.0, v))


def _lerp(target: float, base: float, t: float) -> float:
    return base + (target - base) * t


def _hex_to_yuv(hex6: str, width: float | None, height: float | None) -> dict[str, float]:
    r = int(hex6[0:2], 16) / 255.0
    g = int(hex6[2:4], 16) / 255.0
    b = int(hex6[4:6], 16) / 255.0
    hd = (height or 1080) >= 720 or (width or 1920) >= 1280
    kr, kb = (0.2126, 0.0722) if hd else (0.299, 0.114)
    y = kr * r + (1 - kr - kb) * g + kb * b
    return {
        "y": 16 + y * 219,
        "u": 128 + (b - y) * 112 / (1 - kb),
        "v": 128 + (r - y) * 112 / (1 - kr),
    }


def build_color_filter_chain(
    preset_id: str | None,
    intensity: Any = 1,
    enable_expr: str | None = None,
    width: float | None = None,
    height: float | None = None,
) -> str | None:
    preset = _PRESET_MAP.get(preset_id or "")
    if not preset:
        return None
    t = _clamp_intensity(intensity)
    if t <= 0:
        return None

    enable = f":enable='{enable_expr}'" if enable_expr else ""
    filters: list[str] = []

    sepia = float(preset.get("sepia") or 0) * t
    if sepia > 0.001:
        def m(target: float, base: float) -> str:
            return _fmt(_lerp(target, base, sepia))

        filters.append(
            f"colorchannelmixer=rr={m(0.393, 1)}:rg={m(0.769, 0)}:rb={m(0.189, 0)}"
            f":gr={m(0.349, 0)}:gg={m(0.686, 1)}:gb={m(0.168, 0)}"
            f":br={m(0.272, 0)}:bg={m(0.534, 0)}:bb={m(0.131, 1)}{enable}"
        )

    hue = float(preset.get("hue") or 0) * t
    if abs(hue) > 0.05:
        filters.append(f"hue=h={_fmt(hue)}{enable}")

    contrast = _lerp(float(preset["contrast"]) if "contrast" in preset else 1.0, 1.0, t)
    sat = max(0.0, _lerp(float(preset["sat"]) if "sat" in preset else 1.0, 1.0, t))
    gamma = _lerp(float(preset["gamma"]) if "gamma" in preset else 1.0, 1.0, t)
    brightness = ((float(preset["bright"]) if "bright" in preset else 1.0) - 1.0) * 0.5 * t

    eq_parts: list[str] = []
    if abs(contrast - 1.0) > 0.001:
        eq_parts.append(f"contrast={_fmt(contrast)}")
    if abs(sat - 1.0) > 0.001:
        eq_parts.append(f"saturation={_fmt(sat)}")
    if abs(gamma - 1.0) > 0.001:
        eq_parts.append(f"gamma={_fmt(gamma)}")
    if abs(brightness) > 0.001:
        eq_parts.append(f"brightness={_fmt(brightness)}")
    if eq_parts:
        filters.append(f"eq={':'.join(eq_parts)}{enable}")

    tint = preset.get("tint")
    if tint and tint.get("color"):
        alpha = min(1.0, max(0.0, float(tint.get("alpha") or 0) * t))
        if alpha > 0.003:
            hex6 = str(tint["color"]).replace("#", "")[:6]
            yuv = _hex_to_yuv(hex6, width, height)
            keep = _fmt(1.0 - alpha)
            filters.append(
                f"lutyuv=y='val*{keep}+{_fmt(yuv['y'] * alpha)}'"
                f":u='val*{keep}+{_fmt(yuv['u'] * alpha)}'"
                f":v='val*{keep}+{_fmt(yuv['v'] * alpha)}'{enable}"
            )

    return ",".join(filters) if filters else None
