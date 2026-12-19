"""Core utilities for PaselSub backend (in-process action runner, storage, WebSocket manager)."""

from .action_runner import (
    ActionCancelledError,
    ActionError,
    cancel_action,
    generate_tts,
    generate_tts_sync,
    run_action,
    run_action_sync,
)
from .storage import (
    load_json,
    load_json_resilient,
    save_json,
    save_json_atomic,
    save_text_atomic,
)
from .ws_manager import ConnectionManager, ws_manager

__all__ = [
    "ActionCancelledError",
    "ActionError",
    "ConnectionManager",
    "cancel_action",
    "generate_tts",
    "generate_tts_sync",
    "load_json",
    "load_json_resilient",
    "run_action",
    "run_action_sync",
    "save_json",
    "save_json_atomic",
    "save_text_atomic",
    "ws_manager",
]
