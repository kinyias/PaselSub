"""Settings service for PaselSub backend (reads/writes `settings.json`)."""

from __future__ import annotations

import json
import logging
import os
import threading
from typing import Any, Dict, List, Optional

logger = logging.getLogger("service_setting")

SERVICE_DIR = os.path.dirname(os.path.abspath(__file__))
BACKEND_DIR = os.path.dirname(SERVICE_DIR)
DEFAULT_SETTINGS_PATH = os.path.join(BACKEND_DIR, "settings.json")
EXAMPLE_SETTINGS_PATH = os.path.join(BACKEND_DIR, "settings.example.json")

_lock = threading.Lock()
_cached_settings: Optional[Dict[str, Any]] = None


def get_settings_path(custom_path: Optional[str] = None) -> str:
    """Return path to `settings.json`."""
    if custom_path and os.path.isfile(custom_path):
        return custom_path
    return DEFAULT_SETTINGS_PATH


def _deep_merge(target: Dict[str, Any], source: Dict[str, Any]) -> Dict[str, Any]:
    for key, value in source.items():
        if value == "__secret_unchanged__":
            continue
        if isinstance(value, dict) and isinstance(target.get(key), dict):
            _deep_merge(target[key], value)
        else:
            target[key] = value
    return target


def _unset_path(target: Dict[str, Any], path: str) -> bool:
    if not path or not isinstance(path, str):
        return False
    parts = path.split(".")
    curr = target
    for part in parts[:-1]:
        if isinstance(curr, dict) and part in curr:
            curr = curr[part]
        else:
            return False
    if isinstance(curr, dict) and parts[-1] in curr:
        del curr[parts[-1]]
        return True
    return False


def load_transcript_settings(path: Optional[str] = None) -> Dict[str, Any]:
    """Load configuration from `settings.json` (falling back to `settings.example.json` or defaults)."""
    global _cached_settings
    settings_file = get_settings_path(path)

    if not os.path.exists(settings_file):
        if os.path.exists(EXAMPLE_SETTINGS_PATH):
            try:
                with open(EXAMPLE_SETTINGS_PATH, "r", encoding="utf-8") as f:
                    data = json.load(f)
                if isinstance(data, dict):
                    _cached_settings = data
                    return dict(data)
            except Exception as exc:
                logger.warning("Failed to read settings.example.json: %s", exc)
        return {
            "ffmpegPath": "ffmpeg",
            "translateProvider": "custom",
            "translateTargetLang": "vi",
            "translateSourceLang": "auto",
            "customApiEndpoint": "",
            "customApiKey": "",
            "customModel": "",
            "transcribeEngine": "capcut",
        }

    try:
        with _lock:
            with open(settings_file, "r", encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict):
                _cached_settings = data
                return dict(data)
    except Exception as exc:
        logger.error("Failed to read settings.json (%s): %s", settings_file, exc)
        if _cached_settings is not None:
            return dict(_cached_settings)

    return {}


def save_transcript_settings(settings: Dict[str, Any], path: Optional[str] = None) -> bool:
    """Persist settings dictionary to `settings.json`."""
    global _cached_settings
    settings_file = get_settings_path(path)
    try:
        with _lock:
            parent = os.path.dirname(settings_file)
            if parent:
                os.makedirs(parent, exist_ok=True)
            with open(settings_file, "w", encoding="utf-8") as f:
                json.dump(settings, f, indent=4, ensure_ascii=False)
            _cached_settings = dict(settings)
        return True
    except Exception as exc:
        logger.error("Failed to save settings.json (%s): %s", settings_file, exc)
        return False


def patch_transcript_settings(
    patches: Optional[Dict[str, Any]] = None,
    unset: Optional[List[str]] = None,
    path: Optional[str] = None,
) -> Dict[str, Any]:
    """Partially update settings (`{"set": {...}, "unset": [...]}` or flat dict)."""
    current = load_transcript_settings(path)
    unset_list: List[str] = list(unset or [])

    if patches and isinstance(patches, dict):
        if "set" in patches and isinstance(patches["set"], dict):
            _deep_merge(current, patches["set"])
            if isinstance(patches.get("unset"), list):
                unset_list.extend(u for u in patches["unset"] if isinstance(u, str))
            if isinstance(patches.get("unsetPaths"), list):
                unset_list.extend(u for u in patches["unsetPaths"] if isinstance(u, str))
        else:
            clean_patches = {}
            for k, v in patches.items():
                if k in ("unset", "unsetPaths") and isinstance(v, list):
                    unset_list.extend(u for u in v if isinstance(u, str))
                else:
                    clean_patches[k] = v
            _deep_merge(current, clean_patches)

    for p in unset_list:
        _unset_path(current, p)

    save_transcript_settings(current, path)
    return current


def update_transcript_settings(settings: Dict[str, Any], path: Optional[str] = None) -> Dict[str, Any]:
    return patch_transcript_settings(patches=settings, path=path)


def get_setting(key: str, default: Any = None, path: Optional[str] = None) -> Any:
    """Fetch a setting value by key (supports dotted paths like `localTts.vieneu.engine`)."""
    settings = load_transcript_settings(path)
    if "." in key:
        curr: Any = settings
        for part in key.split("."):
            if isinstance(curr, dict) and part in curr:
                curr = curr[part]
            else:
                return default
        return curr
    return settings.get(key, default)
