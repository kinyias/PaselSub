"""Settings API router."""

from __future__ import annotations

import logging
from typing import Any, Dict, Optional

from fastapi import APIRouter, Body, HTTPException, Query

from engine.helpers import clear_temp_files, get_temp_storage_info
from service.setting import (
    get_setting,
    load_transcript_settings,
    patch_transcript_settings,
    update_transcript_settings,
)

logger = logging.getLogger("router_settings")

router = APIRouter(prefix="/api/transcript/settings", tags=["settings"])


@router.get("", summary="Lấy toàn bộ cài đặt hoặc theo key query")
@router.get("/", include_in_schema=False)
async def get_settings_endpoint(key: Optional[str] = Query(None)):
    try:
        if key:
            return {"key": key, "value": get_setting(key)}
        return load_transcript_settings()
    except Exception as exc:
        logger.error("Failed to read settings: %s", exc)
        raise HTTPException(status_code=500, detail=str(exc))


@router.patch("", summary="Cập nhật từng phần cài đặt (PATCH)")
@router.patch("/", include_in_schema=False)
async def patch_settings_endpoint(payload: Dict[str, Any] = Body(...)):
    try:
        return patch_transcript_settings(patches=payload)
    except Exception as exc:
        logger.error("Failed to patch settings: %s", exc)
        raise HTTPException(status_code=500, detail=str(exc))


@router.post("", summary="Cập nhật cài đặt (POST)")
@router.post("/", include_in_schema=False)
@router.put("", summary="Cập nhật cài đặt (PUT)")
@router.put("/", include_in_schema=False)
async def update_settings_endpoint(payload: Dict[str, Any] = Body(...)):
    try:
        settings_data = payload.get("settings") if isinstance(payload.get("settings"), dict) else payload
        return update_transcript_settings(settings=settings_data)
    except Exception as exc:
        logger.error("Failed to update settings: %s", exc)
        raise HTTPException(status_code=500, detail=str(exc))


@router.get("/temp-info", summary="Lấy thông tin thư mục temp audio chunks")
async def get_temp_info_endpoint():
    try:
        return get_temp_storage_info(load_transcript_settings())
    except Exception as exc:
        logger.error("Failed to read temp info: %s", exc)
        raise HTTPException(status_code=500, detail=str(exc))


@router.post("/clear-temp", summary="Dọn dẹp file tạm audio chunks")
async def clear_temp_endpoint():
    try:
        return clear_temp_files(load_transcript_settings())
    except Exception as exc:
        logger.error("Failed to clear temp dir: %s", exc)
        raise HTTPException(status_code=500, detail=str(exc))


@router.get("/{key:path}", summary="Lấy giá trị của một key cụ thể")
async def get_setting_by_key_endpoint(key: str):
    try:
        return {"key": key, "value": get_setting(key)}
    except Exception as exc:
        logger.error("Failed to read setting '%s': %s", key, exc)
        raise HTTPException(status_code=500, detail=str(exc))
