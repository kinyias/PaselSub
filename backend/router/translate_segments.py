"""Translation & model listing router (pure-Python via `core.action_runner`, no ezmax)."""

from __future__ import annotations

import logging
from typing import Any, Dict, List, Optional, Union

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field

from core.action_runner import ActionCancelledError, ActionError, cancel_action, run_action
from core.ws_manager import ws_manager
from engine.translation.genre_prompts import GENRE_PROMPTS
from service.project_store import get_translate_cache_file
from service.setting import load_transcript_settings

_PRESET_LABELS: Dict[str, str] = {
    "default": "Mặc định",
    "ai_tong_hop_thong_minh": "AI Tổng hợp thông minh",
    "ke_truyen": "Kể chuyện / Tóm tắt phim",
    "review_phim_co_trang": "Cổ trang / Cung đấu",
    "review_phim_kiem_hiep": "Kiếm hiệp / Tiên hiệp",
    "review_phim_xuyen_khong": "Xuyên không",
    "review_phim_hien_dai": "Hiện đại / Đời thường",
    "review_phim_kinh_di": "Kinh dị / Linh dị",
    "review_anime_nhat_ban": "Anime Nhật Bản",
    "review_phim_han_quoc": "Phim Hàn Quốc",
    "review_phim_au_my_chuan": "Phim Âu Mỹ",
}


def merge_glossary_lists(
    global_list: Optional[List[Any]],
    project_list: Optional[List[Any]],
) -> List[Dict[str, Any]]:
    """Merge global and project glossaries (project entries override matching source terms)."""
    merged: Dict[str, Dict[str, Any]] = {}
    for src_list in (global_list or [], project_list or []):
        if not isinstance(src_list, list):
            continue
        for item in src_list:
            if not isinstance(item, dict):
                continue
            source = str(item.get("source") or "").strip()
            target = str(item.get("target") or "").strip()
            if not source or not target:
                continue
            key = source.lower()
            entry: Dict[str, Any] = {"source": source, "target": target}
            if item.get("note"):
                entry["note"] = str(item["note"]).strip()
            if item.get("type"):
                entry["type"] = str(item["type"]).strip()
            if item.get("gender"):
                entry["gender"] = item["gender"]
            merged[key] = entry
    return list(merged.values())

logger = logging.getLogger("router_translate")

router = APIRouter(prefix="/api/transcript", tags=["transcript"])

DEFAULT_TRANSLATE_PARALLEL_JOBS: int = 10
TRANSLATE_PARALLEL_JOBS: int = DEFAULT_TRANSLATE_PARALLEL_JOBS


def get_translate_parallel_jobs() -> int:
    return TRANSLATE_PARALLEL_JOBS


def set_translate_parallel_jobs(jobs: Union[int, str]) -> int:
    global TRANSLATE_PARALLEL_JOBS, DEFAULT_TRANSLATE_PARALLEL_JOBS
    try:
        val = max(1, int(jobs))
    except (ValueError, TypeError):
        val = 10
    TRANSLATE_PARALLEL_JOBS = val
    DEFAULT_TRANSLATE_PARALLEL_JOBS = val
    return val


class TranslateRequest(BaseModel):
    segments: Optional[List[Dict[str, Any]]] = Field(default_factory=list)
    targetLang: Optional[str] = "vi"
    sourceLang: Optional[str] = None
    source: Optional[str] = None
    preset: Optional[str] = "default"
    model: Optional[str] = None
    provider: Optional[str] = None
    parallelJobs: Optional[int] = Field(default_factory=get_translate_parallel_jobs)
    glossary: Optional[List[Any]] = Field(default_factory=list)
    bible: Optional[Any] = None
    speakers: Optional[List[Any]] = Field(default_factory=list)
    videoPath: Optional[str] = None
    video_path: Optional[str] = None
    opId: Optional[str] = None
    polish: Optional[bool] = None

    class Config:
        extra = "allow"


@router.get("/translate-presets")
async def api_get_translate_presets():
    settings = load_transcript_settings()
    builtins: List[Dict[str, Any]] = []
    for key, val in GENRE_PROMPTS.items():
        vi_text = val if isinstance(val, str) else (val.get("vi") or "")
        en_text = "" if isinstance(val, str) else (val.get("en") or "")
        builtins.append(
            {
                "id": key,
                "label": _PRESET_LABELS.get(key, key),
                "content": vi_text,
                "enContent": en_text,
            }
        )
    raw_custom = settings.get("translatePrompts")
    custom_prompts = raw_custom if isinstance(raw_custom, dict) else {}
    return {
        "presets": builtins,
        "customPrompts": custom_prompts,
    }


@router.get("/translate-parallel-jobs")
async def api_get_translate_parallel_jobs():
    return {"parallelJobs": get_translate_parallel_jobs()}


@router.post("/translate-parallel-jobs")
async def api_set_translate_parallel_jobs(payload: Dict[str, Any]):
    jobs = payload.get("parallelJobs") or payload.get("parallel_jobs") or DEFAULT_TRANSLATE_PARALLEL_JOBS
    return {"parallelJobs": set_translate_parallel_jobs(jobs), "status": "success"}


@router.post("/translate-segments")
async def api_translate_segments(req_payload: Union[TranslateRequest, Dict[str, Any]]):
    req = req_payload.model_dump() if hasattr(req_payload, "model_dump") else dict(req_payload)
    settings = load_transcript_settings()
    video_path = req.get("videoPath") or req.get("video_path")

    raw_parallel = req.get("parallelJobs")
    if raw_parallel is not None:
        try:
            parallel_jobs = int(raw_parallel)
            if parallel_jobs <= 0:
                parallel_jobs = get_translate_parallel_jobs()
        except (ValueError, TypeError):
            parallel_jobs = get_translate_parallel_jobs()
    else:
        setting_parallel = settings.get("translateParallelJobs")
        try:
            parallel_jobs = int(setting_parallel) if setting_parallel else get_translate_parallel_jobs()
        except (ValueError, TypeError):
            parallel_jobs = get_translate_parallel_jobs()

    merged_glossary = merge_glossary_lists(settings.get("globalGlossary"), req.get("glossary"))
    cache_file = get_translate_cache_file(video_path) if video_path else None
    data: Dict[str, Any] = {
        "segments": req.get("segments"),
        "targetLang": req.get("targetLang"),
        "source": req.get("source") if "source" in req else req.get("sourceLang"),
        "sourceLang": req.get("sourceLang"),
        "preset": req.get("preset"),
        "model": req.get("model"),
        "provider": req.get("provider"),
        "parallelJobs": parallel_jobs,
        "glossary": merged_glossary,
        "bible": req.get("bible"),
        "speakers": req.get("speakers"),
        "videoPath": video_path,
        "cacheFile": cache_file,
        "opId": req.get("opId"),
    }
    if req.get("polish") is not None:
        data["polish"] = req.get("polish")

    op_id = req.get("opId")
    segments_count = len(req.get("segments") or [])
    if op_id:
        await ws_manager.broadcast_log(op_id, f"[Translate] Bắt đầu dịch {segments_count} đoạn phụ đề...")
        await ws_manager.broadcast_op_progress(
            op="translate", op_id=op_id, done=0, total=max(1, (segments_count + 9) // 10), pct=0.0
        )

    async def _on_event(event: dict):
        if not isinstance(event, dict):
            return
        if "opId" not in event and op_id:
            event["opId"] = op_id
        await ws_manager.broadcast_json(event)
        if op_id and event.get("type") == "progress" and event.get("op") == "translate":
            done, total = event.get("done"), event.get("total")
            if done is not None and total is not None:
                await ws_manager.broadcast_log(op_id, f"[Translate] Đang dịch: {done}/{total} cụm câu")

    async def _on_log(message: str):
        if op_id:
            await ws_manager.broadcast_log(op_id, message)

    try:
        result = await run_action(
            action="translate-segments",
            data=data,
            settings=settings,
            on_event=_on_event,
            on_log=_on_log,
        )
        if op_id:
            trans_count = len(result.get("translations", [])) if isinstance(result, dict) else segments_count
            await ws_manager.broadcast_log(op_id, f"[Translate] Hoàn tất dịch {trans_count} đoạn phụ đề.")
            await ws_manager.broadcast_op_progress(op="translate", op_id=op_id, done=1, total=1, pct=100.0)
        return result
    except ActionCancelledError:
        if op_id:
            await ws_manager.broadcast_log(op_id, "[Translate] Đã hủy dịch theo yêu cầu.")
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="Translation was cancelled")
    except ActionError as exc:
        if op_id:
            await ws_manager.broadcast_error(op_id, exc.message)
            await ws_manager.broadcast_log(op_id, f"[Translate] ✗ Lỗi dịch: {exc.message}")
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=str(exc.message or exc))
    except Exception as exc:
        if op_id:
            await ws_manager.broadcast_error(op_id, str(exc))
            await ws_manager.broadcast_log(op_id, f"[Translate] ✗ Lỗi dịch: {exc}")
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=str(exc))


@router.post("/cancel-translate")
async def api_cancel_translate(body: Dict[str, Any]):
    op_id = body.get("opId") or body.get("op_id") or ""
    if op_id:
        cancel_action(op_id)
    return {"status": "cancelled", "opId": op_id}


@router.post("/fetch-translate-models")
async def api_fetch_translate_models(req_payload: Union[Dict[str, Any], BaseModel]):
    req = req_payload.model_dump() if hasattr(req_payload, "model_dump") else dict(req_payload)
    settings = load_transcript_settings()
    provider = str(req.get("provider") or "").strip().lower()
    data = {
        "provider": provider,
        "endpoint": req.get("endpoint") or ("" if provider and provider != "custom" else settings.get("customApiEndpoint") or ""),
        "apiKey": req.get("apiKey") or ("" if provider and provider != "custom" else settings.get("customApiKey") or ""),
    }
    try:
        return await run_action(action="fetch-translate-models", data=data, settings=settings)
    except Exception as exc:
        logger.error("[Translate] Failed to fetch models: %s", exc)
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=str(exc))


@router.post("/condense-lines")
async def api_condense_lines(req_payload: Union[Dict[str, Any], BaseModel]):
    req = req_payload.model_dump() if hasattr(req_payload, "model_dump") else dict(req_payload)
    settings = load_transcript_settings()
    try:
        return await run_action(action="condense-lines", data=req, settings=settings)
    except ActionError as exc:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=str(exc.message or exc))
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=str(exc))
