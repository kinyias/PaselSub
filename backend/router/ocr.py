"""
Router API cho tính năng OCR (RapidOCR PP-OCRv6 & Vision AI) trong PaselSub:
- GET  /api/ocr/status    : Trạng thái RapidOCR PP-OCRv6, Vision providers và cài đặt OCR
- POST /api/ocr/settings  : Lưu cài đặt OCR
- POST /api/ocr/preload   : Tải trước model PP-OCRv6 (tiny / small / medium)
- POST /api/ocr/extract   : Nhận diện chữ từ ảnh base64 (và tùy chọn tự dịch)
- POST /api/ocr/translate : Dịch lại văn bản OCR
"""

from __future__ import annotations

import asyncio
import base64
import logging
from typing import Any, Dict, Optional

from fastapi import APIRouter, Body, HTTPException
from pydantic import BaseModel, Field

from service.ocr_service import (
    detect_ocr_timing,
    get_ocr_settings,
    get_ocr_status,
    preload_rapidocr,
    run_rapidocr,
    run_vision_ocr,
    translate_ocr_text,
    update_ocr_settings,
)

logger = logging.getLogger("router_ocr")

router = APIRouter(prefix="/api/ocr", tags=["ocr"])

MAX_IMAGE_BYTES = 15 * 1024 * 1024  # 15 MB


class OcrPreloadRequest(BaseModel):
    modelSize: str = Field(default="small", description="tiny | small | medium")


class OcrExtractRequest(BaseModel):
    imageBase64: str
    engine: Optional[str] = None
    modelSize: Optional[str] = None
    autoTranslate: Optional[bool] = None
    targetLang: Optional[str] = None
    sourceLang: Optional[str] = None
    visionProvider: Optional[str] = None
    visionModel: Optional[str] = None


class OcrTranslateRequest(BaseModel):
    text: str
    targetLang: Optional[str] = None
    sourceLang: Optional[str] = None
    visionProvider: Optional[str] = None
    visionModel: Optional[str] = None


class OcrDetectTimingRequest(BaseModel):
    videoPath: str
    anchorTime: float
    roi: Dict[str, float] = Field(
        ...,
        description="Normalized ROI relative to native video dimensions: {x, y, width, height} in [0..1]",
    )
    targetText: str = ""
    maxSearchSec: Optional[float] = None
    precisionSec: float = 0.06


def _decode_base64_image(raw: str) -> bytes:
    data = (raw or "").strip()
    if not data:
        raise ValueError("Thiếu dữ liệu ảnh (imageBase64).")
    if "," in data and data.lower().startswith("data:image"):
        data = data.split(",", 1)[1]
    try:
        decoded = base64.b64decode(data, validate=False)
    except Exception as exc:
        raise ValueError(f"Không giải mã được base64 ảnh: {exc}") from exc
    if not decoded:
        raise ValueError("Dữ liệu ảnh rỗng.")
    if len(decoded) > MAX_IMAGE_BYTES:
        raise ValueError("Ảnh vượt quá giới hạn 15MB.")
    return decoded


@router.get("/status", summary="Lấy trạng thái OCR và cài đặt hiện tại")
async def api_ocr_status():
    return get_ocr_status()


@router.post("/settings", summary="Cập nhật cài đặt OCR")
async def api_ocr_settings(payload: Dict[str, Any] = Body(...)):
    try:
        updated = update_ocr_settings(payload)
        return {"status": "ok", "settings": updated}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.error("[OCR] Lỗi cập nhật settings: %s", e, exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/preload", summary="Tải trước model RapidOCR PP-OCRv6")
async def api_ocr_preload(req: OcrPreloadRequest):
    try:
        return await asyncio.to_thread(preload_rapidocr, req.modelSize)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.error("[OCR] Lỗi preload PP-OCRv6 (%s): %s", req.modelSize, e, exc_info=True)
        raise HTTPException(status_code=500, detail=f"Không thể tải model PP-OCRv6 ({req.modelSize}): {e}")


@router.post("/extract", summary="Quét chữ OCR (và tự dịch nếu bật)")
async def api_ocr_extract(req: OcrExtractRequest):
    try:
        image_bytes = _decode_base64_image(req.imageBase64)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))

    cfg = get_ocr_settings()
    engine = (req.engine or cfg["engine"]).strip().lower()
    model_size = (req.modelSize or cfg["rapidocrModelSize"]).strip().lower()
    auto_translate = cfg["autoTranslate"] if req.autoTranslate is None else bool(req.autoTranslate)
    target_lang = (req.targetLang or cfg["targetLang"]).strip() or "vi"
    source_lang = (req.sourceLang or cfg["sourceLang"]).strip() or "auto"
    vision_provider = (req.visionProvider or cfg["visionProvider"]).strip().lower()
    vision_model = cfg["visionModel"] if req.visionModel is None else str(req.visionModel).strip()

    try:
        if engine == "vision":
            result = await asyncio.to_thread(
                run_vision_ocr,
                image_bytes=image_bytes,
                auto_translate=auto_translate,
                target_lang=target_lang,
                source_lang=source_lang,
                vision_provider=vision_provider,
                vision_model=vision_model,
            )
            return {
                "success": True,
                "text": result.get("text", ""),
                "translated": result.get("translated", ""),
                "translateError": "",
                "detectedLang": result.get("detectedLang", ""),
                "lines": result.get("lines", []),
                "engine": "vision",
                "ocrVersion": "",
                "modelSize": "",
                "provider": result.get("provider", ""),
                "model": result.get("model", ""),
                "elapsedMs": result.get("elapsedMs", 0),
            }

        ocr_res = await asyncio.to_thread(run_rapidocr, image_bytes, model_size)
        orig_text = ocr_res.get("text", "")
        translated = ""
        translate_error = ""
        total_ms = ocr_res.get("elapsedMs", 0)

        if auto_translate and orig_text.strip():
            try:
                tr_res = await asyncio.to_thread(
                    translate_ocr_text,
                    text=orig_text,
                    target_lang=target_lang,
                    source_lang=source_lang,
                    vision_provider=vision_provider,
                    vision_model=vision_model,
                )
                translated = tr_res.get("translated", "")
                total_ms += tr_res.get("elapsedMs", 0)
            except Exception as tr_err:
                logger.warning("[OCR] Tự dịch sau RapidOCR thất bại: %s", tr_err)
                translate_error = str(tr_err)

        return {
            "success": True,
            "text": orig_text,
            "translated": translated,
            "translateError": translate_error,
            "detectedLang": "",
            "lines": ocr_res.get("lines", []),
            "engine": "rapidocr",
            "ocrVersion": "PP-OCRv6",
            "modelSize": ocr_res.get("modelSize", model_size),
            "provider": "local",
            "model": ocr_res.get("model", f"PP-OCRv6 ({model_size})"),
            "elapsedMs": total_ms,
        }
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.error("[OCR] Lỗi xử lý OCR (engine=%s): %s", engine, e, exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/translate", summary="Dịch văn bản lấy từ OCR")
async def api_ocr_translate(req: OcrTranslateRequest):
    cfg = get_ocr_settings()
    target_lang = (req.targetLang or cfg["targetLang"]).strip() or "vi"
    source_lang = (req.sourceLang or cfg["sourceLang"]).strip() or "auto"
    vision_provider = (req.visionProvider or cfg["visionProvider"]).strip().lower()
    vision_model = cfg["visionModel"] if req.visionModel is None else str(req.visionModel).strip()

    try:
        res = await asyncio.to_thread(
            translate_ocr_text,
            text=req.text,
            target_lang=target_lang,
            source_lang=source_lang,
            vision_provider=vision_provider,
            vision_model=vision_model,
        )
        return {
            "success": True,
            "translated": res.get("translated", ""),
            "provider": res.get("provider", ""),
            "model": res.get("model", ""),
            "elapsedMs": res.get("elapsedMs", 0),
        }
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.error("[OCR] Lỗi dịch OCR text: %s", e, exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/detect-timing", summary="Dò thời gian xuất hiện và biến mất của text OCR")
async def api_ocr_detect_timing(req: OcrDetectTimingRequest):
    try:
        res = await asyncio.to_thread(
            detect_ocr_timing,
            video_path=req.videoPath,
            anchor_time=req.anchorTime,
            roi_norm=req.roi,
            target_text=req.targetText,
            max_search_sec=req.maxSearchSec,
            precision_sec=req.precisionSec,
        )
        return res
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.error("[OCR] Lỗi dò thời gian OCR: %s", e, exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))
