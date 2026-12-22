"""PaselSub FastAPI Backend Server (100% pure-Python — no Node bridge, no hongguo, no account)."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import sys
import time
from contextlib import asynccontextmanager

if sys.platform == "win32" and hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    except Exception:
        pass

BASE_DIR = os.path.dirname(os.path.abspath(__file__))          # PaselSub/backend
PASELSUB_DIR = (
    getattr(sys, "_MEIPASS", BASE_DIR)
    if getattr(sys, "frozen", False)
    else os.path.dirname(BASE_DIR)
)                                                              # PaselSub
if BASE_DIR not in sys.path:
    sys.path.insert(0, BASE_DIR)

from fastapi import File, FastAPI, Form, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
import uvicorn

from core.storage import load_json, save_json_atomic
from core.ws_manager import ws_manager
from router.batch import router as batch_router
from router.compute_time_plan import router as timing_router
from router.diarization import router as diarization_router
from router.ocr import router as ocr_router
from router.export import router as export_router
from router.pipeline import router as pipeline_router
from router.project import router as project_router
from router.settings import router as settings_router
from router.transcribe_video import router as transcript_router
from router.transcript import router as dialog_ws_router
from router.translate_segments import router as translate_router
from router.tts_engines import router as tts_router
from router.vocal_separation import router as vocal_sep_router
from router.whisper import router as whisper_router

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
logger = logging.getLogger("main")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    loop = asyncio.get_running_loop()
    ws_manager.set_loop(loop)

    # Silence harmless Windows Proactor WinError 10054 noise when the browser
    # aborts video streaming range requests during seek/reload.
    if sys.platform == "win32":
        prev_handler = loop.get_exception_handler()

        def _quiet_conn_reset(ev_loop, context):
            exc = context.get("exception")
            if isinstance(exc, ConnectionResetError) and getattr(exc, "winerror", None) == 10054:
                return
            if prev_handler is not None:
                prev_handler(ev_loop, context)
            else:
                ev_loop.default_exception_handler(context)

        loop.set_exception_handler(_quiet_conn_reset)

    logger.info("PaselSub FastAPI event loop registered with ws_manager.")
    yield


app = FastAPI(
    title="PaselSub Dubbing API",
    description="Pure-Python API Server cho nhận dạng giọng nói (ASR), dịch thuật AI, TTS và xuất video FFmpeg.",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(transcript_router)
app.include_router(dialog_ws_router)
app.include_router(settings_router)
app.include_router(translate_router)
app.include_router(tts_router)
app.include_router(timing_router)
app.include_router(export_router)
app.include_router(pipeline_router)
app.include_router(project_router)
app.include_router(batch_router)
app.include_router(diarization_router)
app.include_router(vocal_sep_router)
app.include_router(whisper_router)
app.include_router(ocr_router)


@app.get("/health")
async def health_check_endpoint():
    return {"status": "ok", "message": "PaselSub backend server is healthy."}


@app.get("/api/version")
async def get_version():
    return {"version": "1.0.0"}


@app.get("/api/branding")
async def get_branding():
    return {
        "meta_title": "PaselSub",
        "meta_description": "Ứng dụng nhận dạng phụ đề, dịch thuật và lồng tiếng video tự động.",
        "name_prefix": "Pasel",
        "name_suffix": "Sub",
        "slogan": "AI Subtitle & Dubbing Studio",
        "logo_icon": "fa-solid fa-microphone",
    }


@app.get("/api/accel/status")
async def get_accel_status():
    from service.vieneu_worker_manager import get_status

    st = get_status()
    return {
        "gpuPresent": bool(st.get("gpuPresent")),
        "gpuName": st.get("gpuName"),
        "enabled": bool(st.get("cudaAvailable")),
        "installed": bool(st.get("installed")),
        "installing": bool(st.get("installing")),
        "status": st.get("status"),
    }


@app.get("/api/vieneu/status")
async def get_vieneu_status():
    from service.vieneu_worker_manager import get_status

    return get_status()


@app.post("/api/vieneu/install")
async def install_vieneu(request: Request):
    from service.vieneu_worker_manager import start_install

    try:
        body = await request.json()
    except Exception:
        body = {}
    mode = str((body or {}).get("mode") or "auto").lower().strip()
    return start_install(mode=mode)


@app.post("/api/vieneu/uninstall")
async def uninstall_vieneu():
    from service.vieneu_worker_manager import start_uninstall

    return start_uninstall()


USER_VOICES_FILE = os.path.join(BASE_DIR, "user_voices.json")
USER_FAVORITES_FILE = os.path.join(BASE_DIR, "user_favorites.json")
VOICE_GEN_HISTORY_FILE = os.path.join(BASE_DIR, "voice_gen_history.json")
DEFAULT_VOICE_GEN_DIR = os.path.join(PASELSUB_DIR, "generated_voices")


def _resolve_voice_gen_dir() -> str:
    try:
        from service.setting import load_transcript_settings

        custom = (load_transcript_settings().get("voiceGenOutputDir") or "").strip()
        target = custom or DEFAULT_VOICE_GEN_DIR
    except Exception:
        target = DEFAULT_VOICE_GEN_DIR
    os.makedirs(target, exist_ok=True)
    return os.path.abspath(target)


def _load_voice_history() -> list:
    items = load_json(VOICE_GEN_HISTORY_FILE, [])
    if not isinstance(items, list):
        return []
    result = []
    for item in items:
        if not isinstance(item, dict):
            continue
        p = item.get("path") or ""
        result.append({**item, "exists": bool(p and os.path.isfile(p))})
    return result


def _load_list_file(path: str) -> list:
    if os.path.isfile(path):
        try:
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
                return data if isinstance(data, list) else []
        except Exception:
            pass
    return []


def _save_list_file(path: str, data: list) -> None:
    try:
        with open(path, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
    except Exception as exc:
        logger.error("Failed to save %s: %s", path, exc)


@app.get("/api/user/voices")
async def get_user_voices():
    return _load_list_file(USER_VOICES_FILE)


@app.post("/api/user/voices")
async def create_user_voice(
    name: str = Form(...),
    ref_text: str = Form(""),
    ref_audio: UploadFile = File(None),
    engine: str = Form("vieneu"),
):
    voices = _load_list_file(USER_VOICES_FILE)
    voice_id = f"{engine}:{int(time.time())}_{name.replace(' ', '_')}"
    audio_rel_path = ""
    if ref_audio:
        audio_dir = os.path.join(BASE_DIR, "audio", "custom_voices")
        os.makedirs(audio_dir, exist_ok=True)
        save_path = os.path.join(audio_dir, f"{int(time.time())}_{ref_audio.filename}")
        with open(save_path, "wb") as f:
            f.write(await ref_audio.read())
        audio_rel_path = save_path

    new_voice = {
        "id": voice_id,
        "voiceId": voice_id,
        "name": name,
        "label": name,
        "ref_text": ref_text,
        "audio_path": audio_rel_path,
        "engine": engine,
        "owner": "local",
        "userCreated": True,
    }
    voices.append(new_voice)
    _save_list_file(USER_VOICES_FILE, voices)
    return {"success": True, "message": f"Đã thêm “{name}” vào kho.", "voice": new_voice}


@app.delete("/api/user/voices/{voice_id:path}")
async def delete_user_voice(voice_id: str):
    voices = [v for v in _load_list_file(USER_VOICES_FILE) if v.get("id") != voice_id and v.get("voiceId") != voice_id]
    _save_list_file(USER_VOICES_FILE, voices)
    return {"success": True, "message": "Đã xóa giọng thành công!"}


@app.get("/api/user/voice-favorites")
async def get_user_voice_favorites():
    return {"favorites": _load_list_file(USER_FAVORITES_FILE)}


@app.post("/api/user/voice-favorites")
async def set_user_voice_favorites(body: dict):
    v_id = body.get("voiceId")
    is_fav = body.get("favorite", True)
    favs = set(_load_list_file(USER_FAVORITES_FILE))
    if v_id:
        favs.add(v_id) if is_fav else favs.discard(v_id)
    fav_list = list(favs)
    _save_list_file(USER_FAVORITES_FILE, fav_list)
    return {"favorites": fav_list}


@app.get("/api/tts-engines/status")
async def get_tts_engines_status():
    return {
        "engines": [
            {"key": "capcut", "name": "CapCut", "installed": True, "ready": True, "modelsReady": True, "status": "ready"},
            {"key": "edge", "name": "Edge TTS", "installed": True, "ready": True, "modelsReady": True, "status": "ready"},
            {"key": "fpt", "name": "FPT.AI", "installed": True, "ready": True, "modelsReady": True, "status": "ready"},
            {"key": "vbee", "name": "Vbee", "installed": True, "ready": True, "modelsReady": True, "status": "ready"},
            {"key": "zalo", "name": "Zalo AI", "installed": True, "ready": True, "modelsReady": True, "status": "ready"},
            {"key": "elevenlabs", "name": "ElevenLabs", "installed": True, "ready": True, "modelsReady": True, "status": "ready"},
            {"key": "minimax", "name": "MiniMax", "installed": True, "ready": True, "modelsReady": True, "status": "ready"},
            {"key": "siliconflow", "name": "SiliconFlow", "installed": True, "ready": True, "modelsReady": True, "status": "ready"},
            {"key": "vieneu", "name": "VieNeu", "installed": True, "ready": True, "modelsReady": True, "status": "ready"},
        ]
    }


@app.get("/api/history")
async def get_tts_history():
    return _load_voice_history()


@app.get("/api/user/voice-history")
async def get_user_voice_history():
    return {
        "items": _load_voice_history(),
        "outputDir": _resolve_voice_gen_dir(),
    }


@app.post("/api/user/voice-history")
async def add_user_voice_history(body: dict):
    item_id = str(body.get("id") or int(time.time() * 1000))
    path = str(body.get("path") or "")
    entry = {
        "id": item_id,
        "text": str(body.get("text") or ""),
        "voiceId": str(body.get("voiceId") or ""),
        "voiceLabel": str(body.get("voiceLabel") or ""),
        "path": path,
        "dur": float(body.get("dur") or 0),
        "size": int(body.get("size") or 0),
        "createdAt": int(body.get("createdAt") or int(time.time() * 1000)),
    }
    raw_items = load_json(VOICE_GEN_HISTORY_FILE, [])
    if not isinstance(raw_items, list):
        raw_items = []
    updated = [entry] + [x for x in raw_items if isinstance(x, dict) and str(x.get("id")) != item_id]
    updated = updated[:200]
    save_json_atomic(VOICE_GEN_HISTORY_FILE, updated)
    return {"success": True, "items": _load_voice_history()}


@app.delete("/api/user/voice-history/{item_id}")
async def delete_user_voice_history_item(item_id: str):
    raw_items = load_json(VOICE_GEN_HISTORY_FILE, [])
    if not isinstance(raw_items, list):
        raw_items = []
    updated = [x for x in raw_items if isinstance(x, dict) and str(x.get("id")) != item_id]
    save_json_atomic(VOICE_GEN_HISTORY_FILE, updated)
    return {"success": True, "items": _load_voice_history()}


@app.delete("/api/user/voice-history")
async def clear_user_voice_history():
    save_json_atomic(VOICE_GEN_HISTORY_FILE, [])
    return {"success": True, "items": []}


@app.get("/api/queue")
async def get_tts_queue():
    return []


STYLE_PRESETS_FILE = os.path.join(BASE_DIR, "subtitle_style_presets.json")

BUILTIN_STYLE_PRESETS = [
    {
        "id": "builtin_tiktok_gold",
        "name": "TikTok Vàng Nổi",
        "builtin": True,
        "style": {
            "fontFamily": "Montserrat",
            "fontSize": 34,
            "fontColor": "#FFFFFF",
            "textOpacity": 100,
            "captionStyle": "outline",
            "bgEnabled": False,
            "strokeEnabled": True,
            "strokeColor": "#000000",
            "strokeWidth": 22,
            "shadowEnabled": True,
            "shadowColor": "#000000",
            "shadowBlur": 25,
            "karaokeEnabled": True,
            "karaokeMode": "highlight",
            "karaokeColor": "#FFD700",
            "karaokeScale": 112,
        },
    },
    {
        "id": "builtin_karaoke_shorts",
        "name": "Karaoke Shorts",
        "builtin": True,
        "style": {
            "fontFamily": "Manrope",
            "fontSize": 32,
            "fontColor": "#FFFFFF",
            "textOpacity": 100,
            "captionStyle": "box",
            "bgEnabled": True,
            "backgroundColor": "#000000",
            "bgOpacity": 0.65,
            "bgRadius": 10,
            "strokeEnabled": False,
            "shadowEnabled": False,
            "karaokeEnabled": True,
            "karaokeMode": "fill",
            "karaokeColor": "#3ECF8E",
            "karaokeScale": 100,
        },
    },
    {
        "id": "builtin_cinema_minimal",
        "name": "Điện Ảnh Tối Giản",
        "builtin": True,
        "style": {
            "fontFamily": "Manrope",
            "fontSize": 26,
            "fontColor": "#F4F1EA",
            "textOpacity": 100,
            "captionStyle": "outline",
            "bgEnabled": False,
            "strokeEnabled": True,
            "strokeColor": "#000000",
            "strokeWidth": 10,
            "shadowEnabled": True,
            "shadowColor": "#000000",
            "shadowBlur": 35,
            "karaokeEnabled": False,
        },
    },
    {
        "id": "builtin_classic_box",
        "name": "Hộp Đen Cổ Điển",
        "builtin": True,
        "style": {
            "fontFamily": "Manrope",
            "fontSize": 28,
            "fontColor": "#FFFFFF",
            "textOpacity": 100,
            "captionStyle": "box",
            "bgEnabled": True,
            "backgroundColor": "#000000",
            "bgOpacity": 0.75,
            "bgRadius": 6,
            "strokeEnabled": False,
            "shadowEnabled": False,
            "karaokeEnabled": False,
        },
    },
]


@app.get("/api/user/style-presets")
async def get_style_presets():
    user_presets = _load_list_file(STYLE_PRESETS_FILE)
    return {"presets": [*BUILTIN_STYLE_PRESETS, *user_presets]}


@app.post("/api/user/style-presets")
async def save_style_preset(body: dict):
    name = str(body.get("name") or "").strip()
    style = body.get("style")
    if not name or not isinstance(style, dict):
        return JSONResponse(status_code=400, content={"detail": "Thiếu tên hoặc dữ liệu style preset."})
    preset_id = str(body.get("id") or f"user_{int(time.time() * 1000)}")
    entry = {"id": preset_id, "name": name, "builtin": False, "style": style}
    user_presets = [p for p in _load_list_file(STYLE_PRESETS_FILE) if isinstance(p, dict) and p.get("id") != preset_id]
    user_presets.append(entry)
    save_json_atomic(STYLE_PRESETS_FILE, user_presets)
    return {"success": True, "preset": entry, "presets": [*BUILTIN_STYLE_PRESETS, *user_presets]}


@app.delete("/api/user/style-presets/{preset_id}")
async def delete_style_preset(preset_id: str):
    user_presets = [p for p in _load_list_file(STYLE_PRESETS_FILE) if isinstance(p, dict) and p.get("id") != preset_id]
    save_json_atomic(STYLE_PRESETS_FILE, user_presets)
    return {"success": True, "presets": [*BUILTIN_STYLE_PRESETS, *user_presets]}


FRONTEND_DIST = os.path.join(PASELSUB_DIR, "frontend", "dist")
if os.path.isdir(FRONTEND_DIST):
    FRONTEND_DIR = FRONTEND_DIST
else:
    FRONTEND_DIR = os.path.join(PASELSUB_DIR, "frontend")
    if not os.path.isdir(FRONTEND_DIR):
        FRONTEND_DIR = os.path.join(BASE_DIR, "fe")

ASSETS_DIR = os.path.join(FRONTEND_DIR, "assets")
if os.path.isdir(ASSETS_DIR):
    app.mount("/assets", StaticFiles(directory=ASSETS_DIR), name="assets")


@app.get("/logo.svg")
async def get_logo():
    logo_path = os.path.join(FRONTEND_DIR, "logo.svg")
    if os.path.isfile(logo_path):
        return FileResponse(logo_path, media_type="image/svg+xml")
    return JSONResponse(status_code=404, content={"detail": "Logo not found"})


@app.get("/favicon.ico")
async def get_favicon():
    fav_path = os.path.join(FRONTEND_DIR, "favicon.ico")
    if os.path.isfile(fav_path):
        return FileResponse(fav_path)
    logo_path = os.path.join(FRONTEND_DIR, "logo.svg")
    if os.path.isfile(logo_path):
        return FileResponse(logo_path, media_type="image/svg+xml")
    return JSONResponse(status_code=404, content={"detail": "Favicon not found"})


@app.get("/{full_path:path}")
async def serve_frontend(full_path: str, _request: Request):
    target_file = os.path.join(FRONTEND_DIR, full_path)
    if full_path and os.path.isfile(target_file):
        return FileResponse(target_file)
    index_file = os.path.join(FRONTEND_DIR, "index.html")
    if os.path.isfile(index_file):
        return FileResponse(index_file)
    return JSONResponse(status_code=404, content={"detail": f"File '{full_path}' not found."})


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description="PaselSub API Server")
    parser.add_argument("--host", default="127.0.0.1", help="Host address (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8000, help="Port (default: 8000)")
    args = parser.parse_args()

    print("\n" + "=" * 60)
    print("  PaselSub Backend API (Pure Python)")
    print(f"  Server:   http://{args.host}:{args.port}")
    print(f"  API Docs: http://{args.host}:{args.port}/docs")
    print("=" * 60 + "\n")

    uvicorn.run(app, host=args.host, port=args.port, log_level="info")
