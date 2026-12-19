"""Font catalog loader & ASS font metrics parser (converted from module `yn`)."""

from __future__ import annotations

import json
import os
import struct
from typing import Any

_CATALOG_CACHE: tuple[str, dict[str, str]] | None = None
_METRICS_CACHE: dict[str, dict[str, float]] = {}

_DEFAULT_METRICS: dict[str, float] = {"fsScale": 1.0, "topShiftPerEm": 0.0}

_WIN_FONTS_MAP: dict[str, list[str]] = {
    "arial": ["arial.ttf"],
    "arial black": ["ariblk.ttf"],
    "segoe ui": ["segoeui.ttf"],
    "tahoma": ["tahoma.ttf"],
    "verdana": ["verdana.ttf"],
    "calibri": ["calibri.ttf"],
    "times new roman": ["times.ttf"],
    "georgia": ["georgia.ttf"],
    "bahnschrift": ["bahnschrift.ttf"],
    "candara": ["candara.ttf"],
    "corbel": ["corbel.ttf"],
    "franklin gothic medium": ["framd.ttf"],
    "trebuchet ms": ["trebuc.ttf"],
    "cambria": ["cambria.ttc"],
    "constantia": ["constan.ttf"],
    "palatino linotype": ["pala.ttf"],
    "sitka text": ["SitkaVF.ttf", "Sitka.ttc"],
    "impact": ["impact.ttf"],
    "comic sans ms": ["comic.ttf"],
    "gabriola": ["Gabriola.ttf"],
    "ink free": ["Inkfree.ttf"],
    "segoe print": ["segoepr.ttf"],
    "segoe script": ["segoesc.ttf"],
    "consolas": ["consola.ttf"],
    "courier new": ["cour.ttf"],
    "lucida console": ["lucon.ttf"],
}


def load_font_catalog(fonts_dir: str | None) -> dict[str, str]:
    global _CATALOG_CACHE
    if not fonts_dir:
        return {}
    if _CATALOG_CACHE and _CATALOG_CACHE[0] == fonts_dir:
        return _CATALOG_CACHE[1]
    result: dict[str, str] = {}
    try:
        with open(os.path.join(fonts_dir, "catalog.json"), "r", encoding="utf-8") as f:
            data = json.load(f)
        for entry in (data or {}).get("fonts") or []:
            if not entry or not entry.get("family") or not entry.get("file"):
                continue
            path = os.path.join(fonts_dir, os.path.basename(str(entry["file"])))
            if os.path.exists(path):
                result[str(entry["family"]).lower()] = path
    except Exception:
        pass
    _CATALOG_CACHE = (fonts_dir, result)
    return result


def escape_filter_path(path: Any) -> str:
    return str(path).replace("\\", "/").replace(":", "\\:")


def drawtext_font_arg(family: str | None, catalog: dict[str, str] | None = None) -> str:
    path = catalog.get(str(family or "").lower()) if catalog else None
    if path:
        return f"fontfile='{escape_filter_path(path)}'"
    return f"font='{family}'"


def _read_ttf_metrics(font_path: str) -> dict[str, int] | None:
    try:
        with open(font_path, "rb") as f:
            buf = f.read()
        offset = 0
        if buf[0:4] == b"ttcf":
            offset = struct.unpack_from(">I", buf, 12)[0]
        num_tables = struct.unpack_from(">H", buf, offset + 4)[0]
        tables: dict[str, int] = {}
        for i in range(num_tables):
            entry_off = offset + 12 + i * 16
            tag = buf[entry_off : entry_off + 4].decode("latin1")
            tables[tag] = struct.unpack_from(">I", buf, entry_off + 8)[0]

        head_off = tables.get("head")
        if head_off is None:
            return None
        upem = struct.unpack_from(">H", buf, head_off + 18)[0]
        if not upem:
            return None

        win_asc = 0
        cell = 0
        os2_off = tables.get("OS/2")
        if os2_off is not None:
            win_asc = struct.unpack_from(">H", buf, os2_off + 74)[0]
            cell = win_asc + struct.unpack_from(">H", buf, os2_off + 76)[0]
        if not cell:
            hhea_off = tables.get("hhea")
            if hhea_off is None:
                return None
            win_asc = struct.unpack_from(">h", buf, hhea_off + 4)[0]
            desc = struct.unpack_from(">h", buf, hhea_off + 6)[0]
            cell = win_asc - desc
        if not (win_asc > 0 and cell > 0):
            return None
        return {"upem": upem, "winAsc": win_asc, "cell": cell}
    except Exception:
        return None


def _resolve_font_path(family: str | None, catalog: dict[str, str] | None) -> str | None:
    key = str(family or "").lower()
    if catalog and key in catalog:
        return catalog[key]
    candidates = _WIN_FONTS_MAP.get(key)
    if not candidates:
        return None
    fonts_dir = os.path.join(os.environ.get("WINDIR") or r"C:\Windows", "Fonts")
    for fname in candidates:
        full = os.path.join(fonts_dir, fname)
        if os.path.exists(full):
            return full
    return None


def ass_font_metrics(
    family: str | None, catalog: dict[str, str] | None = None
) -> dict[str, float]:
    font_path = _resolve_font_path(family, catalog)
    if not font_path:
        return dict(_DEFAULT_METRICS)
    if font_path not in _METRICS_CACHE:
        m = _read_ttf_metrics(font_path)
        fs_scale = (m["cell"] / m["upem"]) if m else 1.0
        if not m or fs_scale < 0.5 or fs_scale > 4.0:
            _METRICS_CACHE[font_path] = dict(_DEFAULT_METRICS)
        else:
            _METRICS_CACHE[font_path] = {
                "fsScale": fs_scale,
                "topShiftPerEm": m["winAsc"] * (m["upem"] - m["cell"]) / (m["cell"] * m["upem"]),
            }
    return dict(_METRICS_CACHE[font_path])


def ass_font_size_scale(
    family: str | None, catalog: dict[str, str] | None = None
) -> float:
    return ass_font_metrics(family, catalog)["fsScale"]
