"""
Service xử lý OCR 2 chế độ cho PaselSub:
1. RapidOCR (Local) sử dụng PP-OCRv6 với 3 mức model: tiny, small, medium.
2. Vision AI API (OpenAI-compatible multimodal: Gemini, Custom, OpenAI, Grok, Groq).
Kèm theo dịch văn bản OCR tùy chọn theo cấu hình.
"""

from __future__ import annotations

import base64
import importlib.metadata
import io
import json
import logging
import re
import threading
import time
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import requests
from PIL import Image, ImageOps

from service.setting import load_transcript_settings, patch_transcript_settings

logger = logging.getLogger("service_ocr")

VALID_ENGINES = ("rapidocr", "vision")
VALID_MODEL_SIZES = ("tiny", "small", "medium")
VALID_VISION_PROVIDERS = ("auto", "custom", "gemini", "openai", "grok", "groq")

LANG_LABELS: Dict[str, str] = {
    "auto": "Tự động phát hiện",
    "vi": "Tiếng Việt (Vietnamese)",
    "en": "English",
    "zh": "中文 (Chinese)",
    "ja": "日本語 (Japanese)",
    "ko": "한국어 (Korean)",
}

DEFAULT_OCR_SETTINGS: Dict[str, Any] = {
    "engine": "rapidocr",
    "rapidocrModelSize": "small",
    "visionProvider": "auto",
    "visionModel": "",
    "autoTranslate": True,
    "autoDetectTiming": True,
    "timingMaxSearchSec": 45.0,
    "targetLang": "vi",
    "sourceLang": "auto",
}

_rapidocr_engines: Dict[str, Any] = {}
_rapidocr_lock = threading.Lock()


# ===========================================================================
# SETTINGS
# ===========================================================================

def get_ocr_settings() -> Dict[str, Any]:
    """Lấy cấu hình OCR đã hợp nhất với giá trị mặc định."""
    all_settings = load_transcript_settings()
    stored = all_settings.get("ocr") if isinstance(all_settings.get("ocr"), dict) else {}
    merged = dict(DEFAULT_OCR_SETTINGS)
    for k in DEFAULT_OCR_SETTINGS:
        if k in stored and stored[k] is not None:
            merged[k] = stored[k]

    if merged["engine"] not in VALID_ENGINES:
        merged["engine"] = DEFAULT_OCR_SETTINGS["engine"]
    if merged["rapidocrModelSize"] not in VALID_MODEL_SIZES:
        merged["rapidocrModelSize"] = DEFAULT_OCR_SETTINGS["rapidocrModelSize"]
    if merged["visionProvider"] not in VALID_VISION_PROVIDERS:
        merged["visionProvider"] = DEFAULT_OCR_SETTINGS["visionProvider"]
    merged["autoTranslate"] = bool(merged["autoTranslate"])
    merged["autoDetectTiming"] = bool(merged.get("autoDetectTiming", True))
    try:
        max_sec = float(merged.get("timingMaxSearchSec", 45.0))
    except (ValueError, TypeError):
        max_sec = 45.0
    merged["timingMaxSearchSec"] = max(5.0, min(180.0, max_sec))
    merged["visionModel"] = str(merged.get("visionModel") or "").strip()
    merged["targetLang"] = str(merged.get("targetLang") or "vi").strip() or "vi"
    merged["sourceLang"] = str(merged.get("sourceLang") or "auto").strip() or "auto"
    return merged


def update_ocr_settings(patch: Dict[str, Any]) -> Dict[str, Any]:
    """Kiểm tra hợp lệ và lưu cấu hình OCR vào settings.json."""
    current = get_ocr_settings()
    if not isinstance(patch, dict):
        return current

    if "engine" in patch and patch["engine"] is not None:
        eng = str(patch["engine"]).strip().lower()
        if eng not in VALID_ENGINES:
            raise ValueError(f"OCR engine không hợp lệ: {eng}. Chỉ chấp nhận {VALID_ENGINES}.")
        current["engine"] = eng

    if "rapidocrModelSize" in patch and patch["rapidocrModelSize"] is not None:
        size = str(patch["rapidocrModelSize"]).strip().lower()
        if size not in VALID_MODEL_SIZES:
            raise ValueError(
                f"Kích thước model PP-OCRv6 không hợp lệ: {size}. Chỉ chấp nhận {VALID_MODEL_SIZES}."
            )
        current["rapidocrModelSize"] = size

    if "visionProvider" in patch and patch["visionProvider"] is not None:
        vp = str(patch["visionProvider"]).strip().lower()
        if vp not in VALID_VISION_PROVIDERS:
            raise ValueError(
                f"Vision provider không hợp lệ: {vp}. Chỉ chấp nhận {VALID_VISION_PROVIDERS}."
            )
        current["visionProvider"] = vp

    if "visionModel" in patch and patch["visionModel"] is not None:
        current["visionModel"] = str(patch["visionModel"]).strip()

    if "autoTranslate" in patch and patch["autoTranslate"] is not None:
        current["autoTranslate"] = bool(patch["autoTranslate"])

    if "autoDetectTiming" in patch and patch["autoDetectTiming"] is not None:
        current["autoDetectTiming"] = bool(patch["autoDetectTiming"])

    if "timingMaxSearchSec" in patch and patch["timingMaxSearchSec"] is not None:
        try:
            max_sec = float(patch["timingMaxSearchSec"])
        except (ValueError, TypeError) as exc:
            raise ValueError("timingMaxSearchSec phải là số.") from exc
        current["timingMaxSearchSec"] = max(5.0, min(180.0, max_sec))

    if "targetLang" in patch and patch["targetLang"] is not None:
        tl = str(patch["targetLang"]).strip()
        if tl:
            current["targetLang"] = tl

    if "sourceLang" in patch and patch["sourceLang"] is not None:
        sl = str(patch["sourceLang"]).strip()
        if sl:
            current["sourceLang"] = sl

    patch_transcript_settings({"set": {"ocr": current}})
    return current


# ===========================================================================
# RAPIDOCR (PP-OCRv6)
# ===========================================================================

def _get_rapidocr_version() -> Tuple[bool, Optional[str]]:
    try:
        import rapidocr  # noqa: F401

        try:
            ver = importlib.metadata.version("rapidocr")
        except Exception:
            ver = getattr(rapidocr, "__version__", "installed")
        return True, ver
    except Exception:
        return False, None


def get_rapidocr_engine(model_size: str = "small"):
    """Khởi tạo lười và cache RapidOCR PP-OCRv6 theo mức tiny / small / medium."""
    size = str(model_size or "small").strip().lower()
    if size not in VALID_MODEL_SIZES:
        size = "small"

    if size in _rapidocr_engines:
        return _rapidocr_engines[size]

    with _rapidocr_lock:
        if size in _rapidocr_engines:
            return _rapidocr_engines[size]

        from rapidocr import EngineType, LangDet, LangRec, ModelType, OCRVersion, RapidOCR

        tier_map = {
            "tiny": ModelType.TINY,
            "small": ModelType.SMALL,
            "medium": ModelType.MEDIUM,
        }
        model_type = tier_map[size]

        logger.info("[OCR] Khởi tạo RapidOCR PP-OCRv6 tier=%s (ONNXRuntime)...", size)
        params = {
            "Det.engine_type": EngineType.ONNXRUNTIME,
            "Det.ocr_version": OCRVersion.PPOCRV6,
            "Det.model_type": model_type,
            "Det.lang_type": LangDet.CH,
            "Rec.engine_type": EngineType.ONNXRUNTIME,
            "Rec.ocr_version": OCRVersion.PPOCRV6,
            "Rec.model_type": model_type,
            "Rec.lang_type": LangRec.CH,
            "Cls.engine_type": EngineType.ONNXRUNTIME,
            "Cls.ocr_version": OCRVersion.PPOCRV4,
            "Cls.model_type": ModelType.MOBILE,
        }
        engine = RapidOCR(params=params)
        _rapidocr_engines[size] = engine
        logger.info("[OCR] RapidOCR PP-OCRv6 tier=%s sẵn sàng.", size)
        return engine


def preload_rapidocr(model_size: str = "small") -> Dict[str, Any]:
    """Tải trước và khởi tạo model PP-OCRv6 ONNX vào cache."""
    size = str(model_size or "small").strip().lower()
    if size not in VALID_MODEL_SIZES:
        raise ValueError(f"Kích thước model không hợp lệ: {size}")
    t0 = time.perf_counter()
    get_rapidocr_engine(size)
    elapsed_ms = int((time.perf_counter() - t0) * 1000)
    return {
        "status": "ready",
        "modelSize": size,
        "ocrVersion": "PP-OCRv6",
        "elapsedMs": elapsed_ms,
        "loadedSizes": sorted(_rapidocr_engines.keys()),
    }


def _prepare_image_for_rapidocr(image_bytes: bytes) -> np.ndarray:
    """Chuyển bytes ảnh sang BGR ndarray, phóng nhẹ/đệm viền nếu ảnh crop quá nhỏ."""
    pil_img = Image.open(io.BytesIO(image_bytes))
    pil_img = ImageOps.exif_transpose(pil_img)
    if pil_img.mode == "RGBA":
        bg = Image.new("RGB", pil_img.size, (255, 255, 255))
        bg.paste(pil_img, mask=pil_img.split()[3])
        pil_img = bg
    elif pil_img.mode != "RGB":
        pil_img = pil_img.convert("RGB")

    w, h = pil_img.size
    if w < 1 or h < 1:
        raise ValueError("Ảnh OCR không hợp lệ (kích thước 0).")

    min_side = min(w, h)
    if min_side < 48:
        scale = min(4.0, 64.0 / max(1, min_side))
        pil_img = pil_img.resize((max(1, int(w * scale)), max(1, int(h * scale))), Image.LANCZOS)
        w, h = pil_img.size

    if h < 120 or w < 240:
        arr = np.array(pil_img)
        border_color = tuple(int(c) for c in np.median(arr[0:2, :, :].reshape(-1, 3), axis=0))
        pad = 12
        padded = Image.new("RGB", (w + pad * 2, h + pad * 2), border_color)
        padded.paste(pil_img, (pad, pad))
        pil_img = padded

    rgb = np.array(pil_img)
    return np.ascontiguousarray(rgb[:, :, ::-1])  # RGB -> BGR cho OpenCV / RapidOCR


def run_rapidocr(image_bytes: bytes, model_size: str = "small") -> Dict[str, Any]:
    """Chạy RapidOCR PP-OCRv6 cục bộ và trả về kết quả chuẩn hóa."""
    size = str(model_size or "small").strip().lower()
    if size not in VALID_MODEL_SIZES:
        size = "small"

    engine = get_rapidocr_engine(size)
    img_bgr = _prepare_image_for_rapidocr(image_bytes)

    t0 = time.perf_counter()
    output = engine(img_bgr)
    elapsed_ms = int((time.perf_counter() - t0) * 1000)

    lines: List[Dict[str, Any]] = []
    txts = getattr(output, "txts", None) or ()
    scores = getattr(output, "scores", None) or ()
    boxes = getattr(output, "boxes", None)

    for idx, txt in enumerate(txts):
        clean_txt = str(txt or "").strip()
        if not clean_txt:
            continue
        conf = float(scores[idx]) if idx < len(scores) else 0.0
        box_list: List[List[float]] = []
        if boxes is not None and idx < len(boxes):
            try:
                box_list = [[float(p[0]), float(p[1])] for p in boxes[idx]]
            except Exception:
                box_list = []
        lines.append({
            "text": clean_txt,
            "confidence": round(conf, 4),
            "box": box_list,
        })

    full_text = "\n".join(item["text"] for item in lines).strip()
    return {
        "text": full_text,
        "lines": lines,
        "elapsedMs": elapsed_ms,
        "engine": "rapidocr",
        "modelSize": size,
        "ocrVersion": "PP-OCRv6",
        "model": f"PP-OCRv6 ({size})",
    }


# ===========================================================================
# VISION AI & TRANSLATION
# ===========================================================================

def _normalize_chat_url(endpoint: str) -> str:
    url = (endpoint or "").strip().rstrip("/")
    if url and not re.search(r"/chat/completions$", url):
        url += "/chat/completions"
    return url


def _get_openai_key(settings: Dict[str, Any]) -> str:
    key = str(settings.get("openaiApiKey") or "").strip()
    if key:
        return key
    keys = settings.get("openaiApiKeys")
    if isinstance(keys, list):
        for k in keys:
            if isinstance(k, str) and k.strip():
                return k.strip()
    return ""


def _resolve_llm_endpoint(
    settings: Dict[str, Any],
    provider_override: str = "auto",
    model_override: str = "",
    allow_deepseek: bool = False,
) -> Tuple[str, str, str, str]:
    """Trả về (provider, chat_completions_url, api_key, model)."""
    prov = (provider_override or "auto").strip().lower()

    if prov == "auto":
        pref = str(settings.get("translateProvider") or "").strip().lower()
        base_order = ("gemini", "custom", "openai", "grok", "groq")
        candidates: List[str] = []
        if pref in base_order or (allow_deepseek and pref == "deepseek"):
            candidates.append(pref)
        for fallback in base_order:
            if fallback not in candidates:
                candidates.append(fallback)
        if allow_deepseek and "deepseek" not in candidates:
            candidates.append("deepseek")

        for cand in candidates:
            try:
                return _resolve_llm_endpoint(
                    settings=settings,
                    provider_override=cand,
                    model_override=model_override,
                    allow_deepseek=allow_deepseek,
                )
            except ValueError:
                continue
        raise ValueError(
            "Chưa cấu hình API endpoint hoặc API key (Gemini / Custom / OpenAI / Grok / Groq) trong Cài đặt."
        )

    model_override = str(model_override or "").strip()

    if prov == "gemini":
        api_key = str(settings.get("geminiApiKey") or "").strip()
        if not api_key:
            raise ValueError("Chưa cấu hình Gemini API Key trong Cài đặt.")
        url = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
        model = model_override or str(settings.get("geminiModel") or "").strip() or "gemini-2.5-flash"
        return "gemini", url, api_key, model

    if prov == "custom":
        url = _normalize_chat_url(settings.get("customApiEndpoint") or "")
        api_key = str(settings.get("customApiKey") or "").strip()
        model = (
            model_override
            or str(settings.get("customModel") or "").strip()
            or str(settings.get("deepseekModel") or "").strip()
            or "gemini-lite"
        )
        if not url:
            raise ValueError("Chưa cấu hình Custom API Endpoint trong Cài đặt.")
        if not api_key:
            raise ValueError("Chưa cấu hình Custom API Key trong Cài đặt.")
        return "custom", url, api_key, model

    if prov == "openai":
        api_key = _get_openai_key(settings)
        if not api_key:
            raise ValueError("Chưa cấu hình OpenAI API Key trong Cài đặt.")
        url = "https://api.openai.com/v1/chat/completions"
        model = model_override or str(settings.get("chatgptModel") or "").strip() or "gpt-4o-mini"
        return "openai", url, api_key, model

    if prov == "grok":
        api_key = str(settings.get("grokApiKey") or "").strip()
        if not api_key:
            raise ValueError("Chưa cấu hình Grok API Key trong Cài đặt.")
        url = "https://api.x.ai/v1/chat/completions"
        model = model_override or str(settings.get("grokModel") or "").strip() or "grok-2-vision-latest"
        return "grok", url, api_key, model

    if prov == "groq":
        api_key = str(settings.get("groqApiKey") or "").strip()
        if not api_key:
            raise ValueError("Chưa cấu hình Groq API Key trong Cài đặt.")
        url = "https://api.groq.com/openai/v1/chat/completions"
        model = (
            model_override
            or str(settings.get("groqModel") or "").strip()
            or "meta-llama/llama-4-scout-17b-16e-instruct"
        )
        return "groq", url, api_key, model

    if allow_deepseek and prov == "deepseek":
        api_key = str(settings.get("deepseekApiKey") or "").strip()
        if not api_key:
            raise ValueError("Chưa cấu hình DeepSeek API Key trong Cài đặt.")
        url = "https://api.deepseek.com/v1/chat/completions"
        model = model_override or str(settings.get("deepseekModel") or "").strip() or "deepseek-chat"
        return "deepseek", url, api_key, model

    raise ValueError(f"Provider không được hỗ trợ: {prov}")


def _detect_image_mime(image_bytes: bytes) -> str:
    if image_bytes.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if image_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if image_bytes[:4] == b"RIFF" and image_bytes[8:12] == b"WEBP":
        return "image/webp"
    return "image/png"


def _extract_chat_content(resp_json: Dict[str, Any]) -> str:
    choices = resp_json.get("choices") or []
    if not choices:
        raise ValueError("API không trả về kết quả (choices rỗng).")
    msg = choices[0].get("message") or {}
    content = msg.get("content", "")
    if isinstance(content, list):
        parts = []
        for p in content:
            if isinstance(p, dict) and p.get("type") == "text":
                parts.append(str(p.get("text") or ""))
            elif isinstance(p, str):
                parts.append(p)
        content = "".join(parts)
    return str(content or "").strip()


def _parse_json_object(raw: str) -> Optional[Dict[str, Any]]:
    text = (raw or "").strip()
    if not text:
        return None
    fenced = re.sub(r"^```(?:json)?\s*", "", text, flags=re.IGNORECASE)
    fenced = re.sub(r"\s*```$", "", fenced).strip()
    try:
        obj = json.loads(fenced)
        if isinstance(obj, dict):
            return obj
    except Exception:
        pass
    match = re.search(r"\{[\s\S]*\}", fenced)
    if match:
        try:
            obj = json.loads(match.group(0))
            if isinstance(obj, dict):
                return obj
        except Exception:
            pass
    return None


def run_vision_ocr(
    image_bytes: bytes,
    auto_translate: bool = True,
    target_lang: str = "vi",
    source_lang: str = "auto",
    vision_provider: str = "auto",
    vision_model: str = "",
    settings: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Dùng Vision LLM đọc text trên frame video (và tùy chọn dịch luôn trong 1 request)."""
    cfg = settings if settings is not None else load_transcript_settings()
    provider, url, api_key, model = _resolve_llm_endpoint(
        settings=cfg,
        provider_override=vision_provider,
        model_override=vision_model,
        allow_deepseek=False,
    )

    mime = _detect_image_mime(image_bytes)
    b64 = base64.b64encode(image_bytes).decode("ascii")
    data_url = f"data:{mime};base64,{b64}"

    target_name = LANG_LABELS.get(target_lang, target_lang)
    src_hint = (
        f" Expected source language: {LANG_LABELS.get(source_lang, source_lang)}."
        if source_lang and source_lang != "auto"
        else ""
    )

    if auto_translate:
        prompt = (
            "You are a precise video on-screen text OCR and translator. "
            "Read ALL visible text in this cropped video frame (titles, notes, signs, labels, "
            "including stylized fonts, outlines, or vertical CJK text). "
            "Preserve natural line breaks and reading order."
            f"{src_hint} "
            f"Then translate the text concisely and naturally into {target_name} for a video overlay. "
            "Return ONLY a valid JSON object with no extra prose:\n"
            '{"text": "<exact original text>", "translated": "<translated text>", "detectedLang": "<iso-code>"}'
            '\nIf no readable text is present, return {"text": "", "translated": "", "detectedLang": ""}.'
        )
    else:
        prompt = (
            "You are a precise video on-screen text OCR engine. "
            "Read ALL visible text in this cropped video frame (titles, notes, signs, labels, "
            "including stylized fonts, outlines, or vertical CJK text). "
            "Transcribe strictly verbatim, preserving natural line breaks and reading order. Do NOT translate."
            f"{src_hint} "
            "Return ONLY a valid JSON object with no extra prose:\n"
            '{"text": "<exact original text>", "detectedLang": "<iso-code>"}'
            '\nIf no readable text is present, return {"text": "", "detectedLang": ""}.'
        )

    payload = {
        "model": model,
        "temperature": 0.1,
        "messages": [
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": prompt},
                    {"type": "image_url", "image_url": {"url": data_url}},
                ],
            }
        ],
    }
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }

    t0 = time.perf_counter()
    resp = requests.post(url, headers=headers, json=payload, timeout=60)
    elapsed_ms = int((time.perf_counter() - t0) * 1000)

    if resp.status_code >= 400:
        raise ValueError(f"Vision API lỗi ({resp.status_code}): {resp.text[:400]}")

    raw_content = _extract_chat_content(resp.json())
    parsed = _parse_json_object(raw_content)

    if parsed is not None:
        orig_text = str(parsed.get("text") or "").strip()
        trans_text = str(parsed.get("translated") or "").strip() if auto_translate else ""
        detected_lang = str(parsed.get("detectedLang") or "").strip()
    else:
        orig_text = raw_content.strip()
        trans_text = ""
        detected_lang = ""

    return {
        "text": orig_text,
        "translated": trans_text,
        "detectedLang": detected_lang,
        "lines": [{"text": ln, "confidence": 1.0, "box": []} for ln in orig_text.splitlines() if ln.strip()],
        "elapsedMs": elapsed_ms,
        "engine": "vision",
        "provider": provider,
        "model": model,
    }


def translate_ocr_text(
    text: str,
    target_lang: str = "vi",
    source_lang: str = "auto",
    vision_provider: str = "auto",
    vision_model: str = "",
    settings: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Dịch văn bản title/note lấy từ OCR sang ngôn ngữ đích."""
    clean_text = str(text or "").strip()
    if not clean_text:
        return {"translated": "", "model": "", "provider": "", "elapsedMs": 0}

    cfg = settings if settings is not None else load_transcript_settings()
    provider, url, api_key, model = _resolve_llm_endpoint(
        settings=cfg,
        provider_override=vision_provider,
        model_override=vision_model,
        allow_deepseek=True,
    )

    target_name = LANG_LABELS.get(target_lang, target_lang)
    src_note = (
        f" Source language: {LANG_LABELS.get(source_lang, source_lang)}."
        if source_lang and source_lang != "auto"
        else ""
    )

    payload = {
        "model": model,
        "temperature": 0.2,
        "messages": [
            {
                "role": "system",
                "content": (
                    f"You are a concise, natural translator for video on-screen titles, notes, and signs.{src_note} "
                    f"Translate the user text into {target_name}. "
                    "Preserve line breaks. Return ONLY the translated text without quotes, labels, or explanations."
                ),
            },
            {"role": "user", "content": clean_text},
        ],
    }
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }

    t0 = time.perf_counter()
    resp = requests.post(url, headers=headers, json=payload, timeout=45)
    elapsed_ms = int((time.perf_counter() - t0) * 1000)

    if resp.status_code >= 400:
        raise ValueError(f"Translate API lỗi ({resp.status_code}): {resp.text[:400]}")

    translated = _extract_chat_content(resp.json()).strip()
    return {
        "translated": translated,
        "provider": provider,
        "model": model,
        "elapsedMs": elapsed_ms,
    }


# ===========================================================================
# STATUS (KHÔNG BAO GIỜ TRẢ VỀ API KEY)
# ===========================================================================

def _normalize_model_list(raw: Any) -> List[Dict[str, str]]:
    out: List[Dict[str, str]] = []
    if not isinstance(raw, list):
        return out
    for item in raw:
        if isinstance(item, dict):
            val = str(item.get("value") or "").strip()
            lbl = str(item.get("label") or val).strip()
            if val:
                out.append({"value": val, "label": lbl})
        elif isinstance(item, str) and item.strip():
            out.append({"value": item.strip(), "label": item.strip()})
    return out


import difflib
import os
import subprocess
import unicodedata

import cv2

def _get_fast_tiny_engine():
    """Engine PP-OCRv6 Tiny tắt Cls (chỉ dùng nội bộ để dò thời gian siêu nhanh)."""
    key = "tiny_fast"
    if key in _rapidocr_engines:
        return _rapidocr_engines[key]

    with _rapidocr_lock:
        if key in _rapidocr_engines:
            return _rapidocr_engines[key]

        from rapidocr import EngineType, LangDet, LangRec, ModelType, OCRVersion, RapidOCR

        logger.info("[OCR] Khởi tạo RapidOCR PP-OCRv6 tiny_fast (use_cls=False)...")
        params = {
            "Global.use_cls": False,
            "Det.engine_type": EngineType.ONNXRUNTIME,
            "Det.ocr_version": OCRVersion.PPOCRV6,
            "Det.model_type": ModelType.TINY,
            "Det.lang_type": LangDet.CH,
            "Rec.engine_type": EngineType.ONNXRUNTIME,
            "Rec.ocr_version": OCRVersion.PPOCRV6,
            "Rec.model_type": ModelType.TINY,
            "Rec.lang_type": LangRec.CH,
        }
        engine = RapidOCR(params=params)
        _rapidocr_engines[key] = engine
        logger.info("[OCR] RapidOCR PP-OCRv6 tiny_fast sẵn sàng.")
        return engine


def _resolve_ffmpeg_bin() -> str:
    cfg = load_transcript_settings()
    cand = str(cfg.get("ffmpegPath") or "").strip()
    if cand and (os.path.isfile(cand) or cand == "ffmpeg"):
        return cand
    bundled = os.path.join(
        os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
        "tools",
        "ffmpeg",
        "ffmpeg.exe",
    )
    if os.path.isfile(bundled):
        return bundled
    return "ffmpeg"


def _normalize_text_for_match(text: str) -> str:
    """Chuẩn hóa text để so khớp mờ (bỏ khoảng trắng và dấu câu, giữ chữ/số/CJK)."""
    if not text:
        return ""
    norm = unicodedata.normalize("NFKC", str(text)).lower()
    chars: List[str] = []
    for ch in norm:
        cat = unicodedata.category(ch)
        if cat[0] in ("L", "N"):
            chars.append(ch)
    return "".join(chars)


def _text_similarity(ref_norm: str, cand_norm: str) -> float:
    if not ref_norm or not cand_norm:
        return 0.0
    if ref_norm == cand_norm:
        return 1.0
    ratio = difflib.SequenceMatcher(None, ref_norm, cand_norm).ratio()
    if len(ref_norm) >= 2 and ref_norm in cand_norm:
        return max(ratio, 0.92)
    if len(cand_norm) >= 2 and cand_norm in ref_norm:
        contain = len(cand_norm) / max(1, len(ref_norm))
        return max(ratio, min(0.9, contain * 1.05))
    return ratio


def _edge_signature(crop_bgr: np.ndarray) -> np.ndarray:
    """Tạo bản đồ biên chữ chuẩn hóa (chịu lệch 1px) để lọc nhanh frame tĩnh / fallback."""
    gray = cv2.cvtColor(crop_bgr, cv2.COLOR_BGR2GRAY)
    h, w = gray.shape[:2]
    if w > 320:
        scale = 320.0 / w
        gray = cv2.resize(gray, (320, max(1, int(h * scale))), interpolation=cv2.INTER_AREA)
    gray = cv2.GaussianBlur(gray, (3, 3), 0)
    edges = cv2.Canny(gray, 60, 160)
    dilated = cv2.dilate(edges, np.ones((3, 3), np.uint8), iterations=1)
    return (dilated > 0).astype(np.float32)


def _edge_similarity(sig_a: np.ndarray, sig_b: np.ndarray) -> float:
    if sig_a.shape != sig_b.shape:
        sig_b = cv2.resize(sig_b, (sig_a.shape[1], sig_a.shape[0]), interpolation=cv2.INTER_NEAREST)
    denom = float(sig_a.sum() + sig_b.sum())
    if denom <= 1e-6:
        return 0.0
    inter = float(np.logical_and(sig_a > 0.5, sig_b > 0.5).sum())
    return (2.0 * inter) / denom


def _prepare_bgr_crop_for_ocr(crop_bgr: np.ndarray) -> np.ndarray:
    h, w = crop_bgr.shape[:2]
    min_side = min(w, h)
    if min_side < 48:
        scale = min(4.0, 64.0 / max(1, min_side))
        crop_bgr = cv2.resize(
            crop_bgr,
            (max(1, int(w * scale)), max(1, int(h * scale))),
            interpolation=cv2.INTER_CUBIC,
        )
        h, w = crop_bgr.shape[:2]
    if h < 120 or w < 240:
        top_med = np.median(crop_bgr[0:2, :, :].reshape(-1, 3), axis=0).astype(np.uint8)
        pad = 12
        crop_bgr = cv2.copyMakeBorder(
            crop_bgr,
            pad,
            pad,
            pad,
            pad,
            cv2.BORDER_CONSTANT,
            value=(int(top_med[0]), int(top_med[1]), int(top_med[2])),
        )
    return np.ascontiguousarray(crop_bgr)


class _VideoCropReader:
    """Đọc frame crop ROI từ video: ưu tiên OpenCV seek nhanh, fallback sang FFmpeg."""

    def __init__(self, video_path: str, roi_norm: Dict[str, float]):
        self.video_path = video_path
        self.roi_norm = roi_norm
        self.cap: Optional[cv2.VideoCapture] = None
        self.fps = 25.0
        self.duration = 0.0
        self.width = 0
        self.height = 0
        self.crop_rect: Tuple[int, int, int, int] = (0, 0, 1, 1)
        self._use_ffmpeg = False

        cap = cv2.VideoCapture(video_path)
        if cap.isOpened():
            fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
            frame_count = float(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0.0)
            w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
            h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
            if w > 0 and h > 0:
                self.cap = cap
                self.width = w
                self.height = h
                self.fps = fps if fps > 0.1 else 25.0
                self.duration = (frame_count / self.fps) if frame_count > 0 else 0.0
                self._compute_crop_rect()
                return
        cap.release()
        self._use_ffmpeg = True
        self._probe_with_ffprobe()

    def _compute_crop_rect(self) -> None:
        rx = max(0.0, min(0.99, float(self.roi_norm.get("x", 0.0))))
        ry = max(0.0, min(0.99, float(self.roi_norm.get("y", 0.0))))
        rw = max(0.01, min(1.0 - rx, float(self.roi_norm.get("width", 1.0))))
        rh = max(0.01, min(1.0 - ry, float(self.roi_norm.get("height", 1.0))))
        x1 = max(0, min(self.width - 2, int(round(rx * self.width))))
        y1 = max(0, min(self.height - 2, int(round(ry * self.height))))
        x2 = max(x1 + 2, min(self.width, int(round((rx + rw) * self.width))))
        y2 = max(y1 + 2, min(self.height, int(round((ry + rh) * self.height))))
        self.crop_rect = (x1, y1, x2, y2)

    def _probe_with_ffprobe(self) -> None:
        ffmpeg_bin = _resolve_ffmpeg_bin()
        ffprobe_bin = ffmpeg_bin.replace("ffmpeg.exe", "ffprobe.exe") if ffmpeg_bin.endswith("ffmpeg.exe") else "ffprobe"
        try:
            proc = subprocess.run(
                [
                    ffprobe_bin,
                    "-v",
                    "error",
                    "-select_streams",
                    "v:0",
                    "-show_entries",
                    "stream=width,height,r_frame_rate:format=duration",
                    "-of",
                    "json",
                    self.video_path,
                ],
                capture_output=True,
                text=True,
                timeout=10,
            )
            if proc.returncode == 0 and proc.stdout:
                info = json.loads(proc.stdout)
                stream = (info.get("streams") or [{}])[0]
                self.width = int(stream.get("width") or 0)
                self.height = int(stream.get("height") or 0)
                fmt = info.get("format") or {}
                self.duration = float(fmt.get("duration") or 0.0)
                rate = str(stream.get("r_frame_rate") or "")
                if "/" in rate:
                    num, den = rate.split("/", 1)
                    if float(den) > 0:
                        self.fps = float(num) / float(den)
                if self.width > 0 and self.height > 0:
                    self._compute_crop_rect()
        except Exception as exc:
            logger.warning("[OCR Timing] ffprobe fallback failed: %s", exc)

    def read_crop(self, t_sec: float) -> Optional[np.ndarray]:
        t = max(0.0, t_sec)
        if self.duration > 0:
            t = min(t, max(0.0, self.duration - 0.03))
        if not self._use_ffmpeg and self.cap is not None:
            self.cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000.0)
            ok, frame = self.cap.read()
            if ok and frame is not None and frame.size > 0:
                if self.width <= 0 or self.height <= 0:
                    self.height, self.width = frame.shape[:2]
                    self._compute_crop_rect()
                x1, y1, x2, y2 = self.crop_rect
                crop = frame[y1:y2, x1:x2]
                if crop.size > 0:
                    return np.ascontiguousarray(crop)
            # Fall back to ffmpeg only if OpenCV failed completely
            self._use_ffmpeg = True
        return self._read_crop_ffmpeg(t)

    def _read_crop_ffmpeg(self, t_sec: float) -> Optional[np.ndarray]:
        if self.width <= 0 or self.height <= 0:
            return None
        x1, y1, x2, y2 = self.crop_rect
        cw = max(2, x2 - x1)
        ch = max(2, y2 - y1)
        ffmpeg_bin = _resolve_ffmpeg_bin()
        cmd = [
            ffmpeg_bin,
            "-v",
            "error",
            "-ss",
            f"{t_sec:.3f}",
            "-i",
            self.video_path,
            "-frames:v",
            "1",
            "-vf",
            f"crop={cw}:{ch}:{x1}:{y1}",
            "-f",
            "image2pipe",
            "-vcodec",
            "png",
            "-",
        ]
        try:
            proc = subprocess.run(cmd, capture_output=True, timeout=10)
            if proc.returncode != 0 or not proc.stdout:
                return None
            buf = np.frombuffer(proc.stdout, dtype=np.uint8)
            img = cv2.imdecode(buf, cv2.IMREAD_COLOR)
            return img
        except Exception:
            return None

    def close(self) -> None:
        if self.cap is not None:
            try:
                self.cap.release()
            except Exception:
                pass
            self.cap = None


def detect_ocr_timing(
    video_path: str,
    anchor_time: float,
    roi_norm: Dict[str, float],
    target_text: str = "",
    max_search_sec: Optional[float] = None,
    precision_sec: float = 0.06,
) -> Dict[str, Any]:
    """
    Dò thời gian xuất hiện (startTime) và biến mất (endTime) của text trong ROI quanh mốc anchor_time.
    Chiến lược: Coarse Expansion + Binary Search, kết hợp:
      - Tầng 1: So khớp biên chữ (Canny edge map, ~1ms/frame) -> bỏ qua OCR khi cảnh tĩnh.
      - Tầng 2: PP-OCRv6 Tiny (tắt Cls) + fuzzy text match -> chịu nền chuyển động & fade.
      - Fallback: Nếu Tiny không đọc được chữ thư pháp ở anchor_time -> so khớp biên chữ.
    """
    clean_path = str(video_path or "").strip()
    if not clean_path or not os.path.isfile(clean_path):
        raise ValueError(f"Không tìm thấy file video: {clean_path}")

    t_start_wall = time.perf_counter()
    cfg = get_ocr_settings()
    search_limit = float(max_search_sec if max_search_sec is not None else cfg.get("timingMaxSearchSec", 45.0))
    search_limit = max(3.0, min(180.0, search_limit))
    prec = max(0.03, min(0.25, float(precision_sec or 0.06)))

    reader = _VideoCropReader(clean_path, roi_norm)
    try:
        duration = reader.duration
        if duration <= 0:
            raise ValueError("Không đọc được thời lượng video để dò thời gian OCR.")

        t0 = max(0.0, min(duration - 0.03, float(anchor_time)))
        anchor_crop = reader.read_crop(t0)
        if anchor_crop is None or anchor_crop.size == 0:
            raise ValueError("Không đọc được frame tại mốc thời gian hiện tại.")

        anchor_edge = _edge_signature(anchor_crop)
        anchor_edge_sum = float(anchor_edge.sum())
        ref_norm = _normalize_text_for_match(target_text)

        # Kiểm tra xem PP-OCRv6 Tiny có đọc được text ở chính frame neo t0 không
        fast_engine = _get_fast_tiny_engine()

        def _ocr_crop_norm(crop_bgr: np.ndarray) -> str:
            prepped = _prepare_bgr_crop_for_ocr(crop_bgr)
            out = fast_engine(prepped)
            txts = getattr(out, "txts", None) or ()
            return _normalize_text_for_match(" ".join(str(x or "") for x in txts))

        anchor_ocr_norm = ""
        method = "visual_fallback"
        if ref_norm:
            try:
                anchor_ocr_norm = _ocr_crop_norm(anchor_crop)
            except Exception as exc:
                logger.warning("[OCR Timing] Tiny OCR ở anchor thất bại: %s", exc)
            if anchor_ocr_norm and _text_similarity(ref_norm, anchor_ocr_norm) >= 0.45:
                method = "ocr_hybrid"
            elif anchor_ocr_norm and len(anchor_ocr_norm) >= 2:
                # Nếu ref_norm khác biệt (VD Vision AI đọc khác dấu/ký tự), vẫn ưu tiên ocr_hybrid nếu khớp tương đối
                ref_norm = anchor_ocr_norm
                method = "ocr_hybrid"

        ocr_thresh = 0.50 if len(ref_norm) <= 3 else 0.58
        edge_fast_hit = 0.86
        edge_fallback_hit = 0.58

        probe_cache: Dict[int, bool] = {}
        probes_count = 0

        def _is_text_present(t_sec: float) -> bool:
            nonlocal probes_count
            t_clamped = max(0.0, min(duration - 0.03, t_sec))
            key = int(round(t_clamped / 0.02))
            if key in probe_cache:
                return probe_cache[key]

            probes_count += 1
            crop = reader.read_crop(t_clamped)
            if crop is None or crop.size == 0:
                probe_cache[key] = False
                return False

            edge = _edge_signature(crop)
            esim = _edge_similarity(anchor_edge, edge)

            if method == "visual_fallback":
                hit = esim >= edge_fallback_hit
                probe_cache[key] = hit
                return hit

            # Tầng 1: nếu biên chữ trùng gần như tuyệt đối với frame neo -> còn chữ ngay
            if esim >= edge_fast_hit:
                probe_cache[key] = True
                return True

            # Nếu vùng crop gần như trống trơn (không còn biên nét nào) -> mất chữ ngay
            if anchor_edge_sum > 50.0 and float(edge.sum()) < anchor_edge_sum * 0.06:
                probe_cache[key] = False
                return False

            # Tầng 2: chạy PP-OCRv6 Tiny + so khớp mềm
            try:
                cand_norm = _ocr_crop_norm(crop)
                hit = _text_similarity(ref_norm, cand_norm) >= ocr_thresh
            except Exception:
                hit = esim >= edge_fallback_hit
            probe_cache[key] = hit
            return hit

        # Đánh dấu frame neo t0 là HIT
        probe_cache[int(round(t0 / 0.02))] = True

        step_schedule = (0.4, 0.8, 1.6, 3.0, 5.0, 8.0, 12.0, 16.0)
        lo_limit = max(0.0, t0 - search_limit)
        hi_limit = min(duration - 0.03, t0 + search_limit)

        def _search_direction(direction: int) -> Tuple[float, bool]:
            """direction = -1 (tìm startTime) hoặc +1 (tìm endTime)."""
            limit = lo_limit if direction < 0 else hi_limit
            last_hit = t0
            miss_t: Optional[float] = None
            cur = t0
            for step in step_schedule:
                nxt = cur + direction * step
                if (direction < 0 and nxt <= limit) or (direction > 0 and nxt >= limit):
                    nxt = limit
                if abs(nxt - cur) < 1e-3:
                    break
                if _is_text_present(nxt):
                    last_hit = nxt
                    cur = nxt
                    if abs(nxt - limit) < 1e-3:
                        break
                else:
                    miss_t = nxt
                    break

            if miss_t is None:
                return round(last_hit, 2), True

            # Binary search refinement between last_hit and miss_t
            a, b = last_hit, miss_t  # a is HIT, b is MISS
            for _ in range(7):
                if abs(b - a) <= prec:
                    break
                mid = (a + b) / 2.0
                if _is_text_present(mid):
                    a = mid
                else:
                    b = mid
            return round(a, 2), False

        start_time, hit_start_bound = _search_direction(-1)
        end_time, hit_end_bound = _search_direction(+1)

        if start_time > t0:
            start_time = round(t0, 2)
        if end_time < t0:
            end_time = round(t0, 2)
        if end_time - start_time < 0.2:
            end_time = round(min(duration, start_time + 0.5), 2)

        elapsed_ms = int((time.perf_counter() - t_start_wall) * 1000)
        return {
            "success": True,
            "startTime": start_time,
            "endTime": end_time,
            "duration": round(end_time - start_time, 2),
            "anchorTime": round(t0, 2),
            "videoDuration": round(duration, 2),
            "method": method,
            "probes": probes_count,
            "hitStartBoundary": hit_start_bound and start_time > 0.05,
            "hitEndBoundary": hit_end_bound and end_time < (duration - 0.1),
            "elapsedMs": elapsed_ms,
        }
    finally:
        reader.close()


def get_ocr_status() -> Dict[str, Any]:
    """Trả về trạng thái khả dụng của RapidOCR PP-OCRv6, Vision AI providers và settings OCR."""
    rapid_ok, rapid_ver = _get_rapidocr_version()
    all_settings = load_transcript_settings()

    custom_endpoint = bool(str(all_settings.get("customApiEndpoint") or "").strip())
    custom_key = bool(str(all_settings.get("customApiKey") or "").strip())
    gemini_key = bool(str(all_settings.get("geminiApiKey") or "").strip())
    openai_key = bool(_get_openai_key(all_settings))
    grok_key = bool(str(all_settings.get("grokApiKey") or "").strip())
    groq_key = bool(str(all_settings.get("groqApiKey") or "").strip())

    raw_map = all_settings.get("providerModelsMap")
    provider_models_map: Dict[str, List[Dict[str, str]]] = {}
    if isinstance(raw_map, dict):
        for k, v in raw_map.items():
            provider_models_map[str(k)] = _normalize_model_list(v)

    return {
        "rapidocrAvailable": rapid_ok,
        "rapidocrVersion": rapid_ver,
        "ocrVersion": "PP-OCRv6",
        "ppocrv6Sizes": list(VALID_MODEL_SIZES),
        "loadedSizes": sorted(_rapidocr_engines.keys()),
        "visionProviders": {
            "gemini": {
                "configured": gemini_key,
                "defaultModel": str(all_settings.get("geminiModel") or "gemini-2.5-flash"),
            },
            "custom": {
                "configured": custom_endpoint and custom_key,
                "defaultModel": str(all_settings.get("customModel") or all_settings.get("deepseekModel") or ""),
            },
            "openai": {
                "configured": openai_key,
                "defaultModel": str(all_settings.get("chatgptModel") or "gpt-4o-mini"),
            },
            "grok": {
                "configured": grok_key,
                "defaultModel": str(all_settings.get("grokModel") or "grok-2-vision-latest"),
            },
            "groq": {
                "configured": groq_key,
                "defaultModel": str(all_settings.get("groqModel") or "meta-llama/llama-4-scout-17b-16e-instruct"),
            },
        },
        "customModelsList": _normalize_model_list(all_settings.get("customModelsList")),
        "providerModelsMap": provider_models_map,
        "settings": get_ocr_settings(),
    }
