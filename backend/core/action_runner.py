"""Direct in-process Python action runner replacing `node_bridge.py`.

Dispatches actions straight to `engine.actions` in worker threads with zero
Node.js subprocess overhead, while preserving async/sync APIs, cancellation
tracking, and thread-safe `on_log` / `on_event` callbacks.
"""

from __future__ import annotations

import asyncio
import logging
import os
import threading
from typing import Any, Callable, Optional

from engine.actions import (
    compute_timing_plan,
    condense_lines,
    diarize_video,
    export_video,
    fetch_translate_models,
    generate_tts as action_generate_tts,
    transcribe_video,
    translate_segments,
    verify_dubbing_fit_action,
)
from engine.helpers import cleanup_stale_temps, get_temp_dir
from engine.video.exporter import ExportPolicyError

_log = logging.getLogger("action_runner")

_CANCELLED_LOCK = threading.Lock()
ACTIVE_CANCELLED_OPS: set[str] = set()
ACTIVE_OPS: set[str] = set()


class ActionError(Exception):
    """Structured error raised when a PaselSub pipeline action fails."""

    def __init__(self, code: str, message: str, details: dict | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.details = details or {}

    def __str__(self) -> str:
        return f"[{self.code}] {self.message}"


class ActionCancelledError(Exception):
    """Raised when an operation is cancelled via `cancel_action`."""


def cancel_action(op_id: str) -> bool:
    """Mark an operation ID as cancelled."""
    if not op_id:
        return False
    with _CANCELLED_LOCK:
        ACTIVE_CANCELLED_OPS.add(op_id)
        return op_id in ACTIVE_OPS


def _is_cancelled(op_id: str) -> bool:
    if not op_id:
        return False
    with _CANCELLED_LOCK:
        return op_id in ACTIVE_CANCELLED_OPS


def _make_threadsafe_cb(
    cb: Optional[Callable[[Any], Any]],
    loop: Optional[asyncio.AbstractEventLoop],
) -> Optional[Callable[[Any], None]]:
    if cb is None:
        return None

    def _wrapper(arg: Any) -> None:
        try:
            if asyncio.iscoroutinefunction(cb):
                if loop and loop.is_running():
                    asyncio.run_coroutine_threadsafe(cb(arg), loop)
            else:
                res = cb(arg)
                if asyncio.iscoroutine(res) and loop and loop.is_running():
                    asyncio.run_coroutine_threadsafe(res, loop)
        except Exception as exc:
            _log.debug("Callback error ignored: %s", exc)

    return _wrapper


def _dispatch_sync(
    action: str,
    data: dict[str, Any],
    settings: dict[str, Any],
    log_fn: Optional[Callable[[str], None]] = None,
    event_fn: Optional[Callable[[dict[str, Any]], None]] = None,
) -> Any:
    def _emit_log(msg: str) -> None:
        text = str(msg).rstrip("\r\n")
        _log.info("[Action %s] %s", action, text)
        if log_fn:
            log_fn(text)

    def _event(payload: dict[str, Any]) -> None:
        if event_fn:
            event_fn(payload)

    if action == "transcribe-video":
        return transcribe_video(data, settings, log_fn=_emit_log, event_fn=_event)
    if action == "diarize-video":
        return diarize_video(data, settings, log_fn=_emit_log, event_fn=_event)
    if action == "translate-segments":
        return translate_segments(data, settings, log_fn=_emit_log, event_fn=_event)
    if action == "fetch-translate-models":
        return fetch_translate_models(data, settings)
    if action == "generate-tts":
        return action_generate_tts(data, settings)
    if action == "export-video":
        return export_video(data, settings, log_fn=_emit_log, event_fn=_event)
    if action == "compute-timing-plan":
        return compute_timing_plan(data)
    if action == "verify-dubbing-fit":
        return verify_dubbing_fit_action(data)
    if action == "condense-lines":
        return condense_lines(data, settings, log_fn=_emit_log, event_fn=_event)
    raise ValueError(f"Unknown action: {action}")


def _merge_settings(settings: dict[str, Any] | None) -> dict[str, Any]:
    loaded: dict[str, Any] = {}
    try:
        from service.setting import load_transcript_settings

        loaded = load_transcript_settings() or {}
    except Exception as exc:
        _log.debug("Could not load settings from service.setting: %s", exc)
    merged = dict(loaded)
    if settings:
        merged.update(settings)
    return merged


async def run_action(
    action: str,
    data: dict[str, Any],
    settings: dict[str, Any] | None = None,
    on_log: Optional[Callable[[str], Any]] = None,
    on_event: Optional[Callable[[dict[str, Any]], Any]] = None,
) -> Any:
    """Execute a PaselSub action in a worker thread without Node.js."""
    merged_settings = _merge_settings(settings)
    op_id = str(data.get("op_id") or data.get("opId") or "")
    loop = asyncio.get_running_loop()

    try:
        removed = cleanup_stale_temps(get_temp_dir(merged_settings))
        if removed > 0:
            _log.info("[Cleanup] Removed %d stale temp files (>24h).", removed)
    except Exception:
        pass

    log_cb = _make_threadsafe_cb(on_log, loop)
    event_cb = _make_threadsafe_cb(on_event, loop)

    if op_id:
        with _CANCELLED_LOCK:
            ACTIVE_OPS.add(op_id)

    try:
        if _is_cancelled(op_id):
            raise ActionCancelledError(f"Tác vụ {op_id} đã bị hủy")

        result = await asyncio.to_thread(
            _dispatch_sync,
            action,
            dict(data),
            merged_settings,
            log_cb,
            event_cb,
        )

        if _is_cancelled(op_id):
            raise ActionCancelledError(f"Tác vụ {op_id} đã bị hủy")

        return result
    except ActionCancelledError:
        raise
    except ExportPolicyError as exc:
        raise ActionError(
            code=str(getattr(exc, "code", None) or "EXPORT_PIPELINE_FAILED"),
            message=str(exc),
            details=exc.details if isinstance(exc.details, dict) else {},
        ) from exc
    except Exception as exc:
        raise ActionError(
            code="EXPORT_PIPELINE_FAILED",
            message=str(exc) or exc.__class__.__name__,
        ) from exc
    finally:
        if op_id:
            with _CANCELLED_LOCK:
                ACTIVE_OPS.discard(op_id)
                ACTIVE_CANCELLED_OPS.discard(op_id)


def run_action_sync(
    action: str,
    data: dict[str, Any],
    settings: dict[str, Any] | None = None,
    on_log: Optional[Callable[[str], Any]] = None,
    on_event: Optional[Callable[[dict[str, Any]], Any]] = None,
) -> Any:
    """Synchronous wrapper around `run_action` for scripts/workers."""
    merged_settings = _merge_settings(settings)
    op_id = str(data.get("op_id") or data.get("opId") or "")

    def _log_sync(msg: str) -> None:
        if on_log:
            on_log(msg)

    def _event_sync(payload: dict[str, Any]) -> None:
        if on_event:
            on_event(payload)

    if op_id:
        with _CANCELLED_LOCK:
            ACTIVE_OPS.add(op_id)
    try:
        if _is_cancelled(op_id):
            raise ActionCancelledError(f"Tác vụ {op_id} đã bị hủy")
        res = _dispatch_sync(action, dict(data), merged_settings, _log_sync, _event_sync)
        if _is_cancelled(op_id):
            raise ActionCancelledError(f"Tác vụ {op_id} đã bị hủy")
        return res
    except ActionCancelledError:
        raise
    except ExportPolicyError as exc:
        raise ActionError(
            code=str(getattr(exc, "code", None) or "EXPORT_PIPELINE_FAILED"),
            message=str(exc),
            details=exc.details if isinstance(exc.details, dict) else {},
        ) from exc
    except Exception as exc:
        raise ActionError(
            code="EXPORT_PIPELINE_FAILED",
            message=str(exc) or exc.__class__.__name__,
        ) from exc
    finally:
        if op_id:
            with _CANCELLED_LOCK:
                ACTIVE_OPS.discard(op_id)
                ACTIVE_CANCELLED_OPS.discard(op_id)


async def generate_tts(
    text: str,
    voice_id: str,
    dest_path: str,
    speed: float = 1.0,
    op_id: Optional[str] = None,
    settings: Optional[dict[str, Any]] = None,
    on_log: Optional[Callable[[str], Any]] = None,
    on_event: Optional[Callable[[dict[str, Any]], Any]] = None,
) -> dict[str, Any]:
    """Synthesize speech using PaselSub's Python TTS router (CapCut, Edge, FPT, Vbee, Zalo, ElevenLabs, MiniMax, SiliconFlow)."""
    if not dest_path:
        raise ValueError("dest_path không được để trống")

    parent_dir = os.path.dirname(os.path.abspath(dest_path))
    if parent_dir and not os.path.exists(parent_dir):
        os.makedirs(parent_dir, exist_ok=True)

    data: dict[str, Any] = {
        "text": text,
        "voiceId": voice_id,
        "destPath": dest_path,
        "outputPath": dest_path,
        "speed": float(speed) if speed else 1.0,
    }
    if op_id:
        data["opId"] = op_id
        data["op_id"] = op_id

    result = await run_action(
        action="generate-tts",
        data=data,
        settings=settings,
        on_log=on_log,
        on_event=on_event,
    )
    if not isinstance(result, dict):
        valid = os.path.exists(dest_path) and os.path.getsize(dest_path) > 44
        result = {"success": valid, "outputPath": dest_path, "validAudio": valid}
    return result


def generate_tts_sync(
    text: str,
    voice_id: str,
    dest_path: str,
    speed: float = 1.0,
    op_id: Optional[str] = None,
    settings: Optional[dict[str, Any]] = None,
    on_log: Optional[Callable[[str], Any]] = None,
    on_event: Optional[Callable[[dict[str, Any]], Any]] = None,
) -> dict[str, Any]:
    """Synchronous wrapper around `generate_tts`."""
    return asyncio.run(
        generate_tts(
            text=text,
            voice_id=voice_id,
            dest_path=dest_path,
            speed=speed,
            op_id=op_id,
            settings=settings,
            on_log=on_log,
            on_event=on_event,
        )
    )
