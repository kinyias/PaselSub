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
