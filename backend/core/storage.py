"""Generic atomic JSON & text file persistence helpers."""

from __future__ import annotations

import json
import os
import shutil
import tempfile
import threading
import time
from typing import Any, TypeVar

T = TypeVar("T")

_path_locks: dict[str, threading.Lock] = {}
_path_locks_guard = threading.Lock()


def _lock_for(path: str) -> threading.Lock:
    key = os.path.abspath(path)
    with _path_locks_guard:
        lock = _path_locks.get(key)
        if lock is None:
            lock = threading.Lock()
            _path_locks[key] = lock
        return lock


def load_json(path: str, default: T) -> Any:
    """Return parsed JSON at `path`, or `default` if missing/unreadable."""
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return default


def save_text_atomic(path: str, text: str, *, encoding: str = "utf-8") -> None:
    """Write `text` to `path` atomically (temp file in same dir, then os.replace)."""
    directory = os.path.dirname(path) or "."
    if directory and not os.path.exists(directory):
        os.makedirs(directory, exist_ok=True)
    with _lock_for(path):
        fd, tmp_path = tempfile.mkstemp(dir=directory, prefix=".tmp_")
        try:
            with open(fd, "w", encoding=encoding) as f:
                f.write(text)
            os.replace(tmp_path, path)
        except Exception:
            if os.path.exists(tmp_path):
                os.remove(tmp_path)
            raise


def save_json(path: str, data: Any) -> None:
    """Write `data` to `path` as indented UTF-8 JSON, atomically."""
    directory = os.path.dirname(path) or "."
    if directory and not os.path.exists(directory):
        os.makedirs(directory, exist_ok=True)
    with _lock_for(path):
        fd, tmp_path = tempfile.mkstemp(dir=directory, prefix=".tmp_")
        try:
            with open(fd, "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False, indent=2)
            os.replace(tmp_path, path)
        except Exception:
            if os.path.exists(tmp_path):
                os.remove(tmp_path)
            raise


def save_json_atomic(
    path: str, data: Any, *, keep_bak: bool = True, indent: int = 2
) -> None:
    """Crash-safe write of `data` to `path` with fsync + optional `.bak` rotation."""
    directory = os.path.dirname(path) or "."
    if directory and not os.path.exists(directory):
        os.makedirs(directory, exist_ok=True)
    with _lock_for(path):
        fd, tmp_path = tempfile.mkstemp(dir=directory, prefix=".tmp_")
        try:
            with open(fd, "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False, indent=indent)
                f.flush()
                os.fsync(f.fileno())
            if keep_bak and os.path.exists(path):
                os.replace(path, path + ".bak")
            os.replace(tmp_path, path)
        except Exception:
            if os.path.exists(tmp_path):
                os.remove(tmp_path)
            raise


def load_json_resilient(path: str) -> tuple[Any | None, str]:
    """Read `path`, falling back to `path + '.bak'` if corrupt.

    Returns (data, source) with source in {'main', 'bak', 'none'}.
    """
    if os.path.exists(path):
        try:
            with open(path, "r", encoding="utf-8") as f:
                return json.load(f), "main"
        except Exception:
            corrupt = path + ".corrupt"
            if os.path.exists(corrupt):
                corrupt = f"{path}.corrupt.{int(time.time())}"
            try:
                os.replace(path, corrupt)
            except Exception:
                pass

    bak = path + ".bak"
    if os.path.exists(bak):
        try:
            with open(bak, "r", encoding="utf-8") as f:
                data = json.load(f)
            try:
                shutil.copy2(bak, path)
            except Exception:
                pass
            return data, "bak"
        except Exception:
            pass

    return None, "none"
