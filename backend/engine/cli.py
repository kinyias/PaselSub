"""Stdin/stdout JSON CLI dispatcher (converted from `Qh` & `xm` in `node_helper.js`)."""

from __future__ import annotations

import json
import sys
from typing import Any

from .actions import (
    compute_timing_plan,
    condense_lines,
    export_video,
    fetch_translate_models,
    generate_tts,
    transcribe_video,
    translate_segments,
    verify_dubbing_fit_action,
)
from .helpers import cleanup_stale_temps, log_message
from .video.exporter import ExportPolicyError


def dispatch_action(action: str, data: dict[str, Any], settings: dict[str, Any]) -> Any:
    if action == "transcribe-video":
        return transcribe_video(data, settings)
    if action == "translate-segments":
        return translate_segments(data, settings)
    if action == "fetch-translate-models":
        return fetch_translate_models(data, settings)
    if action == "generate-tts":
        return generate_tts(data, settings)
    if action == "export-video":
        return export_video(data, settings)
    if action == "compute-timing-plan":
        return compute_timing_plan(data)
    if action == "verify-dubbing-fit":
        return verify_dubbing_fit_action(data)
    if action == "condense-lines":
        return condense_lines(data, settings)
    raise ValueError(f"Unknown action: {action}")


def _handle_fatal(exc: Exception) -> None:
    is_policy = isinstance(exc, ExportPolicyError)
    code = str(exc.code) if (is_policy and getattr(exc, "code", None)) else "EXPORT_PIPELINE_FAILED"
    message = str(exc) or exc.__class__.__name__
    details = exc.details if (is_policy and isinstance(exc.details, dict)) else {}

    sys.stderr.write(f"FATAL: {message}\n")
    sys.stderr.flush()
    try:
        line = f"ERROR: {json.dumps({'code': code, 'message': message, 'details': details}, ensure_ascii=False)}\n"
    except Exception:
        line = f"ERROR: {json.dumps({'code': 'EXPORT_PIPELINE_FAILED', 'message': message, 'details': {}}, ensure_ascii=False)}\n"
    sys.stdout.write(line)
    sys.stdout.flush()
    raise SystemExit(1)


def main() -> None:
    try:
        raw = sys.stdin.read()
        if not raw.strip():
            raise ValueError("No input data provided on stdin")
        payload = json.loads(raw)
        action = str(payload.get("action") or "")
        settings = payload.get("settings") or {}
        data = payload.get("data") or {}

        try:
            removed = cleanup_stale_temps()
            if removed > 0:
                log_message(f"[Cleanup] Đã xoá {removed} file tạm cũ (>24h) của lần chạy trước.")
        except Exception:
            pass

        result = dispatch_action(action, data, settings)
        sys.stdout.write(f"RESULT: {json.dumps(result, ensure_ascii=False)}\n")
        sys.stdout.flush()
    except SystemExit:
        raise
    except Exception as exc:
        _handle_fatal(exc)


if __name__ == "__main__":
    main()
